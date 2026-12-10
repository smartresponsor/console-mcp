"""First-pair transaction state machine, deliberately not a production adapter.

Uses the existing deploy transaction.json writer/lock. The backend is an
independently admitted implementation of quiescence, service transitions,
and identity/readiness gates. No alternate broker or executable entrypoint.
"""
import copy
import hashlib
import json
import re
import runpy
from pathlib import Path

MAINTENANCE=runpy.run_path(str(Path(__file__).with_name("browsing-pair-maintenance.py")),run_name="pair_maintenance_contract")

RESUME=runpy.run_path(str(Path(__file__).with_name('browsing-pair-resume.py')),run_name='pair_resume_contract')

ADOPTION=runpy.run_path(str(Path(__file__).with_name('browsing-pair-journal-adoption.py')),run_name='pair_journal_adoption')
REPO=runpy.run_path(str(Path(__file__).with_name('browsing-pair-repo-tunnel-transition.py')),run_name='pair_repo_transition')

BRIDGE=runpy.run_path(str(Path(__file__).with_name('browsing-pair-guarded-rollback.py')),run_name='guarded_rollback_contract')

PRODUCER=runpy.run_path(str(Path(__file__).with_name('browsing-pair-producer-transition.py')),run_name='pair_producer_transition')

FORWARD=('quiesce','install_pair','start_worker','restart_console','verify_pair','resume_ingress')
ROLLBACK=('quiesce','drain_worker','stop_worker','restore_config','restart_legacy','verify_legacy','resume_ingress')
SHA=re.compile('[0-9a-f]{40}')
CHECKPOINT=re.compile('[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}')

def require(ok,msg):
    if not ok:raise RuntimeError(msg)

def binding(reg):
    pair=reg.get('browsingPair')
    plan=reg.get('browsingRuntimePlan')
    c=reg.get('candidate')
    require(isinstance(c,str) and SHA.fullmatch(c) and reg.get('sourceSHA')==c,'PAIR_TX_SOURCE')
    require(isinstance(reg.get('rollback'),str) and re.fullmatch('[A-Za-z0-9][A-Za-z0-9._-]{0,100}',reg['rollback']) and reg['rollback']!=c,'PAIR_TX_ROLLBACK')
    require(isinstance(reg.get('checkpoint'),str) and CHECKPOINT.fullmatch(reg['checkpoint']),'PAIR_TX_CHECKPOINT')
    checkpoint_pin=reg.get('checkpointManifestSha256')
    require(isinstance(checkpoint_pin,str) and re.fullmatch('[0-9a-f]{64}',checkpoint_pin),'PAIR_TX_CHECKPOINT_PIN')
    require(type(pair) is dict and pair.get('consoleSHA')==c and pair.get('activationEligible') is False,'PAIR_TX_PAIR')
    require(type(plan) is dict and plan.get('pair')==pair and plan.get('activationEligible') is False and plan.get('baseline',{}).get('consolePid')==reg.get('oldPid'),'PAIR_TX_PLAN')
    result=dict(candidate=c,rollback=reg['rollback'],sourceSHA=c,checkpoint=reg['checkpoint'],checkpointManifestSha256=checkpoint_pin,
                pair=copy.deepcopy(pair),plan=copy.deepcopy(plan))
    maintenance=MAINTENANCE['plan'](reg)
    if maintenance is not None:result['maintenanceBootstrap']=maintenance
    bridge=BRIDGE['binding'](reg)
    if bridge is not None:result['guardedRollback']=bridge
    if plan.get('schemaVersion')==2:
        runtime=runpy.run_path(str(Path(__file__).with_name('browsing-pair-runtime.py')))
        publication=runpy.run_path(str(Path(__file__).with_name('browsing-pair-publication.py')))
        runtime['validate_retained'](plan,bridge,publication['FILES'])
    return result

def pin(b):
    return hashlib.sha256(json.dumps(b,sort_keys=True,separators=(',',':')).encode()).hexdigest()

