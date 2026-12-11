#!/usr/bin/python3
"""Incident-specific retirement reconciliation; no validate/activate/lease writes.

Only clears systemd's failed state of the exact empty candidate check unit.
The historical failure and all original receipts remain intact. The installed
read-only retirement witness must subsequently pass without modification.
"""
import fcntl, hashlib, json, os, re, stat, subprocess, time, types
from pathlib import Path

B=Path('/opt/console-mcp-deploy')
SHA='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
TX='9b2c216e85674351875bd075f344a208'
OWNER='safed-owner-m8-5fee647c'
GEN='8b1b7a345e95fa62c1dd5ee4a22d8e114807210d50737ce4371b5a8569966d5e'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
RESULT='e68795b1e5f5323fa26645d6ca1a76c5d6ff62ef108ec178be2b41bcf6373187'
REQUEST='07d3a0f3e4399cd06e49bcfd39f97644b75f79f1fccc88ceb9a0aec4a48b0ea1'
CANDIDATE='console-mcp-candidate-check.service'
ROLLBACK='console-mcp-rollback-check.service'
PINS={'release-broker.py':'fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed',
      'release-policy-cas.py':'58e28b946b31b30acddf3c6137e7f094db5f97e07d07993693c76191bba2ab43',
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
    need(unit in (CANDIDATE,ROLLBACK),'PR559_UNIT_SCOPE')
    need(set(props)==set(BASE_FIELDS+EXTRA),'PR559_UNIT_SCHEMA')
    need(props['LoadState']=='loaded' and props['MainPID']=='0' and props['Job']==''
         and props['NeedDaemonReload']=='no' and props['Restart']=='no'
         and props['KillMode']=='control-group'
         and props['ControlGroup'] in ('','/system.slice/'+unit)
         and (not props['InvocationID'] or re.fullmatch('[a-f0-9]{32}',props['InvocationID']))
         and props['FragmentPath']=='/run/systemd/system/'+unit
         and all(not props[k] for k in ('RequiredBy','BoundBy','ConsistsOf','PropagatesStopTo','ConflictedBy','UpheldBy','Triggers','TriggeredBy'))
         and empty is True,'PR559_UNIT_NOT_SAFE')
    if props['ActiveState']=='inactive' and props['SubState']=='dead':
        return 'retired'
    need(unit==CANDIDATE and props['ActiveState']=='failed' and props['SubState']=='failed'
         and props['Result']=='exit-code','PR559_UNEXPECTED_UNIT_FAILURE')
    return 'reset-failed'
def verify_failure(value,request):
    result=value.get('result',{})
    diagnostic=result.get('diagnostic','')
    need(value.get('schemaVersion')==1 and value.get('requestSha256')==REQUEST
         and request.get('transactionId')==TX and request.get('sha')==SHA
         and request.get('policyGeneration')==GEN
         and request.get('kind')=='owner-approved-sandbox-refresh'
         and request.get('activationAuthorized') is False and request.get('prepareRepeated') is False
         and result.get('ok') is False and result.get('exitCode')==1
         and result.get('status')=='RELEASE_CONTROLLER_FAILED'
         and "restart', 'console-mcp-candidate-check.service" in diagnostic
         and 'RELEASE_CHECK_NOT_RETIRED:'+CANDIDATE in diagnostic
         and 'SANDBOX_RETIREMENT_REVIEW_REQUIRED' in diagnostic,'PR559_FAILURE_RECEIPT_SCOPE')
def initial(name):
    p=B/name;s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PR559_OPERATOR_CUSTODY')
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());raw=f.read(1024*1024+1);z=os.fstat(f.fileno())
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_ctime_ns,x.st_mtime_ns)
    need(stamp(s)==stamp(a)==stamp(z)==stamp(p.lstat()) and len(raw)==s.st_size and digest(raw)==PINS[name],'PR559_OPERATOR_PIN')
    m=types.ModuleType('pr559_'+name.replace('-','_').replace('.py',''));m.__file__=str(p)
    exec(compile(raw,str(p),'exec'),m.__dict__);return m
def publish(cas,fd,name,data):
    raw=canonical(data)
    try:old=cas._read_regular_at(fd,name,0)
    except FileNotFoundError:
        cas._write_atomic_at(fd,name,raw);old=cas._read_regular_at(fd,name,0)
    need(old==raw,'PR559_ARCHIVE_CONFLICT')
    return digest(raw)
def observe(unit):
    need(unit in (CANDIDATE,ROLLBACK),'PR559_UNIT_SCOPE')
    result=subprocess.run(['/usr/bin/systemctl','show',unit,*['--property='+k for k in BASE_FIELDS+EXTRA]],capture_output=True,text=True,timeout=10,check=True)
    rows={}
    for line in result.stdout.splitlines():
        k,sep,v=line.partition('=')
        need(sep and k in BASE_FIELDS+EXTRA and k not in rows,'PR559_UNIT_SCHEMA');rows[k]=v
    need(set(rows)==set(BASE_FIELDS+EXTRA),'PR559_UNIT_SCHEMA')
    return rows
