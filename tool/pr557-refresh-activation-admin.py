#!/usr/bin/python3
"""Incident-bound root admin proof refresh + existing owner activation CAS.

Never mutates broker transaction receipts or prepared generation. No direct
cutover, no Prepare, no relaxed freshness, no implicit activation approval.
Run only as an independently reviewed hash-pinned root copy.
"""
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import stat
import subprocess
import time
import types

B=Path('/opt/console-mcp-deploy')
SHA='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
TX='9b2c216e85674351875bd075f344a208'
OWNER='safed-owner-m8-5fee647c'
GEN='8b1b7a345e95fa62c1dd5ee4a22d8e114807210d50737ce4371b5a8569966d5e'
CHECKPOINT='20261210T233826Z-2466ef9bdbca45f28d2b9ab507341426'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
DERIVE='96ff70811efa7d7da6d25839824e330f81e4167ff29e9b164672b376542dcf5f'
BROWSING='e31246b4b6c60c04d34d5a4b711fb830d800fb97'
QUEUE='7597d536f58636791d5b3bfea8affe43e5bd100461af8db6fd8c1da26048b26d'
PINS={'release-broker.py':'fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed',
      'release-policy-cas.py':'58e28b946b31b30acddf3c6137e7f094db5f97e07d07993693c76191bba2ab43',
      'release-owner-provision.py':'d442f7bee9b64ff9f6051da4212bdab9fef9549f4a929e2ac619c0cce3f09c65'}
MIN_DISPATCH_MARGIN=90
REFRESH_TIMEOUT=360

def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def canonical(value):
    return json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def digest(raw):return hashlib.sha256(raw).hexdigest()
def pin(value):return digest(canonical(value))
def report(status,**fields):print(json.dumps(dict(status=status,**fields),sort_keys=True),flush=True)
def confirm(phrase):
    print('Type '+phrase+':',flush=True)
    with open('/dev/tty') as tty:need(tty.readline().strip()==phrase,'PR557_CANCELLED')

def initial(name):
    p=B/name;s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,
         'PR557_OPERATOR_CUSTODY')
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());raw=f.read(1024*1024+1);z=os.fstat(f.fileno())
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_ctime_ns,x.st_mtime_ns)
    need(stamp(s)==stamp(a)==stamp(z)==stamp(p.lstat()) and len(raw)==s.st_size
         and digest(raw)==PINS[name],'PR557_OPERATOR_PIN:'+name)
    return raw
def load(name,raw):
    m=types.ModuleType('pr557_'+name.replace('-','_').replace('.py',''))
    m.__file__=str(B/name)
    exec(compile(raw,m.__file__,'exec'),m.__dict__)
    return m
def publish(cas,fd,name,raw):
    try:existing=cas._read_regular_at(fd,name,0)
    except FileNotFoundError:
        cas._write_atomic_at(fd,name,raw);existing=cas._read_regular_at(fd,name,0)
    need(existing==raw,'PR557_IMMUTABLE_MEMBER_CONFLICT:'+name)
    return digest(raw)
def deadline(cfg,candidate,rollback):
    return min(cfg['authorizationLease']['expiresAt'],candidate['at']+600,rollback['at']+600)
def make_ticket(basis,cfg,candidate,rollback,now):
    end=min(now+900,deadline(cfg,candidate,rollback))
    need(end-now>MIN_DISPATCH_MARGIN,'PR557_ACTIVATION_TIME_MARGIN')
    return dict(basis,schemaVersion=1,kind='owner-paired-activation-admission',issuedAt=now,expiresAt=end)
def warm_queue(w,expected):
    prior=None
    for _ in range(4):
        start=time.monotonic()
        try:rows=w['outstanding']()
        except RuntimeError as error:
            if str(error)!='HOST_WITNESS_QUEUE_BUDGET':raise
            prior=None;continue
        elapsed=time.monotonic()-start
        need(w['digest'](rows)==expected,'PR557_QUEUE_CHANGED')
        if elapsed>15:prior=None;continue
        if prior is not None and prior==rows:
            return dict(records=len(rows),digest=expected,seconds=round(elapsed,3))
        prior=rows
    raise RuntimeError('PR557_QUEUE_WARMUP_UNPROVEN')
def verify_refresh_result(broker,result):
    need(type(result) is dict and result.get('ok') is True and type(result.get('exitCode')) is int
         and result['exitCode']==0 and result.get('status')=='RELEASE_CONTROLLER_COMPLETED'
         and broker.exact_json(result['output'])=={'validated':True,'sourceSHA':SHA,'productionRestarted':False},
         'PR557_REFRESH_FAILED')
