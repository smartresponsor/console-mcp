"""Monotone adoption of exact maintenance subprogress.
No second journal, lock or write path. Caller owns existing durable writer.
All accepted changes are narrowly scoped to the current parent intent.
"""
import copy
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def without(s,keys):return {k:v for k,v in s.items() if k not in keys}
def sequence(old,new,done,intent,steps):
    # Validated prefix schemas on both snapshots; prevent regression and
    # substitution of a recorded pending intent. Multiple completed steps
    # may be adopted after a nested controller call.
    a=old[done];b=new[done]
    need(len(b)>=len(a) and b[:len(a)]==a,'NESTED_SEQUENCE_REGRESSION')
    if old[intent] is not None and len(a)==len(b):
        need(new[intent]==old[intent],'NESTED_INTENT_REGRESSION')
    need(b==list(steps[:len(b)]),'NESTED_SEQUENCE')
def repo_complete(state,repo,phase):
    p=repo['progress'](state,None)
    need(p is not None,'NESTED_REPO_REQUIRED')
    k,i,steps=('closed','closeIntent',repo['CLOSE_STEPS']) if phase=='close' else ('opened','openIntent',repo['OPEN_STEPS'])
    need(p[k]==list(steps) and p[i] is None,'NESTED_REPO_INCOMPLETE')
def repo_advance(old,new,repo,phase,complete=False):
    a=repo['progress'](old,None);b=repo['progress'](new,None)
    need(b is not None,'NESTED_REPO_REQUIRED')
    if a is not None:
        need(without(a,('closed','closeIntent','opened','openIntent'))==without(b,('closed','closeIntent','opened','openIntent')),'NESTED_REPO_PIN_DRIFT')
    if phase=='close':
        need(not b['opened'] and b['openIntent'] is None,'NESTED_REPO_EARLY_OPEN')
        if a is not None:sequence(a,b,'closed','closeIntent',repo['CLOSE_STEPS'])
    elif phase=='open':
        need(a is not None and a['closed']==b['closed']==list(repo['CLOSE_STEPS']) and a['closeIntent'] is b['closeIntent'] is None,'NESTED_REPO_CLOSE_DRIFT')
        sequence(a,b,'opened','openIntent',repo['OPEN_STEPS'])
    else:raise RuntimeError('NESTED_REPO_PHASE')
    if complete:repo_complete(new,repo,phase)
def validate_state(s,repo):
    p=repo['progress'](s,None)
    maintenance=s['binding'].get('maintenanceBootstrap') is not None
    if not maintenance:
        need(p is None,'NESTED_NONMAINTENANCE')
        return
    if p is not None:
        need(p['pin']['transport']['bootId']==s['binding']['maintenanceBootstrap']['bootId'],'NESTED_REPO_BOOT')
    if s['direction']=='rollback':
        if p is not None:need(not p['opened'] and p['openIntent'] is None,'NESTED_ROLLBACK_OPEN')
        return
    if 'quiesce' in s['completed']:repo_complete(s,repo,'close')
    elif p is not None:need(s['intent']=='quiesce','NESTED_REPO_CLOSE_SCOPE')
    r=s.get('resumeProgress') or {}
    if p is not None and (p['opened'] or p['openIntent'] is not None):
        need(r.get('intent')=='external_producers' or 'external_producers' in r.get('completed',[]),'NESTED_REPO_OPEN_SCOPE')
    if 'external_producers' in r.get('completed',[]):repo_complete(s,repo,'open')
def adopt_parent(old,new,step,repo,resume):
    need(old['binding'].get('maintenanceBootstrap') is not None,'NESTED_MAINTENANCE')
    need(old['intent']==step,'NESTED_PARENT_INTENT')
    if old['direction']!='forward':
        need(old==new,'NESTED_ROLLBACK_DRIFT')
        return copy.deepcopy(new)
    if step=='quiesce':
        need(without(old,('repoTunnelProgress',))==without(new,('repoTunnelProgress',)),'NESTED_PARENT_DRIFT')
        repo_advance(old,new,repo,'close',True)
    elif step=='resume_ingress':
        need(without(old,('repoTunnelProgress','resumeProgress'))==without(new,('repoTunnelProgress','resumeProgress')),'NESTED_PARENT_DRIFT')
        resume['validate_progress'](old);resume['validate_progress'](new)
        a=old.get('resumeProgress');b=new.get('resumeProgress')
        need(b is not None and b['completed']==list(resume['STEPS']) and b['intent'] is None,'NESTED_RESUME_INCOMPLETE')
        if a is not None:
            need(without(a,('completed','intent'))==without(b,('completed','intent')),'NESTED_RESUME_PIN_DRIFT')
            sequence(a,b,'completed','intent',resume['STEPS'])
        repo_advance(old,new,repo,'open',True)
    else:
        need(old==new,'NESTED_PARENT_DRIFT')
    return copy.deepcopy(new)
def adopt_resume(old,new,repo,complete=False):
    need(without(old,('repoTunnelProgress',))==without(new,('repoTunnelProgress',)),'NESTED_RESUME_JOURNAL_DRIFT')
    p=old['resumeProgress']
    need(old['intent']=='resume_ingress' and old['direction']=='forward' and old['decision']=='committed' and p['intent']=='external_producers' and p['completed']==['unix_ingress','tcp_fence'],'NESTED_RESUME_SCOPE')
    repo_advance(old,new,repo,'open',complete)
    return copy.deepcopy(new)
