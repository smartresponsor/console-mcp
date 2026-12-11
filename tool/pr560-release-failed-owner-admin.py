#!/usr/bin/python3
"""Exact failed-validation owner retirement, independently approved.
No successor acquisition, Prepare, Validate, Activate, restart, or replay.
All historical receipts remain unresolved unless independently reviewed later.
"""
import fcntl,hashlib,json,os,re,runpy,secrets,stat,time,types
from pathlib import Path

B=Path('/opt/console-mcp-deploy')
TX='9b2c216e85674351875bd075f344a208'
SHA='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
OWNER='safed-owner-m8-5fee647c'
GEN='eb17d78e7528f5c36eaad4bc4a277064e818086470929584ae0ddfcb57ee19be'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
RETIRE='a00047f1a836d8fd9af83a89844e82b9457dac24a32e80b9606c8a4806bcb034'
ORIGINAL='fc55317db1e437f31b5250f6b48fdf637910f06ec3aca343851b3136060395fb'
APPROVAL='086769fa78fdda9a340f04f58c35b4bc2a9d8d6ff02d809db228c07dc775c76f'
ROLLBACK='console-mcp-rollback-check.service'
OLD_CAS='178db135cd066516b34598b7e2f075036d943857b37494257af9525b12d139af'
NEW_CAS='c3dfab4264a6f9481cb2c64911732ddc35127c4fc7c6315fb20837635d24fd03'
BROKER='fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed'
PROV='d442f7bee9b64ff9f6051da4212bdab9fef9549f4a929e2ac619c0cce3f09c65'
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def digest(v):return hashlib.sha256(v).hexdigest()
def pin(v):return digest(raw(v))
def report(status,**kw):print(json.dumps(dict(status=status,**kw),sort_keys=True),flush=True)
def load(path,expected):
    s=path.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PR560_RELEASE_CUSTODY')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());content=f.read(1024*1024+1);z=os.fstat(f.fileno())
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
    allowed=(expected,) if isinstance(expected,str) else expected
    need(stamp(s)==stamp(a)==stamp(z)==stamp(path.lstat()) and len(content)==s.st_size and digest(content) in allowed,'PR560_RELEASE_MEMBER_PIN:'+path.name)
    m=types.ModuleType('pr560_release_'+path.name.replace('-','_').replace('.py',''))
    m.__file__=str(path);exec(compile(content,str(path),'exec'),m.__dict__)
    return m,content,s
def archive(cas,fd,name,content):
    try:old=cas._read_regular_at(fd,name,0)
    except FileNotFoundError:
        cas._write_atomic_at(fd,name,content);old=cas._read_regular_at(fd,name,0)
    need(old==content,'PR560_RELEASE_ARCHIVE_CONFLICT:'+name);return digest(content)
def install(prov,fd,name,content,previous,metadata):
    need(prov.read_pinned(fd,name,digest(previous))==previous,'PR560_RELEASE_CAS_INSTALL_DRIFT')
    current=os.stat(name,dir_fd=fd,follow_symlinks=False)
    need((current.st_dev,current.st_ino,current.st_mode,current.st_gid,current.st_ctime_ns)==
         (metadata.st_dev,metadata.st_ino,metadata.st_mode,metadata.st_gid,metadata.st_ctime_ns),'PR560_RELEASE_CAS_INSTALL_DRIFT')
    tmp='.pr560-release-cas-'+secrets.token_hex(12)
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
        if clock()>=deadline:raise RuntimeError('PR560_RELEASE_WATCHDOG_OBSERVATION_TIMEOUT')
        try:
            result=check()
            if clock()>=deadline:raise RuntimeError('PR560_RELEASE_WATCHDOG_OBSERVATION_TIMEOUT')
            return result
        except ValueError as e:
            if str(e)!='PAIR_WATCHDOG_IN_FLIGHT':raise
            remaining=deadline-clock()
            if remaining<=0:raise RuntimeError('PR560_RELEASE_WATCHDOG_OBSERVATION_TIMEOUT') from e
            sleep(min(0.5,remaining))