def basis_from(reg,b,proof,sandbox,rr):
    pair=b['pair']
    need(proof['console']['canonical']==SHA and proof['browsing']['canonical']==BROWSING
         and proof['consoleManifestSha256']==pair['consoleManifestSha256']
         and proof['browsingManifestSha256']==pair['browsingManifestSha256']
         and sandbox.get('buildFingerprint')==proof['buildFingerprint']
         and pair.get('workerSource')==proof.get('workerSource')=='console'
         and pair['workerSha256']==proof['workerSha256'],'PR557_CANONICAL_PAIR_DRIFT')
    maintenance=b['maintenanceBootstrap']['activationApprovalSha256']
    need(maintenance==b['guardedRollback']['admissionSha256'],'PR557_MAINTENANCE_BINDING')
    return dict(candidate=SHA,signedConsoleSHA=proof['console']['signed'],canonicalSHA=SHA,
         browsingSHA=BROWSING,signedBrowsingSHA=proof['browsing']['signed'],browsingCanonicalSHA=BROWSING,
         checkpoint=reg['checkpoint'],registrySha256=digest(rr),bindingSha256=pin(b),
         controllerInventorySha256=pin(reg['operatorHashes']),canonicalBindingSha256=DERIVE,
         maintenanceApprovalSha256=maintenance,candidateSandboxSha256=pin(sandbox),
         rollbackSandboxSha256=sandbox['rollbackProofSha256'])

