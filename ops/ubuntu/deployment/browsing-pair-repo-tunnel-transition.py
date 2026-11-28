"""Repo transport dependency transition, not a standalone controller.
Preserve the independent repo-mcp backend. No commands here; exact host
operations must be admitted independently. Never replay unknown requests.
"""
import copy,re
from pathlib import Path
TUNNEL='openai-repo-tunnel.service'
BACKEND='repo-mcp.service'
CONSOLE='console-mcp.service'
HOLD=Path('/etc/systemd/system/openai-repo-tunnel.service.d/95-maintenance-execution-hold.conf')
CLOSE_STEPS=('publish_hold','reload_hold','stop_transport')
OPEN_STEPS=('remove_hold','reload_original','start_transport','verify_transport')
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def digest(v):return type(v) is str and re.fullmatch('[a-f0-9]{64}',v) is not None
def render(g):
    need(type(g) is str and re.fullmatch('[a-f0-9]{32}',g),'REPO_TUNNEL_GENERATION')
    return ('# Console MCP maintenance generation '+g+'\n[Unit]\nConditionPathExists=!'+str(HOLD)+'\n').encode()
def validate_pin(p):
    need(type(p) is dict and set(p)=={'transport','backend','configSha256','outstandingSha256','replayDispositionSha256'},'REPO_TUNNEL_PIN')
    for name in ('transport','backend'):
        i=p[name];u=TUNNEL if name=='transport' else BACKEND
        need(type(i) is dict and set(i)=={'unit','invocation','pid','startTicks','bootId','cgroup'} and i['unit']==u and i['cgroup']=='/system.slice/'+u,'REPO_TUNNEL_IDENTITY')
        need(type(i['pid']) is int and i['pid']>0 and type(i['startTicks']) is str and i['startTicks'].isdecimal() and type(i['invocation']) is str and re.fullmatch('[a-f0-9]{32}',i['invocation']) and type(i['bootId']) is str,'REPO_TUNNEL_PROCESS_PIN')
    need(all(digest(p[k]) for k in ('configSha256','outstandingSha256','replayDispositionSha256')),'REPO_TUNNEL_EVIDENCE_PIN')
    need(p['transport']['pid']!=p['backend']['pid'] and p['transport']['bootId']==p['backend']['bootId'],'REPO_TUNNEL_INDEPENDENCE')
def progress(state,steps):
    p=state.get('repoTunnelProgress')
    if p is None:return None
    need(type(p) is dict and set(p)=={'schemaVersion','bindingSha256','generation','pin','closed','closeIntent','opened','openIntent'} and type(p['schemaVersion']) is int and p['schemaVersion']==1,'REPO_TUNNEL_PROGRESS')
    need(p['bindingSha256']==state['bindingSha256'] and p['generation']==state['binding']['checkpoint'].rsplit('-',1)[-1],'REPO_TUNNEL_PROGRESS_BINDING')
    validate_pin(p['pin'])
    for k,i,seq in [('closed','closeIntent',CLOSE_STEPS),('opened','openIntent',OPEN_STEPS)]:
        done=p[k];intent=p[i]
        need(type(done) is list and done==list(seq[:len(done)]) and len(done)<=len(seq),'REPO_TUNNEL_SEQUENCE')
        need(intent is None or len(done)<len(seq) and intent==seq[len(done)],'REPO_TUNNEL_INTENT')
    if p['opened'] or p['openIntent'] is not None:need(p['closed']==list(CLOSE_STEPS) and p['closeIntent'] is None and state['decision']=='committed' and state['direction']=='forward','REPO_TUNNEL_OPEN_BEFORE_DECISION')
    return p
