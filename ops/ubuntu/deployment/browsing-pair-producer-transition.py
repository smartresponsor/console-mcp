"""One durable auxiliary-service transition for guarded maintenance.
Uses the existing root deployment journal and native ServiceHost.
No new controller, service, lock, CLI, or independent journal.
"""
import copy,os,re,runpy
from pathlib import Path
TIMER='console-mcp-watchdog.timer';WATCHDOG='console-mcp-watchdog.service'
VISIBLE='console-mcp-visible-worker.service';GRANTS='console-mcp-grants-web-worker.service';REPO='openai-repo-tunnel.service'
UNITS=(TIMER,WATCHDOG,VISIBLE,GRANTS,REPO)
# Timer cannot schedule new work; watchdog finishes naturally.
CLOSE=tuple(u+':'+a for u in UNITS for a in ('publish','reload','wait' if u==WATCHDOG else 'stop'))
# Watchdog configuration is restored before enabling its timer, last.
OPEN=tuple(u+':'+a for u in (VISIBLE,GRANTS,REPO,WATCHDOG,TIMER) for a in ('remove','reload','restore'))
FIELD='producerProgress'
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def digest(v):return type(v) is str and re.fullmatch('[0-9a-f]{64}',v) is not None
def validate_pin(u,p):
    need(type(p) is dict and set(p)=={'unit','active','invocation','mainPid','config','conditions'} and p['unit']==u,'PRODUCER_PIN')
    need(type(p['active']) is bool and type(p['invocation']) is str and re.fullmatch('[a-f0-9]{32}',p['invocation']) and type(p['mainPid']) is str and p['mainPid'].isdecimal(),'PRODUCER_PIN_IDENTITY')
    need(u==WATCHDOG or p['active'] is True,'PRODUCER_BASELINE_ACTIVE')
    need(u in (TIMER,WATCHDOG) or int(p['mainPid'])>0,'PRODUCER_BASELINE_PID')
    need(u!=WATCHDOG or p['active'] is False and p['mainPid']=='0','PRODUCER_WATCHDOG_BASELINE')
    need(type(p['config']) is dict and '/etc/systemd/system/'+u in p['config'] and all(type(k) is str and (k=='/etc/systemd/system/'+u or k.startswith('/etc/systemd/system/'+u+'.d/')) and '..' not in Path(k).parts and digest(v) for k,v in p['config'].items()),'PRODUCER_CONFIG_PIN')
    need(type(p['conditions']) is list and p['conditions']==[],'PRODUCER_BASELINE_CONDITIONS')
def validate(s):
    p=s.get(FIELD);b=s['binding'];guarded=b.get('guardedRollback') is not None
    if not guarded:
        need(p is None,'PRODUCER_UNGUARDED_SCOPE');return None
    need('repoTunnelProgress' not in s,'PRODUCER_DUPLICATE_PROGRESS')
    if p is None:
        need('quiesce' not in s['completed'],'PRODUCER_PROGRESS_REQUIRED');return None
    need(type(p) is dict and set(p)=={'schemaVersion','bindingSha256','generation','pins','outcomeSha256','closed','closeIntent','opened','openIntent'} and type(p['schemaVersion']) is int and p['schemaVersion']==1,'PRODUCER_PROGRESS_SCHEMA')
    need(p['bindingSha256']==s['bindingSha256'] and p['generation']==b['checkpoint'].rsplit('-',1)[-1] and digest(p['outcomeSha256']),'PRODUCER_PROGRESS_BINDING')
    need(type(p['pins']) is dict and set(p['pins'])==set(UNITS),'PRODUCER_PIN_SET')
    for u in UNITS:validate_pin(u,p['pins'][u])
    for k,i,seq in [('closed','closeIntent',CLOSE),('opened','openIntent',OPEN)]:
        done=p[k];need(type(done) is list and len(done)<=len(seq) and done==list(seq[:len(done)]),'PRODUCER_SEQUENCE')
        need(p[i] is None or len(done)<len(seq) and p[i]==seq[len(done)],'PRODUCER_INTENT')
    if 'quiesce' in s['completed']:complete(s,'close')
    elif s['direction']=='forward':need(s['intent']=='quiesce','PRODUCER_CLOSE_SCOPE')
    if p['opened'] or p['openIntent'] is not None:
        need(s['decision']==('committed' if s['direction']=='forward' else 'rolled_back') and ('resume_ingress' in s['completed'] or s['intent']=='resume_ingress'),'PRODUCER_OPEN_SCOPE')
        r=s.get('resumeProgress') or {}
        need(r.get('intent')=='external_producers' or 'external_producers' in r.get('completed',[]),'PRODUCER_OPEN_BOUNDARY')
        complete(s,'close')
    if 'external_producers' in (s.get('resumeProgress') or {}).get('completed',[]):complete(s,'open')
    return p