def main():
    need(os.geteuid()==0,'PR557_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,
         'PR557_SCRIPT_CUSTODY')
    cas=load('release-policy-cas.py',initial('release-policy-cas.py'))
    prov=load('release-owner-provision.py',initial('release-owner-provision.py'))
    broker=load('release-broker.py',initial('release-broker.py'))
    fd=prov.open_base();bl=None;dl=None
    try:
        def verify_admin():
            for name,expected in PINS.items():prov.read_pinned(fd,name,expected)
        verify_admin()
        bl=cas._open_regular_at(fd,'broker.lock',os.O_RDONLY,0)
        fcntl.flock(bl,fcntl.LOCK_EX|fcntl.LOCK_NB)
        def controller_lock():
            lock=cas._open_controller_lock_at(fd,'lock',0)
            try:
                fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                cas._check_controller_lock_at(fd,'lock',lock,0)
                return lock
            except BaseException:os.close(lock);raise
        dl=controller_lock()
        cfg=broker.policy()
        def policy_check():
            need(broker.policy().generation==GEN and digest(cas._read_regular_at(fd,'broker-policy.json',0))==GEN
                 and cfg.generation==GEN and cfg['authorizedSha']==SHA
                 and cfg['enabledOperations']==['validate'] and cfg['authorizedTransactionId']==TX
                 and cfg['authorizationLease']['owner']==OWNER
                 and not broker.authorization_lease_failure(cfg),'PR557_VALIDATE_POLICY_DRIFT_OR_EXPIRED')
            need(cas._same_inode_at(fd,'broker.lock',bl),'PR557_BROKER_LOCK_DRIFT')
        policy_check()
        tx=broker.read_transaction(TX)['transaction']
        authority=broker.leased_phase_authority(cfg,'validate',SHA)
        need(tx['state']=='validated' and tx['operation']=='validate' and tx['sha']==SHA
             and tx['phaseAuthority']==authority and not broker.transaction_owner_failure(tx,authority)
             and broker.prepare_evidence_matches(tx,SHA),'PR557_VALIDATED_TRANSACTION_SCOPE')
        ev=tx['evidence'];need(set(ev)=={'prepare','validate'},'PR557_EVIDENCE_SCOPE')
        for e in ev.values():
            need(e.get('ok') is True and e.get('dispatchAttempted') is True
                 and e.get('authorizationReviewRequired') is False and e.get('automaticRetryAllowed') is False
                 and e.get('exitCode')==0 and e.get('status')=='RELEASE_CONTROLLER_COMPLETED','PR557_EVIDENCE_INVALID')
        need(broker.exact_json(ev['validate']['output'])=={'validated':True,'sourceSHA':SHA,'productionRestarted':False},
             'PR557_ORIGINAL_VALIDATE_RECEIPT')
        binding=tx['deploymentBinding'];b=binding['pairedJournalBinding']
        rr=broker.stable_member(B/'registry.json');reg=broker.exact_json(rr)
        jr=broker.stable_member(B/'transaction.json')
        need(digest(rr)==REG==binding['registrySha256'] and digest(jr)==JOURNAL
             and reg['checkpoint']==CHECKPOINT==binding['rollbackCheckpoint']
             and reg['operatorHashes']==binding['operatorHashes'],'PR557_DEPLOYMENT_BINDING_DRIFT')
        pins=reg['operatorHashes']
        def verify_controller():
            for n,h in pins.items():need(digest(broker.stable_member(B/n))==h,'PR557_CONTROLLER_PIN:'+n)
        def continuity():
            policy_check();verify_admin();verify_controller()
            need(dl is not None,'PR557_CONTROLLER_LOCK_REQUIRED')
            cas._check_controller_lock_at(fd,'lock',dl,0)
            need(broker.read_transaction(TX)['transaction']==tx
                 and broker.stable_member(B/'registry.json')==rr and broker.stable_member(B/'transaction.json')==jr
                 and broker._prepare_completion_observation(tx)==tx['prepareCompletion'],'PR557_PRODUCTION_OR_RECEIPT_DRIFT')
        verify_controller();broker.sealed_candidate(SHA);continuity()
        prep=runpy.run_path(str(B/'prepare.py'),run_name='pr557_prepare')
        deploy=runpy.run_path(str(B/'deploy.py'),run_name='pr557_deploy')
        gates=runpy.run_path(str(B/'gates.py'),run_name='pr557_gates')
        admission=runpy.run_path(str(B/'browsing-pair-activation-admission.py'),run_name='pr557_admission')
        w=runpy.run_path(str(B/'browsing-pair-independent-witness.py'),run_name='pr557_queue')
        g=CHECKPOINT.rsplit('-',1)[-1]
        ticket_name='activation-admission-'+g+'.json'
        proof_name='canonical-derivation-'+g+'.json'
        need(not os.path.lexists(B/ticket_name),'PR557_EXISTING_TICKET_REVIEW_REQUIRED')
        stage=B/('safed-canonical-derivation-native-'+SHA+'-'+BROWSING)
        proof_raw=broker.stable_member(stage/'canonical-derivation.json',limit=65536)
        need(digest(proof_raw)==DERIVE,'PR557_CANONICAL_PROOF_DRIFT')
        proof=admission['decode_derivation'](proof_raw)
        candidate=gates['sandbox_record']('candidate');rollback=gates['sandbox_record']('rollback')
        refresh=deadline(cfg,candidate,rollback)-time.time()<=MIN_DISPATCH_MARGIN+60
        if not refresh:
            try:prep['admit_sandbox'](reg,deploy,gates)
            except RuntimeError as e:
                if str(e)!='SANDBOX_FRESHNESS':raise
                refresh=True
        if refresh:
            need(cfg['authorizationLease']['expiresAt']-time.time()>REFRESH_TIMEOUT+240,
                 'PR557_VALIDATE_LEASE_TOO_SHORT')
            # Explicitly authorize a refresh of only the existing check units.
            # The successful broker transaction is not replayed or reclassified.
            report('PR557_REFRESH_REVIEW',transactionId=TX,candidate=SHA,
                   oldCandidateProofSha256=pin(candidate),oldRollbackProofSha256=pin(rollback),
                   prepareRepeated=False,activationAuthorized=False,productionRestarted=False)
            confirm('REFRESH SANDBOX ONLY')
            policy_check()
            need(cfg['authorizationLease']['expiresAt']-time.time()>REFRESH_TIMEOUT+180,
                 'PR557_VALIDATE_LEASE_TOO_SHORT')
            q=warm_queue(w,QUEUE)
            report('PR557_QUEUE_PASS',queue=q)
            continuity()
            old_pins={}
            for name,obj in (('sandbox-result.json',candidate),('rollback-sandbox-result.json',rollback)):
                raw=cas._read_regular_at(fd,name,0)
                need(broker.exact_json(raw)==obj,'PR557_PREVIOUS_PROOF_DRIFT')
                old_pins[name]=publish(cas,fd,'pr557-prior-proof-'+digest(raw)+'.json',raw)
            start=time.time()
            req=dict(schemaVersion=1,kind='owner-approved-sandbox-refresh',transactionId=TX,sha=SHA,
                     policyGeneration=GEN,transactionSha256=pin(tx),oldProofs=old_pins,
                     approvedAt=start,activationAuthorized=False,prepareRepeated=False)
            req_raw=canonical(req);req_pin=publish(cas,fd,'pr557-refresh-request-'+pin(req)+'.json',req_raw)
            # Keep broker exclusion across the installed root controller call.
            # The controller independently takes its own lock and admission fence.
            os.close(dl);dl=None
            try:
                result=broker.run('prepare',['validate','--sha',SHA],timeout=REFRESH_TIMEOUT)
            except BaseException as exc:
                result=dict(ok=False,status='PR557_REFRESH_EXCEPTION',errorType=type(exc).__name__)
            result_record=dict(schemaVersion=1,requestSha256=req_pin,result=result,observedAt=time.time())
            publish(cas,fd,'pr557-refresh-result-'+pin(result_record)+'.json',canonical(result_record))
            verify_refresh_result(broker,result)
            dl=controller_lock();continuity()
            candidate=gates['sandbox_record']('candidate');rollback=gates['sandbox_record']('rollback')
            need(candidate['validationId']==rollback['validationId'] and rollback['at']>=start
                 and candidate['at']>=rollback['at'],'PR557_REFRESH_PROOF_NOT_NEW')
            report('PR557_SANDBOX_REFRESH_PASS',validationId=candidate['validationId'],
                   candidateProofSha256=pin(candidate),rollbackProofSha256=pin(rollback),
                   productionRestarted=False)
        sandbox=prep['admit_sandbox'](reg,deploy,gates)
        rollback=gates['sandbox_record']('rollback')
        basis=basis_from(reg,b,proof,sandbox,rr)
        need(digest(cas._read_regular_at(fd,'maintenance-admission-'+g+'.json',0))==basis['maintenanceApprovalSha256'],
             'PR557_MAINTENANCE_APPROVAL_DRIFT')
        # Review exact basis after any refresh, not a speculative future proof.
        need(deadline(cfg,sandbox,rollback)-time.time()>MIN_DISPATCH_MARGIN+30,'PR557_ACTIVATION_TIME_MARGIN')
        report('PR557_FINAL_ACTIVATION_REVIEW',transactionId=TX,candidate=SHA,checkpoint=CHECKPOINT,
               basisSha256=pin(basis),candidateSandboxSha256=basis['candidateSandboxSha256'],
               rollbackSandboxSha256=basis['rollbackSandboxSha256'],
               availableSeconds=round(deadline(cfg,sandbox,rollback)-time.time()),
               refreshed=refresh,historicalReplayAllowed=False,prepareRepeated=False)
        confirm('AUTHORIZE FINAL ACTIVATION')
        continuity()
        need(prep['admit_sandbox'](reg,deploy,gates)==sandbox
             and gates['sandbox_record']('rollback')==rollback,'PR557_FINAL_PROOF_DRIFT')
        doc=make_ticket(basis,cfg,sandbox,rollback,time.time());raw=canonical(doc)
        admission['forward'](raw,basis,broker.exact_json(jr),time.time())
        publish(cas,fd,proof_name,proof_raw);ticket_pin=publish(cas,fd,ticket_name,raw)
    finally:
        if dl is not None:os.close(dl)
        if bl is not None:os.close(bl)
        os.close(fd)
    cmd=['/usr/bin/python3','-I','-B',str(B/'release-owner-provision.py')]
    scope=['--generation',GEN,'--owner',OWNER,'--transaction',TX,
           '--broker-sha256',PINS['release-broker.py'],'--cas-sha256',PINS['release-policy-cas.py']]
    inspect=json.loads(subprocess.check_output(cmd+['inspect-activate']+scope))
    witness=inspect['witness']
    need(inspect['mutationPerformed'] is False and pin(witness)==inspect['witnessSha256']
         and witness['transactionId']==TX and witness['sha']==SHA and witness['policyGeneration']==GEN
         and witness['activationAdmissionSha256']==ticket_pin
         and witness['activationAdmissionExpiresAt']==doc['expiresAt'],'PR557_ACTIVATION_WITNESS_DRIFT')
    result=json.loads(subprocess.check_output(cmd+['apply-activate']+scope+
           ['--witness-sha256',inspect['witnessSha256'],'--activation-admission-sha256',ticket_pin,
            '--activation-expires-at',str(doc['expiresAt'])]))
    need(result['activationAuthorized'] is True and result['mutationPerformed'] is True,'PR557_ACTIVATION_NOT_AUTHORIZED')
    report('FINAL_ACTIVATION_AUTHORIZATION_PASS',transactionId=TX,receipt=result['receipt'],
           activationDispatched=False,expiresAt=doc['expiresAt'],prepareRepeated=False)

if __name__=='__main__':main()
