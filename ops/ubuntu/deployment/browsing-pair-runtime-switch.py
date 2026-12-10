"""Fixed-scope actual Console/worker start and guarded rollback selection.
Runs inside the existing root deployment lock and durable intent only.
No entrypoint, independent transaction, or admission grant.
"""
import copy,hashlib,os,re,runpy,stat,subprocess,time
from pathlib import Path
UNIT='console-mcp.service';WORKER='browser-mcp-worker.service'
LIVE=Path('/home/alex/smartresponse/mcp/console-mcp')
BASE=Path('/opt/console-mcp-deploy')
DROP=Path('/etc/systemd/system/console-mcp.service.d/90-versioned-runtime.conf')
CGROUP=Path('/sys/fs/cgroup/system.slice')
STARTUP_WAIT_SECONDS=60
STARTUP_POLL_SECONDS=0.25
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def module(name):
    p=Path(__file__).with_name(name);s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'SWITCH_OPERATOR')
    return runpy.run_path(str(p),run_name='runtime_switch_dependency')
def read_root(p):
    s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022 and s.st_size<=65536,'SWITCH_OVERRIDE_CUSTODY')
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_uid,x.st_mode,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        need(stamp(s)==stamp(os.fstat(f.fileno())),'SWITCH_OVERRIDE_RACE')
        raw=f.read(s.st_size+1)
        need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(f.fileno()))==stamp(p.lstat()),'SWITCH_OVERRIDE_DRIFT')
        return raw
def empty(unit):
    need(unit in (UNIT,WORKER),'SWITCH_UNIT_SCOPE')
    p=CGROUP/unit
    try:
        s=p.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'SWITCH_CGROUP_CUSTODY')
        v=dict(x.split() for x in (p/'cgroup.events').read_text().splitlines())
        return v.get('populated')=='0'
    except FileNotFoundError:return not os.path.lexists(p)