def verify_failure(tx,cfg):
    authority=dict(owner=OWNER,sourcePathSha256=digest(cfg['sourcePath'].encode()),sha=SHA,
                   operation='validate',policyGeneration=GEN,expiresAt=cfg['authorizationLease']['expiresAt'])
    need(tx.get('schemaVersion')==1 and tx.get('transactionId')==TX and tx.get('sha')==SHA
         and tx.get('state')=='validate_failed' and tx.get('operation')=='validate'
         and tx.get('updatedAt')==1796968873.6144428 and tx.get('phaseAuthority')==authority
         and tx.get('releaseOwner')=={k:authority[k] for k in ('owner','sourcePathSha256','sha')},'PR560_FAILURE_SCOPE')
    history=tx.get('validationRequalification',{})
    need(history.get('newPolicyGeneration')==GEN and history.get('originalReceiptSha256')==ORIGINAL
         and history.get('approvalSha256')==APPROVAL and history.get('activationAuthorized') is False
         and history.get('automaticRetryAllowed') is False,'PR560_REQUALIFICATION_SCOPE')
    ev=tx.get('evidence',{});need(set(ev)=={'prepare','validate'} and ev['prepare'].get('ok') is True,'PR560_EVIDENCE_SCOPE')
    result=ev['validate'];diagnostic=result.get('diagnostic','');after=result.get('authorizationAfterDispatch',{})
    need(result.get('ok') is False and result.get('exitCode')==1
         and result.get('status')=='RELEASE_CONTROLLER_FAILED' and result.get('output')==''
         and result.get('phaseAuthority')==authority and result.get('dispatchAttempted') is True
         and result.get('authorizationReviewRequired') is False and result.get('automaticRetryAllowed') is False
         and after.get('status')=='unchanged' and after.get('acceptedPolicyGeneration')==GEN
         and after.get('observedPolicyGeneration')==GEN and after.get('automaticRetryAllowed') is False
         and "restart', 'console-mcp-rollback-check.service" in diagnostic
         and 'RELEASE_CHECK_NOT_RETIRED:'+ROLLBACK in diagnostic
         and diagnostic.rstrip().endswith('RuntimeError: SANDBOX_RETIREMENT_REVIEW_REQUIRED'),'PR560_FAILURE_RECEIPT_SCOPE')


def verify_retirement(retirement,intent,tx,failed_pin):
    need(retirement.get('schemaVersion')==1 and retirement.get('originalValidateRetained') is True
         and retirement.get('failedValidateRetained') is True and retirement.get('failedReceiptSha256')==failed_pin
         and retirement.get('witness')=={'registrySha256':REG,'unitsRetired':True}
         and retirement.get('activationAuthorized') is False and retirement.get('leaseRenewed') is False
         and retirement.get('productionRestarted') is False
         and intent.get('schemaVersion')==1 and intent.get('kind')=='sandbox-retirement-reconciliation'
         and intent.get('transactionId')==TX and intent.get('policyGeneration')==GEN
         and intent.get('transactionSha256')==pin(tx) and intent.get('failureReceiptSha256')==failed_pin
         and intent.get('unit')==ROLLBACK and intent.get('action')=='reset-failed'
         and intent.get('activationAuthorized') is False and intent.get('productionRestarted') is False,
         'PR560_RELEASE_RETIREMENT_SCOPE')
def make_approval(inventory,receipt_pin,observation_pin,now):
    # Not a historical disposition or a replay grant. The entire inventory
    # stays retained; successor acquisition must separately review history.
    return dict(schemaVersion=1,kind='owner-approved-failed-validation-release-only',
        owner=OWNER,policyGeneration=GEN,transactionId=TX,sha=SHA,
        failedReceiptSha256=receipt_pin,retirementReceiptSha256=RETIRE,
        receiptInventorySha256=pin(inventory),observationSha256=observation_pin,
        retainAllReceipts=True,historyResolved=False,automaticRetryAllowed=False,
        activationEligible=False,successorAcquireAuthorized=False,expiresAt=now+600)
