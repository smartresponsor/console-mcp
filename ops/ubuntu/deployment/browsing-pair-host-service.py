"""Concrete fixed-scope systemd/file operations for the existing root controller.
No CLI. Authority must be backed by the existing lock and durable per-effect
intent. Trusted administrative actors must cooperate with that lock; this is
not protection against arbitrary root intervention.
"""
import hashlib,json,os,re,runpy,stat,subprocess,time,copy
from pathlib import Path
SYSTEM=Path('/etc/systemd/system')
CGROUP=Path('/sys/fs/cgroup/system.slice')
TIMER='console-mcp-watchdog.timer';WATCHDOG='console-mcp-watchdog.service'
PRODUCERS=('console-mcp-visible-worker.service','console-mcp-grants-web-worker.service','openai-repo-tunnel.service')
UNITS=PRODUCERS+(TIMER,WATCHDOG)
PROPERTIES=('LoadState','ActiveState','SubState','MainPID','InvocationID','ControlGroup','Job','NeedDaemonReload','FragmentPath','DropInPaths','KillMode','RequiredBy','BoundBy','ConsistsOf','PropagatesStopTo','ConflictedBy','TriggeredBy','Triggers','UpheldBy')
def need(v,msg):
    if not v:raise RuntimeError(msg)
def digest(raw):return hashlib.sha256(raw).hexdigest()
def run(args,timeout=10):
    p=subprocess.run(args,capture_output=True,text=True,timeout=timeout)
    need(p.returncode==0,'HOST_SERVICE_COMMAND_FAILED:'+args[0])
    return p.stdout
def show(unit):
    need(unit in UNITS,'HOST_SERVICE_SCOPE')
    raw=run(['/usr/bin/systemctl','show',unit,*['--property='+k for k in PROPERTIES]])
    return dict(l.split('=',1) for l in raw.splitlines() if '=' in l)
def conditions(unit):
    need(unit in UNITS,'HOST_SERVICE_SCOPE')
    # Active unit inventory remains available to the unprivileged observer.
    # All actual lifecycle operations run as root and must pin the unit on
    # the same D-Bus connection, including after it becomes inactive.
    if os.getuid()!=0 or os.geteuid()!=0:
        prefix=['/usr/bin/busctl','--system','--json=short']
        obj=json.loads(run(prefix+['call','org.freedesktop.systemd1','/org/freedesktop/systemd1','org.freedesktop.systemd1.Manager','GetUnit','s',unit]))
        need(obj['type']=='o' and len(obj['data'])==1 and obj['data'][0].startswith('/org/freedesktop/systemd1/unit/'),'HOST_SERVICE_DBUS_OBJECT')
        raw=json.loads(run(prefix+['get-property','org.freedesktop.systemd1',obj['data'][0],'org.freedesktop.systemd1.Unit','Conditions']))
        need(raw['type']=='a(sbbsi)' and type(raw['data']) is list,'HOST_SERVICE_CONDITIONS')
        rows=raw['data']
    else:
        import dbus
        bus=dbus.SystemBus(private=True)
        destination='org.freedesktop.systemd1'
        manager='/org/freedesktop/systemd1'
        interface=destination+'.Manager'
        ref=False
        def call(name):
            return bus.call_blocking(destination,manager,interface,name,'s',(unit,),timeout=5)
        try:
            # RefUnit loads and references the exact unit until UnrefUnit
            # or disconnect; no job is queued. Never fall back to a guess.
            call('RefUnit');ref=True
            path=call('GetUnit')
            need(isinstance(path,dbus.ObjectPath) and str(path).startswith(manager+'/unit/'),'HOST_SERVICE_DBUS_OBJECT')
            raw=bus.call_blocking(destination,path,'org.freedesktop.DBus.Properties','Get','ss',(destination+'.Unit','Conditions'),timeout=5)
            need(isinstance(raw,dbus.Array) and str(raw.signature)=='(sbbsi)','HOST_SERVICE_CONDITIONS')
            rows=[]
            for row in raw:
                need(isinstance(row,dbus.Struct) and len(row)==5 and isinstance(row[0],dbus.String) and isinstance(row[1],dbus.Boolean) and isinstance(row[2],dbus.Boolean) and isinstance(row[3],dbus.String) and isinstance(row[4],dbus.Int32),'HOST_SERVICE_CONDITION_SCHEMA')
                rows.append([str(row[0]),bool(row[1]),bool(row[2]),str(row[3]),int(row[4])])
        finally:
            try:
                if ref:call('UnrefUnit')
            finally:bus.close()
    out=[]
    for row in rows:
        need(type(row) is list and len(row)==5 and type(row[0]) is str and type(row[1]) is bool and type(row[2]) is bool and type(row[3]) is str and type(row[4]) is int,'HOST_SERVICE_CONDITION_SCHEMA')
        out.append(row[:4]) # last field is last evaluation result, not configuration
    return sorted(out)
def hold_path(unit):
    need(unit in UNITS,'HOST_SERVICE_SCOPE')
    return SYSTEM/(unit+'.d')/'95-maintenance-execution-hold.conf'
