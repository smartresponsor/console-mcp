#!/usr/bin/python3
"""Login-bound verifier. Only allowlisted kernel UIDs, bounded fixed operations."""
import fcntl
import grp
import json
import os
from pathlib import Path
import pwd
import re
import signal
import socket
import struct
import subprocess
import time
from site_config import desktop_site, assert_desktop_owner, desktop_node
from importlib.machinery import SourceFileLoader
session = SourceFileLoader('visible_session', str(Path(__file__).with_name('visible-session.py'))).load_module().session
ROOT = Path(__file__).resolve().parents[3]
passive = SourceFileLoader('desktop_passive_protocol', str(Path(__file__).with_name('desktop-passive-protocol.py'))).load_module()

def status():
    s = session()
    eligible = s.get('Active') == 'yes' and s.get('LockedHint') == 'no'
    return {'ok': eligible, 'status': 'DESKTOP_SESSION_ELIGIBLE' if eligible else 'DESKTOP_SESSION_UNAVAILABLE',
            'session_id': s['Id'], 'user': s['Name'], 'display': os.environ['DISPLAY'],
            'visibility_verified': False, 'user_interaction_ready': False}

def _edge_cpu_sample():
    rows = {}
    for proc in Path('/proc').iterdir():
        if not proc.name.isdecimal():
            continue
        try:
            if proc.stat().st_uid != os.getuid():
                continue
            command = (proc / 'cmdline').read_bytes().replace(b'\0', b' ').decode('utf-8', 'replace')
            if not re.search(r'(?:^|/)(?:msedge|chrome|chromium)(?:\s|$)', command):
                continue
            raw = (proc / 'stat').read_text()
            fields = raw[raw.rfind(')') + 2:].split()
            kind = re.search(r'--type=([^\s]+)', command)
            rows[int(proc.name)] = (int(fields[1]), int(fields[11]) + int(fields[12]), fields[19], kind.group(1) if kind else 'browser')
        except (OSError, ValueError, IndexError):
            continue
    return rows

def edge_cpu_snapshot():
    before = _edge_cpu_sample()
    start = __import__('time').monotonic()
    __import__('time').sleep(2)
    after = _edge_cpu_sample()
    elapsed = __import__('time').monotonic() - start
    hz = os.sysconf('SC_CLK_TCK')
    rows = []
    for pid, (ppid, ticks, started, kind) in after.items():
        old = before.get(pid)
        if old is None or old[2] != started:
            continue
        rows.append({'pid': pid, 'ppid': ppid, 'type': kind, 'cpu_one_core_percent': round(max(0, ticks - old[1]) * 100 / (hz * elapsed), 1)})
    rows.sort(key=lambda x: x['cpu_one_core_percent'], reverse=True)
    return {'ok': True, 'status': 'PROCESS_CPU_SNAPSHOT_READY', 'sampled_seconds': round(elapsed, 2), 'process_count': len(rows), 'top': rows[:20], 'total_one_core_percent': round(sum(x['cpu_one_core_percent'] for x in rows), 1)}

def handle(request):
    if not isinstance(request, dict) or request.get('version') != 1 or not re.fullmatch(r'[a-zA-Z0-9-]{1,64}', request.get('requestId', '')):
        raise ValueError('Invalid envelope')
    op = request.get('operation')
    if set(request) - {'version', 'requestId', 'operation', 'targetId', 'windowId'}:
        raise ValueError('Unknown fields')
    state = status()
    if op == 'status':
        return state
    if op == 'process-cpu-snapshot':
        if not state['ok']:
            return {'ok': False, 'status': 'DESKTOP_SESSION_UNAVAILABLE'}
        return edge_cpu_snapshot()
    if op in ('window-inventory', 'window-inspect', 'window-inspect-focus', 'window-activate', 'window-focus-app-test'):
        if not state['ok']:
            return {'ok': False, 'status': 'DESKTOP_SESSION_UNAVAILABLE'}
        window_id = request.get('windowId')
        if op in ('window-inspect', 'window-activate'):
            if not isinstance(window_id, str) or not re.fullmatch(r'0x[0-9a-fA-F]{1,16}', window_id):
                raise ValueError('Invalid window ID')
        elif window_id is not None:
            raise ValueError('Unexpected window ID')
        env = {**os.environ, 'CONSOLE_MCP_DESKTOP_LOCAL': '1', 'CONSOLE_MCP_INTERACTIVE_USER': desktop_site()['desktop']['username']}
        cmd = ['/usr/bin/python3', str(Path(__file__).with_name('window-ops.py')), op]
        if window_id is not None:
            cmd.append(window_id)
        return json.loads(subprocess.check_output(cmd, env=env, text=True, timeout=12))
    if op not in ('verify', 'verify-background', 'focus') or not re.fullmatch(r'[A-Fa-f0-9]{32}', request.get('targetId', '')):
        raise ValueError('Unsupported command')
    # Native verification runs with the user's Xauthority, never the service's.
    env = {**os.environ, 'CONSOLE_MCP_DESKTOP_LOCAL': '1', 'CONSOLE_MCP_INTERACTIVE_USER': desktop_site()['desktop']['username']}
    cli = 'desktop-focus-cli.js' if op == 'focus' else 'desktop-verify-cli.js'
    mode = [] if op == 'focus' else ['background' if op == 'verify-background' else 'interactive']
    return json.loads(subprocess.check_output([desktop_node(desktop_site()), str(ROOT / 'dist/cli' / cli), request['targetId'], *mode], env=env, text=True, timeout=12))

