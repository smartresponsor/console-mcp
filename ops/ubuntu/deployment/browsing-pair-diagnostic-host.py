"""Diagnostic witness adapter for the existing paired lifecycle.
No entrypoint, deployment authority, service start/stop, or ingress mutation.
"""
import os, pathlib, re, runpy, stat
P=pathlib.Path
BASE=P('/run/console-mcp-diagnostic')
UID=993;GID=988
UNITS={'console':'console-mcp.service','worker':'browser-mcp-worker.service'}
PUBLISHER='dist/service/maintenance-diagnostic-publisher.js'
LIVE=P('/home/alex/smartresponse/mcp/console-mcp')
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def module(name):
    p=P(__file__).with_name(name)
    s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022 and s.st_nlink==1,'DIAG_ADAPTER_MODULE')
    return runpy.run_path(str(p),run_name='paired_diagnostic_adapter_dependency')
def meta(p,uid,gid,mode):
    s=p.lstat()
    need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and s.st_gid==gid and stat.S_IMODE(s.st_mode)==mode,'DIAG_ADAPTER_DIRECTORY')
    need(not any(x in ('system.posix_acl_access','system.posix_acl_default') for x in os.listxattr(p,follow_symlinks=False)),'DIAG_ADAPTER_ACL')
    return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode)
def inode(p):
    s=p.lstat();return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink)
def snapshot_ok(s,role,g,pid):
    return type(s) is dict and set(s)=={'protocol','role','generation','state','activeCount','drained','pid'} and type(s['protocol']) is int and s['protocol']==1 and s['role']==role and s['generation']==g and s['state']=='quiescing' and type(s['activeCount']) is int and s['activeCount']==0 and s['drained'] is True and type(s['pid']) is int and s['pid']==pid
