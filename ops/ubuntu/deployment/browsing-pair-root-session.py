"""Existing deploy.py lock and transaction.json custody, no second controller.
Root-only library. It never grants maintenance/activation authority.
"""
import ast,copy,fcntl,hashlib,json,os,re,stat,runpy,uuid,ctypes
from pathlib import Path
BASE=Path('/opt/console-mcp-deploy')
LIMIT=4*1024*1024
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def unique(items):
    d={}
    for k,v in items:
        need(k not in d,'ROOT_SESSION_DUPLICATE_JSON');d[k]=v
    return d
def decode(raw):
    d=json.loads(raw,object_pairs_hook=unique)
    need(type(d) is dict,'ROOT_SESSION_JSON');return d
def stamp(s):return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def digest(raw):return hashlib.sha256(raw).hexdigest()
class RootSession:
    def __init__(self,lock,reg,deploy,*,base=BASE,uid=0):
        # Tests use private fixture paths; deploy.main never supplies overrides.
        need(os.getuid()==os.geteuid()==uid,'ROOT_SESSION_UID')
        self.base=Path(base);self.uid=uid;self.lock=lock;self.deploy=deploy;self.reg=copy.deepcopy(reg)
        s=self.base.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and not s.st_mode&0o022,'ROOT_SESSION_BASE')
        self.fd=os.open(self.base,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        self.base_identity=(s.st_dev,s.st_ino)
        try:
            self.lock_guard()
            self.registry_raw=self.read_member('registry.json')
            need(decode(self.registry_raw)==self.reg,'ROOT_SESSION_REGISTRY_BINDING')
            self.expected=None
        except BaseException:
            os.close(self.fd);raise
    def close(self):os.close(self.fd)
    def lock_guard(self):
        s=os.fstat(self.fd);p=self.base.lstat()
        need((s.st_dev,s.st_ino)==(p.st_dev,p.st_ino)==self.base_identity and stat.S_ISDIR(p.st_mode) and p.st_uid==self.uid and not p.st_mode&0o022,'ROOT_SESSION_BASE_DRIFT')
        a=os.fstat(self.lock.fileno());b=os.stat('lock',dir_fd=self.fd,follow_symlinks=False)
        need(stat.S_ISREG(a.st_mode) and a.st_uid==self.uid and a.st_nlink==1 and not a.st_mode&0o022 and (a.st_dev,a.st_ino)==(b.st_dev,b.st_ino),'ROOT_SESSION_LOCK_IDENTITY')
        # Reassert the same existing open-file-description lock; a competing
        # owner fails immediately. No separate lock file or unlock here.
        fcntl.flock(self.lock.fileno(),fcntl.LOCK_EX|fcntl.LOCK_NB)
    def read_member(self,name,optional=False):
        need(name in ('registry.json','transaction.json') or re.fullmatch(r'(maintenance-plan|maintenance-custody|maintenance-admission|maintenance-producer-outcomes|maintenance-outcomes|maintenance-lease-root|maintenance-reconciliation|activation-admission|canonical-derivation)-[a-f0-9]{32}\.json',name),'ROOT_SESSION_FILE_SCOPE')
        self.lock_guard()
        try:n=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=self.fd)
        except FileNotFoundError:
            if optional:return None
            raise
        with os.fdopen(n,'rb') as f:
            s=os.fstat(f.fileno())
            need(stat.S_ISREG(s.st_mode) and s.st_uid==self.uid and s.st_nlink==1 and not s.st_mode&0o022 and s.st_size<=LIMIT,'ROOT_SESSION_FILE_CUSTODY')
            if name.startswith(('maintenance-','activation-admission-','canonical-derivation-')):need(stat.S_IMODE(s.st_mode)==0o600,'ROOT_SESSION_PRIVATE_EVIDENCE')
            raw=f.read(LIMIT+1)
            need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(f.fileno()))==stamp(os.stat(name,dir_fd=self.fd,follow_symlinks=False)),'ROOT_SESSION_FILE_DRIFT')
            return raw
    def guard(self):
        self.lock_guard()
        need(self.read_member('registry.json')==self.registry_raw,'ROOT_SESSION_REGISTRY_DRIFT')
        fence=getattr(self,'release_fence',None)
        if fence is not None:fence.assert_empty()
        return True
    def pin_member(self,name,sha):
        self.guard();raw=self.read_member(name)
        need(type(sha) is str and re.fullmatch('[a-f0-9]{64}',sha) and digest(raw)==sha,'ROOT_SESSION_EVIDENCE_PIN')
        return raw
    def publish_producer_outcomes(self,g,raw):
        return self.publish_outcomes(g,raw,'producer')
    def publish_legacy_outcomes(self,g,raw):
        return self.publish_outcomes(g,raw,'legacy')
    def publish_lease_root(self,g,raw):
        return self.publish_outcomes(g,raw,'lease')
    def publish_outcomes(self,g,raw,kind):
        # One immutable evidence member, not another transaction. The
        # existing lock and protected directory serialize trusted writers.
        need(re.fullmatch('[a-f0-9]{32}',g) and type(raw) is bytes and 0<len(raw)<=LIMIT,'ROOT_SESSION_OUTCOME_SCOPE')
        need(kind in ('producer','legacy','lease'),'ROOT_SESSION_OUTCOME_KIND')
        self.guard();name={'producer':'maintenance-producer-outcomes-','legacy':'maintenance-outcomes-','lease':'maintenance-lease-root-'}[kind]+g+'.json'
        old=self.read_member(name,optional=True)
        if old is not None:
            need(old==raw,'ROOT_SESSION_OUTCOME_CONFLICT');return digest(old)
        tmp='.'+name+'.'+uuid.uuid4().hex+'.tmp'
        fd=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=self.fd)
        try:
            with os.fdopen(fd,'wb') as out:
                os.fchmod(out.fileno(),0o600);out.write(raw);out.flush();os.fsync(out.fileno())
            self.guard()
            fn=ctypes.CDLL(None,use_errno=True).renameat2
            fn.argtypes=(ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint);fn.restype=ctypes.c_int
            if fn(self.fd,os.fsencode(tmp),self.fd,os.fsencode(name),1):
                err=ctypes.get_errno();raise OSError(err,os.strerror(err))
            os.fsync(self.fd)
            need(self.read_member(name)==raw,'ROOT_SESSION_OUTCOME_DURABILITY')
            return digest(raw)
        finally:
            try:os.unlink(tmp,dir_fd=self.fd)
            except FileNotFoundError:pass
    def verify_fresh_reconciliation(self,state,pin):
        # Exact owner-supplied record under existing root custody, not an
        # inferred approval from outcome counts or the durable decision.
        need(self.read()==state and state['phase'] in ('committed','rolled_back') and state['decision']==state['phase'],'ROOT_SESSION_FRESH_TERMINAL')
        b=state['binding'];g=b['checkpoint'].rsplit('-',1)[-1]
        raw=self.pin_member('maintenance-reconciliation-'+g+'.json',pin)
        legacy=self.read_member('maintenance-outcomes-'+g+'.json')
        p=state['producerProgress'];producer=self.pin_member('maintenance-producer-outcomes-'+g+'.json',p['outcomeSha256'])
        l=decode(legacy);v=decode(producer)
        need(l['bindingSha256']==v['bindingSha256']==state['bindingSha256'] and l['generation']==v['generation']==g and l['automaticReplayAllowed'] is False and v['automaticReplayAllowed'] is False,'ROOT_SESSION_FRESH_OUTCOME_BINDING')
        expected={'schemaVersion':1,'kind':'owner-fresh-execution-reconciliation','generation':g,'bindingSha256':state['bindingSha256'],'decision':state['decision'],'legacyOutcomeSha256':digest(legacy),'producerOutcomeSha256':p['outcomeSha256'],'historicalReplayAllowed':False,'freshExecutionAllowed':True,'historicalDisposition':'retain_quarantined'}
        need(type(decode(raw).get('schemaVersion')) is int and decode(raw)==expected,'ROOT_SESSION_FRESH_RECONCILIATION_BINDING')
        need(self.read()==state,'ROOT_SESSION_FRESH_DRIFT')
        return True
    def publish_fresh_execution(self,pin):
        # Internal root API, deliberately NOT wired to an automatic lifecycle
        # step or a public tool. The owner must explicitly supply the record.
        need(self.uid==0 and os.getuid()==os.geteuid()==0,'ROOT_SESSION_FRESH_ROOT')
        s=self.read();need(self.verify_fresh_reconciliation(s,pin) is True,'ROOT_SESSION_FRESH_AUTHORITY')
        g=s['binding']['checkpoint'].rsplit('-',1)[-1];h=self.reg['operatorHashes']
        replay=load_operator('browsing-pair-replay-publication.py',h)
        ingress=load_operator('browsing-pair-ingress-publication.py',h)
        fd=ingress['open_production_parent']()
        try:
            need(ingress['read'](fd,0) is None,'ROOT_SESSION_FRESH_INGRESS_CLOSED')
            return replay['publish_fresh'](fd,g,0,self.read,self.reg,self.validate,pin,self.verify_fresh_reconciliation)
        finally:os.close(fd)
    def successor_checkpoint(self):
        """Authenticate archived predecessor using pinned historical operators.
        Never depend on the mutable current journal after the new write.
        """
        self.guard()
        b=self.reg.get('guardedRollback')
        need(type(b) is dict and b.get('schemaVersion')==2,'ROOT_SESSION_SUCCESSOR_SCHEMA')
        g=self.reg['checkpoint'];pin=self.reg['checkpointManifestSha256']
        directory=self.base/'checkpoints'/g
        h=self.reg['operatorHashes']
        check=load_operator('browsing-pair-checkpoint.py',h)
        need(check['verify'](directory,g,pin,self.uid) is True,'ROOT_SESSION_SUCCESSOR_CHECKPOINT')
        D=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
        fd=os.open(directory,D)
        try:
            archive=os.open('deployment-controller',D,dir_fd=fd)
            try:
                rr=check['file_bytes'](archive,'registry.json',self.uid,LIMIT)
                jr=check['file_bytes'](archive,'transaction.json',self.uid,LIMIT)
                predecessor=b['predecessor']
                need(digest(rr)==predecessor['registrySha256'] and digest(jr)==predecessor['journalSha256'],'ROOT_SESSION_SUCCESSOR_ARCHIVE_PIN')
                old=decode(rr);hashes=old['operatorHashes']
                prep=check['file_bytes'](archive,'prepare.py',self.uid,LIMIT)
                names=declared_operator_scope(prep,hashes)
                for name in names:
                    need(digest(check['file_bytes'](archive,name,self.uid,LIMIT))==hashes[name],'ROOT_SESSION_SUCCESSOR_OLD_OPERATOR')
                prior=runpy.run_path(str(directory/'deployment-controller/browsing-pair-cutover.py'),run_name='root_session_prior_cutover')
                witness=decode(check['file_bytes'](fd,'successor-predecessor-witness.json',self.uid,LIMIT))
                hold=check['file_bytes'](fd,'successor-predecessor-hold',self.uid,65536)
            finally:os.close(archive)
        finally:os.close(fd)
        bridge=load_operator('browsing-pair-guarded-rollback.py',h)
        need(bridge['successor_binding'](self.reg,rr,jr,prior['validate'],witness)==b,'ROOT_SESSION_SUCCESSOR_BINDING')
        plan=self.reg.get('browsingRuntimePlan') or {}
        if plan.get('schemaVersion')==2:
            runtime=load_operator('browsing-pair-runtime.py',h)
            publication=load_operator('browsing-pair-publication.py',h)
            baseline=runtime['validate_retained'](plan,b,publication['FILES'])
            runtime['verify_predecessor_inventory'](decode(jr)['binding']['plan'],baseline['retainedFiles'])
        replay=load_operator('browsing-pair-replay-publication.py',h)
        need(hold==replay['expected'](predecessor['checkpoint'].rsplit('-',1)[-1],decode(jr))
             and digest(hold)==predecessor['replayHoldSha256'],'ROOT_SESSION_SUCCESSOR_HOLD')
        need(check['verify'](directory,g,pin,self.uid) is True,'ROOT_SESSION_SUCCESSOR_CHECKPOINT_DRIFT')
        self.guard()
        return jr,hold
    def current(self):
        self.guard();raw=self.read_member('transaction.json',optional=True)
        return None if raw is None else decode(raw)
    def bind_transaction(self,validate,*,recover):
        self.validate=validate
        s=self.current()
        if recover:
            need(s is not None and s.get('kind')=='browsing-pair-first-rollout','ROOT_SESSION_RECOVERY_KIND')
            validate(s,self.reg)
        else:
            need(s is None or s.get('phase') in ('committed','rolled_back'),'ROOT_SESSION_PENDING')
        if self.reg.get('guardedRollback',{}).get('schemaVersion')==2:
            prior,hold=self.successor_checkpoint()
            if not recover:
                need(self.read_member('transaction.json')==prior,'ROOT_SESSION_SUCCESSOR_CURRENT_PREDECESSOR')
                # Fail before journal creation if an external actor removed
                # or resumed the previous deny-only hold.
                ingress=load_operator('browsing-pair-ingress-publication.py',self.reg['operatorHashes'])
                publication=load_operator('browsing-pair-publication.py',self.reg['operatorHashes'])
                replay=load_operator('browsing-pair-replay-publication.py',self.reg['operatorHashes'])
                fd=ingress['open_production_parent']()
                try:
                    need(publication['read_member'](fd,replay['NAME'],self.uid)==hold
                         and publication['read_member'](fd,replay['RESUME_NAME'],self.uid) is None,'ROOT_SESSION_SUCCESSOR_DENY_ONLY')
                finally:os.close(fd)
            need(self.current()==s,'ROOT_SESSION_SUCCESSOR_JOURNAL_DRIFT')
        self.expected=copy.deepcopy(s);self.bound=True
        return copy.deepcopy(s)
    def read(self):
        need(getattr(self,'bound',False),'ROOT_SESSION_UNBOUND')
        s=self.current()
        need(s==self.expected,'ROOT_SESSION_JOURNAL_EXTERNAL_DRIFT')
        return copy.deepcopy(s)
    def bind_activation(self,record,pins,*,recover):
        need(not hasattr(self,'activation_record') and type(record) is dict and type(pins) is dict,'ROOT_SESSION_ADMISSION_REBIND')
        old=self.read()
        if recover:need(old is not None and old.get('phase')=='pending' and old.get('activationAdmission')==record,'ROOT_SESSION_ADMISSION_RECOVERY')
        else:need(old is None or old.get('phase') in ('committed','rolled_back'),'ROOT_SESSION_ADMISSION_PENDING')
        self.activation_record=copy.deepcopy(record);self.activation_pins=dict(pins)
        self.activation_initial=not recover
    def write(self,state):
        old=self.read()
        self.validate(state,self.reg)
        need(hasattr(self,'activation_record') and state.get('activationAdmission')==self.activation_record,'ROOT_SESSION_ADMISSION_IMMUTABLE')
        if self.activation_initial:
            if self.reg.get('guardedRollback',{}).get('schemaVersion')==2:
                prior,_=self.successor_checkpoint()
                need(self.read_member('transaction.json')==prior,'ROOT_SESSION_SUCCESSOR_PREWRITE_DRIFT')
            need(state['phase']=='pending' and state['direction']=='forward' and state['completed']==[] and state['intent'] is None and state['decision'] is None,'ROOT_SESSION_ADMISSION_INITIAL')
            for name,pin in self.activation_pins.items():self.pin_member(name,pin)
            import time
            need(time.time()<self.activation_record['expiresAt'],'ROOT_SESSION_ADMISSION_EXPIRED_BEFORE_WRITE')
        else:need(old is not None and old.get('activationAdmission')==self.activation_record,'ROOT_SESSION_ADMISSION_PRIOR')
        if old is not None and old.get('kind')=='browsing-pair-first-rollout':
            # A new generation may replace a terminal journal only with its
            # initial state; a pending generation never changes identity.
            if old.get('phase')=='pending':
                need(old.get('binding')==state['binding'] and old.get('bindingSha256')==state['bindingSha256'],'ROOT_SESSION_PENDING_BINDING')
            elif old.get('binding')==state['binding']:
                need(old==state,'ROOT_SESSION_TERMINAL_REWRITE')
            else:need(state['phase']=='pending' and state['direction']=='forward' and state['completed']==[] and state['intent'] is None and state['decision'] is None,'ROOT_SESSION_NEW_GENERATION')
        raw=(json.dumps(state,sort_keys=True,separators=(',',':'))+'\n').encode()
        need(len(raw)<=LIMIT,'ROOT_SESSION_JOURNAL_LIMIT')
        self.guard()
        # Existing atomic writer, root-only fixed path. Refuse a hostile temp.
        tmp=self.base/'transaction.json.tmp'
        if os.path.lexists(tmp):
            q=tmp.lstat()
            need(stat.S_ISREG(q.st_mode) and q.st_uid==self.uid and q.st_nlink==1 and stat.S_IMODE(q.st_mode)==0o600,'ROOT_SESSION_TEMP_CUSTODY')
        self.deploy['atomic'](self.base/'transaction.json',raw,0o600)
        need(self.read_member('transaction.json')==raw,'ROOT_SESSION_JOURNAL_DURABILITY')
        self.expected=copy.deepcopy(state)
        self.activation_initial=False
        return True
