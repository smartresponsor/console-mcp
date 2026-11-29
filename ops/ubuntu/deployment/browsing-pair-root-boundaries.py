"""Concrete kernel/marker custody in the existing root deployment session.
Independent namespace, descriptor and producer witnesses remain mandatory.
No standalone entrypoint; no generic root bypass.
"""
import copy,os,re,runpy,stat
from pathlib import Path
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
class RootBoundaries:
    def __init__(self,session,b,cut,host,files,modules):
        need(os.getuid()==os.geteuid()==0,'ROOT_BOUNDARY_UID')
        self.session=session;self.b=copy.deepcopy(b);self.g=b['checkpoint'].rsplit('-',1)[-1]
        self.cut=cut;self.host=host;self.files=files;self.m=modules
        self.raw=session.pin_member('maintenance-plan-'+self.g+'.json',b['maintenanceBootstrap']['externalFencePlanSha256'])
        plan=modules['session']['decode'](self.raw)
        need(plan['inventory']['bootId']==b['maintenanceBootstrap']['bootId'],'ROOT_BOUNDARY_BOOT')
        baseline=plan['plan']['unix'].get('directoryBaseline')
        U=modules['unix']
        need(type(baseline) is dict and set(baseline)==set(U['PATHS']),'ROOT_BOUNDARY_BASELINE_REQUIRED')
        for p,v in baseline.items():
            need(type(v) is dict and set(v)=={'dev','ino','uid','gid','mode'} and all(type(x) is int for x in v.values()) and v['dev']>=0 and v['ino']>0 and (v['uid'],v['gid'],v['mode'])==(993,1001,0o710),'ROOT_BOUNDARY_BASELINE')
        self.baseline=copy.deepcopy(baseline)
        self.tcp=modules['tcp']['ColdFence'](b,self.g,self.raw,self.tcp_authority)
    def same(self,b,g):
        need(b==self.b and g==self.g,'ROOT_BOUNDARY_BINDING')
    def state(self):
        s=self.session.read();self.cut['validate'](s,self.session.reg)
        need(s['binding']==self.b and s['phase']=='pending','ROOT_BOUNDARY_JOURNAL')
        need(self.host.verify_recovery_identity(self.b) is True and self.session.read()==s,'ROOT_BOUNDARY_AUTHORITY')
        return s
    def tcp_authority(self,b,g):
        self.same(b,g);self.state();return True
    def unix_authority(self,g,action,baseline):
        self.same(self.b,g);s=self.state()
        need(baseline==self.baseline,'ROOT_BOUNDARY_UNIX_PIN')
        if action=='close':need(s['intent']=='quiesce' and s['decision'] is None,'ROOT_BOUNDARY_UNIX_CLOSE')
        elif action=='restore':need(s['decision'] is None and (s['direction'],s['intent']) in (('forward','restart_console'),('rollback','restart_legacy')),'ROOT_BOUNDARY_UNIX_RESTORE')
        elif action!='verify':raise RuntimeError('ROOT_BOUNDARY_UNIX_ACTION')
        return True
    def with_unix(self,callback):
        fd=os.open('/run',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            f=self.m['unix']['DirectoryFence'](fd,self.baseline,self.g,self.unix_authority)
            return callback(f)
        finally:os.close(fd)
    def preflight(self):
        # Read-only baseline; no current paired journal exists yet.
        self.session.guard()
        need(self.host.verify_external_quiescence_contract(self.b) is True,'ROOT_BOUNDARY_EXTERNAL_CONTRACT')
        fd=os.open('/run',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:need(self.m['unix']['capture'](fd)==self.baseline,'ROOT_BOUNDARY_BASELINE_DRIFT')
        finally:os.close(fd)
        boot,ns,host=self.m['tcp']['identity']()
        need(boot==self.b['maintenanceBootstrap']['bootId'] and ns==host,'ROOT_BOUNDARY_NAMESPACE')
        self.session.guard();return True
    def close(self,g):
        self.same(self.b,g);s=self.state()
        need(s['intent']=='quiesce' and s['decision'] is None,'ROOT_BOUNDARY_CLOSE_INTENT')
        need(self.host.verify_maintenance_authority(self.b) is True,'ROOT_BOUNDARY_APPROVAL')
        need(self.files.close_ingress(g) is True,'ROOT_BOUNDARY_MARKER')
        pin=self.tcp.close()
        need(self.tcp.verify(pin) is True and self.session.read()==s,'ROOT_BOUNDARY_TCP_POST')
        need(self.with_unix(lambda f:f.close()) is True,'ROOT_BOUNDARY_UNIX_CLOSE')
        need(self.files.marker_verify(self.b,g) is True and self.session.read()==s,'ROOT_BOUNDARY_CLOSE_DRIFT')
        return True
    def verify_cold_tcp_fence(self,b,g):
        self.same(b,g);s=self.state()
        pin=self.tcp.snapshot()
        expected=(s.get('resumeProgress') or {}).get('evidence',{}).get('coldFenceSha256')
        if expected is not None:need(pin==expected,'ROOT_BOUNDARY_TCP_PIN')
        need(self.tcp.verify(pin) is True and self.session.read()==s,'ROOT_BOUNDARY_TCP_DRIFT')
        return True
    def verify_maintenance_unix_custody(self,b,g):
        self.same(b,g);s=self.state()
        need(self.with_unix(lambda f:f.verify()) is True and self.session.read()==s,'ROOT_BOUNDARY_UNIX_DRIFT')
        return True
    def verify_predecision_unix_exclusion(self,b,g):
        self.same(b,g);s=self.state()
        need(s['decision'] is None,'ROOT_BOUNDARY_PREDECISION')
        observed=self.with_unix(lambda f:f.observation())
        if observed=='closed':
            need(self.verify_maintenance_unix_custody(b,g) is True,'ROOT_BOUNDARY_CLOSED_CUSTODY')
        elif observed=='original':
            # Only the durable startup step can transfer directory custody.
            # After transfer, the immutable request marker and exact runtime
            # guard replace DAC exclusion. Never accept a partial transfer.
            step='restart_console' if s['direction']=='forward' else 'restart_legacy'
            need(s['intent']==step or step in s['completed'],'ROOT_BOUNDARY_UNAUTHORIZED_TRANSFER')
            need(self.host.verify_replay_hold(g,b) is True,'ROOT_BOUNDARY_TRANSFER_REPLAY')
            if s['intent']==step:
                need(self.host.verify_no_old_unix_descriptors(b,g,s['direction']) is True,'ROOT_BOUNDARY_TRANSFER_DESCRIPTORS')
            else:
                need(self.host.ops.switch.verify_console(s['direction'])>0,'ROOT_BOUNDARY_TRANSFER_RUNTIME')
            if s['direction']=='forward':
                need(self.host.verify_candidate_unix_guard(b,g) is True,'ROOT_BOUNDARY_TRANSFER_GUARD')
            else:
                need(self.host.verify_guarded_rollback(b) is True and self.host.verify_guarded_rollback_unix_guard(b,g) is True,'ROOT_BOUNDARY_TRANSFER_GUARD')
        else:raise RuntimeError('ROOT_BOUNDARY_PARTIAL_UNIX_TRANSFER')
        need(self.files.marker_verify(b,g) is True and self.session.read()==s,'ROOT_BOUNDARY_TRANSFER_DRIFT')
        return True
    def transfer(self,b,g,direction):
        self.same(b,g)
        return self.with_unix(lambda f:self.m['startup']['transfer'](self.session.read,self.session.reg,self.cut['validate'],g,b,direction,f,self.host))
    def marker(self,b,g):
        self.same(b,g);return self.files.marker_verify(b,g)
    def replay(self,g,b):
        self.same(b,g);return self.files.replay_verify(g,b)
    def observe_kernel_boundaries(self,b,g):
        self.same(b,g);s=self.state()
        m=self.files.m['ingress'];fd=m['open_production_parent']()
        try:current=m['read'](fd,0)
        finally:os.close(fd)
        need(current in (None,g),'ROOT_BOUNDARY_FOREIGN_MARKER')
        tables=[x for x in self.tcp.inventory() if x.get('name','').startswith('cmcp_maintenance_')]
        name=self.m['tcp']['table'](g)
        need(not tables or len(tables)==1 and tables[0].get('name')==name and tables[0].get('family')=='inet','ROOT_BOUNDARY_FOREIGN_TCP')
        if tables:
            pin=self.tcp.snapshot()
            expected=(s.get('resumeProgress') or {}).get('evidence',{}).get('coldFenceSha256')
            need(expected is None or pin==expected,'ROOT_BOUNDARY_TCP_PIN')
        need(self.session.read()==s,'ROOT_BOUNDARY_OBSERVATION_DRIFT')
        return {'unix_ingress':'closed' if current==g else 'open','tcp_fence':'closed' if tables else 'open'}
    def resume_authority(self,b,g,step,e,p):
        self.same(b,g);s=self.state();r=s.get('resumeProgress')
        need(s['intent']=='resume_ingress' and s['decision']==('committed' if s['direction']=='forward' else 'rolled_back') and r==p and r['intent']==step and r['evidence']==e,'ROOT_BOUNDARY_RESUME_INTENT')
        need(self.host.verify_resume_identity(b,g,e) is True and self.host.verify_resume_custody(b,g,e,p) is True and self.session.read()==s,'ROOT_BOUNDARY_RESUME_WITNESS')
        return s
    def release(self,b,g,step,e,p):
        s=self.resume_authority(b,g,step,e,p)
        if step=='unix_ingress':
            m=self.files.m['ingress']
            def selected(binding,generation,direction):
                return binding==b and generation==g and direction==s['direction'] and self.resume_authority(b,g,step,e,p)==s
            return m['reopen_production'](g,self.session.read,self.session.reg,self.cut['validate'],selected)
        if step=='tcp_fence':
            def authorized(binding,generation):
                return binding==b and generation==g and self.resume_authority(b,g,step,e,p)==s
            # The outer resume engine observes exact before/after. It calls
            # release only in the closed state, never deletes a missing table.
            return self.tcp.release(e['coldFenceSha256'],authorized)
        if step=='external_producers':return self.host.release_external_producers(b,g)
        raise RuntimeError('ROOT_BOUNDARY_RESUME_SCOPE')
