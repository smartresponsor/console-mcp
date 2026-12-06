#!/usr/bin/python3
"""One-time root-owner rollback recovery with the reviewed diagnostic readiness fix.

This is an explicit administrative extension of recovery, NOT a normal
deployment entrypoint. It verifies the original admitted inventory and ticket,
preserves them byte-for-byte, and applies the independently qualified scanner
only to this recovery session. No new release activation is authorized.
"""
import ast
import copy
import fcntl
import hashlib
import json
import os
import runpy
import stat
import sys
import types
from pathlib import Path

B = Path('/opt/console-mcp-deploy')
NEW = Path('/root/mcp-witness-v2.py')
NAME = 'browsing-pair-independent-witness.py'
OLD_SHA = '582b9cbcc8c8fc53338dcde9100444f5553de32e15f4c9a22cf5f335c0e28de1'
NEW_SHA = '7f097e40baa0c5f5fa08215fa468b5157470b7344306f8488d12abc4fdb77a7d'
G = '8bfe5a2555d04a62bdbb2400053855f2'
DIAG = 'browsing-pair-diagnostic-receiver.py'
DIAG_NEW = Path('/root/mcp-diagnostic-receiver-v2.py')
DIAG_OLD_BLOB = 'dd1150bb32184454a3d12576234c1b2d06ac02c0'
DIAG_NEW_BLOB = '3357c7a01e3188771a0a877f5a62658c5cd9bd90'

