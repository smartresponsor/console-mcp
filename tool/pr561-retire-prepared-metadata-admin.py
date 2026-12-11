#!/usr/bin/python3
"""Retire only prepared control-plane metadata after explicit owner release.
No service actions, policy changes, journal writes, sandbox proof promotion,
or receipt disposition. Interrupted file publication is recoverable under
both original locks; unknown bytes always deny.
"""
import fcntl,hashlib,json,os,re,runpy,secrets,stat,time,types
from pathlib import Path

B=Path('/opt/console-mcp-deploy')
TX='9b2c216e85674351875bd075f344a208'
SHA='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
OWNER='safed-owner-m8-5fee647c'
RELEASED='a9b40f206956a583f560e531e8949d061f0447d94839a035edac00f1dd19eb20'
OLD_POLICY='eb17d78e7528f5c36eaad4bc4a277064e818086470929584ae0ddfcb57ee19be'
WITNESS='8fda59d43f09a9f36ba4ff9e29abf4c428dd56a1ff645c19e5f67f8f2ca85797'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
PREPARED='20261210T233826Z-2466ef9bdbca45f28d2b9ab507341426'
CHECKPOINT_PIN='f9b89bd56c28ad34dd51bbf53adbfd4fbbb4287b26faa743f2983e65b4e02e87'
PRIOR_REG='b675901cb17d48a4d5b54e14bc869194ea9f037ac6a045f7f31e9da5bbc288be'
PRIOR_CHECKPOINT='20261210T050059Z-259edd7c5c3e4d75a9824d09ead01cb6'
INCUMBENT='32e5c4c8e714c970a0d68f400171f4a37dc36aae'
HOLD='31b2268aa5b70b9fb213cd410b850661730993a511d8c8b7bdf4fdc0dac9cd34'
CAS='c3dfab4264a6f9481cb2c64911732ddc35127c4fc7c6315fb20837635d24fd03'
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
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PR561_CUSTODY')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());content=f.read(1024*1024+1);z=os.fstat(f.fileno())
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
    allowed=(expected,) if isinstance(expected,str) else expected
    need(stamp(s)==stamp(a)==stamp(z)==stamp(path.lstat()) and len(content)==s.st_size and digest(content) in allowed,'PR561_MEMBER_PIN:'+path.name)
    m=types.ModuleType('pr561_'+path.name.replace('-','_').replace('.py',''))
    m.__file__=str(path);exec(compile(content,str(path),'exec'),m.__dict__)
    return m,content,s

def wait_prepared_successor(check,*,deadline,clock=time.monotonic,sleep=time.sleep):
    # Only this specific read-only watchdog transient may be resampled.
    # Each attempt executes the original full pinned controller witness.
    # No unit start/stop/disable, no synthetic inactive state or bypass.
    while True:
        if clock()>=deadline:raise RuntimeError('PR561_WATCHDOG_OBSERVATION_TIMEOUT')
        try:
            result=check()
            if clock()>=deadline:raise RuntimeError('PR561_WATCHDOG_OBSERVATION_TIMEOUT')
            return result
        except ValueError as e:
            if str(e)!='PAIR_WATCHDOG_IN_FLIGHT':raise
            remaining=deadline-clock()
            if remaining<=0:raise RuntimeError('PR561_WATCHDOG_OBSERVATION_TIMEOUT') from e
            sleep(min(0.5,remaining))



