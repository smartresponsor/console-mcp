#!/usr/bin/python3
"""Explicit one-time admin transition for PR554's exact pre-sandbox timeout.

This operator preserves the failed receipt, never dispatches Prepare or
Validate, and never changes policy, registry, journal, replay hold, or units.
The unchanged running broker must independently accept and run the new
Validate request. Only a separately admitted root copy may be executed.
"""
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import stat
import time
import types

B=Path('/opt/console-mcp-deploy')
TX='9b2c216e85674351875bd075f344a208'
SHA='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
OWNER='safed-owner-m8-5fee647c'
GEN='8b1b7a345e95fa62c1dd5ee4a22d8e114807210d50737ce4371b5a8569966d5e'
PREP_GEN='5ed83dd4ca44ab33445dadb527c7c1cb43105617b91337e2b57d134886de2583'
CHECKPOINT='20261210T233826Z-2466ef9bdbca45f28d2b9ab507341426'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
QUEUE='7597d536f58636791d5b3bfea8affe43e5bd100461af8db6fd8c1da26048b26d'
FAIL_AT=1796951823.331095
PINS={'release-broker.py':'fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed',
      'release-policy-cas.py':'58e28b946b31b30acddf3c6137e7f094db5f97e07d07993693c76191bba2ab43',
      'release-owner-provision.py':'d442f7bee9b64ff9f6051da4212bdab9fef9549f4a929e2ac619c0cce3f09c65'}
FAIL_STACK=(
    'File "/opt/console-mcp-deploy/prepare.py", line 609, in validate',
    'checked,selected_rollback=verify_guarded_inputs(reg,B,deploy,guarded[0],deployment_lock=deployment_lock,prepared=True)',
    'File "/opt/console-mcp-deploy/prepare.py", line 156, in verify_guarded_inputs',
    "a=w['outstanding']();z=w['outstanding']()",
    'File "/opt/console-mcp-deploy/browsing-pair-independent-witness.py", line 308, in outstanding',
    "need(time.monotonic()<deadline,'HOST_WITNESS_QUEUE_BUDGET')",
    'RuntimeError: HOST_WITNESS_QUEUE_BUDGET')

def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def digest(v):return hashlib.sha256(v).hexdigest()
def pin(v):return digest(raw(v))
def report(status,**extra):print(json.dumps(dict(status=status,**extra),sort_keys=True),flush=True)
def load(name,content):
    m=types.ModuleType('pr556_'+name.replace('-','_').replace('.py',''))
    m.__file__=str(B/name)
    exec(compile(content,m.__file__,'exec'),m.__dict__)
    return m

def failure_scope(tx,authority):
    # Not a generic retry: only this incident's exact timestamp, exact phase
    # authority and the stack before either sandbox unit or marker is touched.
    need(type(tx) is dict and tx.get('schemaVersion')==1
         and tx.get('transactionId')==TX and tx.get('sha')==SHA
         and tx.get('state')=='validate_failed' and tx.get('operation')=='validate'
         and tx.get('updatedAt')==FAIL_AT and 'validationRetry' not in tx
         and tx.get('phaseAuthority')==authority
         and tx.get('releaseOwner')=={k:authority[k] for k in ('owner','sourcePathSha256','sha')},
         'PR556_FAILED_RECEIPT_SCOPE')
    ev=tx.get('evidence',{})
    need(type(ev) is dict and set(ev)=={'prepare','validate'},'PR556_EVIDENCE_SCOPE')
    p,v=ev['prepare'],ev['validate']
    need(type(p) is dict and p.get('ok') is True and p.get('exitCode')==0
         and p.get('status')=='RELEASE_CONTROLLER_COMPLETED'
         and p.get('dispatchAttempted') is True and p.get('authorizationReviewRequired') is False
         and p.get('automaticRetryAllowed') is False
         and p.get('phaseAuthority',{}).get('policyGeneration')==PREP_GEN
         and p.get('phaseAuthority',{}).get('operation')=='prepare',
         'PR556_PREPARE_EVIDENCE_SCOPE')
    after=v.get('authorizationAfterDispatch',{})
    need(type(v) is dict and v.get('ok') is False and type(v.get('exitCode')) is int and v['exitCode']==1
         and v.get('status')=='RELEASE_CONTROLLER_FAILED' and v.get('output')==''
         and v.get('phaseAuthority')==authority and v.get('dispatchAttempted') is True
         and v.get('automaticRetryAllowed') is False and v.get('authorizationReviewRequired') is False
         and after.get('status')=='unchanged' and after.get('acceptedPolicyGeneration')==GEN
         and after.get('observedPolicyGeneration')==GEN and after.get('automaticRetryAllowed') is False,
         'PR556_FAILURE_EVIDENCE_SCOPE')
    diagnostic=v.get('diagnostic','')
    need(type(diagnostic) is str and diagnostic.rstrip().endswith(FAIL_STACK[-1])
         and all(x in diagnostic for x in FAIL_STACK)
         and 'line 609, in validate' in diagnostic and 'line 645, in validate' not in diagnostic,
         'PR556_FAILURE_NOT_PRE_SANDBOX_TIMEOUT')
    b=tx.get('deploymentBinding',{});c=tx.get('prepareCompletion',{})
    need(b.get('registrySha256')==REG and b.get('rollbackCheckpoint')==CHECKPOINT
         and b.get('pairedJournalBinding',{}).get('maintenanceBootstrap',{}).get('outstandingInventorySha256')==QUEUE
         and c.get('transactionId')==TX and c.get('sha')==SHA and c.get('generation')==CHECKPOINT
         and c.get('baseline',{}).get('protectedState')=={'registry.json':REG,'transaction.json':JOURNAL},
         'PR556_COMPLETION_SCOPE')
    return p,v

