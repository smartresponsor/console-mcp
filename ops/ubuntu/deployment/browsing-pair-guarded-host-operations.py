import os,runpy,stat
from pathlib import Path
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def load(name):
    p=Path(__file__).with_name(name);s=p.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'GUARDED_HOST_OPERATOR')
    return runpy.run_path(str(p),run_name='guarded_host_dependency')
class GuardedOperations:
    def __init__(self,b,g,reg,journal,write,validate,host,deploy,show):
        need(os.getuid()==os.geteuid()==0,'GUARDED_HOST_ROOT')
        self.b=b;self.g=g;self.host=host;self.journal=journal;self.reg=reg;self.validate=validate
        self.switch=load('browsing-pair-runtime-switch.py')['RuntimeSwitch'](b,g,reg,journal,validate,host,deploy,show)
        self.files=load('browsing-pair-host-files.py')['FileLifecycle'](b,reg,journal,validate,host,self.switch.console,self.switch.browsing)
        self.producers=load('browsing-pair-producer-transition.py')['Transition'](b,g,journal,write,reg,validate,host)
        self.startup=load('browsing-pair-startup-transition.py')
        self.resume=load('browsing-pair-resume.py')
        self.write=write
    def same(self,b,g):
        need(b==self.b and g==self.g,'GUARDED_HOST_BINDING')
    def verify_guarded_pair_publication_for_recovery(self,b,g):
        self.same(b,g)
        self.files.m['publication']['check_plan'](self.files.rendered,b['plan'],g)
        fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:self.files.m['publication']['preflight'](fd,self.files.rendered,g,0)
        finally:os.close(fd)
        return True
    def quiesce_guarded_producers(self,g,b):
        self.same(b,g)
        # The incumbent lacks an ingress guard: external kernel fencing is
        # established independently before any producer disconnect.
        need(self.host.verify_cold_tcp_fence(b,g) is True and self.host.verify_unix_startup_marker(b,g) is True,'GUARDED_HOST_COLD_BOUNDARY')
        need(self.host.verify_maintenance_unix_custody(b,g) is True,'GUARDED_HOST_UNIX_CUSTODY')
        return self.producers.transition('close')
    def verify_guarded_rollback(self,b):
        self.same(b,self.g);self.switch.verify_bridge();return True
    def verify_guarded_rollback_unix_guard(self,b,g):
        self.same(b,g);self.switch.verify_bridge();return True
    def start_drained_worker(self,b,g):
        self.same(b,g);return self.switch.start_worker()
    def switch_console(self,b,g,forward):
        self.same(b,g);need(forward is True,'GUARDED_HOST_SWITCH_DIRECTION')
        return self.switch.start_console('forward')
    def prepare_guarded_rollback_startup(self,b,g):
        self.same(b,g)
        return self.host.prepare_guarded_rollback_startup(b,g)
    def start_guarded_rollback(self,b,g):
        self.same(b,g);return self.switch.start_console('rollback')
    def verify_guarded_rollback_runtime(self,b,g):
        self.same(b,g);pid=self.switch.verify_console('rollback')
        m=load('browsing-pair-diagnostic-host.py')
        witness=m['DiagnosticWitness'](b,g,self.journal,self.reg,self.validate,self.host,self.switch.bridge,self.switch.verify_bridge(),self.switch.show,rollback=True)
        return witness.probe('console',pid).get('drained') is True
    def resume_maintenance_ingress(self,b,g):
        self.same(b,g)
        return self.resume['execute'](self.journal,self.write,self.reg,self.validate,b,g,self.host)
    def release_external_producers(self,b,g):
        self.same(b,g);return self.producers.transition('open')
