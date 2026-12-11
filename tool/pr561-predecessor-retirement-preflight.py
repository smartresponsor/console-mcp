#!/usr/bin/python3
"""Read-only preflight of retired prepared generation and terminal predecessor.
Never restores metadata, installs operators, changes authorization or dispatches.
The protected checkpoint, journal, live incumbent and deny-only hold are authoritative.
"""
import fcntl,hashlib,json,os,re,runpy,stat,time,types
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
def main():
    need(os.getuid()==os.geteuid()==0,'PR561_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'PR561_SCRIPT_CUSTODY')
    cas,_,_=load(B/'release-policy-cas.py',CAS)
    broker,_,_=load(B/'release-broker.py',BROKER)
    prov,_,_=load(B/'release-owner-provision.py',PROV)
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
        tx=broker.exact_json(receipt);inventory=broker.terminal_receipt_inventory()
        released_scope(cfg,old,w,inventory,tx,digest(receipt))
        need(prov.pinned_private(cas,fd,'pr560-failed-validation-'+digest(receipt)+'.json',digest(receipt))==receipt,'PR561_FAILED_ARCHIVE')
        approval_pin=w['historyApprovalFileSha256']
        approval=broker.exact_json(prov.pinned_private(cas,fd,'owner-retirement-history-'+approval_pin+'.json',approval_pin))
        need(approval.get('kind')=='owner-approved-failed-validation-release-only' and approval.get('receiptInventorySha256')==pin(inventory)
             and approval.get('historyResolved') is False and approval.get('retainAllReceipts') is True
             and approval.get('successorAcquireAuthorized') is False,'PR561_APPROVAL_SCOPE')
        rr=broker.stable_member(B/'registry.json');jr=broker.stable_member(B/'transaction.json')
        need(digest(rr)==REG and digest(jr)==JOURNAL,'PR561_LIVE_METADATA_PIN')
        reg=broker.exact_json(rr);pins=reg['operatorHashes']
        need(pins==tx['deploymentBinding']['operatorHashes'] and pin(pins)==w['controllerInventorySha256'],'PR561_CURRENT_OPERATOR_PIN')
        def check():
            for n,h in (('release-policy-cas.py',CAS),('release-broker.py',BROKER),('release-owner-provision.py',PROV)):
                prov.read_pinned(fd,n,h)
            for n,h in pins.items():need(digest(broker.stable_member(B/n))==h,'PR561_LIVE_OPERATOR_DRIFT:'+n)
            need(broker.policy().generation==RELEASED and cas._read_regular_at(fd,'broker-policy.json',0)==policy
                 and broker.stable_member(B/'registry.json')==rr and broker.stable_member(B/'transaction.json')==jr
                 and broker.stable_member(broker.TRANSACTIONS/(TX+'.json'))==receipt and broker.terminal_receipt_inventory()==inventory
                 and broker._prepare_completion_observation(tx)==tx['prepareCompletion'],'PR561_CONTINUITY')
        check()
        def pinned_module(n):return runpy.run_path(str(B/n),run_name='pr561_'+n.replace('-','_'))
        checkpoint=pinned_module('browsing-pair-checkpoint.py')
        root=pinned_module('browsing-pair-root-session.py')
        prep=pinned_module('prepare.py');deploy=pinned_module('deploy.py')
        bridge=pinned_module('browsing-pair-guarded-rollback.py')
        directory=B/'checkpoints'/PREPARED
        need(checkpoint['verify'](directory,PREPARED,CHECKPOINT_PIN),'PR561_CHECKPOINT')
        dfd=os.open(directory,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            afd=os.open('deployment-controller',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=dfd)
            try:
                get=lambda n:checkpoint['file_bytes'](afd,n,0,4*1024*1024)
                archived_registry=get('registry.json');archived_journal=get('transaction.json')
                prior=broker.exact_json(archived_registry);previous=prior['operatorHashes']
                names=root['declared_operator_scope'](get('prepare.py'),previous)
                for n in names:need(digest(get(n))==previous[n],'PR561_ARCHIVE_OPERATOR_PIN:'+n)
                need(digest(archived_registry)==PRIOR_REG and archived_journal==jr,'PR561_ARCHIVED_PAIR_PIN')
                hold=checkpoint['file_bytes'](dfd,'successor-predecessor-hold',0,65536)
                # Execute only the authenticated historical cutover validator and
                # its authenticated siblings, from the verified checkpoint.
                prior_validator=runpy.run_path(str(directory/'deployment-controller/browsing-pair-cutover.py'),run_name='pr561_historical_validator')
                prior_record,_=bridge['predecessor_record'](archived_registry,archived_journal,prior_validator['validate'])
                predecessor_scope(reg,prior,archived_registry,archived_journal,prior_record,hold)
                delta=describe_delta(pins,previous)
                aux={}
                for n in ('browser-baseline.json','browser-processes.json','target-id','sandbox-result.json','rollback-sandbox-result.json'):
                    try:archived=get(n)
                    except FileNotFoundError:
                        aux[n]={'archived':False};continue
                    try:live=broker.stable_member(B/n)
                    except FileNotFoundError:
                        aux[n]={'archived':True,'live':False};continue
                    aux[n]={'archived':True,'live':True,'identical':live==archived}
            finally:os.close(afd)
        finally:os.close(dfd)
        with os.fdopen(os.dup(locks[1]),'rb') as held:
            wait_prepared_successor(lambda:prep['verify_prepared_successor'](reg,B,deploy,held),deadline=time.monotonic()+120)
        need(checkpoint['verify'](directory,PREPARED,CHECKPOINT_PIN),'PR561_CHECKPOINT_DRIFT')
        check()
        report('PR561_PREDECESSOR_PREFLIGHT_PASS',transactionId=TX,policyGeneration=RELEASED,
            retirementWitnessSha256=WITNESS,preparedRegistrySha256=REG,predecessorRegistrySha256=PRIOR_REG,
            terminalJournalSha256=JOURNAL,checkpointManifestSha256=CHECKPOINT_PIN,replayHoldSha256=HOLD,
            operatorDelta=delta,auxiliaryMetadata=aux,receiptInventorySha256=pin(inventory),
            unresolvedReceiptCount=len(inventory['unresolved']),productionPid=tx['prepareCompletion']['baseline']['processIdentity']['pid'],
            metadataChanged=False,productionRestarted=False,activationAuthorized=False,successorAcquireAuthorized=False)
    finally:
        while locks:os.close(locks.pop())
        os.close(fd)
if __name__=='__main__':main()
