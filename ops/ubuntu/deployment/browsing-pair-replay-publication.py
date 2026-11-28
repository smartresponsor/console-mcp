"""Persistent deny-only replay hold. Existing deployment lock required.
No removal function. Neither rollback nor successful cutover releases this hold.
"""
import json,os,re,runpy
from pathlib import Path
P=runpy.run_path(str(Path(__file__).with_name('browsing-pair-publication.py')))
NAME='console-mcp-maintenance-replay-hold'
def require(ok,reason):
    if not ok:raise RuntimeError(reason)
def expected(g,state):
    require(re.fullmatch('[a-f0-9]{32}',g) and state['binding']['checkpoint'].endswith('-'+g),'REPLAY_HOLD_GENERATION')
    require(state['binding'].get('maintenanceBootstrap') is not None,'REPLAY_HOLD_MAINTENANCE_REQUIRED')
    return (json.dumps(dict(schemaVersion=1,generation=g,bindingSha256=state['bindingSha256'],automaticReplayAllowed=False),sort_keys=True,separators=(',',':'))+'\n').encode()
def verify(fd,g,uid,state):
    P['check_dir'](fd,uid)
    require(P['read_member'](fd,NAME,uid)==expected(g,state),'REPLAY_HOLD_UNVERIFIED')
    return True
def publish(fd,g,uid,journal,reg,validate,verify_external):
    state=journal();validate(state,reg)
    require(state['phase']=='pending' and (state['direction']=='forward' or state['direction']=='rollback' and state['binding'].get('guardedRollback') is not None) and state['intent']=='quiesce' and state['completed']==[] and state['decision'] is None,'REPLAY_HOLD_DURABLE_INTENT')
    require(verify_external(g,state['binding']) is True and journal()==state,'REPLAY_HOLD_EXTERNAL_FENCE')
    P['check_dir'](fd,uid)
    P['publish_one'](fd,NAME,expected(g,state),g,uid)
    require(journal()==state,'REPLAY_HOLD_JOURNAL_DRIFT')
    return verify(fd,g,uid,state)

RESUME_NAME='console-mcp-maintenance-replay-resume'
def fresh_expected(g,state,reconciliation_pin):
    require(type(reconciliation_pin) is str and re.fullmatch('[a-f0-9]{64}',reconciliation_pin),'REPLAY_RECONCILIATION_PIN')
    expected(g,state)
    return (json.dumps(dict(schemaVersion=1,generation=g,bindingSha256=state['bindingSha256'],reconciliationSha256=reconciliation_pin,freshExecutionAllowed=True,historicalReplayAllowed=False),sort_keys=True,separators=(',',':'))+'\n').encode()
def publish_fresh(fd,g,uid,journal,reg,validate,reconciliation_pin,verify_reconciliation):
    """Only after a terminal selected-runtime decision and exact separately
    authorized reconciliation. No historical task is rewritten or released.
    The original hold remains present; no automatic call from cutover."""
    state=journal();validate(state,reg)
    require(state['phase'] in ('committed','rolled_back') and state['decision']==state['phase'] and state['intent'] is None,'REPLAY_FRESH_TERMINAL_REQUIRED')
    require(verify_reconciliation(state,reconciliation_pin) is True and journal()==state,'REPLAY_FRESH_RECONCILIATION_REQUIRED')
    P['check_dir'](fd,uid)
    require(verify(fd,g,uid,state) is True,'REPLAY_FRESH_HOLD_REQUIRED')
    raw=fresh_expected(g,state,reconciliation_pin)
    P['publish_one'](fd,RESUME_NAME,raw,g,uid)
    require(P['read_member'](fd,RESUME_NAME,uid)==raw and verify(fd,g,uid,state) is True and journal()==state,'REPLAY_FRESH_POST')
    return True