def hold_bytes(unit,g):
    need(type(g) is str and re.fullmatch('[a-f0-9]{32}',g),'HOST_SERVICE_GENERATION')
    return ('# Console MCP maintenance generation '+g+'\n[Unit]\nConditionPathExists=!'+str(hold_path(unit))+'\n').encode()
def protected_hash(p):
    for d in reversed(p.parents):
        s=d.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'HOST_SERVICE_CONFIG_PARENT')
    s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022 and s.st_size<=1024*1024,'HOST_SERVICE_CONFIG_MEMBER')
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_size,x.st_ctime_ns,x.st_mtime_ns)
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as fd:
        need(stamp(s)==stamp(os.fstat(fd.fileno())),'HOST_SERVICE_CONFIG_RACE')
        raw=fd.read(s.st_size+1)
        need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(fd.fileno()))==stamp(p.lstat()),'HOST_SERVICE_CONFIG_DRIFT')
    return digest(raw)
def config(unit,props,held):
    hp=str(hold_path(unit));fragment=props.get('FragmentPath')
    need(fragment==str(SYSTEM/unit),'HOST_SERVICE_FRAGMENT')
    paths=props.get('DropInPaths','').split()
    need((hp in paths)==held and len(paths)==len(set(paths)),'HOST_SERVICE_DROPINS')
    return {p:protected_hash(Path(p)) for p in sorted([fragment]+[p for p in paths if p!=hp])}
def empty(unit):
    p=CGROUP/unit
    try:
        s=p.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'HOST_SERVICE_CGROUP')
        data=dict(x.split() for x in (p/'cgroup.events').read_text().splitlines())
        return data.get('populated')=='0'
    except FileNotFoundError:
        return not os.path.lexists(p)
def safe_dependencies(unit,props):
    # Never stop a service that propagates stop into an unrelated unit.
    for key in ('RequiredBy','BoundBy','ConsistsOf','PropagatesStopTo','ConflictedBy','UpheldBy'):
        need(not props.get(key,''),'HOST_SERVICE_DEPENDENCY:'+key)
    need(props.get('Triggers','')==(WATCHDOG if unit==TIMER else ''),'HOST_SERVICE_TRIGGER')
    need(props.get('TriggeredBy','')==(TIMER if unit==WATCHDOG else ''),'HOST_SERVICE_TRIGGERED_BY')
    if unit!=TIMER:need(props.get('KillMode')=='control-group','HOST_SERVICE_KILL_MODE')
def module():
    p=Path(__file__).with_name('browsing-pair-publication.py')
    protected_hash(p)
    return runpy.run_path(str(p),run_name='host_service_publication')
