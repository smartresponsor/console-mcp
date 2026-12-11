#!/usr/bin/python3
"""Incident-specific retirement reconciliation; no validate/activate/lease writes.

Only clears systemd's failed state of the exact empty rollback check unit.
The historical failure and all original receipts remain intact. The installed
read-only retirement witness must subsequently pass without modification.
"""
import fcntl, hashlib, json, os, re, stat, subprocess, time, types
from pathlib import Path

B=Path('/opt/console-mcp-deploy')
SHA='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
TX='9b2c216e85674351875bd075f344a208'
OWNER='safed-owner-m8-5fee647c'
GEN='eb17d78e7528f5c36eaad4bc4a277064e818086470929584ae0ddfcb57ee19be'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
ORIGINAL='fc55317db1e437f31b5250f6b48fdf637910f06ec3aca343851b3136060395fb'
APPROVAL='086769fa78fdda9a340f04f58c35b4bc2a9d8d6ff02d809db228c07dc775c76f'
CANDIDATE='console-mcp-candidate-check.service'
ROLLBACK='console-mcp-rollback-check.service'
PINS={'release-broker.py':'fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed',
      'release-policy-cas.py':'178db135cd066516b34598b7e2f075036d943857b37494257af9525b12d139af',
      'release-owner-provision.py':'d442f7bee9b64ff9f6051da4212bdab9fef9549f4a929e2ac619c0cce3f09c65'}
EXTRA=('Result','ExecMainStatus','FragmentPath','DropInPaths','RequiredBy','BoundBy','ConsistsOf','PropagatesStopTo','ConflictedBy','UpheldBy','Triggers','TriggeredBy')
BASE_FIELDS=('LoadState','ActiveState','SubState','MainPID','ControlGroup','Job','InvocationID','KillMode','Restart','NeedDaemonReload')
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def digest(raw):return hashlib.sha256(raw).hexdigest()
def pin(v):return digest(canonical(v))
def report(status,**kw):print(json.dumps(dict(status=status,**kw),sort_keys=True),flush=True)
def safe_scope(unit,props,empty):
    need(unit in (CANDIDATE,ROLLBACK),'PR560_UNIT_SCOPE')
    need(set(props)==set(BASE_FIELDS+EXTRA),'PR560_UNIT_SCHEMA')
    need(props['LoadState']=='loaded' and props['MainPID']=='0' and props['Job']==''
         and props['NeedDaemonReload']=='no' and props['Restart']=='no'
         and props['KillMode']=='control-group'
         and props['ControlGroup'] in ('','/system.slice/'+unit)
         and (not props['InvocationID'] or re.fullmatch('[a-f0-9]{32}',props['InvocationID']))
         and props['FragmentPath']=='/run/systemd/system/'+unit
         and all(not props[k] for k in ('RequiredBy','BoundBy','ConsistsOf','PropagatesStopTo','ConflictedBy','UpheldBy','Triggers','TriggeredBy'))
         and empty is True,'PR560_UNIT_NOT_SAFE')
    if props['ActiveState']=='inactive' and props['SubState']=='dead':
        return 'retired'
    need(unit==ROLLBACK and props['ActiveState']=='failed' and props['SubState']=='failed'
         and props['Result']=='exit-code','PR560_UNEXPECTED_UNIT_FAILURE')
    return 'reset-failed'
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

def initial(name):
    p=B/name;s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PR560_OPERATOR_CUSTODY')
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());raw=f.read(1024*1024+1);z=os.fstat(f.fileno())
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_ctime_ns,x.st_mtime_ns)
    need(stamp(s)==stamp(a)==stamp(z)==stamp(p.lstat()) and len(raw)==s.st_size and digest(raw)==PINS[name],'PR560_OPERATOR_PIN')
    m=types.ModuleType('pr560_'+name.replace('-','_').replace('.py',''));m.__file__=str(p)
    exec(compile(raw,str(p),'exec'),m.__dict__);return m
def publish(cas,fd,name,data):
    raw=canonical(data)
    try:old=cas._read_regular_at(fd,name,0)
    except FileNotFoundError:
        cas._write_atomic_at(fd,name,raw);old=cas._read_regular_at(fd,name,0)
    need(old==raw,'PR560_ARCHIVE_CONFLICT')
    return digest(raw)