def main():
    need(os.geteuid()==0,'PR560_RELEASE_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'PR560_RELEASE_SCRIPT_CUSTODY')
    old,installed_raw,old_stat=load(B/'release-policy-cas.py',(OLD_CAS,NEW_CAS))
    installed_pin=digest(installed_raw)
    new,new_raw,_=load(Path(__file__).with_name('release-policy-cas.py'),NEW_CAS)
    broker,_,_=load(B/'release-broker.py',BROKER)
    prov,_,_=load(B/'release-owner-provision.py',PROV)
    fd=prov.open_base();locks=[]
    try:
        for name in ('broker.lock','lock'):
            l=old._open_regular_at(fd,name,os.O_RDONLY,0) if name=='broker.lock' else old._open_controller_lock_at(fd,name,0)
            locks.append(l);fcntl.flock(l,fcntl.LOCK_EX|fcntl.LOCK_NB)
            need(old._same_inode_at(fd,name,l),'PR560_RELEASE_LOCK_DRIFT')
        cfg=broker.policy();policy_raw=old._read_regular_at(fd,'broker-policy.json',0)
        need(cfg.generation==GEN==digest(policy_raw) and cfg.get('authorizedSha')==SHA
             and cfg.get('enabledOperations')==['validate'] and cfg.get('authorizedTransactionId')==TX
             and cfg['ownerLifecycle']['action']=='advance_validate' and cfg['authorizationLease']['owner']==OWNER
             and broker.authorization_lease_failure(cfg)=='RELEASE_POLICY_LEASE_EXPIRED','PR560_RELEASE_POLICY_SCOPE')
        receipt_raw=broker.stable_member(broker.TRANSACTIONS/(TX+'.json'),limit=1024*1024)
        tx=broker.exact_json(receipt_raw);verify_failure(tx,cfg)
        receipt_pin=digest(receipt_raw);inventory=broker.terminal_receipt_inventory()
        need(inventory['pins'].get('transactions/'+TX+'.json')==receipt_pin
             and 'transactions/'+TX+'.json' in inventory['unresolved'],'PR560_RELEASE_INVENTORY')
        def pinned(name,h):
            content=old._read_regular_at(fd,name,0);need(digest(content)==h,'PR560_RELEASE_ARCHIVE_PIN:'+name);return content
        retirement=broker.exact_json(pinned('pr560-retirement-completion-'+RETIRE+'.json',RETIRE))
        ip=retirement['intentSha256']
        intent=broker.exact_json(pinned('pr560-retirement-intent-'+ip+'.json',ip))
        verify_retirement(retirement,intent,tx,receipt_pin)
        need(pinned('pr560-failed-validation-'+receipt_pin+'.json',receipt_pin)==receipt_raw,'PR560_RELEASE_FAILED_RECEIPT_ARCHIVE')
        original=broker.exact_json(pinned('pr559-original-validated-'+ORIGINAL+'.json',ORIGINAL))
        need(original['evidence']['validate']==tx['validationRequalification']['originalValidate'],'PR560_RELEASE_ORIGINAL_VALIDATE_DRIFT')
        rr=broker.stable_member(B/'registry.json');reg=broker.exact_json(rr);pins=reg['operatorHashes']
        need(digest(rr)==REG and pins==tx['deploymentBinding']['operatorHashes']
             and 'release-policy-cas.py' not in pins,'PR560_RELEASE_REGISTRY')
        def check_members(cas_pin):
            for n,h in (('release-broker.py',BROKER),('release-owner-provision.py',PROV),('release-policy-cas.py',cas_pin)):
                prov.read_pinned(fd,n,h)
            for n,h in pins.items():need(digest(broker.stable_member(B/n))==h,'PR560_RELEASE_CONTROLLER_PIN:'+n)
        check_members(installed_pin)
        prep=runpy.run_path(str(B/'prepare.py'),run_name='pr560_release_prepare')
        deploy=runpy.run_path(str(B/'deploy.py'),run_name='pr560_release_deploy')
        def observe(held,cas_pin):
            check_members(cas_pin)
            def continuity():
                need(broker.policy().generation==GEN and old._read_regular_at(fd,'broker-policy.json',0)==policy_raw
                     and broker.read_transaction(TX).get('transaction')==tx
                     and broker.stable_member(broker.TRANSACTIONS/(TX+'.json'))==receipt_raw
                     and broker.terminal_receipt_inventory()==inventory
                     and broker._prepare_completion_observation(tx)==tx['prepareCompletion']
                     and broker.stable_member(B/'registry.json')==rr
                     and digest(broker.stable_member(B/'transaction.json'))==JOURNAL,
                     'PR560_RELEASE_CONTINUITY')
            continuity()
            wait_prepared_successor(lambda:prep['verify_prepared_successor'](reg,B,deploy,held),deadline=time.monotonic()+120)
            # This exact installed verifier independently checks predecessor
            # journal, retained checkpoint, and deny-only replay hold.
            continuity();check_members(cas_pin)
            return dict(schemaVersion=1,owner=OWNER,policyGeneration=GEN,transactionId=TX,sha=SHA,
                        phase='validate_failed',expiredAt=cfg['authorizationLease']['expiresAt'],
                        transactionSha256=receipt_pin,receiptInventorySha256=pin(inventory),
                        retirementReceiptSha256=RETIRE,prepareCompletion=tx['prepareCompletion'],
                        originalReceiptRetained=True,unitsRetired=True,activationEligible=False,
                        automaticRetryAllowed=False,successorAcquireAuthorized=False,
                        controllerInventorySha256=pin(pins),newCasSha256=NEW_CAS)
        with os.fdopen(os.dup(locks[1]),'rb') as held:observation=observe(held,installed_pin)
        report('PR560_OWNER_RELEASE_REVIEW',transactionId=TX,observationSha256=pin(observation),
               inventorySha256=pin(inventory),unresolvedReceipts=inventory['unresolved'],
               enabledOperationsAfter=[],activationAuthorized=False,successorAcquireAuthorized=False)
        print('Type RETIRE FAILED VALIDATION OWNER ONLY:',flush=True)
        with open('/dev/tty') as tty:need(tty.readline().strip()=='RETIRE FAILED VALIDATION OWNER ONLY','PR560_RELEASE_CANCELLED')
        approval=make_approval(inventory,receipt_pin,pin(observation),time.time());ap=pin(approval)
        with os.fdopen(os.dup(locks[1]),'rb') as held:need(observe(held,installed_pin)==observation,'PR560_RELEASE_REVIEW_DRIFT')
        need(time.time()<approval['expiresAt'],'PR560_RELEASE_APPROVAL_EXPIRED')
        archive(old,fd,'pr560-release-inventory-'+pin(inventory)+'.json',raw(inventory))
        archive(old,fd,'pr560-release-approval-'+ap+'.json',raw(approval))
        archive(old,fd,'pr560-release-observation-'+pin(observation)+'.json',raw(observation))
        if installed_pin==OLD_CAS:
            archive(old,fd,'pr560-release-prior-cas-'+OLD_CAS+'.bin',installed_raw)
            install(prov,fd,'release-policy-cas.py',new_raw,installed_raw,old_stat)
        else:
            pinned('pr560-release-prior-cas-'+OLD_CAS+'.bin',OLD_CAS)
            need(installed_raw==new_raw,'PR560_RELEASE_CAS_DRIFT')
        prov.read_pinned(fd,'release-policy-cas.py',NEW_CAS)
        while locks:os.close(locks.pop())
        record=dict(observation,kind='failed-validation-owner-retirement',historyApprovalFileSha256=ap)
        wp=pin(record)
        def attest(generation,owner,held):
            need((generation,owner)==(GEN,OWNER) and time.time()<approval['expiresAt']
                 and observe(held,NEW_CAS)==observation,'PR560_RELEASE_ATTESTATION_DRIFT')
            need(pinned('pr560-release-approval-'+ap+'.json',ap)==raw(approval)
                 and pinned('pr560-release-inventory-'+pin(inventory)+'.json',pin(inventory))==raw(inventory)
                 and pinned('pr560-failed-validation-'+receipt_pin+'.json',receipt_pin)==receipt_raw,
                 'PR560_RELEASE_ARCHIVES_DRIFT')
            prov.archive_retirement(new,fd,record,wp,policy_raw,raw(approval))
            need(time.time()<approval['expiresAt'],'PR560_RELEASE_APPROVAL_EXPIRED')
            return record
        result=new._release_owner_with_witness(B/'broker-policy.json',B/'broker.lock',B/'lock',GEN,OWNER,wp,
                    attest,trusted_uid=0,failed_validation_transaction_id=TX)
        fresh=broker.policy()
        need(fresh.generation==result['generation'] and fresh.get('enabledOperations')==[]
             and 'authorizationLease' not in fresh and fresh.get('ownerLifecycle')==result['ownerLifecycle']
             and broker.read_transaction(TX).get('transaction')==tx,'PR560_RELEASE_POST_PUBLICATION_REVIEW')
        report('PR560_FAILED_OWNER_RELEASED',receipt=result,retirementWitnessSha256=wp,approvalSha256=ap,
               transactionId=TX,activationAuthorized=False,successorAcquireAuthorized=False,productionRestarted=False)
    finally:
        while locks:os.close(locks.pop())
        os.close(fd)
if __name__=='__main__':main()