def warm_queue(w,expected,max_attempts=4):
    # Read-only, unchanged observer. Only a full fresh inventory counts.
    # Retrying a scan is not retrying a deployment or a historical command.
    previous=None;durations=[]
    for _ in range(max_attempts):
        start=time.monotonic()
        try:rows=w['outstanding']()
        except RuntimeError as error:
            if str(error)!='HOST_WITNESS_QUEUE_BUDGET':raise
            previous=None;durations=[]
            continue
        elapsed=time.monotonic()-start
        need(w['digest'](rows)==expected,'PR556_QUEUE_CHANGED')
        if elapsed>15:
            previous=None;durations=[]
            continue
        if previous is not None and rows==previous:
            return {'records':len(rows),'digest':expected,'seconds':[round(durations[-1],3),round(elapsed,3)]}
        previous=rows;durations=[elapsed]
    raise RuntimeError('PR556_QUEUE_WARMUP_UNPROVEN')

def build_retry(tx,authority,archive_sha,witness_sha,approval_sha,now):
    p,v=failure_scope(tx,authority)
    need(all(isinstance(x,str) and len(x)==64 and all(c in '0123456789abcdef' for c in x)
             for x in (archive_sha,witness_sha,approval_sha)),'PR556_ARCHIVE_PIN')
    # This is an explicit new state transition, not an assertion that Validate
    # succeeded or never ran. The old raw receipt and full failed evidence are
    # retained and linked. The original prepare bytes remain unchanged.
    out=copy.deepcopy(tx)
    out.update(state='prepared',operation='prepare',updatedAt=now,
               phaseAuthority=copy.deepcopy(p['phaseAuthority']),evidence={'prepare':copy.deepcopy(p)})
    out['validationRetry']=dict(schemaVersion=1,kind='owner-approved-pre-sandbox-validation-retry',
        previousState='validate_failed',previousOperation='validate',previousUpdatedAt=tx['updatedAt'],
        failedReceiptSha256=archive_sha,failedValidation=copy.deepcopy(v),
        recoveryWitnessSha256=witness_sha,approvalSha256=approval_sha,authorizedAt=now,
        policyGeneration=GEN,automaticRetryAllowed=False,activationAuthorized=False)
    return out

def archive(cas,fd,name,content):
    try:old=cas._read_regular_at(fd,name,0)
    except FileNotFoundError:
        cas._write_atomic_at(fd,name,content);old=cas._read_regular_at(fd,name,0)
    need(old==content,'PR556_ARCHIVE_CONFLICT:'+name)
    return digest(content)