def complete(s,phase):
    p=s.get(FIELD);k,i,seq=('closed','closeIntent',CLOSE) if phase=='close' else ('opened','openIntent',OPEN)
    need(p is not None and p[k]==list(seq) and p[i] is None,'PRODUCER_INCOMPLETE:'+phase)
def advance(old,new,phase,require_complete=True):
    a=validate(old);b=validate(new);need(b is not None,'PRODUCER_PROGRESS_REQUIRED')
    k,i,seq=('closed','closeIntent',CLOSE) if phase=='close' else ('opened','openIntent',OPEN)
    if a is not None:
        need({x:v for x,v in a.items() if x not in (k,i)}=={x:v for x,v in b.items() if x not in (k,i)},'PRODUCER_IMMUTABLE_PIN_DRIFT')
        need(b[k][:len(a[k])]==a[k] and len(b[k])>=len(a[k]),'PRODUCER_REGRESSION')
        if a[i] is not None and len(a[k])==len(b[k]):need(a[i]==b[i],'PRODUCER_INTENT_REGRESSION')
    else:need(phase=='close','PRODUCER_MISSING_CLOSE')
    if require_complete:complete(new,phase)
def without(s,keys):return {k:v for k,v in s.items() if k not in keys}
def adopt_parent(old,new,step,resume):
    need(old['intent']==step,'PRODUCER_PARENT_INTENT')
    if step=='quiesce':
        need(without(old,(FIELD,))==without(new,(FIELD,)),'PRODUCER_PARENT_DRIFT')
        advance(old,new,'close')
    elif step=='resume_ingress':
        need(without(old,(FIELD,'resumeProgress'))==without(new,(FIELD,'resumeProgress')),'PRODUCER_PARENT_DRIFT')
        resume['validate_progress'](old);resume['validate_progress'](new)
        a=old.get('resumeProgress');b=new.get('resumeProgress')
        need(b is not None and b['completed']==list(resume['STEPS']) and b['intent'] is None,'PRODUCER_RESUME_INCOMPLETE')
        if a is not None:
            need(without(a,('completed','intent'))==without(b,('completed','intent')) and b['completed'][:len(a['completed'])]==a['completed'],'PRODUCER_RESUME_DRIFT')
        advance(old,new,'open')
    else:need(old==new,'PRODUCER_PARENT_DRIFT')
    return copy.deepcopy(new)
def adopt_resume(old,new):
    need(without(old,(FIELD,))==without(new,(FIELD,)),'PRODUCER_RESUME_JOURNAL_DRIFT')
    r=old['resumeProgress'];need(r['intent']=='external_producers' and r['completed']==['unix_ingress','tcp_fence'],'PRODUCER_RESUME_SCOPE')
    advance(old,new,'open')
    return copy.deepcopy(new)
