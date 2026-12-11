#!/usr/bin/python3
"""Explicit incident recovery. No direct validation or activation dispatch.
Original successful receipt and prior policy remain durably archived.
Policy CAS precedes receipt admission; interruption between them is fail-closed
(validated receipt under validate-only policy cannot dispatch either phase).
"""
import copy, fcntl, hashlib, json, os, re, runpy, secrets, stat, time, types
from pathlib import Path

B=Path('/opt/console-mcp-deploy')
TX='9b2c216e85674351875bd075f344a208'
SHA='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
OWNER='safed-owner-m8-5fee647c'
GEN='8b1b7a345e95fa62c1dd5ee4a22d8e114807210d50737ce4371b5a8569966d5e'
PREP_GEN='5ed83dd4ca44ab33445dadb527c7c1cb43105617b91337e2b57d134886de2583'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
QUEUE='7597d536f58636791d5b3bfea8affe43e5bd100461af8db6fd8c1da26048b26d'
RETIRE='cf0181ca1e89fd5786468a6af11ad3268fa1848bad8657daadaf36d4d93682c8'
REFRESH='e68795b1e5f5323fa26645d6ca1a76c5d6ff62ef108ec178be2b41bcf6373187'
OLD_CAS='58e28b946b31b30acddf3c6137e7f094db5f97e07d07993693c76191bba2ab43'
NEW_CAS='178db135cd066516b34598b7e2f075036d943857b37494257af9525b12d139af'
BROKER='fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed'
PROV='d442f7bee9b64ff9f6051da4212bdab9fef9549f4a929e2ac619c0cce3f09c65'
LEASE=1800
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def digest(v):return hashlib.sha256(v).hexdigest()
def pin(v):return digest(raw(v))
def report(status,**kw):print(json.dumps(dict(status=status,**kw),sort_keys=True),flush=True)
def load(path,expected):
    s=path.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PR559_CUSTODY')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());content=f.read(1024*1024+1);z=os.fstat(f.fileno())
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
    allowed=(expected,) if isinstance(expected,str) else expected
    need(stamp(s)==stamp(a)==stamp(z)==stamp(path.lstat()) and len(content)==s.st_size and digest(content) in allowed,'PR559_MEMBER_PIN:'+path.name)
    m=types.ModuleType('pr559_'+path.name.replace('-','_').replace('.py',''))
    m.__file__=str(path);exec(compile(content,str(path),'exec'),m.__dict__)
    return m,content,s
def archive(cas,fd,name,content):
    try:old=cas._read_regular_at(fd,name,0)
    except FileNotFoundError:
        cas._write_atomic_at(fd,name,content);old=cas._read_regular_at(fd,name,0)
    need(old==content,'PR559_ARCHIVE_CONFLICT:'+name);return digest(content)
def install(prov,fd,name,content,previous,metadata):
    need(prov.read_pinned(fd,name,digest(previous))==previous,'PR559_CAS_INSTALL_DRIFT')
    current=os.stat(name,dir_fd=fd,follow_symlinks=False)
    need((current.st_dev,current.st_ino,current.st_mode,current.st_gid,current.st_ctime_ns)==
         (metadata.st_dev,metadata.st_ino,metadata.st_mode,metadata.st_gid,metadata.st_ctime_ns),'PR559_CAS_INSTALL_DRIFT')
    tmp='.pr559-cas-'+secrets.token_hex(12)
    f=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=fd)
    try:
        with os.fdopen(f,'wb',closefd=False) as out:
            out.write(content);out.flush()
            os.fchown(f,0,metadata.st_gid);os.fchmod(f,stat.S_IMODE(metadata.st_mode));os.fsync(f)
        os.replace(tmp,name,src_dir_fd=fd,dst_dir_fd=fd);os.fsync(fd)
    finally:
        os.close(f)
        try:os.unlink(tmp,dir_fd=fd)
        except FileNotFoundError:pass
def wait_prepared_successor(check,*,deadline,clock=time.monotonic,sleep=time.sleep):
    # Only this specific read-only watchdog transient may be resampled.
    # Each attempt executes the original full pinned controller witness.
    # No unit start/stop/disable, no synthetic inactive state or bypass.
    while True:
        if clock()>=deadline:raise RuntimeError('PR559_WATCHDOG_OBSERVATION_TIMEOUT')
        try:
            result=check()
            if clock()>=deadline:raise RuntimeError('PR559_WATCHDOG_OBSERVATION_TIMEOUT')
            return result
        except ValueError as e:
            if str(e)!='PAIR_WATCHDOG_IN_FLIGHT':raise
            remaining=deadline-clock()
            if remaining<=0:raise RuntimeError('PR559_WATCHDOG_OBSERVATION_TIMEOUT') from e
            sleep(min(0.5,remaining))