def released_scope(cfg,old,record,inventory,tx,tx_pin):
    marker=cfg.get('ownerLifecycle',{})
    need(cfg.generation==RELEASED and marker.get('state')=='released'
         and marker.get('action')=='release' and marker.get('owner')==OWNER
         and marker.get('previousGeneration')==OLD_POLICY and marker.get('attestationSha256')==WITNESS
         and cfg.get('enabledOperations')==[] and 'authorizationLease' not in cfg,
         'PR561_RELEASED_SCOPE')
    expected=dict(old,enabledOperations=[],ownerLifecycle=marker);expected.pop('authorizationLease',None)
    need(expected==dict(cfg) and old.get('authorizedSha')==SHA and old.get('authorizedTransactionId')==TX
         and old.get('enabledOperations')==['validate'],'PR561_RELEASE_CHAIN')
    need(record.get('kind')=='failed-validation-owner-retirement' and record.get('owner')==OWNER
         and record.get('phase')=='validate_failed' and record.get('policyGeneration')==OLD_POLICY
         and record.get('transactionId')==TX and record.get('sha')==SHA
         and record.get('transactionSha256')==tx_pin and record.get('receiptInventorySha256')==pin(inventory)
         and record.get('prepareCompletion')==tx.get('prepareCompletion')
         and record.get('originalReceiptRetained') is True and record.get('unitsRetired') is True
         and record.get('automaticRetryAllowed') is False and record.get('activationEligible') is False
         and record.get('successorAcquireAuthorized') is False
         and inventory['pins'].get('transactions/'+TX+'.json')==tx_pin
         and 'transactions/'+TX+'.json' in inventory['unresolved']
         and tx.get('transactionId')==TX and tx.get('sha')==SHA and tx.get('state')=='validate_failed'
         and tx.get('operation')=='validate','PR561_RETIREMENT_SCOPE')
def describe_delta(current,previous):
    def safe(m):
        return type(m) is dict and bool(m) and all(type(k) is str and re.fullmatch('[a-z0-9-]+[.](py|mjs|ps1)',k)
            and type(v) is str and re.fullmatch('[a-f0-9]{64}',v) for k,v in m.items())
    need(safe(current) and safe(previous),'PR561_OPERATOR_SCOPE')
    return dict(changed={n:dict(current=current[n],predecessor=previous[n]) for n in sorted(current.keys()&previous.keys()) if current[n]!=previous[n]},
        predecessorOnly={n:previous[n] for n in sorted(previous.keys()-current.keys())},
        preparedOnly={n:current[n] for n in sorted(current.keys()-previous.keys())},
        identicalCount=sum(current[n]==previous[n] for n in current.keys()&previous.keys()),
        operatorMapsIdentical=current==previous)
def predecessor_scope(reg,prior,rr,jr,prior_record,hold):
    need(digest(rr)==PRIOR_REG and digest(jr)==JOURNAL and digest(hold)==HOLD
         and reg.get('checkpoint')==PREPARED and reg.get('checkpointManifestSha256')==CHECKPOINT_PIN
         and reg.get('candidate')==SHA and reg.get('rollback')==INCUMBENT
         and prior.get('checkpoint')==PRIOR_CHECKPOINT and prior.get('guardedRollback',{}).get('sourceSHA')==INCUMBENT
         and prior_record==reg.get('guardedRollback',{}).get('predecessor')
         and prior_record.get('registrySha256')==PRIOR_REG and prior_record.get('journalSha256')==JOURNAL
         and prior_record.get('replayHoldSha256')==HOLD,'PR561_PREDECESSOR_SCOPE')

OBSERVER='82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc'
INVENTORY='19232293873bc505bd28b4f7058e83f084962b13444edef45085d87626b86329'
EXPECTED={
    'browsing-pair-live-witness.py':('aa6e864039f8d244f6f5ffa51d019492839bd04cb5efc32fccb4e2fe52fac73b','8700071e11ed1db02f5476033d9600c013cea3245769c5589afe761b4e943a23'),
    'browsing-pair-root-session.py':('2c32736856c62139ba68ddc1476be86a5c254fcfbfc47266e54aa6608f9a1e46','2ec0dfddc3a7ef678849242ab037dc8929c17322b9c0bf5b60c4e81470fefc19'),
    'browsing-pair-runtime-switch.py':('fa4bf0b01e38cdc29cfe72275b70b965715e9e02c4e4da8d6d04f55658354266','d5cebe171a37ba284c1908463b3d69a44cbb808499c9fd5c3ef005d9ccb53021'),
    'browsing-pair-runtime.py':('dacf28ee2d563f363c47b856908ff202887c95fed135dd7be1d07a4aec43498e','f4262a54d998f16d74e33301f8ebb896713b5ef89879977d5c0b4211da1fb3e0'),
    'prepare.py':('075feef2821009c5568ab53bc19ee9d4ae9c3fd8a37295b616dcc697d5b145ae','addcd987711d690cc546f0a99f482cc6eb2c6aeda570a82383479f4c95244135'),
    'registry.json':(REG,PRIOR_REG)}