def git_blob(raw):
    return hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest()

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
    need(sys.argv[1:] in (['--verify'], ['--owner-approve-diagnostic-successor-recovery']), 'EXPLICIT_ROOT_MODE_REQUIRED')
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
        old_diag=pinned(DIAG).read_bytes()
        new_diag=trusted(DIAG_NEW).read_bytes()
        need(git_blob(old_diag)==DIAG_OLD_BLOB and git_blob(new_diag)==DIAG_NEW_BLOB,'DIAG_BLOB_DRIFT')
        old_listen=b"self.sp=self.socket_pin();self.sock.listen(4);self.guard('bind')"
        new_bind=b"self.sp=self.socket_pin();self.guard('bind')\n            # Do not accept connections while expensive authority checks run.\n            # Publishers retry until a listening socket is available."
        old_receive=b"        deadline=time.monotonic()+timeout\n        self.sock.settimeout(remaining(deadline))"
        new_receive=b"        deadline=time.monotonic()+timeout\n        # Only now, after authority and process checks, allow connections.\n        # This avoids a stale queued client whose 1.5s deadline expired.\n        self.sock.listen(4)\n        self.sock.settimeout(remaining(deadline))"
        need(old_diag.count(old_listen)==1 and old_diag.count(old_receive)==1 and old_diag.replace(old_listen,new_bind).replace(old_receive,new_receive)==new_diag,'DIAG_DELTA_DENIED')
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
                need(s['phase']=='pending' and s['direction']=='rollback','TRANSACTION_CHANGED')
                prefix=['quiesce','drain_worker','stop_worker','restore_config','restart_legacy']
                need((s['intent'],s['decision'],s['completed']) in (
                    ('verify_legacy',None,prefix),
                    ('resume_ingress','rolled_back',prefix+['verify_legacy'])
                ) and s.get('resumeProgress') is None,'PROGRESS_CHANGED')
                load('browsing-pair-activation-admission.py')['admit_recovery'](S,b,s)
                host = load('browsing-pair-fixed-host.py')['factory'](S,b,C,D)
                need(host.verify_recovery_identity(b) is True,'RECOVERY_IDENTITY')
                need(host.verify_maintenance_authority(b) is True,'MAINTENANCE_AUTHORITY')
                need(host.verify_replay_hold(G,b) is True,'REPLAY_HOLD')
                need(host.verify_unix_startup_marker(b,G) is True,'INGRESS_MARKER')
                need(host.verify_cold_tcp_fence(b,G) is True,'COLD_TCP_FENCE')
                need(host.ops.producers.verify_execution_hold(s) is True,'PRODUCER_HOLD')
                need(S.read() == s,'JOURNAL_DRIFT')
                # The historical maintenance proof is verified as historical,
                # never returned as a claim about the successor process.
                witness = runpy.run_path(str(NEW),run_name='owner_admitted_recovery_scanner')
                original = host.witness_plan(b)['protected']
                need(witness['digest'](original)==b['maintenanceBootstrap']['browserIdentitySha256'],'HISTORICAL_PROTECTED_PIN')
                successor = copy.deepcopy(original)
                unit = successor['units']['repo-mcp.service']
                need(unit['invocation']=='2988ce4ccddb43c1a4180228568fca2a' and unit['process']['pid']==612839 and unit['process']['startTicks']=='146724405','HISTORICAL_REPO_IDENTITY')
                unit['invocation']='07cbd83150f64cc3ac9fb29c6296bdba'
                unit['process']['pid']=578073
                unit['process']['startTicks']='243440318'
                proc=Path('/proc/578073')
                canonical=Path('/home/alex/smartresponse/mcp/console-mcp')
                entry=canonical/'dist/engine/repo-standalone-runtime.js'

                def verify_successor():
                    need(witness['protected']()==successor,'PROTECTED_SUCCESSOR_DRIFT')
                    # Same exact other protected processes, same repo uid,
                    # cgroup, netns and executable hash as the historical pin.
                    need(os.readlink(proc/'cwd')==str(canonical),'REPO_SUCCESSOR_CWD')
                    argv=(proc/'cmdline').read_bytes().rstrip(b'\0').split(b'\0')
                    need(argv==[b'/usr/bin/node',os.fsencode(entry)],'REPO_SUCCESSOR_ENTRYPOINT')
                    oldproc=Path('/proc/612839')
                    try:
                        old_start=witness['stat_info'](oldproc)[1]
                    except (FileNotFoundError,ProcessLookupError):
                        old_start=None
                    need(old_start!='146724405','OLD_REPO_PROCESS_STILL_PRESENT')
                    need(witness['protected']()==successor,'PROTECTED_SUCCESSOR_RECHECK')
                    return True

                need(verify_successor() is True and S.read()==s,'SUCCESSOR_PREFLIGHT')
                print('REPO_SUCCESSOR_EXACT_IDENTITY_PASS',flush=True)
                # Check the previous owner record, the original pinned inventory
                # and the exact active guarded rollback runtime before proceeding.
                host.m['independent']=witness
                selected_pid=host.ops.switch.verify_console('rollback')
                need(selected_pid>0,'GUARDED_RUNTIME_ABSENT')
                print('DIAGNOSTIC_SUCCESSOR_PREFLIGHT_PASS PID='+str(selected_pid),flush=True)

                # Root owner explicitly accepts the discontinuity of this
                # single process. It does not attest uninterrupted service
                # or grant a new release activation or historical replay.
                audit=dict(kind='root-owner-repo-successor-recovery',generation=G,originalRegistrySha256=digest(regraw),originalAdmissionSha256=s['activationAdmission']['admissionSha256'],bindingSha256=s['bindingSha256'],oldScannerSha256=OLD_SHA,newScannerSha256=NEW_SHA,historicalProtected=original,approvedProtectedSuccessor=successor,scope='existing-rollback-only',continuousRepoIdentityProven=False,historicalReplayAllowed=False)
                ap=Path('/root')/('mcp-repo-successor-owner-'+G+'.json')
                raw=(json.dumps(audit,sort_keys=True,separators=(',',':'))+'\n').encode()
                need(trusted(ap).read_bytes()==raw,'PRIOR_OWNER_RECORD_MISMATCH')
                audit2=dict(kind='root-owner-diagnostic-successor-recovery',generation=G,originalRegistrySha256=digest(regraw),originalAdmissionSha256=s['activationAdmission']['admissionSha256'],bindingSha256=s['bindingSha256'],priorOwnerRecordSha256=digest(raw),oldReceiverSha256=digest(old_diag),newReceiverSha256=digest(new_diag),scope='existing-rollback-only',historicalReplayAllowed=False)
                dp=Path('/root')/('mcp-diagnostic-successor-owner-'+G+'.json')
                draw=(json.dumps(audit2,sort_keys=True,separators=(',',':'))+'\n').encode()
                if not execute:
                    print('DIAGNOSTIC_SUCCESSOR_VERIFY_PASS',flush=True)
                    return
                try:
                    fd=os.open(dp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
                except FileExistsError:
                    need(trusted(dp).read_bytes()==draw,'DIAG_OWNER_RECORD_CONFLICT')
                else:
                    with os.fdopen(fd,'wb') as out:
                        out.write(draw);out.flush();os.fsync(out.fileno())
                    d=os.open(dp.parent,os.O_RDONLY|os.O_DIRECTORY)
                    try:os.fsync(d)
                    finally:os.close(d)
                need(trusted(dp).read_bytes()==draw and trusted(DIAG_NEW).read_bytes()==new_diag,'DIAG_OWNER_RECORD_DRIFT')
                host.m['independent']=witness
                # A separate explicit recovery-only authority, not a forged
                # historical digest. Keep every other original exclusion
                # check, including the independent native descriptor proof.
                def assert_successor_external_excluded(g,binding):
                    host.same(binding)
                    state=S.read()
                    need(g==G and binding==b and state['direction']=='rollback' and state['phase']=='pending','SUCCESSOR_RECOVERY_SCOPE')
                    need(trusted(ap).read_bytes()==raw,'OWNER_RECORD_DRIFT')
                    need(host.verify_cold_tcp_fence(b,g) is True and host.verify_unix_startup_marker(b,g) is True and host.boundary.verify_predecision_unix_exclusion(b,g) is True,'SUCCESSOR_EXTERNAL_BOUNDARY')
                    need(verify_successor() is True,'SUCCESSOR_IDENTITY')
                    need(host.verify_root_producer_exclusion(b,g) is True and S.read()==state,'SUCCESSOR_EXTERNAL_WITNESS')
                    need(verify_successor() is True and trusted(ap).read_bytes()==raw,'SUCCESSOR_POST_DRIFT')
                    return True

                host.assert_external_excluded=assert_successor_external_excluded
                # Reuse the original admitted DiagnosticWitness, its real
                # authority, process pins, snapshot validation and cleanup.
                # Only its status-only receiver is replaced for this session.
                diag=runpy.run_path(str(DIAG_NEW),run_name='owner_admitted_diagnostic_receiver')
                def verify_guarded_rollback_runtime(ops,binding,g):
                    ops.same(binding,g)
                    state=S.read()
                    need(binding==b and g==G and state['phase']=='pending' and state['direction']=='rollback' and (state['intent'],state['decision']) in (('verify_legacy',None),('resume_ingress','rolled_back')),'DIAG_SUCCESSOR_SCOPE')
                    need(trusted(dp).read_bytes()==draw and trusted(ap).read_bytes()==raw and trusted(DIAG_NEW).read_bytes()==new_diag,'DIAG_SUCCESSOR_AUTHORITY_DRIFT')
                    need(verify_successor() is True,'DIAG_SUCCESSOR_REPO_DRIFT')
                    pid=ops.switch.verify_console('rollback')
                    need(pid==selected_pid,'DIAG_SUCCESSOR_RUNTIME_DRIFT')
                    m=load('browsing-pair-diagnostic-host.py')
                    obj=m['DiagnosticWitness'](binding,g,ops.journal,ops.reg,ops.validate,ops.host,ops.switch.bridge,ops.switch.verify_bridge(),ops.switch.show,rollback=True)
                    obj.receiver=diag
                    print('DIAGNOSTIC_PROBE_BEGIN '+state['intent'],flush=True)
                    result=obj.probe('console',pid)
                    need(result.get('drained') is True and result.get('activeCount')==0 and result.get('pid')==pid,'DIAG_SUCCESSOR_SNAPSHOT')
                    need(S.read()==state and verify_successor() is True and trusted(dp).read_bytes()==draw,'DIAG_SUCCESSOR_POST_DRIFT')
                    print('DIAGNOSTIC_PROBE_PASS '+state['intent'],flush=True)
                    return True
                ops=host.ops
                need(ops.host is host,'DIAG_SUCCESSOR_HOST_BINDING')
                ops.verify_guarded_rollback_runtime=types.MethodType(verify_guarded_rollback_runtime,ops)
                backend=load('browsing-pair-lifecycle.py')['Lifecycle'](b,host)
                result=C['recover'](s,reg,S.write,backend)
                need(result['phase']=='rolled_back' and result['decision']=='rolled_back','RECOVERY_NOT_TERMINAL')
                need(S.read()==result and trusted(B/'registry.json').read_bytes()==regraw,'RECOVERY_POST_DRIFT')
                print('DIAGNOSTIC_SUCCESSOR_RECOVERY_ROLLED_BACK',flush=True)
        finally:
            S.close()

if __name__=='__main__':
    main()