def main():
    session()
    uid = assert_desktop_owner()
    site = desktop_site()
    lock = open(f'/run/user/{uid}/console-mcp-desktop-agent.lock', 'w')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    allowed = {uid, site['serviceUid']}
    if 'visibleServiceUid' in site['desktop']:
        allowed.add(site['desktop']['visibleServiceUid'])
    path = Path('/run/console-mcp-desktop/agent.sock')
    path.unlink(missing_ok=True)  # only after acquiring exclusive lock
    signal.signal(signal.SIGTERM, lambda *_: exit(0))
    with socket.socket(socket.AF_UNIX) as server:
        server.bind(str(path))
        os.chmod(path, 0o660)
        server.listen(8)
        try:
            while True:
                client, _ = server.accept()
                with client:
                    client.settimeout(3)
                    _, uid, _ = struct.unpack('3i', client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
                    if uid not in allowed:
                        continue
                    request = {}
                    try:
                        data = b''
                        frame_deadline=time.monotonic()+3
                        while b'\n' not in data:
                            remaining=frame_deadline-time.monotonic()
                            if remaining<=0:raise ValueError('Frame deadline')
                            client.settimeout(remaining)
                            chunk = client.recv(1024)
                            if not chunk or len(data) + len(chunk) > 4096:
                                raise ValueError('Invalid request')
                            data += chunk
                        def unique(pairs):
                            obj={}
                            for key,value in pairs:
                                if key in obj:raise ValueError('Duplicate field')
                                obj[key]=value
                            return obj
                        frame,extra=data.split(b'\n',1)
                        if extra:raise ValueError('Unexpected trailing frame')
                        request = json.loads(frame,object_pairs_hook=unique)
                        if isinstance(request,dict) and request.get('version') == 2:
                            passive.parse_envelope(request)
                            if os.getuid()!=desktop_site()['ownerUid'] or os.geteuid()!=desktop_site()['ownerUid']:
                                raise ValueError('Wrong desktop user')
                            env={**os.environ,'CONSOLE_MCP_DESKTOP_LOCAL':'1','CONSOLE_MCP_INTERACTIVE_USER':desktop_site()['desktop']['username']}
                            response=passive.run_passive(request,client,
                                [desktop_node(desktop_site()),str(ROOT/'dist/cli/desktop-passive-cli.js'),request['targetId']],env)
                        else:
                            response = handle(request)
                    except (ValueError, OSError, RuntimeError, subprocess.SubprocessError) as exc:
                        # Preserve fail-closed behavior; expose only an allowlisted diagnostic class.
                        cause = ('CHILD_TIMEOUT' if isinstance(exc, subprocess.TimeoutExpired) else
                                 'CHILD_EXIT_NONZERO' if isinstance(exc, subprocess.CalledProcessError) else
                                 'INVALID_INPUT' if isinstance(exc, ValueError) else
                                 'IPC_OR_RUNTIME_ERROR')
                        response = {'ok': False, 'status': 'DESKTOP_SESSION_UNAVAILABLE', 'reason': cause,
                                    'visibility_verified': False, 'user_interaction_ready': False}
                    response['requestId'] = request.get('requestId') if isinstance(request, dict) else None
                    try:
                        client.sendall((json.dumps(response) + '\n').encode())
                    except OSError:
                        pass
        finally:
            path.unlink(missing_ok=True)

if __name__ == '__main__':
    main()