ORDER=tuple(EXPECTED)
INTENT='pr561-metadata-intent-'+WITNESS+'.json'
COMPLETION='pr561-metadata-retirement-'+WITNESS+'.json'
def member(fd,name,uid=0):
    need(name in EXPECTED,'PR561_METADATA_MEMBER_SCOPE')
    def stamp(s):return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
    with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=fd),'rb') as f:
        s=os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1 and not s.st_mode&0o022
             and 0<s.st_size<=1024*1024 and not os.listxattr(f.fileno()),'PR561_METADATA_CUSTODY:'+name)
        data=f.read(s.st_size+1)
        need(len(data)==s.st_size and stamp(s)==stamp(os.fstat(f.fileno()))==stamp(os.stat(name,dir_fd=fd,follow_symlinks=False)),
             'PR561_METADATA_MEMBER_DRIFT:'+name)
        need(digest(data) in EXPECTED[name],'PR561_METADATA_UNKNOWN_BYTES:'+name)
        return data,dict(mode=stat.S_IMODE(s.st_mode),gid=s.st_gid)
def publish_member(fd,name,desired,metadata,uid=0):
    current,observed=member(fd,name,uid)
    need(observed==metadata and digest(desired) in EXPECTED[name],'PR561_METADATA_PUBLICATION_SCOPE')
    if current==desired:return
    temp='.pr561-member-'+secrets.token_hex(16)
    n=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=fd)
    try:
        with os.fdopen(n,'wb',closefd=False) as f:
            f.write(desired);f.flush()
            os.fchown(n,uid,metadata['gid']);os.fchmod(n,metadata['mode']);os.fsync(n)
        need(member(fd,name,uid)==(current,metadata),'PR561_METADATA_PREWRITE_DRIFT')
        os.replace(temp,name,src_dir_fd=fd,dst_dir_fd=fd);os.fsync(fd)
        need(member(fd,name,uid)==(desired,metadata),'PR561_METADATA_POSTWRITE_DRIFT')
    finally:
        os.close(n)
        try:os.unlink(temp,dir_fd=fd)
        except FileNotFoundError:pass
def snapshot_members(fd,uid=0):
    return {name:member(fd,name,uid) for name in ORDER}
def disposition(rows):
    need(set(rows)==set(EXPECTED),'PR561_METADATA_SCOPE')
    sides={n:EXPECTED[n].index(digest(content)) for n,(content,_) in rows.items()}
    return 'prepared' if set(sides.values())=={0} else 'predecessor' if set(sides.values())=={1} else 'mixed'
def verify_delta(pins,previous):
    d=describe_delta(pins,previous)
    expected={n:dict(current=v[0],predecessor=v[1]) for n,v in EXPECTED.items() if n!='registry.json'}
    need(d['changed']==expected and d['identicalCount']==34 and not d['predecessorOnly'] and not d['preparedOnly'],
         'PR561_METADATA_OPERATOR_DELTA')
def intent_record(before,after,metadata,receipt_pin):
    need(set(before)==set(after)==set(metadata)==set(EXPECTED),'PR561_METADATA_INTENT_SCOPE')
    for n,pins in EXPECTED.items():
        need((digest(before[n]),digest(after[n]))==pins,'PR561_METADATA_INTENT_PIN:'+n)
    return dict(schemaVersion=1,kind='prepared-generation-metadata-retirement-intent',transactionId=TX,
        policyGeneration=RELEASED,retirementWitnessSha256=WITNESS,failedReceiptSha256=receipt_pin,
        receiptInventorySha256=INVENTORY,preparedRegistrySha256=REG,predecessorRegistrySha256=PRIOR_REG,
        terminalJournalSha256=JOURNAL,checkpointManifestSha256=CHECKPOINT_PIN,replayHoldSha256=HOLD,
        members={n:dict(beforeSha256=EXPECTED[n][0],afterSha256=EXPECTED[n][1],metadata=metadata[n]) for n in ORDER},
        automaticRetryAllowed=False,activationAuthorized=False,successorAcquireAuthorized=False)
def archive(cas,fd,name,data):
    try:old=cas._read_regular_at(fd,name,0)
    except FileNotFoundError:
        cas._write_atomic_at(fd,name,data);old=cas._read_regular_at(fd,name,0)
    need(old==data,'PR561_METADATA_ARCHIVE_CONFLICT:'+name)