class DiagnosticWitness:
    def __init__(self,binding,g,journal,reg,validate,host,console,manifest,show,*,rollback=False):
        need(os.getuid()==os.geteuid()==0,'DIAG_ADAPTER_ROOT')
        need(type(g) is str and re.fullmatch('[a-f0-9]{32}',g) and binding['checkpoint'].endswith('-'+g) and binding.get('maintenanceBootstrap') is not None,'DIAG_ADAPTER_BINDING')
        self.b=binding;self.g=g;self.journal=journal;self.reg=reg;self.validate=validate;self.host=host
        self.console=P(console);self.show=show;self.receiver=module('browsing-pair-diagnostic-receiver.py');self.live=module('browsing-pair-live-witness.py')
        need(type(rollback) is bool,'DIAG_ADAPTER_DIRECTION')
        self.rollback=rollback;self.manifest=manifest
        self.bridge=binding.get('guardedRollback') if rollback else None
        if rollback:
            need(self.bridge is not None and self.console.name==self.bridge['sourceSHA'] and manifest.get('sourceCommit')==self.bridge['sourceSHA'],'DIAG_ADAPTER_BRIDGE_RELEASE')
            need(host.verify_guarded_rollback(binding) is True,'DIAG_ADAPTER_BRIDGE_ADMISSION')
            self.bridge_module=module('browsing-pair-guarded-rollback.py')
        else:
            need(self.console.name==binding['candidate'] and manifest.get('sourceCommit')==binding['sourceSHA'],'DIAG_ADAPTER_RELEASE')
        self.pin=manifest['files'].get(PUBLISHER)
        need(type(self.pin) is str and re.fullmatch('[a-f0-9]{64}',self.pin),'DIAG_ADAPTER_PUBLISHER_PIN')
    def authority(self):
        state=self.journal();self.validate(state,self.reg)
        need(state['binding']==self.b and state['phase']=='pending','DIAG_ADAPTER_JOURNAL')
        # The existing journal and controller decide when a status probe is legal.
        # Forward verify, rollback drain, and decided forward re-verification only.
        intent=(state['direction'],state['intent'],state['decision'])
        if self.rollback:
            need(intent in (('rollback','verify_legacy',None),('rollback','resume_ingress','rolled_back')),'DIAG_ADAPTER_BRIDGE_INTENT')
            need(self.host.verify_guarded_rollback(self.b) is True,'DIAG_ADAPTER_BRIDGE_ADMISSION')
        else:
            need(intent in (('forward','verify_pair',None),('rollback','drain_worker',None),('forward','resume_ingress','committed')),'DIAG_ADAPTER_INTENT')
        need(self.host.verify_recovery_identity(self.b) is True and self.host.verify_cold_tcp_fence(self.b,self.g) is True and self.host.verify_replay_hold(self.g,self.b) is True and self.host.verify_unix_startup_marker(self.b,self.g) is True and self.host.verify_root_producer_exclusion(self.b,self.g) is True,'DIAG_ADAPTER_EXCLUSION')
        need(self.journal()==state,'DIAG_ADAPTER_JOURNAL_DRIFT')
        return state
    def process(self,role):
        need(not self.rollback or role=='console','DIAG_ADAPTER_BRIDGE_ROLE')
        pid=self.live['unit_pid'](self.show,UNITS[role])
        pin=self.receiver['identity'](pid)
        need(pin[1]==(UID,)*4 and pin[2]==(GID,)*4,'DIAG_ADAPTER_PROCESS_IDENTITY')
        need(pin[6]==self.b['maintenanceBootstrap']['bootId'],'DIAG_ADAPTER_BOOT')
        if self.rollback:
            need(self.bridge_module['verify_loaded'](self.bridge,self.console,self.manifest,pid,LIVE,self.live['proc_identity'],self.live['module_hash']) is True,'DIAG_ADAPTER_BRIDGE_LOADED')
        root=P('/proc')/str(pid)/'root'
        loaded=(LIVE if role=='console' else self.console)/PUBLISHER
        sealed=self.console/PUBLISHER
        need(self.live['module_hash'](P('/'),sealed)==self.pin and self.live['module_hash'](root,loaded)==self.pin,'DIAG_ADAPTER_PUBLISHER_HASH')
        need(inode(root/str(loaded).lstrip('/'))==inode(sealed),'DIAG_ADAPTER_PUBLISHER_INODE')
        need(self.receiver['identity'](pid)==pin and self.live['unit_pid'](self.show,UNITS[role])==pid,'DIAG_ADAPTER_PROCESS_DRIFT')
        return pid,pin
    def probe(self,role,expected_pid):
        need(role in UNITS and type(expected_pid) is int and expected_pid>0,'DIAG_ADAPTER_ROLE')
        state=self.authority()
        need(role=='console' if self.rollback else role=='worker' or state['direction']=='forward','DIAG_ADAPTER_ROLLBACK_ROLE')
        def authorized(g,r,action):
            return g==self.g and r==role and action in ('bind','receive','close') and self.authority()==state
        # Parent can be retained between probes; generation directory MUST be
        # freshly created. A crash residue requires owner custody reconciliation.
        for p in (P('/'),P('/run')):
            s=p.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'DIAG_ADAPTER_PARENT')
        try:
            BASE.mkdir(mode=0o755)
            os.chmod(BASE,0o755)
        except FileExistsError:pass
        base=meta(BASE,0,0,0o755)
        d=BASE/self.g
        need(self.authority()==state,'DIAG_ADAPTER_JOURNAL_DRIFT')
        d.mkdir(mode=0o700)
        os.chown(d,0,GID);os.chmod(d,0o710)
        dp=meta(d,0,GID,0o710)
        r=None
        try:
            pid,pin=self.process(role)
            need(pid==expected_pid,'DIAG_ADAPTER_MAINPID')
            # Fresh just-in-time bind: no queued pre-start publisher attempts.
            # The runtime retries status-only publication once per second.
            r=self.receiver['Receiver'](d,self.g,role,authorized,gid=GID)
            visible=P('/proc')/str(pid)/'root'/str(r.path).lstrip('/')
            need(inode(visible)==inode(r.path),'DIAG_ADAPTER_MOUNT_VISIBILITY')
            result=r.receive(pid,pin,timeout=5)
            need(snapshot_ok(result,role,self.g,pid),'DIAG_ADAPTER_SNAPSHOT')
            need(self.process(role)==(pid,pin) and inode(visible)==inode(r.path) and self.authority()==state,'DIAG_ADAPTER_POST_DRIFT')
            return result
        finally:
            # Never remove a substituted socket or stale generation. Close the
            # descriptor on failure; preserve pathname custody for owner review.
            if r is not None:
                try:r.close()
                finally:r.sock.close()
            need(self.authority()==state and meta(BASE,0,0,0o755)==base and meta(d,0,GID,0o710)==dp,'DIAG_ADAPTER_CLEANUP_DRIFT')
            d.rmdir()
