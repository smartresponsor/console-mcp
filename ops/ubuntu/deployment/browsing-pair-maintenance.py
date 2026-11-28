"""Maintenance-only first transition contract; no live entrypoint.

Uses the existing pair journal and deployment lock. A root-private immutable
outcome record is evidence, not another transaction or activation grant.
No legacy drain claim, no browser restart, no automatic replay.
"""
import hashlib,json,os,re,stat,uuid
PIN=re.compile(r'[0-9a-f]{64}')
SHA=re.compile(r'[0-9a-f]{40}')
GEN=re.compile(r'[a-f0-9]{32}')
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def digest(obj):
    return hashlib.sha256(json.dumps(obj,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def plan(reg):
    m=reg.get('maintenanceBootstrap')
    if m is None:return None
    need(type(m) is dict and set(m)=={'schemaVersion','incumbentSHA','incumbentPid','incumbentStartTicks','bootId','browserIdentitySha256','externalFencePlanSha256','outstandingInventorySha256','activationApprovalSha256','unknownOutcomePolicy'},'MAINTENANCE_PLAN_SCHEMA')
    need(type(m['schemaVersion']) is int and m['schemaVersion']==1 and isinstance(m['incumbentSHA'],str) and SHA.fullmatch(m['incumbentSHA']) and m['incumbentSHA']==reg['rollback'],'MAINTENANCE_INCUMBENT_SHA')
    need(type(m['incumbentPid']) is int and m['incumbentPid']>0 and m['incumbentPid']==reg['oldPid'] and isinstance(m['incumbentStartTicks'],str) and m['incumbentStartTicks'].isdigit(),'MAINTENANCE_INCUMBENT_PID')
    need(isinstance(m['bootId'],str) and re.fullmatch(r'[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}',m['bootId']),'MAINTENANCE_BOOT_ID')
    need(all(isinstance(m[k],str) and PIN.fullmatch(m[k]) for k in ('browserIdentitySha256','externalFencePlanSha256','outstandingInventorySha256','activationApprovalSha256')),'MAINTENANCE_EVIDENCE_PIN')
    need(m['unknownOutcomePolicy']=='preserve_no_automatic_replay','MAINTENANCE_OUTCOME_POLICY')
    return dict(m)
def record_name(g):
    need(isinstance(g,str) and GEN.fullmatch(g),'MAINTENANCE_GENERATION')
    return 'maintenance-outcomes-'+g+'.json'
def private_parent(fd,uid):
    s=os.fstat(fd)
    need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and not s.st_mode&0o077,'MAINTENANCE_OUTCOME_PARENT')
def stamp(s):
    return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def read(fd,name,uid):
    private_parent(fd,uid)
    try:f=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
    except FileNotFoundError:return None
    with os.fdopen(f,'rb') as stream:
        s=os.fstat(stream.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1 and s.st_size<=1048576,'MAINTENANCE_OUTCOME_MEMBER')
        raw=stream.read(1048577)
        need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(stream.fileno()))==stamp(os.stat(name,dir_fd=fd,follow_symlinks=False)),'MAINTENANCE_OUTCOME_DRIFT')
        return raw
def publish(fd,name,raw,uid):
    existing=read(fd,name,uid)
    if existing is not None:
        need(existing==raw,'MAINTENANCE_OUTCOME_CONFLICT')
        return
    tmp='.'+name+'.'+uuid.uuid4().hex+'.tmp'
    handle=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=fd)
    try:
        with os.fdopen(handle,'wb') as out:
            os.fchmod(out.fileno(),0o600);out.write(raw);out.flush();os.fsync(out.fileno())
        # No overwrite; both directory and member are protected by the
        # existing deployment lock. Use the same Linux noreplace primitive.
        import ctypes
        fn=ctypes.CDLL(None,use_errno=True).renameat2
        fn.argtypes=(ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint);fn.restype=ctypes.c_int
        if fn(fd,os.fsencode(tmp),fd,os.fsencode(name),1):
            err=ctypes.get_errno();raise OSError(err,os.strerror(err))
        os.fsync(fd)
        need(read(fd,name,uid)==raw,'MAINTENANCE_OUTCOME_PUBLISH')
    finally:
        try:os.unlink(tmp,dir_fd=fd)
        except FileNotFoundError:pass
