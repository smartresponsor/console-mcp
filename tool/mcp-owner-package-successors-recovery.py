#!/usr/bin/python3
"""One-time root-owner continuation after a verified system Python package upgrade.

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
import subprocess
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
    need(sys.argv[1:] in (['--verify'], ['--owner-approve-package-successors']), 'EXPLICIT_ROOT_MODE_REQUIRED')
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
                need((s['phase'],s['direction'],s['intent'],s['decision'])==('pending','rollback','resume_ingress','rolled_back'),'TRANSACTION_CHANGED')
                need(s['completed']==['quiesce','drain_worker','stop_worker','restore_config','restart_legacy','verify_legacy'],'PROGRESS_CHANGED')
                rp=s['resumeProgress'];pp=s['producerProgress']
                need(rp['completed']==['unix_ingress','tcp_fence'] and rp['intent']=='external_producers','RESUME_SCOPE')
                need(pp['opened']==['console-mcp-visible-worker.service:remove','console-mcp-visible-worker.service:reload','console-mcp-visible-worker.service:restore','console-mcp-grants-web-worker.service:remove','console-mcp-grants-web-worker.service:reload'] and pp['openIntent']=='console-mcp-grants-web-worker.service:restore','PRODUCER_SCOPE')
                load('browsing-pair-activation-admission.py')['admit_recovery'](S,b,s)
                host = load('browsing-pair-fixed-host.py')['factory'](S,b,C,D)
                need(host.verify_recovery_identity(b) is True,'RECOVERY_IDENTITY')
                need(host.verify_maintenance_authority(b) is True,'MAINTENANCE_AUTHORITY')
                need(host.verify_replay_hold(G,b) is True,'REPLAY_HOLD')
                need(host.boundary.observe_kernel_boundaries(b,G)=={'unix_ingress':'open','tcp_fence':'open'},'INGRESS_ALREADY_OPEN_REQUIRED')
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
                need(selected_pid==830149 and host.verify_resume_identity(b,G,rp['evidence']) is True,'SELECTED_RUNTIME_PIN')
                print('SELECTED_RUNTIME_PASS PID='+str(selected_pid),flush=True)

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
                need(trusted(dp).read_bytes()==draw,'PRIOR_DIAG_OWNER_RECORD_MISMATCH')
                old_hash='e50d468e8b0adfb05733f5b87b3cff34829c4a8c1aea50c865aa8bdfe4bb150f'
                new_hash='6aadb2fdb67d93edade833a074619e6be6b060d25ef47b0cebb6f0aa952bd410'
                binary=Path('/usr/bin/python3.12')
                package='python3.12-minimal'
                version='3.12.3-1ubuntu0.18'
                def package_verify():
                    need(Path('/usr/bin/python3').resolve(strict=True)==binary,'PYTHON_SYMLINK_DRIFT')
                    need(digest(trusted(binary).read_bytes())==new_hash,'PYTHON_BINARY_DRIFT')
                    q=subprocess.run(['/usr/bin/dpkg-query','-W','-f=${Status} ${Version}',package],capture_output=True,text=True,check=True,timeout=10)
                    need(q.stdout=='install ok installed '+version,'PYTHON_PACKAGE_VERSION')
                    q=subprocess.run(['/usr/bin/dpkg-query','-S',str(binary)],capture_output=True,text=True,check=True,timeout=10)
                    need(q.stdout.strip() in (package+': '+str(binary),package+':amd64: '+str(binary)),'PYTHON_PACKAGE_OWNER')
                    q=subprocess.run(['/usr/bin/dpkg','-V',package],capture_output=True,text=True,check=True,timeout=20)
                    need(not q.stdout.strip() and not q.stderr.strip(),'PYTHON_PACKAGE_VERIFY')
                    return True
                need(package_verify() is True,'PYTHON_PACKAGE_PREFLIGHT')
                allowed={}
                historical=host.witness_plan(b)['restoredExecutables']
                # Only two explicitly named Python worker units may qualify.
                # No substitution for other executable changes or any UID.
                for u in ('console-mcp-visible-worker.service','console-mcp-grants-web-worker.service'):
                    a=historical[u]
                    if a['executableSha256']!=old_hash:continue
                    q=subprocess.run(['/usr/bin/systemctl','show','--property=ExecStart','--value',u],capture_output=True,text=True,check=True,timeout=5)
                    need(q.stdout.strip().startswith('{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 '),'PYTHON_UNIT_EXECSTART:'+u)
                    allowed[u]={'uid':a['uid'],'executableSha256':new_hash}
                visible='console-mcp-visible-worker.service'
                need(allowed.get(visible)=={'uid':992,'executableSha256':new_hash},'VISIBLE_SUCCESSOR_SCOPE')
                v=witness['unit'](visible);pid=int(v['MainPID'])
                need(v['ActiveState']=='active' and pid>0,'VISIBLE_PROCESS_CHANGED')
                need(os.readlink('/proc/'+str(pid)+'/exe')==str(binary),'VISIBLE_EXECUTABLE_PATH')
                need(witness['restored'](visible,v,pp['pins'][visible],allowed[visible]) is True,'VISIBLE_SUCCESSOR_IDENTITY')
                need(S.read()==s,'JOURNAL_DRIFT')
                record=dict(kind='root-owner-python-package-successor-recovery',generation=G,originalRegistrySha256=digest(regraw),originalAdmissionSha256=s['activationAdmission']['admissionSha256'],bindingSha256=s['bindingSha256'],priorDiagnosticOwnerRecordSha256=digest(draw),package=package,version=version,binary=str(binary),oldExecutableSha256=old_hash,newExecutableSha256=new_hash,approvedUnits=allowed,scope='existing-postdecision-rollback-only',historicalReplayAllowed=False)
                dest=Path('/root')/('mcp-python-package-successor-owner-'+G+'.json')
                payload=(json.dumps(record,sort_keys=True,separators=(',',':'))+'\n').encode()
                need(trusted(dest).read_bytes()==payload,'PRIOR_PYTHON_OWNER_RECORD_MISMATCH')
                grants='console-mcp-grants-web-worker.service'
                node=Path('/usr/bin/node')
                node_old='fde6a4bf8d0562f7751d1a2d6cb9b417c4cfe107bbcb0aa3e9a24e125e348f48'
                node_new='2f822d544601dfff107f57d945b649d15c5bf6302595735a6bd9cdc7ee9669bd'
                node_version='22.23.5-1nodesource1'
                need(historical[grants]=={'uid':993,'executableSha256':node_old},'NODE_HISTORICAL_PIN')
                def node_verify():
                    need(digest(trusted(node).read_bytes())==node_new,'NODE_BINARY_DRIFT')
                    q=subprocess.run(['/usr/bin/dpkg-query','-W','-f=${Status} ${Version}','nodejs'],capture_output=True,text=True,check=True,timeout=10)
                    need(q.stdout=='install ok installed '+node_version,'NODE_PACKAGE_VERSION')
                    q=subprocess.run(['/usr/bin/dpkg-query','-S',str(node)],capture_output=True,text=True,check=True,timeout=10)
                    need(q.stdout.strip() in ('nodejs: '+str(node),'nodejs:amd64: '+str(node)),'NODE_PACKAGE_OWNER')
                    q=subprocess.run(['/usr/bin/dpkg','-V','nodejs'],capture_output=True,text=True,check=True,timeout=30)
                    need(not q.stdout.strip() and not q.stderr.strip(),'NODE_PACKAGE_VERIFY')
                    return True
                need(node_verify() is True,'NODE_PACKAGE_PREFLIGHT')
                node_pin={'uid':993,'executableSha256':node_new}
                v=witness['unit'](grants);pid=int(v['MainPID'])
                need(v['ActiveState']=='active' and pid>0,'GRANTS_PROCESS_ABSENT')
                need(os.readlink('/proc/'+str(pid)+'/exe')==str(node),'GRANTS_EXECUTABLE_PATH')
                need(witness['restored'](grants,v,pp['pins'][grants],node_pin) is True,'GRANTS_SUCCESSOR_IDENTITY')
                # The next unit is still held. Its executable must match the
                # original admission, without any package-successor exception.
                tunnel='openai-repo-tunnel.service'
                q=subprocess.run(['/usr/bin/systemctl','show','--property=ExecStart','--value',tunnel],capture_output=True,text=True,check=True,timeout=5)
                need(q.stdout.startswith('{ path=/home/alex/.local/bin/tunnel-client ;'),'TUNNEL_EXECSTART')
                tunnel_file=Path('/home/alex/.local/bin/tunnel-client')
                need(tunnel_file.is_file() and not tunnel_file.is_symlink() and digest(tunnel_file.read_bytes())==historical[tunnel]['executableSha256'],'TUNNEL_ORIGINAL_HASH')
                need(S.read()==s,'JOURNAL_DRIFT')
                node_record=dict(kind='root-owner-node-package-successor-recovery',generation=G,originalRegistrySha256=digest(regraw),originalAdmissionSha256=s['activationAdmission']['admissionSha256'],bindingSha256=s['bindingSha256'],priorPythonOwnerRecordSha256=digest(payload),package='nodejs',version=node_version,binary=str(node),oldExecutableSha256=node_old,newExecutableSha256=node_new,approvedUnits={grants:node_pin},scope='existing-postdecision-rollback-only',historicalReplayAllowed=False)
                node_dest=Path('/root')/('mcp-node-package-successor-owner-'+G+'.json')
                node_payload=(json.dumps(node_record,sort_keys=True,separators=(',',':'))+'\n').encode()
                print('PYTHON_PACKAGE_SUCCESSOR_PASS',flush=True)
                print('NODE_PACKAGE_SUCCESSOR_PASS',flush=True)
                print('REPO_TUNNEL_ORIGINAL_HASH_PASS',flush=True)
                if not execute:return
                try:
                    fd=os.open(node_dest,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600)
                except FileExistsError:
                    need(trusted(node_dest).read_bytes()==node_payload,'NODE_OWNER_RECORD_CONFLICT')
                else:
                    with os.fdopen(fd,'wb') as out:
                        out.write(node_payload);out.flush();os.fsync(out.fileno())
                    d=os.open(node_dest.parent,os.O_RDONLY|os.O_DIRECTORY)
                    try:os.fsync(d)
                    finally:os.close(d)
                original_restored=witness['restored']
                def restored(u,props,pin,approved):
                    if u not in (visible,grants):return original_restored(u,props,pin,approved)
                    st=S.read()
                    need(st['phase']=='pending' and st['direction']=='rollback' and st['intent']=='resume_ingress' and st['decision']=='rolled_back','PACKAGE_SUCCESSOR_SCOPE')
                    progress=st['resumeProgress']
                    need((progress['completed'],progress['intent']) in ((['unix_ingress','tcp_fence'],'external_producers'),(['unix_ingress','tcp_fence','external_producers'],None)),'PACKAGE_SUCCESSOR_BOUNDARY')
                    need(approved==historical[u],'PACKAGE_HISTORICAL_PIN')
                    need(trusted(dest).read_bytes()==payload and trusted(node_dest).read_bytes()==node_payload and trusted(dp).read_bytes()==draw and trusted(ap).read_bytes()==raw,'PACKAGE_OWNER_RECORD_DRIFT')
                    target,approved_successor,check=(binary,allowed[visible],package_verify) if u==visible else (node,node_pin,node_verify)
                    need(approved_successor['uid']==approved['uid'],'PACKAGE_UID_DRIFT')
                    p=int(props['MainPID'])
                    need(os.readlink('/proc/'+str(p)+'/exe')==str(target),'PACKAGE_PROCESS_PATH')
                    need(check() is True,'PACKAGE_DRIFT')
                    result=original_restored(u,props,pin,approved_successor)
                    need(S.read()==st,'PACKAGE_JOURNAL_DRIFT')
                    return result
                witness['restored']=restored
                need(host.observe_resume_boundaries(b,G)=={'unix_ingress':'open','tcp_fence':'open','external_producers':'partial'},'RESUME_BOUNDARY_DRIFT')
                backend=load('browsing-pair-lifecycle.py')['Lifecycle'](b,host)
                result=C['recover'](s,reg,S.write,backend)
                need(result['phase']=='rolled_back' and result['decision']=='rolled_back','RECOVERY_NOT_TERMINAL')
                need(S.read()==result and trusted(B/'registry.json').read_bytes()==regraw,'RECOVERY_POST_DRIFT')
                print('PACKAGE_SUCCESSOR_RECOVERY_ROLLED_BACK',flush=True)
        finally:
            S.close()

if __name__=='__main__':
    main()