def main():
    need(os.geteuid()==0,'PR559_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,'PR559_SCRIPT_CUSTODY')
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
             and broker.authorization_lease_failure(cfg)=='RELEASE_POLICY_LEASE_EXPIRED','PR559_POLICY_SCOPE')
        need(tx['state']=='validated' and tx['operation']=='validate' and tx['sha']==SHA
             and tx['phaseAuthority']['policyGeneration']==GEN
             and tx['evidence']['validate']['ok'] is True and broker.prepare_evidence_matches(tx,SHA)
             and broker.transaction_generation_matches(tx,SHA),'PR559_TRANSACTION_SCOPE')
        need(baseline==tx['prepareCompletion']['baseline']
             and baseline['protectedState']=={'registry.json':REG,'transaction.json':JOURNAL}
             and baseline['runtime']['runtime']['pid']=='3666306','PR559_PRODUCTION_DRIFT')
        rr=broker.stable_member(B/'registry.json');reg=broker.exact_json(rr)
        need(digest(rr)==REG and reg['operatorHashes']==tx['deploymentBinding']['operatorHashes'],'PR559_REGISTRY_DRIFT')
        def pinned_record(name,h):
            raw=cas._read_regular_at(fd,name,0)
            need(digest(raw)==h,'PR559_REFRESH_ARCHIVE_PIN')
            return broker.exact_json(raw)
        result=pinned_record('pr557-refresh-result-'+RESULT+'.json',RESULT)
        request=pinned_record('pr557-refresh-request-'+REQUEST+'.json',REQUEST)
        verify_failure(result,request)
        need(request.get('transactionSha256')==pin(tx),'PR559_ORIGINAL_TRANSACTION_DRIFT')
        name='browsing-pair-host-service.py';raw=broker.stable_member(B/name)
        need(digest(raw)==reg['operatorHashes'][name],'PR559_SERVICE_OBSERVER_PIN')
        svc={'__name__':'pr559_service_observer','__file__':str(B/name)}
        exec(compile(raw,str(B/name),'exec'),svc)
        def guard():
            need(cas._same_inode_at(fd,'broker.lock',bl),'PR559_BROKER_LOCK_DRIFT')
            cas._check_controller_lock_at(fd,'lock',dl,0)
            for n,h in PINS.items():prov.read_pinned(fd,n,h)
            need(broker.policy().generation==GEN and broker.read_transaction(TX)['transaction']==tx
                 and broker.premerge_production_snapshot()==baseline
                 and broker.transaction_generation_matches(tx,SHA)
                 and broker.stable_member(B/name)==raw,'PR559_PROTECTED_STATE_DRIFT')
        def observation():
            rows={u:observe(u) for u in (CANDIDATE,ROLLBACK)}
            actions={u:safe_scope(u,v,svc['empty'](u)) for u,v in rows.items()}
            need(rows=={u:observe(u) for u in rows} and all(svc['empty'](u) is True for u in rows),'PR559_UNIT_OBSERVATION_DRIFT')
            return rows,actions
        guard();rows,actions=observation()
        if actions[CANDIDATE]=='retired':
            need(broker.validation_retirement_witness()=={'registrySha256':REG,'unitsRetired':True},'PR559_RETIREMENT_UNPROVEN')
            guard();report('PR559_ALREADY_RETIRED',transactionId=TX,activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
            return
        report('PR559_RETIREMENT_REVIEW',transactionId=TX,failedRefreshReceiptSha256=RESULT,
               units=rows,action='reset-failed '+CANDIDATE,productionRestarted=False,activationAuthorized=False)
        print('Type RECONCILE FAILED SANDBOX STATE:',flush=True)
        with open('/dev/tty') as tty:need(tty.readline().strip()=='RECONCILE FAILED SANDBOX STATE','PR559_CANCELLED')
        guard();need(observation()==(rows,actions),'PR559_UNIT_DRIFT')
        intent=dict(schemaVersion=1,kind='sandbox-retirement-reconciliation',transactionId=TX,
                    policyGeneration=GEN,transactionSha256=pin(tx),failureReceiptSha256=RESULT,
                    before=rows,approvedAt=time.time(),action='reset-failed',unit=CANDIDATE,
                    activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
        intent_pin=publish(cas,fd,'pr559-retirement-intent-'+pin(intent)+'.json',intent)
        try:
            proc=subprocess.run(['/usr/bin/systemctl','reset-failed',CANDIDATE],capture_output=True,text=True,timeout=15)
            observed=dict(returncode=proc.returncode,stderr=proc.stderr[-2048:])
        except (OSError,subprocess.SubprocessError) as e:
            observed=dict(errorType=type(e).__name__)
        rec=dict(schemaVersion=1,intentSha256=intent_pin,commandResult=observed,observedAt=time.time())
        publish(cas,fd,'pr559-retirement-result-'+pin(rec)+'.json',rec)
        need(observed.get('returncode')==0,'PR559_RESET_FAILED_COMMAND')
        after,new_actions=observation();need(set(new_actions.values())=={'retired'},'PR559_RETIREMENT_UNPROVEN')
        witness=broker.validation_retirement_witness()
        need(witness=={'registrySha256':REG,'unitsRetired':True},'PR559_RETIREMENT_UNPROVEN')
        need(broker._prepare_completion_observation(tx)==tx['prepareCompletion'],'PR559_PREPARE_COMPLETION_DRIFT')
        guard()
        complete=dict(schemaVersion=1,intentSha256=intent_pin,after=after,witness=witness,
                      originalValidateRetained=True,activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
        receipt=publish(cas,fd,'pr559-retirement-completion-'+pin(complete)+'.json',complete)
        report('PR559_RETIREMENT_RECONCILED',transactionId=TX,receiptSha256=receipt,
               activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
    finally:
        if dl is not None:os.close(dl)
        if bl is not None:os.close(bl)
        os.close(fd)
if __name__=='__main__':main()
