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
