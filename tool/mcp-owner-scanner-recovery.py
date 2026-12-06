#!/usr/bin/python3
"""One-time root-owner recovery with a retry-only successor witness.

This is an explicit administrative extension of recovery, NOT a normal
deployment entrypoint. It verifies the original admitted inventory and ticket,
preserves them byte-for-byte, and applies the independently qualified scanner
only to this recovery session. No new release activation is authorized.
"""
import ast
import fcntl
import hashlib
import json
import os
import runpy
import stat
import sys
from pathlib import Path

B = Path('/opt/console-mcp-deploy')
NEW = Path('/root/mcp-witness-v2.py')
NAME = 'browsing-pair-independent-witness.py'
OLD_SHA = '582b9cbcc8c8fc53338dcde9100444f5553de32e15f4c9a22cf5f335c0e28de1'
NEW_SHA = '7f097e40baa0c5f5fa08215fa468b5157470b7344306f8488d12abc4fdb77a7d'
G = '8bfe5a2555d04a62bdbb2400053855f2'

def need(ok, why):
    if not ok:
        raise RuntimeError(why)

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def trusted(p, directory=False):
    s = p.lstat()
    need(s.st_uid == 0 and not s.st_mode & 0o022, 'UNTRUSTED:'+str(p))
    need(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink == 1, 'TYPE:'+str(p))
    return p

def outside_checked_scan(raw):
    tree = ast.parse(raw)
    found = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == 'checked_scan']
    need(len(found) == 1, 'SCANNER_DELTA_SCOPE')
    tree.body.remove(found[0])
    return ast.dump(tree, include_attributes=False)

def main():
    need(os.getuid() == os.geteuid() == 0, 'ROOT_REQUIRED')
    need(sys.argv[1:] in (['--verify'], ['--owner-approve-recovery-scanner-v2']), 'EXPLICIT_ROOT_MODE_REQUIRED')
    execute = sys.argv[1] != '--verify'
    for p in (*reversed(B.parents), B, Path('/root')):
        trusted(p, True)
    os.environ.pop('CONSOLE_MCP_DEPLOY_ROOT', None)
    with trusted(B/'lock').open('r+b') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        regraw = trusted(B/'registry.json').read_bytes()
        reg = json.loads(regraw)
        h = reg['operatorHashes']
        def pinned(name):
            p = trusted(B/name)
            need(digest(p.read_bytes()) == h[name], 'PIN:'+name)
            return p
        R = runpy.run_path(str(pinned('browsing-pair-root-session.py')))
        for name in R['declared_operator_scope'](pinned('prepare.py').read_bytes(), h):
            R['verify_operator_member'](B, name, h)
        old = pinned(NAME).read_bytes()
        new = trusted(NEW).read_bytes()
        need(digest(old) == OLD_SHA and digest(new) == NEW_SHA, 'SCANNER_VERSION_DRIFT')
        need(outside_checked_scan(old) == outside_checked_scan(new), 'NON_RETRY_DELTA_DENIED')
        D = runpy.run_path(str(pinned('deploy.py')), run_name='admin_deploy_library')
        load = lambda name: R['load_operator'](name, h)
        C = load('browsing-pair-cutover.py')
        S = R['RootSession'](lock, reg, D)
        try:
            H = runpy.run_path(str(pinned('admission-lock.py')))
            F = load('browsing-pair-release-fence.py')
            U = load('browsing-pair-host-service.py')
            with F['exclusive_session'](H,H['production_boundary'](),lambda:F['require_retired'](U['empty'])) as fence:
                S.release_fence = fence
                s = S.bind_transaction(C['validate'],recover=True)
                b = C['binding'](reg)
                need(b['checkpoint'].endswith('-'+G),'GENERATION_CHANGED')
                need((s['phase'],s['direction'],s['intent'],s['decision']) == ('pending','rollback','restart_legacy',None),'TRANSACTION_CHANGED')
                need(s['completed'] == ['quiesce','drain_worker','stop_worker','restore_config'] and s.get('resumeProgress') is None,'PROGRESS_CHANGED')
                load('browsing-pair-activation-admission.py')['admit_recovery'](S,b,s)
                host = load('browsing-pair-fixed-host.py')['factory'](S,b,C,D)
                need(host.verify_recovery_identity(b) is True,'RECOVERY_IDENTITY')
                need(host.verify_maintenance_authority(b) is True,'MAINTENANCE_AUTHORITY')
                need(host.verify_replay_hold(G,b) is True,'REPLAY_HOLD')
                need(host.verify_unix_startup_marker(b,G) is True,'INGRESS_MARKER')
                need(host.verify_cold_tcp_fence(b,G) is True,'COLD_TCP_FENCE')
                need(host.ops.producers.verify_execution_hold(s) is True,'PRODUCER_HOLD')
                need(S.read() == s,'JOURNAL_DRIFT')
                print('RECOVERY_SCANNER_DELTA_AND_ORIGINAL_ADMISSION_PASS',flush=True)
                if not execute:
                    return
                # Explicit owner invocation authorizes exactly this successor,
                # separately from the historical immutable activation ticket.
                audit = dict(kind='root-owner-recovery-scanner-successor',generation=G,originalRegistrySha256=digest(regraw),originalAdmissionSha256=s['activationAdmission']['admissionSha256'],bindingSha256=s['bindingSha256'],oldScannerSha256=OLD_SHA,newScannerSha256=NEW_SHA,scope='rollback-recovery-only')
                ap=Path('/root')/('mcp-recovery-scanner-owner-'+G+'.json')
                raw=(json.dumps(audit,sort_keys=True,separators=(',',':'))+'\n').encode()
                try:
                    fd=os.open(ap,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
                except FileExistsError:
                    need(trusted(ap).read_bytes()==raw,'OWNER_RECORD_CONFLICT')
                else:
                    with os.fdopen(fd,'wb') as out:
                        out.write(raw);out.flush();os.fsync(out.fileno())
                    d=os.open(ap.parent,os.O_RDONLY|os.O_DIRECTORY)
                    try:os.fsync(d)
                    finally:os.close(d)
                need(trusted(ap).read_bytes()==raw and digest(trusted(NEW).read_bytes())==NEW_SHA,'OWNER_RECORD_DRIFT')
                # Preserve every original check; only the verified retry
                # implementation changes for the current host instance.
                host.m['independent']=runpy.run_path(str(NEW),run_name='owner_admitted_recovery_scanner')
                backend=load('browsing-pair-lifecycle.py')['Lifecycle'](b,host)
                result=C['recover'](s,reg,S.write,backend)
                need(result['phase']=='rolled_back' and result['decision']=='rolled_back','RECOVERY_NOT_TERMINAL')
                need(S.read()==result and trusted(B/'registry.json').read_bytes()==regraw,'RECOVERY_POST_DRIFT')
                print('SCANNER_SUCCESSOR_RECOVERY_ROLLED_BACK',flush=True)
        finally:
            S.close()

if __name__=='__main__':
    main()