class Transition:
    def __init__(self,b,g,journal,write,reg,validate_tx,host,service=None):
        self.b=copy.deepcopy(b);self.g=g;self.journal=journal;self.write=write;self.reg=reg;self.validate_tx=validate_tx;self.host=host
        need(b.get('guardedRollback') is not None and b['checkpoint'].endswith('-'+g),'PRODUCER_BINDING')
        self.m=runpy.run_path(str(Path(__file__).with_name('browsing-pair-host-service.py')))
        self.service=service if service is not None else self.m['ServiceHost'](b,g,journal,validate_tx,reg,self.authority)
    def preflight(self):
        """Read-only concrete producer baseline before creating a journal.
        Capture the exact service scope; never invoke a ServiceHost effect."""
        m=self.m;pins={}
        for u in UNITS:
            props=self.service.observe(u)
            need(self.service.read_hold(u) is None,'PRODUCER_PREFLIGHT_FOREIGN_HOLD')
            pin=dict(unit=u,active=props['ActiveState']=='active',invocation=props.get('InvocationID'),mainPid=props.get('MainPID','0'),config=m['config'](u,props,False),conditions=m['conditions'](u))
            need(props['ActiveState'] in ('active','inactive'),'PRODUCER_PREFLIGHT_STATE')
            validate_pin(u,pin)
            if u==WATCHDOG:need(m['empty'](u),'PRODUCER_PREFLIGHT_WATCHDOG')
            need(self.service.observe(u)==props and self.service.read_hold(u) is None,'PRODUCER_PREFLIGHT_DRIFT')
            pins[u]=pin
        return pins
    def guard(self,phase):
        s=self.journal();self.validate_tx(s,self.reg);validate(s)
        need(s['binding']==self.b and s['phase']=='pending','PRODUCER_JOURNAL')
        if phase=='close':need(s['intent']=='quiesce' and s['decision'] is None,'PRODUCER_CLOSE_AUTHORITY')
        else:
            r=s.get('resumeProgress') or {}
            need(s['intent']=='resume_ingress' and s['decision']==('committed' if s['direction']=='forward' else 'rolled_back') and r.get('intent')=='external_producers' and r.get('completed')==['unix_ingress','tcp_fence'],'PRODUCER_OPEN_AUTHORITY')
        need(self.host.verify_recovery_identity(self.b) is True and self.host.verify_producer_job_authority(self.b,self.g,phase) is True and self.journal()==s,'PRODUCER_JOB_AUTHORITY')
        return s
    def selected_pin(self,s,u,p):
        q=copy.deepcopy(p)
        if s['direction']=='forward' and u==WATCHDOG:
            name='/etc/systemd/system/'+u+'.d/91-paired-runtime.conf'
            h=self.b['plan']['files'].get(name)
            need(digest(h) and name not in q['config'],'PRODUCER_WATCHDOG_PAIR_CONFIG')
            q['config'][name]=h
        return q
    def authority(self,s,u,action,pin):
        if u not in UNITS:return False
        phase='close' if s['intent']=='quiesce' else 'open'
        if self.guard(phase)!=s:return False
        p=s.get(FIELD)
        if action=='capture':return phase=='close' and p is None
        if p is None:return False
        original=p['pins'][u];expected=original if phase=='close' else self.selected_pin(s,u,original)
        if pin!=expected:return False
        if self.host.verify_producer_outcomes_preserved(self.b,self.g,p['outcomeSha256']) is not True:return False
        if phase=='open' and (self.host.verify_decided_runtime_identity(self.b,self.g,s['direction']) is not True or self.host.verify_producer_restart_admission(self.b,self.g,u,p['outcomeSha256']) is not True):return False
        intent=p['closeIntent' if phase=='close' else 'openIntent']
        if action=='verify':return True
        return intent==u+':'+('restore' if action=='start' else action)
    def persist(self,s,p,phase):
        need(self.guard(phase)==s,'PRODUCER_JOURNAL_DRIFT')
        n=copy.deepcopy(s);n[FIELD]=copy.deepcopy(p);self.validate_tx(n,self.reg);validate(n);self.write(n)
        need(self.journal()==n,'PRODUCER_DURABILITY');return n
    def observe(self,s,u,a,pin,phase):
        # Exact file presence and loaded conditions are distinct. A crash
        # after publishing/removing a hold but before reload remains recoverable.
        h=self.service;m=self.m
        raw=h.read_hold(u);expected=m['hold_bytes'](u,self.g)
        need(raw in (None,expected),'PRODUCER_FOREIGN_HOLD')
        if a in ('publish','remove'):return raw==(expected if a=='publish' else None)
        if a=='reload':
            need(raw==(expected if phase=='close' else None),'PRODUCER_RELOAD_FILE')
            p=m['show'](u);loaded=str(m['hold_path'](u)) in p.get('DropInPaths','').split()
            need(m['config'](u,p,loaded)==pin['config'],'PRODUCER_CONFIG_DRIFT')
            if p.get('NeedDaemonReload')!='no' or loaded!=(phase=='close'):return False
            h.verify_config(u,pin,phase=='close');return True
        p=h.verify_config(u,pin,phase=='close')
        if phase=='close':
            return p['ActiveState']=='inactive' and p.get('MainPID','0')=='0' and (u==TIMER or m['empty'](u))
        if not pin['active']:
            need(p['ActiveState']=='inactive' and p.get('MainPID','0')=='0' and m['empty'](u),'PRODUCER_UNEXPECTED_WATCHDOG_ACTIVE')
            return True
        if p['ActiveState']=='inactive':return False
        need(p['ActiveState']=='active' and (u==TIMER or int(p['MainPID'])>0),'PRODUCER_RESTORE_STATE')
        return self.host.verify_restored_producer_identity(self.b,self.g,u,p,pin) is True
    def effect(self,u,a,pin):
        h=self.service
        if a=='publish':return h.publish(u,pin,True)
        if a=='remove':return h.publish(u,pin,False)
        if a=='reload':return h.reload(u,pin)
        if a=='stop':return h.stop(u,pin)
        if a=='wait':return h.wait_watchdog(pin)
        if a=='restore':return h.start(u,pin) if pin['active'] else True
        raise RuntimeError('PRODUCER_ACTION')
    def verify_closed(self,s,p):
        # Recovery can enter quiesce after paired publication, including a
        # crash before daemon-reload. Do not undo or repeat completed stops.
        # Only the exact planned watchdog drop-in may differ from baseline.
        m=self.m
        recovering=s['direction']=='rollback' and bool(s.get('forwardEvidence'))
        if recovering:
            prior=s['forwardEvidence']
            may_publish='install_pair' in prior.get('completed',[]) or prior.get('intent')=='install_pair'
        else:may_publish=False
        if not may_publish:
            for u in UNITS:need(self.service.verify_stopped(u,p['pins'][u]) is True,'PRODUCER_CLOSED_POST')
            return True
        need(self.host.verify_guarded_pair_publication_for_recovery(self.b,self.g) is True,'PRODUCER_RECOVERY_PUBLICATION')
        for u in UNITS:
            v=m['show'](u);m['safe_dependencies'](u,v)
            need(v['LoadState']=='loaded' and v['Job']=='' and v['ActiveState']=='inactive' and v.get('MainPID','0')=='0' and (u==TIMER or m['empty'](u)),'PRODUCER_RECOVERY_NOT_STOPPED')
            need(self.service.read_hold(u)==m['hold_bytes'](u,self.g),'PRODUCER_RECOVERY_HOLD')
            name='/etc/systemd/system/'+u+'.d/91-paired-runtime.conf'
            loaded=name in v.get('DropInPaths','').split()
            expected=copy.deepcopy(p['pins'][u]['config'])
            if loaded:
                need(u==WATCHDOG and digest(self.b['plan']['files'].get(name)),'PRODUCER_RECOVERY_PAIR_SCOPE')
                expected[name]=self.b['plan']['files'][name]
            need(m['config'](u,v,True)==expected,'PRODUCER_RECOVERY_CONFIG_DRIFT')
            expected_conditions=sorted(p['pins'][u]['conditions']+[['ConditionPathExists',False,True,str(m['hold_path'](u))]])
            need(m['conditions'](u)==expected_conditions,'PRODUCER_RECOVERY_CONDITION')
        need(self.host.verify_guarded_pair_publication_for_recovery(self.b,self.g) is True,'PRODUCER_RECOVERY_PUBLICATION_DRIFT')
        return True
    def verify_execution_hold(self,s):
        # Physical observation, independent of the quiesce-only service
        # authority. No service action, no recursive journal transition.
        p=validate(s);complete(s,'close')
        need(s['binding']==self.b and s['phase']=='pending' and not p['opened'] and p['openIntent'] is None,'PRODUCER_EXECUTION_HOLD_SCOPE')
        need(self.host.verify_producer_outcomes_preserved(self.b,self.g,p['outcomeSha256']) is True,'PRODUCER_EXECUTION_OUTCOME')
        m=self.m
        for u in UNITS:
            v=m['show'](u);m['safe_dependencies'](u,v)
            need(v['LoadState']=='loaded' and v['Job']=='' and v['ActiveState']=='inactive' and v.get('MainPID','0')=='0' and (u==TIMER or m['empty'](u)),'PRODUCER_EXECUTION_NOT_HELD')
            need(self.service.read_hold(u)==m['hold_bytes'](u,self.g),'PRODUCER_EXECUTION_HOLD_FILE')
            need(str(m['hold_path'](u)) in v.get('DropInPaths','').split(),'PRODUCER_EXECUTION_HOLD_NOT_LOADED')
            pin=p['pins'][u]
            observed=copy.deepcopy(v)
            allowed=[pin['config']]
            # A planned paired watchdog configuration may have been
            # published before reload, or still be loaded during rollback.
            pair_step=s['direction']=='forward' and ('install_pair' in s['completed'] or s['intent']=='install_pair')
            prior=s.get('forwardEvidence') or {}
            recovery=s['direction']=='rollback' and ('install_pair' in prior.get('completed',[]) or prior.get('intent')=='install_pair')
            if u==WATCHDOG and (pair_step or recovery):
                key='/etc/systemd/system/'+u+'.d/91-paired-runtime.conf'
                h=self.b['plan']['files'].get(key)
                need(digest(h),'PRODUCER_EXECUTION_PAIR_PIN')
                allowed.append(dict(pin['config'],**{key:h}))
                # During exact rollback publication the old drop-in may
                # still be loaded after its planned file was removed.
                # The independently loaded execution-hold condition stays
                # mandatory. No arbitrary missing config is tolerated.
                if recovery and s['intent']=='restore_config' and v.get('NeedDaemonReload')=='yes' and key in v.get('DropInPaths','').split() and not os.path.lexists(key):
                    need(self.host.verify_guarded_pair_publication_for_recovery(self.b,self.g) is True,'PRODUCER_EXECUTION_REMOVAL_AUTHORITY')
                    observed['DropInPaths']=' '.join(x for x in v['DropInPaths'].split() if x!=key)
            config=m['config'](u,observed,True)
            need(config in allowed,'PRODUCER_EXECUTION_CONFIG')
            need(m['conditions'](u)==sorted(pin['conditions']+[['ConditionPathExists',False,True,str(m['hold_path'](u))]]),'PRODUCER_EXECUTION_CONDITION')
            need(m['show'](u)==v,'PRODUCER_EXECUTION_DRIFT')
        need(self.journal()==s,'PRODUCER_EXECUTION_JOURNAL')
        return True
    def observe_resume(self,s):
        """Physical hold, loaded condition, and service-state observation.
        Never infer execution exclusion from journal progress alone."""
        p=validate(s);complete(s,'close')
        need(s['binding']==self.b and s['phase']=='pending' and s['intent']=='resume_ingress' and s['decision'] in ('committed','rolled_back'),'PRODUCER_OBSERVE_SCOPE')
        need(self.host.verify_producer_outcomes_preserved(self.b,self.g,p['outcomeSha256']) is True,'PRODUCER_OUTCOMES_DRIFT')
        m=self.m;h=self.service;done=set(p['opened']);intent=p['openIntent'];changed=False
        timer_may_run=TIMER+':restore' in done or intent==TIMER+':restore'
        for u in UNITS:
            pin=self.selected_pin(s,u,p['pins'][u])
            remove=u+':remove';reload=u+':reload';restore=u+':restore'
            raw=h.read_hold(u);expected=m['hold_bytes'](u,self.g)
            need(raw in (None,expected),'PRODUCER_FOREIGN_HOLD')
            removed=raw is None
            need((remove not in done or removed) and (not removed or remove in done or intent==remove),'PRODUCER_UNAUTHORIZED_HOLD_REMOVAL')
            v=m['show'](u);m['safe_dependencies'](u,v)
            natural_watchdog=u==WATCHDOG and timer_may_run and v['ActiveState'] in ('activating','active','deactivating')
            need(v['LoadState']=='loaded' and (v['Job']=='' or natural_watchdog),'PRODUCER_OBSERVE_UNSTABLE')
            loaded=str(m['hold_path'](u)) in v.get('DropInPaths','').split()
            need((reload not in done or not loaded) and (loaded or removed),'PRODUCER_OBSERVE_RELOAD_DRIFT')
            # Removal and reload are separate effects. Another authorized
            # daemon-reload may already have applied a removed hold.
            need(m['config'](u,v,loaded)==pin['config'],'PRODUCER_CONFIG_DRIFT')
            cond=pin['conditions']+([['ConditionPathExists',False,True,str(m['hold_path'](u))]] if loaded else [])
            need(m['conditions'](u)==sorted(cond),'PRODUCER_OBSERVE_CONDITION')
            active=v['ActiveState']=='active'
            # Once the timer is authorized to start, its oneshot watchdog
            # may naturally become active/inactive independently.
            watchdog_running=natural_watchdog
            need(v['ActiveState'] in ('active','inactive') or watchdog_running,'PRODUCER_OBSERVE_STATE')
            if active or watchdog_running:
                need(not loaded and removed and (restore in done or intent==restore or watchdog_running),'PRODUCER_UNAUTHORIZED_START')
                need(u==WATCHDOG or pin['active'],'PRODUCER_UNEXPECTED_ACTIVE')
                if u!=WATCHDOG:
                    need(self.host.verify_restored_producer_identity(self.b,self.g,u,v,pin) is True,'PRODUCER_RESTORED_IDENTITY')
            elif u!=WATCHDOG or not timer_may_run:
                need(v.get('MainPID','0')=='0' and (u==TIMER or m['empty'](u)),'PRODUCER_RESIDUAL_CGROUP')
                need(not pin['active'] or restore not in done,'PRODUCER_RESTORE_REGRESSION')
            changed=changed or removed or not loaded or active or watchdog_running
        if p['opened']==list(OPEN) and intent is None:return 'open'
        return 'partial' if changed else 'closed'
    def transition(self,phase):
        s=self.guard(phase);p=validate(s)
        if p is None:
            need(phase=='close','PRODUCER_MISSING_CLOSE')
            pins={u:self.service.capture(u) for u in UNITS}
            # Root host writes/pins conservative unknown-outcome evidence
            # BEFORE the first producer stop or disconnect. No drain claim.
            outcome=self.host.capture_producer_outcomes(self.b,self.g,pins)
            need(digest(outcome) and self.host.verify_producer_outcomes_preserved(self.b,self.g,outcome) is True,'PRODUCER_OUTCOMES')
            p=dict(schemaVersion=1,bindingSha256=s['bindingSha256'],generation=self.g,pins=pins,outcomeSha256=outcome,closed=[],closeIntent=None,opened=[],openIntent=None)
            s=self.persist(s,p,phase)
        p=copy.deepcopy(p)
        if phase=='open':complete(s,'close')
        k,i,steps=('closed','closeIntent',CLOSE) if phase=='close' else ('opened','openIntent',OPEN)
        for step in steps[len(p[k]):]:
            u,a=step.split(':');pin=p['pins'][u] if phase=='close' else self.selected_pin(s,u,p['pins'][u])
            need(self.guard(phase)==s,'PRODUCER_JOURNAL_DRIFT')
            need(self.host.verify_producer_outcomes_preserved(self.b,self.g,p['outcomeSha256']) is True,'PRODUCER_OUTCOMES_DRIFT')
            if phase=='open':
                need(self.host.verify_decided_runtime_identity(self.b,self.g,s['direction']) is True and self.host.verify_producer_restart_admission(self.b,self.g,u,p['outcomeSha256']) is True,'PRODUCER_REPLAY_UNADMITTED')
            observed=self.observe(s,u,a,pin,phase)
            if p[i] is None:
                # Already inactive watchdog is a valid baseline; reload can
                # already be effective from another authorized daemon reload.
                need(not observed or a in ('reload','wait') or a=='restore' and not pin['active'],'PRODUCER_UNRECORDED_EFFECT')
                p[i]=step;s=self.persist(s,p,phase)
            need(p[i]==step and self.guard(phase)==s,'PRODUCER_INTENT_DRIFT')
            if not self.observe(s,u,a,pin,phase):
                need(self.effect(u,a,pin) is True,'PRODUCER_EFFECT:'+step)
            need(self.guard(phase)==s and self.observe(s,u,a,pin,phase),'PRODUCER_POST:'+step)
            p[k].append(step);p[i]=None;s=self.persist(s,p,phase)
        complete(s,phase)
        if phase=='close':
            need(self.verify_closed(s,p) is True,'PRODUCER_CLOSED_POST')
        else:
            need(self.observe_resume(s)=='open','PRODUCER_RESTORED_POST')
        return True