def main():
    need(os.geteuid()==0,'PR556_ROOT_REQUIRED')
    script=Path(__file__);s=script.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,
         'PR556_SCRIPT_CUSTODY')
    # Only exact previously admitted administrative bytes are executed.
    def initial(name):
        p=B/name;s=p.lstat()
        need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,
             'PR556_OPERATOR_CUSTODY')
        content=p.read_bytes()
        need(digest(content)==PINS[name],'PR556_OPERATOR_PIN:'+name)
        return content
    cas=load('release-policy-cas.py',initial('release-policy-cas.py'))
    prov=load('release-owner-provision.py',initial('release-owner-provision.py'))
    fd=prov.open_base();locks=[];receipt_fd=None
    try:
        broker_raw=prov.read_pinned(fd,'release-broker.py',PINS['release-broker.py'])
        broker=load('release-broker.py',broker_raw)
        def verify_admin():
            for name,expected in PINS.items():prov.read_pinned(fd,name,expected)
        verify_admin()
        for name in ('broker.lock','lock'):
            l=(cas._open_regular_at(fd,name,os.O_RDONLY,0) if name=='broker.lock'
               else cas._open_controller_lock_at(fd,name,0))
            locks.append(l);fcntl.flock(l,fcntl.LOCK_EX|fcntl.LOCK_NB)
            need(cas._same_inode_at(fd,name,l),'PR556_LOCK_DRIFT')
        receipt_fd=cas._open_directory_chain(broker.TRANSACTIONS,0)
        name=TX+'.json'
        policy_raw=cas._read_regular_at(fd,'broker-policy.json',0)
        cfg=broker.policy()
        def policy_check():
            need(cas._read_regular_at(fd,'broker-policy.json',0)==policy_raw
                 and broker.policy().generation==GEN and digest(policy_raw)==GEN
                 and cfg.get('authorizedSha')==SHA and cfg.get('enabledOperations')==['validate']
                 and cfg.get('authorizedTransactionId')==TX
                 and cfg.get('ownerLifecycle',{}).get('action')=='advance_validate'
                 and cfg.get('authorizationLease',{}).get('owner')==OWNER
                 and cfg['authorizationLease']['expiresAt']-time.time()>180
                 and not broker.authorization_lease_failure(cfg),'PR556_VALIDATE_AUTHORIZATION_DRIFT_OR_MARGIN')
        policy_check()
        authority=broker.leased_phase_authority(cfg,'validate',SHA)
        receipt_raw=cas._read_regular_at(receipt_fd,name,0);tx=broker.exact_json(receipt_raw)
        failed_pin=digest(receipt_raw)
        failure_scope(tx,authority)
        need(broker.read_transaction(TX).get('transaction')==tx
             and broker.prepare_evidence_matches(tx,SHA),'PR556_PREPARE_EVIDENCE_DRIFT')
        broker.sealed_candidate(SHA)
        def completion_check():
            need(broker._prepare_completion_observation(tx)==tx['prepareCompletion'],
                 'PR556_PREPARE_COMPLETION_DRIFT')
            need(digest(broker.stable_member(B/'registry.json'))==REG
                 and digest(broker.stable_member(B/'transaction.json'))==JOURNAL,
                 'PR556_PROTECTED_STATE_DRIFT')
        completion_check()
        reg=broker.exact_json(broker.stable_member(B/'registry.json'));pins=reg['operatorHashes']
        need(pins==tx['deploymentBinding']['operatorHashes'],'PR556_OPERATOR_INVENTORY_DRIFT')
        def verify_controller():
            for n,h in pins.items():
                need(digest(broker.stable_member(B/n))==h,'PR556_CONTROLLER_PIN:'+n)
        verify_controller()
        w=runpy.run_path(str(B/'browsing-pair-independent-witness.py'),run_name='pr556_queue')
        prep=runpy.run_path(str(B/'prepare.py'),run_name='pr556_prepare')
        deploy=runpy.run_path(str(B/'deploy.py'),run_name='pr556_deploy')
        # The original successor contract includes the retained deny-only
        # replay hold, exact checkpoint, incumbent and all operator pins.
        with os.fdopen(os.dup(locks[1]),'rb') as held:
            prep['verify_prepared_successor'](reg,B,deploy,held)
        inventory=broker.terminal_receipt_inventory()
        need(inventory['pins'].get('transactions/'+name)==failed_pin,
             'PR556_FAILED_RECEIPT_INVENTORY_DRIFT')
        q=warm_queue(w,QUEUE)
        need(w['digest'](w['protected']())==reg['maintenanceBootstrap']['browserIdentitySha256'],
             'PR556_PROTECTED_BROWSER_DRIFT')
        witness=dict(schemaVersion=1,kind='pre-sandbox-validate-timeout-retry-witness',
                     transactionId=TX,sha=SHA,owner=OWNER,policyGeneration=GEN,
                     failedReceiptSha256=failed_pin,failedAt=FAIL_AT,completion=tx['prepareCompletion'],
                     receiptInventorySha256=pin(inventory),queueSha256=QUEUE,queueRecords=q['records'],
                     administrativeOperatorPins=PINS,activationAuthorized=False,automaticRetryAllowed=False)
        witness_pin=pin(witness)
        report('PR556_RETRY_REVIEW',transactionId=TX,failedReceiptSha256=failed_pin,
               witnessSha256=witness_pin,queue=q,leaseRemaining=round(cfg['authorizationLease']['expiresAt']-time.time()),
               prepareRepeated=False,activationAuthorized=False,productionRestarted=False)
        print('Type AUTHORIZE ONE VALIDATE RETRY to proceed:',flush=True)
        with open('/dev/tty','r') as tty:
            need(tty.readline().strip()=='AUTHORIZE ONE VALIDATE RETRY','PR556_CANCELLED')
        approval=dict(schemaVersion=1,kind='owner-approved-pre-sandbox-validation-retry',
                      owner=OWNER,transactionId=TX,sha=SHA,policyGeneration=GEN,
                      failedReceiptSha256=failed_pin,witnessSha256=witness_pin,
                      issuedAt=time.time(),expiresAt=min(time.time()+300,cfg['authorizationLease']['expiresAt']),
                      activationAuthorized=False,automaticRetryAllowed=False)
        approval_raw=raw(approval);approval_pin=digest(approval_raw)
        # Re-observe after the human confirmation; no cached queue evidence
        # substitutes for the unchanged controller's subsequent live checks.
        q=warm_queue(w,QUEUE)
        with os.fdopen(os.dup(locks[1]),'rb') as held:
            prep['verify_prepared_successor'](reg,B,deploy,held)
        need(w['digest'](w['protected']())==reg['maintenanceBootstrap']['browserIdentitySha256'],
             'PR556_PROTECTED_BROWSER_DRIFT')
        completion_check();verify_controller();verify_admin();policy_check()
        need(broker.terminal_receipt_inventory()==inventory
             and cas._read_regular_at(receipt_fd,name,0)==receipt_raw
             and broker.read_transaction(TX).get('transaction')==tx
             and time.time()<approval['expiresAt'],'PR556_RETRY_WITNESS_DRIFT')
        archive(cas,fd,'owner-validate-retry-failure-'+failed_pin+'.json',receipt_raw)
        archive(cas,fd,'owner-validate-retry-witness-'+witness_pin+'.json',raw(witness))
        archive(cas,fd,'owner-validate-retry-approval-'+approval_pin+'.json',approval_raw)
        # Commit the authorized transition only after durable archival.
        # No broker restart; use its existing atomic receipt writer.
        for n,l in zip(('broker.lock','lock'),locks):
            need(cas._same_inode_at(fd,n,l),'PR556_LOCK_DRIFT')
        cas._check_controller_lock_at(fd,'lock',locks[1],0)
        policy_check()
        need(time.time()<approval['expiresAt'] and cas._read_regular_at(receipt_fd,name,0)==receipt_raw,
             'PR556_RETRY_COMMIT_DRIFT')
        result=build_retry(tx,authority,failed_pin,witness_pin,approval_pin,time.time())
        broker.write_transaction(TX,result)
        need(broker.read_transaction(TX).get('transaction')==result,'PR556_RETRY_PUBLICATION_DRIFT')
        completion_check();policy_check()
        report('PR556_VALIDATE_RETRY_READY',transactionId=TX,failedReceiptSha256=failed_pin,
               approvalSha256=approval_pin,queue=q,prepareRepeated=False,validateDispatched=False,
               activationAuthorized=False,productionRestarted=False,
               leaseRemaining=round(cfg['authorizationLease']['expiresAt']-time.time()))
    finally:
        if receipt_fd is not None:os.close(receipt_fd)
        for l in reversed(locks):os.close(l)
        os.close(fd)

if __name__=='__main__':main()
