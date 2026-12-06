import os, stat, fcntl, json, hashlib, runpy
from pathlib import Path

B = Path('/opt/console-mcp-deploy')
G = '8bfe5a2555d04a62bdbb2400053855f2'

def need(ok, msg):
    if not ok:
        raise RuntimeError(msg)

def trusted(p, directory=False):
    s = p.lstat()
    need(s.st_uid == 0 and not s.st_mode & 0o022, 'UNTRUSTED: '+str(p))
    need(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink == 1, 'TYPE: '+str(p))
    return p

need(os.getuid() == os.geteuid() == 0, 'ROOT_REQUIRED')
for p in (*reversed(B.parents), B):
    trusted(p, True)
os.environ.pop('CONSOLE_MCP_DEPLOY_ROOT', None)
with trusted(B/'lock').open('r+b') as lock:
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    raw = trusted(B/'registry.json').read_bytes()
    reg = json.loads(raw)
    h = reg['operatorHashes']
    def pinned(name):
        p = trusted(B/name)
        need(hashlib.sha256(p.read_bytes()).hexdigest() == h[name], 'PIN: '+name)
        return p
    R = runpy.run_path(str(pinned('browsing-pair-root-session.py')))
    names = R['declared_operator_scope'](pinned('prepare.py').read_bytes(), h)
    for name in names:
        R['verify_operator_member'](B, name, h)
    D = runpy.run_path(str(pinned('deploy.py')), run_name='admin_deploy_library')
    load = lambda name: R['load_operator'](name, h)
    C = load('browsing-pair-cutover.py')
    S = R['RootSession'](lock, reg, D)
    try:
        H = runpy.run_path(str(pinned('admission-lock.py')))
        F = load('browsing-pair-release-fence.py')
        U = load('browsing-pair-host-service.py')
        with F['exclusive_session'](H, H['production_boundary'](), lambda: F['require_retired'](U['empty'])) as fence:
            S.release_fence = fence
            s = S.bind_transaction(C['validate'], recover=True)
            b = C['binding'](reg)
            need(b['checkpoint'].endswith('-'+G), 'GENERATION_CHANGED')
            need((s['phase'], s['direction'], s['intent'], s['decision']) == ('pending','rollback','restart_legacy',None), 'TRANSACTION_CHANGED')
            need(s['completed'] == ['quiesce','drain_worker','stop_worker','restore_config'] and s.get('resumeProgress') is None, 'UNEXPECTED_PROGRESS')
            load('browsing-pair-activation-admission.py')['admit_recovery'](S,b,s)
            host = load('browsing-pair-fixed-host.py')['factory'](S,b,C,D)
            for check in (host.verify_recovery_identity(b), host.verify_maintenance_authority(b), host.verify_replay_hold(G,b), host.verify_unix_startup_marker(b,G), host.ops.producers.verify_execution_hold(s)):
                need(check is True, 'RECOVERY_WITNESS_FAILED')
            tcp = host.boundary.tcp
            pin = tcp.close()
            need(tcp.verify(pin) is True and host.verify_root_producer_exclusion(b,G) is True and S.read() == s, 'POST_FENCE_WITNESS_FAILED')
            print('MAINTENANCE_FENCE_RESTORED', pin)
    finally:
        S.close()
