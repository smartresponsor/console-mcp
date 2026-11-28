"""Crash-safe forward maintenance exposure within the existing durable journal.
No new journal, entrypoint, service, firewall or marker operation.
The root host must supply exact boundary custody and selected-runtime witnesses.
"""
import copy,re,runpy
from pathlib import Path
ADOPTION=runpy.run_path(str(Path(__file__).with_name('browsing-pair-journal-adoption.py')),run_name='pair_journal_adoption')
REPO=runpy.run_path(str(Path(__file__).with_name('browsing-pair-repo-tunnel-transition.py')),run_name='pair_repo_transition')

PRODUCER=runpy.run_path(str(Path(__file__).with_name('browsing-pair-producer-transition.py')),run_name='pair_producer_transition')

STEPS=('unix_ingress','tcp_fence','external_producers')
PINS=('runtimeIdentitySha256','closedBoundarySha256','replayHoldSha256','coldFenceSha256')
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def pin(v):return type(v) is str and re.fullmatch('[a-f0-9]{64}',v) is not None
def validate_progress(state):
    p=state.get('resumeProgress')
    if p is None:
        # A maintenance terminal forward transaction cannot lack exposure evidence.
        need(not (state['binding'].get('maintenanceBootstrap') is not None and (state['direction']=='forward' or state['binding'].get('guardedRollback') is not None) and 'resume_ingress' in state['completed']),'RESUME_PROGRESS_REQUIRED')
        return
    need(state['binding'].get('maintenanceBootstrap') is not None and (state['direction']=='forward' and state['decision']=='committed' or state['binding'].get('guardedRollback') is not None and state['direction']=='rollback' and state['decision']=='rolled_back') and (state['intent']=='resume_ingress' or 'resume_ingress' in state['completed']),'RESUME_PROGRESS_SCOPE')
    need(type(p) is dict and set(p)=={'schemaVersion','bindingSha256','generation','evidence','completed','intent'} and type(p['schemaVersion']) is int and p['schemaVersion']==1,'RESUME_PROGRESS_SCHEMA')
    need(p['bindingSha256']==state['bindingSha256'] and p['generation']==state['binding']['checkpoint'].rsplit('-',1)[-1],'RESUME_PROGRESS_BINDING')
    e=p['evidence'];need(type(e) is dict and set(e)==set(PINS) and all(pin(e[k]) for k in PINS),'RESUME_EVIDENCE')
    done=p['completed'];need(type(done) is list and done==list(STEPS[:len(done)]) and len(done)<=len(STEPS),'RESUME_PROGRESS_SEQUENCE')
    need(p['intent'] is None or len(done)<len(STEPS) and p['intent']==STEPS[len(done)],'RESUME_PROGRESS_INTENT')
    if 'resume_ingress' in state['completed']:need(done==list(STEPS) and p['intent'] is None,'RESUME_PROGRESS_INCOMPLETE')
def expected(done):
    return {s:('open' if s in done else 'closed') for s in STEPS}