def prior_cas_bytes(cas,fd,installed_raw,new_raw,receipt_pin,receipt_raw,policy_raw):
    installed_pin=digest(installed_raw)
    if installed_pin==OLD_CAS:return installed_raw
    need(installed_pin==NEW_CAS and installed_raw==new_raw,'PR559_CAS_INSTALL_DRIFT')
    predecessor=cas._read_regular_at(fd,'pr559-prior-cas-'+OLD_CAS+'.bin',0)
    need(digest(predecessor)==OLD_CAS,'PR559_PRIOR_CAS_ARCHIVE_DRIFT')
    need(cas._read_regular_at(fd,'pr559-original-validated-'+receipt_pin+'.json',0)==receipt_raw
         and cas._read_regular_at(fd,'pr559-expired-policy-'+GEN+'.json',0)==policy_raw,'PR559_PRIOR_RECOVERY_ARCHIVE_DRIFT')
    return predecessor

def original_authority(cfg):
    return dict(owner=OWNER,sourcePathSha256=digest(cfg['sourcePath'].encode()),sha=SHA,
                operation='validate',policyGeneration=GEN,expiresAt=cfg['authorizationLease']['expiresAt'])
def validated_scope(tx,cfg):
    authority=original_authority(cfg)
    need(tx.get('schemaVersion')==1 and tx.get('transactionId')==TX and tx.get('sha')==SHA
         and tx.get('state')=='validated' and tx.get('operation')=='validate'
         and tx.get('phaseAuthority')==authority and tx.get('releaseOwner')=={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
         and tx.get('updatedAt')==1796953227.7856002 and tx['updatedAt']<=authority['expiresAt']
         and 'validationRequalification' not in tx,'PR559_VALIDATED_RECEIPT_SCOPE')
    ev=tx.get('evidence',{});need(set(ev)=={'prepare','validate'},'PR559_EVIDENCE_SCOPE')
    for e in ev.values():
        need(e.get('ok') is True and e.get('exitCode')==0 and e.get('status')=='RELEASE_CONTROLLER_COMPLETED'
             and e.get('dispatchAttempted') is True and e.get('authorizationReviewRequired') is False
             and e.get('automaticRetryAllowed') is False,'PR559_EVIDENCE_SCOPE')
    p,v=ev['prepare'],ev['validate'];after=v.get('authorizationAfterDispatch',{})
    need(p.get('phaseAuthority',{}).get('operation')=='prepare' and p['phaseAuthority'].get('policyGeneration')==PREP_GEN
         and v.get('phaseAuthority')==authority and after.get('status')=='unchanged'
         and after.get('acceptedPolicyGeneration')==GEN and after.get('observedPolicyGeneration')==GEN
         and after.get('automaticRetryAllowed') is False
         and json.loads(v['output'])=={'validated':True,'sourceSHA':SHA,'productionRestarted':False}
         and tx.get('validationRetry',{}).get('approvalSha256')=='5b348e3a7b0dc7985d8058b778203ca53b58e1cd5fb188940640c35dd0d1d499',
         'PR559_VALIDATED_AUTHORITY_SCOPE')
    return p,v
def build_requalification(tx,cfg,receipt_pin,witness_pin,approval_pin,new_generation,now):
    p,v=validated_scope(tx,cfg)
    need(all(re.fullmatch('[a-f0-9]{64}',str(x)) for x in (receipt_pin,witness_pin,approval_pin,new_generation))
         and new_generation!=GEN,'PR559_REQUALIFICATION_PINS')
    result=copy.deepcopy(tx)
    result.update(state='prepared',operation='prepare',updatedAt=now,
                  phaseAuthority=copy.deepcopy(p['phaseAuthority']),evidence={'prepare':copy.deepcopy(p)})
    result['validationRequalification']=dict(schemaVersion=1,kind='owner-approved-expired-validated-requalification',
         previousState='validated',previousOperation='validate',previousUpdatedAt=tx['updatedAt'],
         originalReceiptSha256=receipt_pin,originalValidate=copy.deepcopy(v),oldPolicyGeneration=GEN,
         newPolicyGeneration=new_generation,retirementReceiptSha256=RETIRE,failedRefreshReceiptSha256=REFRESH,
         witnessSha256=witness_pin,approvalSha256=approval_pin,authorizedAt=now,
         automaticRetryAllowed=False,continuousAuthorizationVerified=False,activationAuthorized=False)
    return result
def main():
    need(os.geteuid()==0,'PR559_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'PR559_SCRIPT_CUSTODY')
    old,installed_raw,old_stat=load(B/'release-policy-cas.py',(OLD_CAS,NEW_CAS))
    installed_pin=digest(installed_raw)
    # New CAS is copied into the same root-only directory as this operator.
    new,new_raw,_=load(Path(__file__).with_name('release-policy-cas.py'),NEW_CAS)
    broker,_,_=load(B/'release-broker.py',BROKER)
    prov,_,_=load(B/'release-owner-provision.py',PROV)
    fd=prov.open_base();locks=[]
    try:
        def acquire():
            for n in ('broker.lock','lock'):
                l=old._open_regular_at(fd,n,os.O_RDONLY,0) if n=='broker.lock' else old._open_controller_lock_at(fd,n,0)
                locks.append(l);fcntl.flock(l,fcntl.LOCK_EX|fcntl.LOCK_NB)
                need(old._same_inode_at(fd,n,l),'PR559_LOCK_DRIFT')
        def release():
            while locks:os.close(locks.pop())
        acquire()
        cfg=broker.policy();policy_raw=old._read_regular_at(fd,'broker-policy.json',0)
        need(cfg.generation==GEN==digest(policy_raw) and cfg.get('authorizedSha')==SHA
             and cfg.get('enabledOperations')==['validate'] and cfg.get('authorizedTransactionId')==TX
             and cfg['authorizationLease']['owner']==OWNER and cfg['ownerLifecycle']['action']=='advance_validate'
             and broker.authorization_lease_failure(cfg)=='RELEASE_POLICY_LEASE_EXPIRED','PR559_EXPIRED_POLICY_SCOPE')
        receipt_raw=broker.stable_member(broker.TRANSACTIONS/(TX+'.json'));tx=broker.exact_json(receipt_raw)
        validated_scope(tx,cfg);receipt_pin=digest(receipt_raw)
        rr=broker.stable_member(B/'registry.json');reg=broker.exact_json(rr)
        pins=reg['operatorHashes']
        need(digest(rr)==REG and pins==tx['deploymentBinding']['operatorHashes']
             and 'release-policy-cas.py' not in pins and 'release-owner-provision.py' not in pins,
             'PR559_CONTROLLER_INVENTORY_SCOPE')
        inventory=broker.terminal_receipt_inventory()
        need(inventory['pins'].get('transactions/'+TX+'.json')==receipt_pin
             and 'transactions/'+TX+'.json' in inventory['unresolved'],'PR559_RECEIPT_INVENTORY')
        def record(name,h):
            content=old._read_regular_at(fd,name,0);need(digest(content)==h,'PR559_RECEIPT_PIN')
            return broker.exact_json(content)
        retirement=record('pr559-retirement-completion-'+RETIRE+'.json',RETIRE)
        refresh=record('pr557-refresh-result-'+REFRESH+'.json',REFRESH)
        intent_pin=retirement['intentSha256']
        intent=record('pr559-retirement-intent-'+intent_pin+'.json',intent_pin)
        need(intent.get('transactionId')==TX and intent.get('policyGeneration')==GEN
             and intent.get('transactionSha256')==pin(tx) and intent.get('failureReceiptSha256')==REFRESH
             and retirement.get('witness')=={'registrySha256':REG,'unitsRetired':True}
             and retirement.get('originalValidateRetained') is True
             and retirement.get('activationAuthorized') is False
             and refresh.get('result',{}).get('ok') is False,'PR559_RETIREMENT_EVIDENCE')
        def check_members(cas_pin):
            for n,h in (('release-broker.py',BROKER),('release-owner-provision.py',PROV),('release-policy-cas.py',cas_pin)):
                prov.read_pinned(fd,n,h)
            for n,h in pins.items():need(digest(broker.stable_member(B/n))==h,'PR559_CONTROLLER_PIN:'+n)
        check_members(installed_pin)
        old_raw=prior_cas_bytes(old,fd,installed_raw,new_raw,receipt_pin,receipt_raw,policy_raw)
        if installed_pin==NEW_CAS:
            report('PR559_CAS_ALREADY_INSTALLED',casSha256=NEW_CAS,policyGeneration=GEN)
        broker.sealed_candidate(SHA)
        prep=runpy.run_path(str(B/'prepare.py'),run_name='pr559_prepare')
        deploy=runpy.run_path(str(B/'deploy.py'),run_name='pr559_deploy')
        w=runpy.run_path(str(B/'browsing-pair-independent-witness.py'),run_name='pr559_witness')
        def observe(held,cas_pin):
            check_members(cas_pin)
            need(broker.policy().generation==GEN and old._read_regular_at(fd,'broker-policy.json',0)==policy_raw
                 and broker.read_transaction(TX).get('transaction')==tx
                 and broker.stable_member(broker.TRANSACTIONS/(TX+'.json'))==receipt_raw
                 and broker.terminal_receipt_inventory()==inventory
                 and broker.prepare_evidence_matches(tx,SHA)
                 and broker._prepare_completion_observation(tx)==tx['prepareCompletion']
                 and broker.stable_member(B/'registry.json')==rr
                 and digest(broker.stable_member(B/'transaction.json'))==JOURNAL,'PR559_VALIDATED_CONTINUITY')
            wait_prepared_successor(lambda:prep['verify_prepared_successor'](reg,B,deploy,held),
                                    deadline=time.monotonic()+120)
            # Warm full scans; no partial read, digest substitution or skipped records.
            samples=[]
            for _ in range(4):
                start=time.monotonic()
                try:rows=w['outstanding']()
                except RuntimeError as e:
                    if str(e)!='HOST_WITNESS_QUEUE_BUDGET':raise
                    samples=[];continue
                elapsed=time.monotonic()-start
                need(w['digest'](rows)==QUEUE,'PR559_QUEUE_DRIFT')
                if elapsed>15:samples=[];continue
                if samples and samples[-1]==rows:break
                samples=[rows]
            else:raise RuntimeError('PR559_QUEUE_WITNESS')
            need(w['digest'](w['protected']())==reg['maintenanceBootstrap']['browserIdentitySha256'],'PR559_BROWSER_DRIFT')
            check_members(cas_pin)
            need(broker.policy().generation==GEN and old._read_regular_at(fd,'broker-policy.json',0)==policy_raw
                 and broker.read_transaction(TX).get('transaction')==tx
                 and broker.terminal_receipt_inventory()==inventory
                 and broker._prepare_completion_observation(tx)==tx['prepareCompletion']
                 and broker.stable_member(B/'registry.json')==rr
                 and digest(broker.stable_member(B/'transaction.json'))==JOURNAL,'PR559_POST_OBSERVATION_DRIFT')
            return dict(schemaVersion=1,kind='expired-validated-requalification-witness',owner=OWNER,
                policyGeneration=GEN,transactionId=TX,sha=SHA,phase='validated',
                expiredAt=cfg['authorizationLease']['expiresAt'],originalReceiptSha256=receipt_pin,
                receiptInventorySha256=pin(inventory),completion=tx['prepareCompletion'],unitsRetired=True,
                retirementReceiptSha256=RETIRE,failedRefreshReceiptSha256=REFRESH,queueSha256=QUEUE,
                queueRecords=len(rows),activationAuthorized=False,automaticRetryAllowed=False,
                continuousAuthorizationVerified=False,controllerInventorySha256=pin(pins),newCasSha256=NEW_CAS)
        with os.fdopen(os.dup(locks[1]),'rb') as held:witness=observe(held,installed_pin)
        wp=pin(witness)
        report('PR559_REQUALIFICATION_REVIEW',transactionId=TX,originalReceiptSha256=receipt_pin,
               witnessSha256=wp,leaseSeconds=LEASE,queueRecords=witness['queueRecords'],
               prepareRepeated=False,activationAuthorized=False,productionRestarted=False,
               pinnedLeaseCheckUpdated=False)
        print('Type AUTHORIZE ONE FRESH VALIDATION:',flush=True)
        with open('/dev/tty') as tty:need(tty.readline().strip()=='AUTHORIZE ONE FRESH VALIDATION','PR559_CANCELLED')
        approval=dict(schemaVersion=1,kind='owner-approved-expired-validated-requalification',owner=OWNER,
                      transactionId=TX,sha=SHA,policyGeneration=GEN,witnessSha256=wp,
                      originalReceiptSha256=receipt_pin,leaseSeconds=LEASE,expiresAt=time.time()+600,
                      activationAuthorized=False,automaticRetryAllowed=False)
        ap=pin(approval)
        with os.fdopen(os.dup(locks[1]),'rb') as held:need(observe(held,installed_pin)==witness,'PR559_REVIEW_DRIFT')
        need(time.time()<approval['expiresAt'],'PR559_APPROVAL_EXPIRED')
        archive(old,fd,'pr559-original-validated-'+receipt_pin+'.json',receipt_raw)
        archive(old,fd,'pr559-expired-policy-'+GEN+'.json',policy_raw)
        archive(old,fd,'pr559-requalification-witness-'+wp+'.json',raw(witness))
        archive(old,fd,'pr559-requalification-approval-'+ap+'.json',raw(approval))
        archive(old,fd,'pr559-prior-cas-'+OLD_CAS+'.bin',old_raw)
        # The CAS source is not a registry-pinned release controller. Install
        # only the independently hash-verified administrative operator.
        if installed_pin==OLD_CAS:
            install(prov,fd,'release-policy-cas.py',new_raw,old_raw,old_stat)
        prov.read_pinned(fd,'release-policy-cas.py',NEW_CAS)
        release()
        def attest(generation,owner,transaction,held):
            need((generation,owner,transaction)==(GEN,OWNER,TX),'PR559_CAS_SCOPE')
            need(time.time()<approval['expiresAt'] and observe(held,NEW_CAS)==witness,'PR559_CAS_WITNESS_DRIFT')
            need(old._read_regular_at(fd,'pr559-original-validated-'+receipt_pin+'.json',0)==receipt_raw
                 and old._read_regular_at(fd,'pr559-requalification-approval-'+ap+'.json',0)==raw(approval),'PR559_ARCHIVE_DRIFT')
            record=dict(schemaVersion=1,kind='expired-validated-requalification',witness=witness,
                        approvalSha256=ap,approvalExpiresAt=approval['expiresAt'],leaseSeconds=LEASE,
                        activationAuthorized=False,automaticRetryAllowed=False,continuousAuthorizationVerified=False)
            archive(old,fd,'pr559-cas-attestation-'+pin(record)+'.json',raw(record))
            return record
        receipt=new._recover_owner_validated(B/'broker-policy.json',B/'broker.lock',B/'lock',GEN,OWNER,TX,
            wp,ap,approval['expiresAt'],LEASE,attest,trusted_uid=0)
        report('PR559_FRESH_VALIDATE_POLICY_ISSUED',receipt=receipt,activationAuthorized=False,validateDispatched=False)
        # Until the next publication the old validated phase is ineligible
        # under this new validate-only policy. No automatic recovery on crash.
        acquire();check_members(NEW_CAS);fresh=broker.policy()
        need(fresh.generation==receipt['generation'] and fresh.get('ownerLifecycle')==receipt['ownerLifecycle']
             and fresh.get('authorizedTransactionId')==TX and fresh.get('enabledOperations')==['validate']
             and not broker.authorization_lease_failure(fresh)
             and receipt['expiresAt']-time.time()>300 and time.time()<approval['expiresAt']
             and broker.read_transaction(TX).get('transaction')==tx
             and broker.stable_member(broker.TRANSACTIONS/(TX+'.json'))==receipt_raw
             and broker.terminal_receipt_inventory()==inventory
             and broker._prepare_completion_observation(tx)==tx['prepareCompletion']
             and broker.stable_member(B/'registry.json')==rr,'PR559_POST_CAS_REVIEW_REQUIRED')
        with os.fdopen(os.dup(locks[1]),'rb') as held:
            wait_prepared_successor(lambda:prep['verify_prepared_successor'](reg,B,deploy,held),
                                    deadline=time.monotonic()+max(0,min(120,approval['expiresAt']-time.time())))
        need(time.time()<approval['expiresAt'] and broker.policy().generation==receipt['generation']
             and receipt['expiresAt']-time.time()>300 and broker.read_transaction(TX).get('transaction')==tx
             and broker._prepare_completion_observation(tx)==tx['prepareCompletion'], 'PR559_POST_CAS_REVIEW_REQUIRED')
        result=build_requalification(tx,cfg,receipt_pin,wp,ap,receipt['generation'],time.time())
        broker.write_transaction(TX,result)
        need(broker.read_transaction(TX).get('transaction')==result
             and broker._prepare_completion_observation(result)==tx['prepareCompletion']
             and broker.policy().generation==receipt['generation'],'PR559_RECEIPT_PUBLICATION_REVIEW')
        report('PR559_REQUALIFICATION_READY',transactionId=TX,policyGeneration=receipt['generation'],
               originalReceiptSha256=receipt_pin,approvalSha256=ap,leaseRemaining=round(receipt['expiresAt']-time.time()),
               prepareRepeated=False,validateDispatched=False,activationAuthorized=False,productionRestarted=False)
    finally:
        while locks:os.close(locks.pop())
        os.close(fd)
if __name__=='__main__':main()