def initial(reg):
    b=binding(reg)
    return dict(schemaVersion=1,kind='browsing-pair-first-rollout',phase='pending',
                candidate=b['candidate'],rollback=b['rollback'],sourceSHA=b['sourceSHA'],
                binding=b,bindingSha256=pin(b),direction='forward',completed=[],intent=None,decision=None)

def validate(state,reg):
    require(type(state) is dict and state.get('kind')=='browsing-pair-first-rollout' and state.get('schemaVersion')==1,'PAIR_TX_SCHEMA')
    b=binding(reg)
    require(state.get('binding')==b and state.get('bindingSha256')==pin(b)
            and all(state.get(k)==b[k] for k in ('candidate','rollback','sourceSHA')),'PAIR_TX_BINDING_DRIFT')
    if 'browsing-pair-activation-admission.py' in reg.get('operatorHashes',{}):
        r=state.get('activationAdmission')
        require(type(r) is dict and set(r)=={'schemaVersion','kind','admissionSha256','registrySha256','bindingSha256','checkpoint','candidate','admittedAt','expiresAt'},'PAIR_TX_ADMISSION_SCHEMA')
        require(type(r['schemaVersion']) is int and r['schemaVersion']==1 and r['kind']=='paired-activation-admission-binding' and r['candidate']==b['candidate'] and r['checkpoint']==b['checkpoint'] and r['bindingSha256']==state['bindingSha256'],'PAIR_TX_ADMISSION_IDENTITY')
        require(all(type(r[k]) is str and re.fullmatch('[a-f0-9]{64}',r[k]) for k in ('admissionSha256','registrySha256')),'PAIR_TX_ADMISSION_PIN')
        import math
        require(all(type(r[k]) in (int,float) and math.isfinite(r[k]) for k in ('admittedAt','expiresAt')) and 0<r['admittedAt']<r['expiresAt'] and r['expiresAt']-r['admittedAt']<=900,'PAIR_TX_ADMISSION_TIME')
    direction=state.get('direction')
    require(direction in ('forward','rollback'),'PAIR_TX_DIRECTION')
    steps=FORWARD if direction=='forward' else ROLLBACK
    done=state.get('completed')
    require(type(done) is list and len(done)<=len(steps) and done==list(steps[:len(done)]),'PAIR_TX_SEQUENCE')
    intent=state.get('intent')
    require(intent is None or len(done)<len(steps) and intent==steps[len(done)],'PAIR_TX_INTENT')
    phase=state.get('phase')
    decision=state.get('decision')
    require(decision is None or (decision==('committed' if direction=='forward' else 'rolled_back') and len(done)>=len(steps)-1),'PAIR_TX_DECISION')
    require((intent!='resume_ingress' and 'resume_ingress' not in done) or decision is not None,'PAIR_TX_RESUME_WITHOUT_DECISION')
    require(phase in ('pending','committed','rolled_back'),'PAIR_TX_PHASE')
    if phase!='pending':
        require(intent is None and done==list(steps) and decision==phase and ((phase=='committed')==(direction=='forward')),'PAIR_TX_TERMINAL')
    RESUME['validate_progress'](state)
    PRODUCER['validate'](state)
    if b.get('guardedRollback') is None:ADOPTION['validate_state'](state,REPO)
    return steps

def durable(write,state):
    # Caller uses the existing fsync+atomic-replace transaction writer.
    write(copy.deepcopy(state))

def execute(state,reg,write,backend):
    steps=validate(state,reg)
    require(state['phase']=='pending','PAIR_TX_NOT_PENDING')
    for step in steps[len(state['completed']):]:
        state['intent']=step
        if step=='resume_ingress':
            # Persist the irreversible generation decision BEFORE exposing
            # ingress. A crash after exposure must not roll back accepted work.
            state['decision']='committed' if state['direction']=='forward' else 'rolled_back'
        durable(write,state) # record intent and decision before ANY side effect
        # Backend must be idempotent on recovery and independently verify
        # its own postcondition. An exception leaves the intent durable.
        require(backend.step(state['direction'],step,copy.deepcopy(state['binding'])) is True,'PAIR_TX_STEP_UNVERIFIED:'+step)
        if state['binding'].get('maintenanceBootstrap') is not None:
            observed=backend.resume_journal()
            validate(observed,reg)
            state=(PRODUCER['adopt_parent'](state,observed,step,RESUME) if state['binding'].get('guardedRollback') is not None else ADOPTION['adopt_parent'](state,observed,step,REPO,RESUME))
        state['completed'].append(step)
        state['intent']=None
        durable(write,state)
    state['phase']='committed' if state['direction']=='forward' else 'rolled_back'
    durable(write,state)
    return copy.deepcopy(state)