def before_name(n):return 'pr561-prepared-member-'+EXPECTED[n][0]+'-'+n+'.bin'
def after_name(n):return 'pr561-predecessor-member-'+EXPECTED[n][1]+'-'+n+'.bin'
def optional(cas,fd,name):
    try:return cas._read_regular_at(fd,name,0)
    except FileNotFoundError:return None
def authorize(message):
    print('Type '+message+':',flush=True)
    with open('/dev/tty') as tty:need(tty.readline().strip()==message,'PR561_METADATA_CANCELLED')
def publish_set(fd,desired,metadata,guard,*,uid=0):
    # Registry last in both directions. Both locks held and operations disabled.
    for n in ORDER:
        guard();publish_member(fd,n,desired[n],metadata[n],uid)
    guard()
    need(all(member(fd,n,uid)==(desired[n],metadata[n]) for n in ORDER),'PR561_METADATA_SET_DRIFT')
def main():
    need(os.getuid()==os.geteuid()==0,'PR561_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'PR561_SCRIPT_CUSTODY')
    cas,_,_=load(B/'release-policy-cas.py',CAS)
    broker,_,_=load(B/'release-broker.py',BROKER)
    prov,_,_=load(B/'release-owner-provision.py',PROV)
    observer,_,_=load(B/'premerge-provision.py',OBSERVER)
    fd=prov.open_base();locks=[]
    try:
        for n in ('broker.lock','lock'):
            l=cas._open_regular_at(fd,n,os.O_RDONLY,0) if n=='broker.lock' else cas._open_controller_lock_at(fd,n,0)
            locks.append(l);fcntl.flock(l,fcntl.LOCK_EX|fcntl.LOCK_NB)
            need(cas._same_inode_at(fd,n,l),'PR561_LOCK_DRIFT')
        cfg=broker.policy();policy=cas._read_regular_at(fd,'broker-policy.json',0)
        need(digest(policy)==RELEASED,'PR561_POLICY_PIN')
        old=cas._decode(prov.pinned_private(cas,fd,'owner-retirement-policy-'+OLD_POLICY+'.json',OLD_POLICY))
        w=broker.exact_json(prov.pinned_private(cas,fd,'owner-retirement-witness-'+WITNESS+'.json',WITNESS))
        receipt=broker.stable_member(broker.TRANSACTIONS/(TX+'.json'),limit=1024*1024)
        tx=broker.exact_json(receipt);inventory=broker.terminal_receipt_inventory();receipt_pin=digest(receipt)
        released_scope(cfg,old,w,inventory,tx,receipt_pin)
        need(pin(inventory)==INVENTORY and prov.pinned_private(cas,fd,'pr560-failed-validation-'+receipt_pin+'.json',receipt_pin)==receipt,
             'PR561_METADATA_RECEIPT_INVENTORY')
        approval_pin=w['historyApprovalFileSha256']
        approval=broker.exact_json(prov.pinned_private(cas,fd,'owner-retirement-history-'+approval_pin+'.json',approval_pin))
        need(approval.get('kind')=='owner-approved-failed-validation-release-only' and approval.get('receiptInventorySha256')==INVENTORY
             and approval.get('historyResolved') is False and approval.get('retainAllReceipts') is True
             and approval.get('successorAcquireAuthorized') is False,'PR561_APPROVAL_SCOPE')
        jr=broker.stable_member(B/'transaction.json')
        need(digest(jr)==JOURNAL,'PR561_JOURNAL_PIN')
        rows=snapshot_members(fd);side=disposition(rows)
        saved_intent=optional(cas,fd,INTENT);completed=optional(cas,fd,COMPLETION)
        need(saved_intent is not None or (side=='prepared' and completed is None),'PR561_METADATA_INTENT_REQUIRED')
        before={n:(rows[n][0] if saved_intent is None else
                   prov.pinned_private(cas,fd,before_name(n),EXPECTED[n][0])) for n in ORDER}
        metadata={n:rows[n][1] for n in ORDER}
        reg=broker.exact_json(before['registry.json']);pins=reg['operatorHashes']
        need(digest(before['registry.json'])==REG and pins==tx['deploymentBinding']['operatorHashes']
             and pin(pins)==w['controllerInventorySha256'],'PR561_METADATA_CURRENT_PINS')
        for n,h in pins.items():
            if n not in EXPECTED:need(digest(broker.stable_member(B/n))==h,'PR561_UNCHANGED_OPERATOR_DRIFT:'+n)
        checkpoint,_,_=load(B/'browsing-pair-checkpoint.py',pins['browsing-pair-checkpoint.py'])
        directory=B/'checkpoints'/PREPARED
        need(checkpoint.verify(directory,PREPARED,CHECKPOINT_PIN),'PR561_CHECKPOINT')
        dfd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            afd=os.open('deployment-controller',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=dfd)
            try:
                get=lambda n:checkpoint.file_bytes(afd,n,0,4*1024*1024)
                after={n:get(n) for n in ORDER};prior=broker.exact_json(after['registry.json']);previous=prior['operatorHashes']
                verify_delta(pins,previous)
                for n,h in previous.items():need(digest(get(n))==h,'PR561_ARCHIVED_OPERATOR_DRIFT:'+n)
                need(get('transaction.json')==jr,'PR561_ARCHIVED_JOURNAL_DRIFT')
                hold=checkpoint.file_bytes(dfd,'successor-predecessor-hold',0,65536)
                historical=runpy.run_path(str(directory/'deployment-controller/browsing-pair-cutover.py'),run_name='pr561_historical_cutover')
                bridge,_,_=load(B/'browsing-pair-guarded-rollback.py',pins['browsing-pair-guarded-rollback.py'])
                prior_record,_=bridge.predecessor_record(after['registry.json'],jr,historical['validate'])
                predecessor_scope(reg,prior,after['registry.json'],jr,prior_record,hold)
            finally:os.close(afd)
        finally:os.close(dfd)
        record=intent_record(before,after,metadata,receipt_pin)
        if saved_intent is not None:
            need(saved_intent==raw(record),'PR561_METADATA_INTENT_DRIFT')
            for n in ORDER:need(prov.pinned_private(cas,fd,after_name(n),EXPECTED[n][1])==after[n],'PR561_METADATA_AFTER_ARCHIVE')
        base=tx['prepareCompletion']['baseline']
        def guard():
            need(cas._same_inode_at(fd,'broker.lock',locks[0]),'PR561_BROKER_LOCK_DRIFT')
            cas._check_controller_lock_at(fd,'lock',locks[1],0)
            for n,h in (('release-policy-cas.py',CAS),('release-broker.py',BROKER),('release-owner-provision.py',PROV),('premerge-provision.py',OBSERVER)):
                prov.read_pinned(fd,n,h)
            live_rows=snapshot_members(fd)
            need(all(live_rows[n][1]==metadata[n] for n in ORDER) and not os.path.lexists(B/'premerge-policy.json'),
                 'PR561_METADATA_SCOPE_DRIFT')
            snap=broker.premerge_production_snapshot()
            need(snap['protectedState']['registry.json']==digest(live_rows['registry.json'][0]) and broker.policy().generation==RELEASED and cas._read_regular_at(fd,'broker-policy.json',0)==policy
                 and broker.stable_member(B/'transaction.json')==jr and snap['protectedState']['transaction.json']==JOURNAL
                 and snap['processIdentity']==base['processIdentity']
                 and snap['runtime']['runtime']==base['runtime']['runtime']
                 and snap['runtime']['transactionPhase']=='rolled_back'
                 and broker.stable_member(broker.TRANSACTIONS/(TX+'.json'))==receipt
                 and broker.terminal_receipt_inventory()==inventory,'PR561_METADATA_CONTINUITY')
            for n,h in pins.items():
                if n not in EXPECTED:need(digest(broker.stable_member(B/n))==h,'PR561_UNCHANGED_OPERATOR_DRIFT:'+n)
        def prepared_proof():
            guard()
            need(disposition(snapshot_members(fd))=='prepared' and broker._prepare_completion_observation(tx)==tx['prepareCompletion'],'PR561_METADATA_PREPARED_PROOF')
            prep,_,_=load(B/'prepare.py',pins['prepare.py']);deploy,_,_=load(B/'deploy.py',pins['deploy.py'])
            with os.fdopen(os.dup(locks[1]),'rb') as held:
                wait_prepared_successor(lambda:prep.verify_prepared_successor(reg,B,deploy.__dict__,held),deadline=time.monotonic()+120)
            guard()
        def terminal_proof():
            guard();need(disposition(snapshot_members(fd))=='predecessor','PR561_METADATA_PREDECESSOR_PROOF')
            with os.fdopen(os.dup(locks[1]),'rb') as held:
                obs=wait_prepared_successor(lambda:observer.seal_snapshot(held),deadline=time.monotonic()+120)
            proof=obs.get('terminalGuardedRollback')
            need(type(proof) is dict and proof.get('sealingOnly') is True and proof.get('activationEligible') is False
                 and proof.get('checkpoint')==PRIOR_CHECKPOINT and proof.get('bridgeSHA')==INCUMBENT
                 and proof.get('replayHoldSha256')==HOLD and obs.get('registrySha256')==PRIOR_REG
                 and obs.get('transactionSha256')==JOURNAL and obs.get('brokerPolicySha256')==RELEASED
                 and obs.get('loadedRelease')==INCUMBENT and str(obs.get('runtime',{}).get('MainPID'))==base['processIdentity']['pid'],
                 'PR561_METADATA_TERMINAL_PROOF')
            guard()
            need(checkpoint.verify(directory,PREPARED,CHECKPOINT_PIN),'PR561_CHECKPOINT_DRIFT')
            return obs
        guard()
        if completed is not None:
            result=broker.exact_json(completed)
            obs=terminal_proof()
            need(result==completion_record(record,obs),'PR561_METADATA_COMPLETION_DRIFT')
            report('PR561_PREPARED_METADATA_ALREADY_RETIRED',receiptSha256=digest(completed),productionRestarted=False,activationAuthorized=False)
            return
        if side!='prepared':
            report('PR561_METADATA_INTERRUPTED_REVIEW',state=side,intentSha256=pin(record),policyGeneration=RELEASED)
            authorize('RESTORE PREPARED METADATA ONLY')
            publish_set(fd,before,metadata,guard)
            prepared_proof()
            report('PR561_METADATA_INTERRUPTED_RESTORED',productionRestarted=False,activationAuthorized=False)
            return
        prepared_proof()
        report('PR561_METADATA_RETIREMENT_REVIEW',intentSha256=pin(record),files=list(ORDER),policyGeneration=RELEASED,
               productionRestarted=False,activationAuthorized=False,successorAcquireAuthorized=False)
        authorize('RETIRE PREPARED METADATA ONLY')
        prepared_proof()
        for n in ORDER:
            archive(cas,fd,before_name(n),before[n]);archive(cas,fd,after_name(n),after[n])
        archive(cas,fd,INTENT,raw(record))
        guard()
        try:
            publish_set(fd,after,metadata,guard)
            obs=terminal_proof()
            result=completion_record(record,obs)
            archive(cas,fd,COMPLETION,raw(result))
        except BaseException:
            # No other authority exists. Revert only known before/after bytes.
            # If the completion was published, do not undo its durable state.
            if optional(cas,fd,COMPLETION) is None:
                publish_set(fd,before,metadata,guard);prepared_proof()
                report('PR561_METADATA_RESTORED_AFTER_DENIAL',activationAuthorized=False,productionRestarted=False)
            raise
        report('PR561_PREPARED_METADATA_RETIRED',receiptSha256=pin(result),predecessorRegistrySha256=PRIOR_REG,
            terminalJournalSha256=JOURNAL,receiptInventorySha256=INVENTORY,replayHoldSha256=HOLD,
            terminalGuardedRollback=obs['terminalGuardedRollback'],productionRestarted=False,activationAuthorized=False,successorAcquireAuthorized=False)
    finally:
        while locks:os.close(locks.pop())
        os.close(fd)
def completion_record(intent,observation):
    return dict(schemaVersion=1,kind='prepared-generation-metadata-retirement',intentSha256=pin(intent),
        transactionId=TX,policyGeneration=RELEASED,retirementWitnessSha256=WITNESS,
        receiptInventorySha256=INVENTORY,preparedRegistrySha256=REG,predecessorRegistrySha256=PRIOR_REG,
        terminalJournalSha256=JOURNAL,observation=observation,automaticRetryAllowed=False,
        activationAuthorized=False,successorAcquireAuthorized=False,productionRestarted=False)
if __name__=='__main__':main()