def observe(unit):
    need(unit in (CANDIDATE,ROLLBACK),'PR560_UNIT_SCOPE')
    result=subprocess.run(['/usr/bin/systemctl','show',unit,*['--property='+k for k in BASE_FIELDS+EXTRA]],capture_output=True,text=True,timeout=10,check=True)
    rows={}
    for line in result.stdout.splitlines():
        k,sep,v=line.partition('=')
        need(sep and k in BASE_FIELDS+EXTRA and k not in rows,'PR560_UNIT_SCHEMA');rows[k]=v
    need(set(rows)==set(BASE_FIELDS+EXTRA),'PR560_UNIT_SCHEMA')
    return rows
def main():
    need(os.geteuid()==0,'PR560_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'PR560_SCRIPT_CUSTODY')
    cas=initial('release-policy-cas.py');prov=initial('release-owner-provision.py');broker=initial('release-broker.py')
    fd=prov.open_base();bl=None;dl=None
    try:
        bl=cas._open_regular_at(fd,'broker.lock',os.O_RDONLY,0)
        fcntl.flock(bl,fcntl.LOCK_EX|fcntl.LOCK_NB)
        dl=cas._open_controller_lock_at(fd,'lock',0)
        fcntl.flock(dl,fcntl.LOCK_EX|fcntl.LOCK_NB)
        cfg=broker.policy();tx=broker.read_transaction(TX)['transaction']
        baseline=broker.premerge_production_snapshot()
        need(cfg.generation==GEN and cfg.get('authorizedSha')==SHA and cfg.get('enabledOperations')==['validate']
             and cfg.get('authorizedTransactionId')==TX and cfg['authorizationLease']['owner']==OWNER
             and cfg['ownerLifecycle']['action']=='advance_validate','PR560_POLICY_SCOPE')
        policy_raw=cas._read_regular_at(fd,'broker-policy.json',0)
        need(digest(policy_raw)==GEN,'PR560_POLICY_PIN')
        verify_failure(tx,cfg)
        need(broker.prepare_evidence_matches(tx,SHA) and broker.transaction_generation_matches(tx,SHA),'PR560_TRANSACTION_SCOPE')
        receipt_raw=broker.stable_member(broker.TRANSACTIONS/(TX+'.json'))
        need(broker.exact_json(receipt_raw)==tx,'PR560_RECEIPT_DRIFT')
        failed_pin=digest(receipt_raw)
        inventory=broker.terminal_receipt_inventory()
        need(inventory['pins'].get('transactions/'+TX+'.json')==failed_pin,'PR560_INVENTORY_DRIFT')
        need(baseline==tx['prepareCompletion']['baseline']
             and baseline['protectedState']=={'registry.json':REG,'transaction.json':JOURNAL}
             and baseline['runtime']['runtime']['pid']=='3666306','PR560_PRODUCTION_DRIFT')
        rr=broker.stable_member(B/'registry.json');reg=broker.exact_json(rr)
        need(digest(rr)==REG and reg['operatorHashes']==tx['deploymentBinding']['operatorHashes'],'PR560_REGISTRY_DRIFT')
        original=cas._read_regular_at(fd,'pr559-original-validated-'+ORIGINAL+'.json',0)
        need(digest(original)==ORIGINAL and broker.exact_json(original)['evidence']['validate']==tx['validationRequalification']['originalValidate'],'PR560_ORIGINAL_VALIDATE_DRIFT')
        name='browsing-pair-host-service.py';raw=broker.stable_member(B/name)
        need(digest(raw)==reg['operatorHashes'][name],'PR560_SERVICE_OBSERVER_PIN')
        svc={'__name__':'pr560_service_observer','__file__':str(B/name)}
        exec(compile(raw,str(B/name),'exec'),svc)
        def guard():
            need(cas._same_inode_at(fd,'broker.lock',bl),'PR560_BROKER_LOCK_DRIFT')
            cas._check_controller_lock_at(fd,'lock',dl,0)
            for n,h in PINS.items():prov.read_pinned(fd,n,h)
            need(broker.policy().generation==GEN and cas._read_regular_at(fd,'broker-policy.json',0)==policy_raw
                 and broker.stable_member(broker.TRANSACTIONS/(TX+'.json'))==receipt_raw
                 and broker.terminal_receipt_inventory()==inventory and broker.read_transaction(TX)['transaction']==tx
                 and broker.premerge_production_snapshot()==baseline
                 and broker.transaction_generation_matches(tx,SHA)
                 and broker.stable_member(B/name)==raw,'PR560_PROTECTED_STATE_DRIFT')
        def observation():
            rows={u:observe(u) for u in (CANDIDATE,ROLLBACK)}
            actions={u:safe_scope(u,v,svc['empty'](u)) for u,v in rows.items()}
            need(rows=={u:observe(u) for u in rows} and all(svc['empty'](u) is True for u in rows),'PR560_UNIT_OBSERVATION_DRIFT')
            return rows,actions
        guard();rows,actions=observation()
        if actions[ROLLBACK]=='retired':
            need(broker.validation_retirement_witness()=={'registrySha256':REG,'unitsRetired':True},'PR560_RETIREMENT_UNPROVEN')
            guard();report('PR560_ALREADY_RETIRED',transactionId=TX,activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
            return
        report('PR560_RETIREMENT_REVIEW',transactionId=TX,failedReceiptSha256=failed_pin,
               units=rows,action='reset-failed '+ROLLBACK,productionRestarted=False,activationAuthorized=False)
        print('Type RECONCILE ROLLBACK SANDBOX ONLY:',flush=True)
        with open('/dev/tty') as tty:need(tty.readline().strip()=='RECONCILE ROLLBACK SANDBOX ONLY','PR560_CANCELLED')
        guard();need(observation()==(rows,actions),'PR560_UNIT_DRIFT')
        intent=dict(schemaVersion=1,kind='sandbox-retirement-reconciliation',transactionId=TX,
                    policyGeneration=GEN,transactionSha256=pin(tx),failureReceiptSha256=failed_pin,
                    before=rows,approvedAt=time.time(),action='reset-failed',unit=ROLLBACK,
                    activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
        archive='pr560-failed-validation-'+failed_pin+'.json'
        try:previous=cas._read_regular_at(fd,archive,0)
        except FileNotFoundError:
            cas._write_atomic_at(fd,archive,receipt_raw);previous=cas._read_regular_at(fd,archive,0)
        need(previous==receipt_raw,'PR560_FAILURE_ARCHIVE_DRIFT')
        intent_pin=publish(cas,fd,'pr560-retirement-intent-'+pin(intent)+'.json',intent)
        try:
            proc=subprocess.run(['/usr/bin/systemctl','reset-failed',ROLLBACK],capture_output=True,text=True,timeout=15)
            observed=dict(returncode=proc.returncode,stderr=proc.stderr[-2048:])
        except (OSError,subprocess.SubprocessError) as e:
            observed=dict(errorType=type(e).__name__)
        rec=dict(schemaVersion=1,intentSha256=intent_pin,commandResult=observed,observedAt=time.time())
        publish(cas,fd,'pr560-retirement-result-'+pin(rec)+'.json',rec)
        need(observed.get('returncode')==0,'PR560_RESET_FAILED_COMMAND')
        after,new_actions=observation();need(set(new_actions.values())=={'retired'},'PR560_RETIREMENT_UNPROVEN')
        witness=broker.validation_retirement_witness()
        need(witness=={'registrySha256':REG,'unitsRetired':True},'PR560_RETIREMENT_UNPROVEN')
        need(broker._prepare_completion_observation(tx)==tx['prepareCompletion'],'PR560_PREPARE_COMPLETION_DRIFT')
        guard()
        complete=dict(schemaVersion=1,intentSha256=intent_pin,after=after,witness=witness,
                      originalValidateRetained=True,failedValidateRetained=True,failedReceiptSha256=failed_pin,activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
        receipt=publish(cas,fd,'pr560-retirement-completion-'+pin(complete)+'.json',complete)
        report('PR560_RETIREMENT_RECONCILED',transactionId=TX,receiptSha256=receipt,
               activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
    finally:
        if dl is not None:os.close(dl)
        if bl is not None:os.close(bl)
        os.close(fd)
if __name__=='__main__':main()