def reconciliation_candidate(state,reg):
    """Classify the interrupted cutover, without authorizing any host effect.

    This is deliberately not a terminal transaction or a recovery decision.
    The caller must separately establish current runtime identity, retained
    outcomes and producer exclusion under the existing root lock.
    """
    validate(state,reg)
    require(state['phase']=='pending' and state['direction']=='rollback'
            and state['decision'] is None and state['intent']=='restart_legacy'
            and state['completed']==list(ROLLBACK[:4]),'PAIR_RECONCILE_SCOPE')
    require(state['binding'].get('guardedRollback') is not None
            and state['binding'].get('maintenanceBootstrap') is not None
            and state.get('resumeProgress') is None,'PAIR_RECONCILE_MAINTENANCE')
    p=PRODUCER['validate'](state)
    PRODUCER['complete'](state,'close')
    require(not p['opened'] and p['openIntent'] is None,'PAIR_RECONCILE_PRODUCERS')
    return dict(status='PAIR_INTERRUPTED_ROLLBACK_DIAGNOSTIC',
                effectAuthorized=False,candidate=state['candidate'],
                bindingSha256=state['bindingSha256'],journalSha256=pin(state),
                producerOutcomeSha256=p['outcomeSha256'])


def recover(state,reg,write,backend,explicit=False):
    validate(state,reg)
    if state['phase']=='rolled_back':return copy.deepcopy(state)
    if state['phase']=='committed' and not explicit:return copy.deepcopy(state)
    # A healthy committed forward generation must not be disrupted by an
    # explicit maintenance rollback whose legacy startup cannot yet be fenced.
    if state['phase']=='committed' and explicit and state['binding'].get('maintenanceBootstrap') is not None:
        raise RuntimeError('PAIR_TX_LEGACY_ROLLBACK_NOT_ADMITTED')
    if state['phase']=='pending' and state['decision'] is not None:
        # Finish reopening/finalization, never undo already accepted requests.
        # Explicit rollback requires a separate call after finalization.
        return execute(state,reg,write,backend)
    if state['direction']=='forward':
        # Before the decision, never resume a partial forward switch.
        prior=dict(completed=copy.deepcopy(state['completed']),intent=state['intent'],phase=state['phase'],decision=state['decision'])
        state=copy.deepcopy(state)
        if 'resumeProgress' in state:
            prior['resumeProgress']=state.pop('resumeProgress')
        state.update(phase='pending',direction='rollback',completed=[],intent=None,decision=None,forwardEvidence=prior)
        durable(write,state)
    return execute(state,reg,write,backend)

def apply(reg,write,backend,*,activation_admission=None):
    state=initial(reg)
    # Preflight MUST be read-only and must prove the exact generation and
    # availability of an actual ingress exclusion mechanism. A queue snapshot
    # alone is insufficient. This is not a policy grant.
    require(backend.preflight(copy.deepcopy(state['binding'])) is True,'PAIR_TX_PREFLIGHT_DENIED')
    # The existing root session supplies this callback after exact operator
    # verification; the root writer refuses a journal without its record.
    # Pure state-machine fixtures may omit it; no independent live entrypoint.
    if activation_admission is not None:
        record=activation_admission(copy.deepcopy(state['binding']))
        require(type(record) is dict,'PAIR_TX_ACTIVATION_ADMISSION')
        state['activationAdmission']=copy.deepcopy(record)
    durable(write,state)
    try:return execute(state,reg,write,backend)
    except Exception:
        # If persistence itself fails, do not infer which mutation happened
        # from process memory. The outer controller must recover from the
        # durable journal rather than automatically proceeding.
        raise