def execute(journal,write,reg,validate,b,g,host):
    """Called only by maintenance Lifecycle.resume; no automatic rollback.
    Host operations must observe exact boundary identities, not merely existence.
    A failed or ambiguous witness leaves the durable decision pending.
    """
    state=journal();validate(state,reg)
    need(state['binding']==b and state['phase']=='pending' and (state['direction']=='forward' and state['decision']=='committed' or b.get('guardedRollback') is not None and state['direction']=='rollback' and state['decision']=='rolled_back') and state['intent']=='resume_ingress' and b.get('maintenanceBootstrap') is not None and b['checkpoint'].endswith('-'+g),'RESUME_AUTHORITY')
    def current():
        need(journal()==state,'RESUME_JOURNAL_DRIFT')
        need(host.verify_recovery_identity(b) is True,'RESUME_RECOVERY_IDENTITY')
        need(journal()==state,'RESUME_JOURNAL_DRIFT')
    def persist(p):
        nonlocal state
        current()
        n=copy.deepcopy(state);n['resumeProgress']=copy.deepcopy(p);validate(n,reg)
        write(n)
        need(journal()==n,'RESUME_DURABILITY')
        state=n
    current()
    p=state.get('resumeProgress')
    if p is None:
        # The ONLY drained-state proof, before ANY exposure intent.
        need(host.observe_resume_boundaries(b,g)==expected([]),'RESUME_INITIAL_EXPOSURE')
        if b.get('guardedRollback') is not None:
            # No first exposure until every planned restart has an admitted
            # no-replay contract. A later service-specific denial must not
            # leave the TCP/Unix ingress already open by construction.
            progress=PRODUCER['validate'](state);PRODUCER['complete'](state,'close')
            for unit in PRODUCER['UNITS']:
                need(host.verify_producer_no_automatic_replay(b,g,unit,progress['outcomeSha256']) is True,'RESUME_PRODUCER_REPLAY_UNADMITTED')
            current()
        evidence=host.capture_pre_exposure(b,g)
        need(type(evidence) is dict and set(evidence)==set(PINS) and all(pin(evidence[k]) for k in PINS),'RESUME_EVIDENCE')
        need(host.observe_resume_boundaries(b,g)==expected([]),'RESUME_INITIAL_DRIFT')
        need(host.verify_pre_exposure(b,g,evidence) is True,'RESUME_PRE_EXPOSURE')
        p=dict(schemaVersion=1,bindingSha256=state['bindingSha256'],generation=g,evidence=copy.deepcopy(evidence),completed=[],intent=None)
        persist(p)
    p=copy.deepcopy(p);e=p['evidence']
    def verify():
        current()
        # Identity, persistent replay hold, independent remaining exclusion,
        # and monotonic custody; MUST NOT require zero active handlers here.
        need(host.verify_resume_identity(b,g,e) is True,'RESUME_SELECTED_RUNTIME_DRIFT')
        need(host.verify_resume_custody(b,g,e,copy.deepcopy(p)) is True,'RESUME_BOUNDARY_CUSTODY')
        current()
        observed=host.observe_resume_boundaries(b,g)
        need(type(observed) is dict and set(observed)==set(STEPS),'RESUME_OBSERVATION')
        current()
        return observed
    for step in STEPS[len(p['completed']):]:
        observed=verify()
        before=expected(p['completed']);after=expected(p['completed']+[step])
        if p['intent'] is None:
            need(observed==before,'RESUME_UNAUTHORIZED_EXPOSURE')
            p['intent']=step;persist(p)
            observed=verify()
        allowed=(before,after,dict(before,external_producers='partial')) if step=='external_producers' else (before,after)
        need(p['intent']==step and observed in allowed,'RESUME_BOUNDARY_DRIFT')
        partial=dict(before)
        partial['external_producers']='partial'
        if step=='external_producers' and observed==partial:
            rp=state.get('producerProgress' if b.get('guardedRollback') is not None else 'repoTunnelProgress') or {}
            need(p['intent']==step and (rp.get('opened') or rp.get('openIntent') is not None),'RESUME_UNRECORDED_PARTIAL')
        if observed==before or step=='external_producers' and observed==partial:
            # Exact authority must be rechecked inside host release operation.
            need(host.release_resume_boundary(b,g,step,e,copy.deepcopy(p)) is True,'RESUME_RELEASE:'+step)
        if step=='external_producers':
            observed_journal=journal();validate(observed_journal,reg)
            state=PRODUCER['adopt_resume'](state,observed_journal) if b.get('guardedRollback') is not None else ADOPTION['adopt_resume'](state,observed_journal,REPO,True)
        # If crash happened after release, skip repeating the effect.
        need(verify()==after,'RESUME_POSTCONDITION:'+step)
        p['completed'].append(step);p['intent']=None;persist(p)
    need(verify()==expected(list(STEPS)) and p['completed']==list(STEPS) and p['intent'] is None,'RESUME_FINAL_STATE')
    return True