class ServiceHost:
    def __init__(self,b,g,journal,validate,reg,authority):
        need(os.getuid()==os.geteuid()==0,'HOST_SERVICE_ROOT')
        self.b=copy.deepcopy(b);self.g=g;self.journal=journal;self.validate=validate;self.reg=reg;self.authority=authority;self.pub=module()
        need(b.get('maintenanceBootstrap') is not None and b['checkpoint'].endswith('-'+g),'HOST_SERVICE_BINDING')
    def guard(self,unit,action,pin):
        need(unit in UNITS and action in ('capture','publish','reload','stop','wait','remove','start','verify'),'HOST_SERVICE_SCOPE')
        s=self.journal();self.validate(s,self.reg)
        need(s['binding']==self.b and s['phase']=='pending','HOST_SERVICE_JOURNAL')
        need(Path('/proc/sys/kernel/random/boot_id').read_text().strip()==self.b['maintenanceBootstrap']['bootId'],'HOST_SERVICE_BOOT')
        need(self.authority(s,unit,action,copy.deepcopy(pin)) is True and self.journal()==s,'HOST_SERVICE_AUTHORITY')
        return s
    def observe(self,unit):
        p=show(unit)
        need(p.get('LoadState')=='loaded' and p.get('Job')=='' and p.get('NeedDaemonReload')=='no','HOST_SERVICE_UNSTABLE')
        safe_dependencies(unit,p)
        return p
    def capture(self,unit):
        s=self.guard(unit,'capture',None);p=self.observe(unit)
        need(not os.path.lexists(hold_path(unit)),'HOST_SERVICE_FOREIGN_HOLD')
        need(p.get('ActiveState') in ('active','inactive'),'HOST_SERVICE_BASELINE')
        pin=dict(unit=unit,active=p['ActiveState']=='active',invocation=p.get('InvocationID'),mainPid=p.get('MainPID','0'),config=config(unit,p,False),conditions=conditions(unit))
        need(self.observe(unit)==p and self.guard(unit,'capture',None)==s,'HOST_SERVICE_CAPTURE_DRIFT')
        return pin
    def read_hold(self,unit):
        a=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            try:d=self.pub['open_parent'](a,hold_path(unit),0)
            except RuntimeError as e:
                if str(e)=='PAIR_PUBLICATION_PARENT_MISSING':return None
                raise
            try:return self.pub['read_member'](d,hold_path(unit).name,0)
            finally:os.close(d)
        finally:os.close(a)
    def publish(self,unit,pin,present):
        action='publish' if present else 'remove';s=self.guard(unit,action,pin)
        need(pin['unit']==unit and type(present) is bool,'HOST_SERVICE_PIN')
        raw=hold_bytes(unit,self.g);old=self.read_hold(unit)
        need(old in (None,raw),'HOST_SERVICE_FOREIGN_HOLD')
        # Observe original or exact loaded held config, even after interrupted reload.
        p=show(unit);need(p.get('LoadState')=='loaded' and p.get('Job')=='','HOST_SERVICE_UNSTABLE')
        loaded=str(hold_path(unit)) in p.get('DropInPaths','').split()
        need(config(unit,p,loaded)==pin['config'],'HOST_SERVICE_CONFIG_DRIFT')
        a=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            try:d=self.pub['open_parent'](a,hold_path(unit),0,create=present)
            except RuntimeError as e:
                if not present and str(e)=='PAIR_PUBLICATION_PARENT_MISSING':return old is None
                raise
            try:
                need(self.guard(unit,action,pin)==s,'HOST_SERVICE_JOURNAL_DRIFT')
                self.pub['publish_one' if present else 'restore_one'](d,hold_path(unit).name,raw,self.g,0)
            finally:os.close(d)
        finally:os.close(a)
        need(self.read_hold(unit)==(raw if present else None) and self.guard(unit,action,pin)==s,'HOST_SERVICE_HOLD_POST')
        return True
    def reload(self,unit,pin):
        s=self.guard(unit,'reload',pin)
        run(['/usr/bin/systemctl','daemon-reload'],45)
        need(self.guard(unit,'reload',pin)==s,'HOST_SERVICE_RELOAD_DRIFT')
        return True
    def verify_config(self,unit,pin,held):
        p=self.observe(unit);need(pin['unit']==unit,'HOST_SERVICE_PIN')
        need(self.read_hold(unit)==(hold_bytes(unit,self.g) if held else None) and config(unit,p,held)==pin['config'],'HOST_SERVICE_CONFIG_DRIFT')
        expected=list(pin['conditions'])
        if held:expected.append(['ConditionPathExists',False,True,str(hold_path(unit))])
        need(conditions(unit)==sorted(expected),'HOST_SERVICE_EFFECTIVE_CONDITION')
        return p
    def stop(self,unit,pin):
        need(unit!=WATCHDOG,'HOST_SERVICE_WATCHDOG_NATURAL_COMPLETION')
        s=self.guard(unit,'stop',pin);p=self.verify_config(unit,pin,True)
        if p['ActiveState']!='inactive':
            need(pin['active'] is True and p.get('InvocationID')==pin['invocation'] and p.get('MainPID','0')==pin['mainPid'],'HOST_SERVICE_INVOCATION_DRIFT')
            need(self.guard(unit,'stop',pin)==s,'HOST_SERVICE_JOURNAL_DRIFT')
            run(['/usr/bin/systemctl','--job-mode=fail','stop',unit],110)
        return self.verify_stopped(unit,pin)
    def verify_stopped(self,unit,pin):
        s=self.guard(unit,'verify',pin);p=self.verify_config(unit,pin,True)
        need(p['ActiveState']=='inactive' and p.get('MainPID','0')=='0' and (unit==TIMER or empty(unit)),'HOST_SERVICE_NOT_STOPPED')
        need(self.guard(unit,'verify',pin)==s,'HOST_SERVICE_JOURNAL_DRIFT')
        return True
    def wait_watchdog(self,pin,timeout=100):
        s=self.guard(WATCHDOG,'wait',pin);end=time.monotonic()+timeout
        while True:
            p=self.verify_config(WATCHDOG,pin,True)
            if p['ActiveState']=='inactive':return self.verify_stopped(WATCHDOG,pin)
            need(time.monotonic()<end and self.guard(WATCHDOG,'wait',pin)==s,'HOST_SERVICE_WATCHDOG_TIMEOUT')
            time.sleep(.2)
    def start(self,unit,pin):
        # The caller must independently prove no-replay and selected-runtime
        # readiness before granting this per-unit durable release intent.
        need(unit!=WATCHDOG and pin['active'] is True,'HOST_SERVICE_START_SCOPE')
        s=self.guard(unit,'start',pin);p=self.verify_config(unit,pin,False)
        if p['ActiveState']=='inactive':
            need(unit==TIMER or empty(unit),'HOST_SERVICE_RESIDUAL_CGROUP')
            need(self.guard(unit,'start',pin)==s,'HOST_SERVICE_JOURNAL_DRIFT')
            run(['/usr/bin/systemctl','--job-mode=fail','start',unit],110)
        else:
            # Recovery must verify a previously started invocation independently.
            need(self.authority(s,unit,'verify',copy.deepcopy(pin)) is True,'HOST_SERVICE_RECOVERY_START_UNVERIFIED')
        p=self.verify_config(unit,pin,False)
        need(p['ActiveState']=='active' and (unit==TIMER or int(p['MainPID'])>0) and self.guard(unit,'start',pin)==s,'HOST_SERVICE_START_POST')
        return True