class RuntimeSwitch:
    def __init__(self,b,g,reg,journal,validate,host,deploy,show,*,modules=None):
        need(os.getuid()==os.geteuid()==0,'SWITCH_ROOT')
        self.b=copy.deepcopy(b);self.g=g;self.reg=reg;self.journal=journal;self.validate=validate;self.host=host;self.deploy=deploy;self.show=show
        need(b.get('guardedRollback') is not None and b['checkpoint'].endswith('-'+g),'SWITCH_BINDING')
        self.m=modules if modules is not None else {k:module(n) for k,n in [('bridge','browsing-pair-guarded-rollback.py'),('live','browsing-pair-live-witness.py'),('checkpoint','browsing-pair-checkpoint.py'),('runtime','browsing-pair-runtime.py')]}
        self.checkpoint=BASE/'checkpoints'/b['checkpoint']
        self.console=deploy['release'](reg,'candidate')
        self.bridge=deploy['release']({'bridge':b['guardedRollback']['sourceSHA']},'bridge')
        self.browsing=BASE/'browsing-releases'/b['pair']['consoleSHA']/b['pair']['browsingSHA']
    def guard(self,direction,step):
        s=self.journal();self.validate(s,self.reg)
        need(s['binding']==self.b and s['phase']=='pending' and s['direction']==direction and s['intent']==step and s['decision'] is None,'SWITCH_INTENT')
        need(self.host.verify_recovery_identity(self.b) is True and self.host.assert_excluded(self.g,self.b) is True and self.journal()==s,'SWITCH_AUTHORITY')
        return s
    def verify_bridge(self):
        return self.m['bridge']['verify_tree'](self.b['guardedRollback'],self.bridge,self.deploy['verify'],self.deploy['pair_required'],self.host.verify_guarded_rollback_admission)
    def target(self,direction):
        if direction=='forward':
            tree=self.console;manifest=self.deploy['verify'](tree)
            need(tree.name==self.b['sourceSHA']==manifest['sourceCommit'],'SWITCH_CANDIDATE')
            need(self.deploy['check_pair_generation'](tree,self.reg)==self.b['pair'],'SWITCH_PAIR')
        else:
            need(direction=='rollback','SWITCH_DIRECTION');tree=self.bridge;manifest=self.verify_bridge()
        return tree,manifest
    def override(self,tree):
        return self.deploy['override'](tree,self.deploy['preservation_admission'](tree))
    def selected_guard_pin(self,tree,manifest):
        guards=self.m['bridge']['GUARDS']
        need(all(type(manifest['files'].get(k)) is str and re.fullmatch('[a-f0-9]{64}',manifest['files'][k]) for k in guards),'SWITCH_GUARD_FILES')
        return {'sourceSHA':tree.name,'guardHashes':{k:manifest['files'][k] for k in guards}}
    def verify_console(self,direction):
        tree,manifest=self.target(direction);pin=self.selected_guard_pin(tree,manifest)
        live=self.m['live'];pid=live['unit_pid'](self.show,UNIT);before=live['proc_identity'](pid)
        need(read_root(DROP)==self.override(tree),'SWITCH_OVERRIDE_SELECTED')
        need(self.show(UNIT,'NeedDaemonReload')=='no' and self.show(UNIT,'Job')=='','SWITCH_UNIT_UNSTABLE')
        need(self.m['bridge']['verify_loaded'](pin,tree,manifest,pid,LIVE,live['proc_identity'],live['module_hash']) is True,'SWITCH_LOADED_GUARDS')
        if direction=='rollback' and self.b['plan'].get('schemaVersion')==2:
            need(self.m['runtime']['incumbent_lease'](pid,self.b['plan']['baseline']['leaseRootIdentity']) is True,'SWITCH_ROLLBACK_LEASE_CONTINUITY')
        need(live['listener_pid'](3334)==pid and live['unit_pid'](self.show,UNIT)==pid and live['proc_identity'](pid)==before,'SWITCH_CONSOLE_IDENTITY')
        return pid
    def wait_for_started_listener(self,unit,port,verify):
        """Wait only for an absent listener, never for a failed witness."""
        need((unit,port) in ((UNIT,3334),(WORKER,8791)),'SWITCH_STARTUP_SCOPE')
        live=self.m['live']
        deadline=time.monotonic()+STARTUP_WAIT_SECONDS
        pid=live['unit_pid'](self.show,unit)
        ticks=live['startup_ticks'](pid)

        def same_process():
            need(live['unit_pid'](self.show,unit)==pid and live['startup_ticks'](pid)==ticks,
                 'SWITCH_STARTUP_PROCESS_DRIFT')

        while True:
            same_process()
            need(time.monotonic()<deadline,'SWITCH_STARTUP_LISTENER_TIMEOUT')
            listener=live['listener_pid'](port,allow_absent=True)
            same_process()
            need(time.monotonic()<deadline,'SWITCH_STARTUP_LISTENER_TIMEOUT')
            if listener is not None:
                need(listener==pid,'SWITCH_STARTUP_FOREIGN_LISTENER')
                need(verify()==pid,'SWITCH_STARTUP_VERIFIED_PID')
                same_process()
                return pid
            time.sleep(min(STARTUP_POLL_SECONDS,max(0,deadline-time.monotonic())))

    def start_console(self,direction):
        step='restart_console' if direction=='forward' else 'restart_legacy'
        s=self.guard(direction,step);tree,manifest=self.target(direction)
        need(self.host.verify_no_old_unix_descriptors(self.b,self.g,direction) is True,'SWITCH_OLD_DESCRIPTORS')
        need(self.host.verify_unix_startup_marker(self.b,self.g) is True and self.host.verify_replay_hold(self.g,self.b) is True,'SWITCH_STARTUP_HOLD')
        need(self.m['checkpoint']['verify'](self.checkpoint,self.b['checkpoint'],self.b['checkpointManifestSha256']) is True,'SWITCH_CHECKPOINT')
        wanted=self.override(tree);old=read_root(self.checkpoint/'dropins'/DROP.name);current=read_root(DROP)
        allowed=(old,wanted)
        if direction=='rollback':allowed+=(self.override(self.console),)
        need(current in allowed,'SWITCH_FOREIGN_OVERRIDE')
        if self.show(UNIT,'ActiveState')=='active':
            # Recovery after completed start: no restart, no republish.
            need(current==wanted and self.wait_for_started_listener(UNIT,3334,lambda:self.verify_console(direction))>0 and self.guard(direction,step)==s,'SWITCH_ACTIVE_RUNTIME_DRIFT')
            return True
        need(self.show(UNIT,'ActiveState')=='inactive' and self.show(UNIT,'MainPID')=='0' and self.show(UNIT,'Job')=='' and empty(UNIT),'SWITCH_CONSOLE_NOT_ABSENT')
        need(self.guard(direction,step)==s,'SWITCH_JOURNAL_DRIFT')
        if current!=wanted:self.deploy['atomic'](DROP,wanted,0o644)
        need(read_root(DROP)==wanted and self.guard(direction,step)==s,'SWITCH_OVERRIDE_POST')
        self.deploy['ctl']('daemon-reload')
        need(self.show(UNIT,'NeedDaemonReload')=='no' and self.show(UNIT,'ActiveState')=='inactive' and self.show(UNIT,'Job')=='' and empty(UNIT),'SWITCH_PRESTART_DRIFT')
        need(self.guard(direction,step)==s,'SWITCH_JOURNAL_DRIFT')
        self.deploy['ctl']('start',UNIT)
        need(self.wait_for_started_listener(UNIT,3334,lambda:self.verify_console(direction))>0 and self.guard(direction,step)==s,'SWITCH_START_POST')
        return True
    def verify_worker(self):
        live=self.m['live'];pid=live['unit_pid'](self.show,WORKER)
        pair=self.b['pair'];before=live['proc_identity'](pid)
        w=live['proc_snapshot'](pid,self.console,self.browsing,True,worker_source=pair.get('workerSource','browsing'))
        env=w['env']
        need(w['workerSha256']==pair['workerSha256'] and w['lockModuleSha256']==pair['leaseModuleSha256'],'SWITCH_WORKER_MODULE')
        need(w['argv']==['/usr/bin/node',str(self.m['runtime']['worker_entrypoint'](self.console,self.browsing,pair))],'SWITCH_WORKER_ENTRYPOINT')
        need(env.get('BROWSER_MCP_CONSOLE_ROOT')==str(self.console) and env.get('CONSOLE_MCP_VISIBLE_OS_LEASES')=='required' and env.get('CONSOLE_MCP_VISIBLE_LEASE_ROOT')=='/run/console-mcp-browser-leases','SWITCH_WORKER_ENV')
        need(live['listener_pid'](8791)==pid and live['unit_pid'](self.show,WORKER)==pid and live['proc_identity'](pid)==before,'SWITCH_WORKER_IDENTITY')
        return pid
    def absent(self,unit):
        need(unit in (UNIT,WORKER),'SWITCH_UNIT_SCOPE')
        need(self.show(unit,'ActiveState')=='inactive' and self.show(unit,'MainPID')=='0' and self.show(unit,'Job')=='' and empty(unit),'SWITCH_UNIT_NOT_ABSENT')
        return True
    def verify_legacy_absent(self):
        need(self.absent(UNIT),'SWITCH_CONSOLE_NOT_ABSENT')
        pid=self.b['maintenanceBootstrap']['incumbentPid']
        p=Path('/proc')/str(pid)
        try:raw=(p/'stat').read_text()
        except FileNotFoundError:return True
        fields=raw[raw.rfind(')')+2:].split()
        need(fields[19]!=self.b['maintenanceBootstrap']['incumbentStartTicks'],'SWITCH_INCUMBENT_STILL_PRESENT')
        return True
    def verify_incumbent(self):
        m=self.b['maintenanceBootstrap'];live=self.m['live']
        pid=live['unit_pid'](self.show,UNIT)
        need(pid==m['incumbentPid'],'SWITCH_INCUMBENT_PID')
        identity=live['proc_identity'](pid)
        need(identity[0]==m['incumbentStartTicks'] and identity[2].strip()=='0::/system.slice/'+UNIT,'SWITCH_INCUMBENT_IDENTITY')
        tree=self.deploy['release'](self.reg,'rollback');manifest=self.deploy['verify'](tree)
        need(manifest['sourceCommit']==m['incumbentSHA'],'SWITCH_INCUMBENT_RELEASE')
        entry=tree/'dist/index.js';loaded=Path('/proc')/str(pid)/'root'/str(LIVE/'dist/index.js').lstrip('/')
        a=entry.stat();b=loaded.stat()
        need((a.st_dev,a.st_ino)==(b.st_dev,b.st_ino) and live['module_hash'](Path('/proc')/str(pid)/'root',LIVE/'dist/index.js')==manifest['files']['dist/index.js'],'SWITCH_INCUMBENT_ENTRY')
        need(read_root(DROP)==read_root(self.checkpoint/'dropins'/DROP.name),'SWITCH_INCUMBENT_OVERRIDE')
        need(live['unit_pid'](self.show,UNIT)==pid and live['proc_identity'](pid)==identity,'SWITCH_INCUMBENT_DRIFT')
        return pid
    def stop_legacy(self):
        s=self.journal();self.validate(s,self.reg)
        need(s['binding']==self.b and s['direction'] in ('forward','rollback') and s['phase']=='pending' and s['intent']=='quiesce' and s['decision'] is None,'SWITCH_LEGACY_STOP_INTENT')
        def authority():
            need(self.journal()==s and self.host.verify_recovery_identity(self.b) is True and self.host.assert_external_excluded(self.g,self.b) is True and self.host.verify_replay_hold(self.g,self.b) is True and self.journal()==s,'SWITCH_LEGACY_STOP_AUTHORITY')
        authority()
        if self.show(UNIT,'ActiveState')=='inactive':return self.verify_legacy_absent()
        pid=self.verify_incumbent()
        need(self.show(UNIT,'Job')=='' and self.show(UNIT,'NeedDaemonReload')=='no','SWITCH_LEGACY_JOB')
        authority();need(self.verify_incumbent()==pid,'SWITCH_INCUMBENT_DRIFT')
        self.deploy['ctl']('--job-mode=fail','stop',UNIT)
        authority()
        return self.verify_legacy_absent()
    def stop_recovery_console(self):
        s=self.journal();self.validate(s,self.reg)
        need(s['binding']==self.b and s['direction']=='rollback' and s['phase']=='pending' and s['intent']=='quiesce' and s['decision'] is None,'SWITCH_RECOVERY_STOP_INTENT')
        def authority():
            need(self.journal()==s and self.host.verify_recovery_identity(self.b) is True and self.host.assert_external_excluded(self.g,self.b) is True and self.host.verify_replay_hold(self.g,self.b) is True and self.journal()==s,'SWITCH_RECOVERY_STOP_AUTHORITY')
        authority()
        if self.show(UNIT,'ActiveState')=='inactive':return self.verify_legacy_absent()
        pid=self.m['live']['unit_pid'](self.show,UNIT)
        if pid==self.b['maintenanceBootstrap']['incumbentPid']:
            # Exact original identity, not just a PID match.
            return self.stop_legacy()
        prior=s.get('forwardEvidence') or {}
        need('restart_console' in prior.get('completed',[]) or prior.get('intent')=='restart_console','SWITCH_RECOVERY_UNRECORDED_CONSOLE')
        need(self.verify_console('forward')==pid,'SWITCH_RECOVERY_CANDIDATE')
        authority()
        need(self.verify_console('forward')==pid,'SWITCH_RECOVERY_CANDIDATE_DRIFT')
        self.deploy['ctl']('--job-mode=fail','stop',UNIT)
        authority()
        return self.verify_legacy_absent()
    def stop_worker(self):
        s=self.guard('rollback','stop_worker')
        if self.show(WORKER,'ActiveState')=='inactive':return self.absent(WORKER)
        pid=self.verify_worker()
        need(self.show(WORKER,'Job')=='' and self.show(WORKER,'NeedDaemonReload')=='no','SWITCH_WORKER_JOB')
        need(self.guard('rollback','stop_worker')==s and self.verify_worker()==pid,'SWITCH_WORKER_DRIFT')
        self.deploy['ctl']('--job-mode=fail','stop',WORKER)
        need(self.absent(WORKER) and self.guard('rollback','stop_worker')==s,'SWITCH_WORKER_STOP_POST')
        return True
    def start_worker(self):
        s=self.guard('forward','start_worker')
        need(self.host.verify_worker_startup_exclusion(self.b) is True and self.host.verify_unix_startup_marker(self.b,self.g) is True,'SWITCH_WORKER_STARTUP')
        if self.show(WORKER,'ActiveState')=='active':
            need(self.wait_for_started_listener(WORKER,8791,self.verify_worker)>0 and self.guard('forward','start_worker')==s,'SWITCH_WORKER_RECOVERY')
            return True
        need(self.show(WORKER,'ActiveState')=='inactive' and self.show(WORKER,'MainPID')=='0' and self.show(WORKER,'Job')=='' and self.show(WORKER,'NeedDaemonReload')=='no' and empty(WORKER),'SWITCH_WORKER_NOT_ABSENT')
        need(self.guard('forward','start_worker')==s,'SWITCH_JOURNAL_DRIFT')
        self.deploy['ctl']('start',WORKER)
        need(self.wait_for_started_listener(WORKER,8791,self.verify_worker)>0 and self.guard('forward','start_worker')==s,'SWITCH_WORKER_START_POST')
        return True
