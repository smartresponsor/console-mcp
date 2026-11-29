"""Version 2 passive probe: bounded read-only child; no interaction authority."""
import json
import os
import re
import selectors
import signal
import subprocess
import time

MAX_REPLY=65536
def deny(reason):
    return dict(ok=False,status='PASSIVE_NATIVE_OBSERVATION_UNAVAILABLE',reason=reason,
                visibility_verified=False,user_interaction_ready=False,execution_authorized=False)

def parse_envelope(request):
    if type(request) is not dict or set(request)!={'version','operation','requestId','targetId','deadlineNs'}:
        raise ValueError('Invalid passive envelope')
    if type(request['version']) is not int or request['version']!=2 or request['operation']!='observe-passive':
        raise ValueError('Invalid passive operation')
    if not isinstance(request['requestId'],str) or not re.fullmatch(r'[A-Za-z0-9-]{1,64}',request['requestId']):
        raise ValueError('Invalid request ID')
    if not isinstance(request['targetId'],str) or not re.fullmatch(r'[A-Fa-f0-9]{32}',request['targetId']):
        raise ValueError('Invalid target')
    deadline=request['deadlineNs']
    if type(deadline) is not int or deadline>time.monotonic_ns()+10_000_000_000:
        raise ValueError('Invalid deadline')
    return deadline

def run_passive(request,client,argv,env):
    deadline=parse_envelope(request)
    if time.monotonic_ns()>=deadline:return deny('DEADLINE_EXHAUSTED')
    # EOF or extra bytes before dispatch are never permission to execute.
    import socket
    def peer_closed():
        try:
            client.recv(1,socket.MSG_PEEK|socket.MSG_DONTWAIT)
            return True
        except BlockingIOError:return False
        except OSError:return True
    if peer_closed():return deny('PEER_DISCONNECTED')
    child=subprocess.Popen(argv,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
                           stderr=subprocess.DEVNULL,start_new_session=True)
    result=None
    data=bytearray()
    try:
        with selectors.DefaultSelector() as sel:
            sel.register(client,selectors.EVENT_READ,'peer')
            sel.register(child.stdout,selectors.EVENT_READ,'stdout')
            while True:
                remaining=(deadline-time.monotonic_ns())/1e9
                if remaining<=0:result=deny('DEADLINE_EXHAUSTED');break
                events=sel.select(min(remaining,.05))
                if any(key.data=='peer' for key,_ in events):
                    result=deny('PEER_DISCONNECTED');break
                for key,_ in events:
                    if key.data!='stdout':continue
                    chunk=os.read(child.stdout.fileno(),4096)
                    if chunk:
                        data.extend(chunk)
                        if len(data)>MAX_REPLY:result=deny('RESPONSE_LIMIT');break
                    else:
                        sel.unregister(child.stdout)
                        # Observe exit without reaping: the PID cannot be
                        # reused before the finally block kills its group.
                        witness=None
                        while time.monotonic_ns()<deadline:
                            if peer_closed():break
                            witness=os.waitid(os.P_PID,child.pid,os.WEXITED|os.WNOHANG|os.WNOWAIT)
                            if witness is not None:break
                            time.sleep(.005)
                        result=deny('PROBE_FAILED')
                        if witness is None or witness.si_code!=os.CLD_EXITED or witness.si_status!=0:
                            break
                        try:
                            body=json.loads(data)
                            if isinstance(body,dict) and body.get('target_id')==request['targetId'] and body.get('status')=='PASSIVE_NATIVE_WINDOW_OBSERVED' and body.get('ok') is True:
                                result=dict(ok=True,status=body['status'],target_id=request['targetId'],
                                    native_window_observed=True,visibility_verified=False,user_interaction_ready=False,execution_authorized=False)
                        except (ValueError,TypeError):pass
                        break
                if result is not None:break
        if time.monotonic_ns()>=deadline:result=deny('DEADLINE_EXHAUSTED')
        if peer_closed():result=deny('PEER_DISCONNECTED')
        return result
    finally:
        # This PID is an unreaped direct child/session leader created here.
        # No persisted PID signalling. A child that deliberately escapes the
        # process group is outside this containment claim.
        try:os.killpg(child.pid,signal.SIGKILL)
        except ProcessLookupError:pass
        child.stdout.close()
        child.wait(timeout=1)