def quiesce(fd,g,uid,journal,reg,validate,host,*,evidence=None):
    """Forward first transition only. Recovery is delegated to the existing
    lifecycle, which MUST verify this immutable record before restoring or
    admitting a different runtime. No caller-supplied process command."""
    state=journal();validate(state,reg)
    b=state['binding'];m=plan(reg)
    need(m is not None and b.get('maintenanceBootstrap')==m and b['checkpoint'].endswith('-'+g),'MAINTENANCE_BINDING')
    need(state['phase']=='pending' and (state['direction']=='forward' or state['direction']=='rollback' and b.get('guardedRollback') is not None) and state['intent']=='quiesce' and state['decision'] is None and state['completed']==[],'MAINTENANCE_DURABLE_INTENT')
    need(host.verify_maintenance_authority(b) is True,'MAINTENANCE_APPROVAL_UNVERIFIED')
    need(host.assert_external_excluded(g,b) is True,'MAINTENANCE_EXTERNAL_EXCLUSION')
    need(host.verify_rollback_checkpoint(b) is True,'MAINTENANCE_CHECKPOINT')
    need(host.browser_identity_sha256()==m['browserIdentitySha256'],'MAINTENANCE_BROWSER_DRIFT')
    name=record_name(g)
    get=lambda: read(fd,name,uid) if evidence is None else evidence.read_member(name,optional=True)
    previous=get()
    # Existing immutable record is the authoritative historical inventory
    # after any interrupted stop. Never regenerate unknown outcomes from
    # a subsequently changed queue. Exact binding and inventory digest follow.
    inventory=host.outstanding_inventory(b) if previous is None else json.loads(previous)['inventory']
    need(type(inventory) is list and len(inventory)<=1000 and all(type(x) is dict and set(x)=={'id','disposition'} and isinstance(x['id'],str) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,200}',x['id']) and x['disposition'] in ('preserve_unknown','preserve_waiting','preserve_completed') for x in inventory),'MAINTENANCE_INVENTORY')
    need(len({x['id'] for x in inventory})==len(inventory) and digest(inventory)==m['outstandingInventorySha256'],'MAINTENANCE_INVENTORY_DRIFT')
    record=dict(schemaVersion=1,kind='legacy-maintenance-outcome-record',generation=g,bindingSha256=state['bindingSha256'],incumbentSHA=m['incumbentSHA'],incumbentPid=m['incumbentPid'],incumbentStartTicks=m['incumbentStartTicks'],bootId=m['bootId'],inventory=inventory,legacyHandlerDrainVerified=False,unattributedLegacyOutcomes='unknown',automaticReplayAllowed=False,browserIdentitySha256=m['browserIdentitySha256'])
    raw=(json.dumps(record,sort_keys=True,separators=(',',':'))+'\n').encode()
    need(journal()==state,'MAINTENANCE_JOURNAL_DRIFT')
    need(previous is None or previous==raw,'MAINTENANCE_OUTCOME_CONFLICT')
    if evidence is None:publish(fd,name,raw,uid)
    else:
        need(evidence.publish_legacy_outcomes(g,raw)==hashlib.sha256(raw).hexdigest(),'MAINTENANCE_OUTCOME_PUBLICATION')
    need(get()==raw,'MAINTENANCE_OUTCOME_DURABILITY')
    # Persist the conservative unknown outcome before any incumbent stop.
    # On retry, the exact existing record is required; never clear it.
    need(host.publish_replay_hold(g,b) is True,'MAINTENANCE_REPLAY_HOLD_PUBLICATION')
    need(host.verify_replay_hold(g,b) is True,'MAINTENANCE_REPLAY_HOLD_UNVERIFIED')
    need(host.assert_external_excluded(g,b) is True and host.verify_rollback_checkpoint(b) is True and journal()==state,'MAINTENANCE_PRE_STOP_DRIFT')
    if state['direction']=='rollback':
        need(host.stop_recovery_console_if_present(b,g) is True,'MAINTENANCE_RECOVERY_STOP_UNVERIFIED')
    else:
        need(host.stop_exact_legacy_if_present(b) is True,'MAINTENANCE_LEGACY_STOP_UNVERIFIED')
    need(host.verify_legacy_absent(b) is True,'MAINTENANCE_LEGACY_STILL_PRESENT')
    need(host.assert_external_excluded(g,b) is True and host.browser_identity_sha256()==m['browserIdentitySha256'] and host.verify_rollback_checkpoint(b) is True,'MAINTENANCE_POST_STOP_DRIFT')
    need(host.verify_replay_hold(g,b) is True,'MAINTENANCE_REPLAY_HOLD_LOST')
    need(get()==raw and journal()==state,'MAINTENANCE_OUTCOME_POST_DRIFT')
    return True