def load_operator(name,hashes):
    need(re.fullmatch(r'browsing-pair-[a-z-]+\.py',name) is not None,'ROOT_SESSION_OPERATOR_SCOPE')
    p=Path(__file__).with_name(name);s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'ROOT_SESSION_OPERATOR_CUSTODY')
    need(type(hashes.get(name)) is str and digest(p.read_bytes())==hashes[name],'ROOT_SESSION_OPERATOR_PIN')
    return runpy.run_path(str(p),run_name='root_session_operator')
def declared_operator_scope(raw,h):
    # Read the literal install inventory from the already pinned prepare.py.
    # Do not execute it, scan ambient siblings, or accidentally treat the
    # independent evidence sealing tool as a deployment dependency.
    tree=ast.parse(raw);matches=[n.value for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='OPERATORS' for t in n.targets)]
    need(len(matches)==1,'ROOT_SESSION_OPERATOR_DECLARATION')
    names=ast.literal_eval(matches[0])
    need(type(names) is tuple and len(names)==len(set(names)) and all(type(n) is str and re.fullmatch('[a-z0-9-]+[.](py|mjs|ps1)',n) for n in names),'ROOT_SESSION_OPERATOR_DECLARATION')
    need({'deploy.py','prepare.py','gates.py','release-store-selector.py','preservation-admission.py','browsing-pair-root-session.py','browsing-pair-cutover.py','browsing-pair-lifecycle.py','browsing-pair-fixed-host.py','admission-lock.py','browsing-pair-release-fence.py','browsing-pair-activation-admission.py'}<=set(names),'ROOT_SESSION_OPERATOR_REQUIRED')
    need(type(h) is dict and set(h)==set(names) and all(type(v) is str and re.fullmatch('[a-f0-9]{64}',v) for v in h.values()),'ROOT_SESSION_OPERATOR_SET')
    return names