class Transition:
    def __init__(self,b,g,journal,write,reg,validate,host):
        self.b=copy.deepcopy(b);self.g=g;self.journal=journal;self.write=write;self.reg=reg;self.validate=validate;self.host=host
        need(b.get('maintenanceBootstrap') is not None and b['checkpoint'].endswith('-'+g),'REPO_TUNNEL_BINDING')
        self.raw=render(g)
    def guard(self,phase):
        s=self.journal();self.validate(s,self.reg);progress(s,None)
        need(s['binding']==self.b and s['phase']=='pending' and s['direction']=='forward','REPO_TUNNEL_JOURNAL')
        if phase=='close':
            need(s['intent']=='quiesce' and s['decision'] is None,'REPO_TUNNEL_CLOSE_AUTHORITY')
        else:
            r=s.get('resumeProgress',{})
            need(s['intent']=='resume_ingress' and s['decision']=='committed' and r.get('intent')=='external_producers' and r.get('completed')==['unix_ingress','tcp_fence'],'REPO_TUNNEL_OPEN_AUTHORITY')
        need(self.host.verify_recovery_identity(self.b) is True and self.host.verify_repo_tunnel_job_authority(self.b,self.g,phase) is True and self.journal()==s,'REPO_TUNNEL_JOB_AUTHORITY')
        return s
    def persist(self,s,p,phase):
        need(self.guard(phase)==s,'REPO_TUNNEL_JOURNAL_DRIFT')
        n=copy.deepcopy(s);n['repoTunnelProgress']=copy.deepcopy(p)
        self.validate(n,self.reg);progress(n,None);self.write(n)
        need(self.journal()==n,'REPO_TUNNEL_DURABILITY')
        return n
    def transition(self,phase):
        s=self.guard(phase);p=progress(s,None)
        h=self.host
        if p is None:
            need(phase=='close','REPO_TUNNEL_MISSING_CLOSE')
            # Must preserve unknown outcomes independently before disconnect.
            # A queue snapshot or stopped transport is never a drain claim.
            pin=h.capture_repo_tunnel_transition(self.b,self.g)
            validate_pin(pin)
            need(pin['transport']['bootId']==self.b['maintenanceBootstrap']['bootId'],'REPO_TUNNEL_BOOT')
            need(h.verify_repo_backend_identity(self.b,self.g,pin['backend']) is True and h.verify_repo_unknown_outcomes_preserved(self.b,self.g,pin) is True,'REPO_TUNNEL_OUTSTANDING')
            p=dict(schemaVersion=1,bindingSha256=s['bindingSha256'],generation=self.g,pin=copy.deepcopy(pin),closed=[],closeIntent=None,opened=[],openIntent=None)
            s=self.persist(s,p,phase)
        p=copy.deepcopy(p);pin=p['pin']
        need(phase=='close' or p['closed']==list(CLOSE_STEPS) and p['closeIntent'] is None,'REPO_TUNNEL_INCOMPLETE_CLOSE')
        done,ik,steps=('closed','closeIntent',CLOSE_STEPS) if phase=='close' else ('opened','openIntent',OPEN_STEPS)
        def verify():
            need(self.guard(phase)==s,'REPO_TUNNEL_JOURNAL_DRIFT')
            need(h.verify_repo_backend_identity(self.b,self.g,pin['backend']) is True,'REPO_TUNNEL_BACKEND_DRIFT')
            need(h.verify_repo_unknown_outcomes_preserved(self.b,self.g,pin) is True,'REPO_TUNNEL_REPLAY_HOLD')
            if phase=='open':
                need(h.verify_selected_console_for_repo_tunnel(self.b,self.g) is True and h.verify_repo_transport_no_automatic_replay(self.b,self.g,pin) is True,'REPO_TUNNEL_RECONNECT_UNADMITTED')
            need(self.guard(phase)==s,'REPO_TUNNEL_JOURNAL_DRIFT')
        for step in steps[len(p[done]):]:
            verify()
            # Observation must distinguish before/after for the EXACT step,
            # including persistent file bytes and effective loaded unit state.
            observed=h.observe_repo_tunnel_step(self.b,self.g,step,pin,self.raw)
            need(observed in ('before','after'),'REPO_TUNNEL_STEP_DRIFT')
            if p[ik] is None:
                need(observed=='before','REPO_TUNNEL_UNRECORDED_EFFECT')
                p[ik]=step;s=self.persist(s,p,phase)
            need(p[ik]==step,'REPO_TUNNEL_INTENT_DRIFT')
            verify()
            observed=h.observe_repo_tunnel_step(self.b,self.g,step,pin,self.raw)
            need(observed in ('before','after'),'REPO_TUNNEL_STEP_DRIFT')
            if observed=='before':
                need(h.perform_repo_tunnel_step(self.b,self.g,step,pin,self.raw,copy.deepcopy(p)) is True,'REPO_TUNNEL_EFFECT:'+step)
            verify()
            need(h.observe_repo_tunnel_step(self.b,self.g,step,pin,self.raw)=='after','REPO_TUNNEL_POST:'+step)
            p[done].append(step);p[ik]=None;s=self.persist(s,p,phase)
        verify()
        if phase=='close':
            need(h.verify_repo_tunnel_stopped_held(self.b,self.g,pin,self.raw) is True,'REPO_TUNNEL_CLOSED_POST')
        else:
            need(h.verify_repo_tunnel_restored(self.b,self.g,pin) is True,'REPO_TUNNEL_OPEN_POST')
        return True