def verify_operator_member(parent,name,h):
    need(re.fullmatch('[a-z0-9-]+[.](py|mjs|ps1)',name) is not None,'ROOT_SESSION_OPERATOR_SCOPE')
    p=parent/name;s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'ROOT_SESSION_OPERATOR_CUSTODY')
    raw=p.read_bytes()
    need(stamp(p.lstat())==stamp(s) and type(h.get(name)) is str and digest(raw)==h[name],'ROOT_SESSION_OPERATOR_PIN')
    return raw
def dispatch(lock,reg,deploy,*,recover=False,expected_admission_sha256=None):
    """Only callable by the admitted branch of existing deploy.main.
    Host construction comes from fixed sealed operator source.
    Preflight denial occurs before transaction creation.
    """
    h=reg.get('operatorHashes')
    need(type(h) is dict,'ROOT_SESSION_OPERATOR_HASHES')
    parent=Path(__file__).parent
    # Exact registry scope must match the signed preparation inventory.
    # Check every declared member before running dependency modules.
    required=declared_operator_scope(verify_operator_member(parent,'prepare.py',h),h)
    for name in required:verify_operator_member(parent,name,h)
    cut=load_operator('browsing-pair-cutover.py',h);life=load_operator('browsing-pair-lifecycle.py',h)
    session=RootSession(lock,reg,deploy)
    try:
        # Operator inventory and exact hash verification already completed.
        # No installation, repair, or unpinned helper fallback here.
        helper=runpy.run_path(str(parent/'admission-lock.py'),run_name='root_admission_helper')
        fence_module=load_operator('browsing-pair-release-fence.py',h)
        service=load_operator('browsing-pair-host-service.py',h)
        retired=lambda:fence_module['require_retired'](service['empty'])
        with fence_module['exclusive_session'](helper,helper['production_boundary'](),retired) as fence:
            session.release_fence=fence
            state=session.bind_transaction(cut['validate'],recover=recover)
            b=cut['binding'](reg)
            need(b.get('guardedRollback') is not None,'ROOT_SESSION_GUARDED_ONLY')
            host=load_operator('browsing-pair-fixed-host.py',h)['factory'](session,b,cut,deploy)
            backend=life['Lifecycle'](b,host)
            authority=load_operator('browsing-pair-activation-admission.py',h)
            if recover:
                need(expected_admission_sha256 is None,'ROOT_SESSION_RECOVERY_ORIGINAL_TICKET_ONLY')
                authority['admit_recovery'](session,b,state)
                return cut['recover'](state,reg,session.write,backend)
            # All declared operators were verified above. Fresh validation is
            # required for new apply, never for interrupted recovery.
            for name in ('prepare.py','gates.py'):verify_operator_member(parent,name,h)
            prep=runpy.run_path(str(parent/'prepare.py'),run_name='root_session_sandbox_prepare')
            gates=runpy.run_path(str(parent/'gates.py'),run_name='root_session_sandbox_gates')
            need(host.verify_recovery_readiness(b) is True,'ROOT_SESSION_RECOVERY_PLAN')
            def admit(binding):
                need(binding==b,'ROOT_SESSION_ADMISSION_BINDING')
                sandbox=prep['admit_sandbox'](reg,deploy,gates)
                import time
                return authority['admit_forward'](session,b,sandbox,time.time(),expected_admission_sha256=expected_admission_sha256)
            return cut['apply'](reg,session.write,backend,activation_admission=admit)
    finally:session.close()
