#!/usr/bin/python3
"""Pinned Console MCP switch. Root only; no caller-controlled paths or commands."""
import fcntl, hashlib, json, os, pathlib, re, subprocess, sys, time, uuid, runpy
STORE_SELECTOR = runpy.run_path(str(pathlib.Path(__file__).with_name('release-store-selector.py')))['store']
BASE = pathlib.Path('/opt/console-mcp-deploy')
DROP = pathlib.Path('/etc/systemd/system/console-mcp.service.d/90-versioned-runtime.conf')
UNIT = 'console-mcp.service'
WORKER_UNIT = 'console-mcp-repository-write.service'
# Security gate: worker mutation is not yet race-safe. Ship other runtime fixes without activating it.
WORKER_ENABLED = False
# Legacy preservation-only switch remains disabled. Paired transactions use
# separately owner-admitted exact generations through the pinned root session.
PRESERVATION_CUTOVER_ENABLED = False
WORKER_PIN = BASE / 'repository-write-release.env'
PARTS = ('dist','node_modules','tool','policy','ops','config','src','bin','prompt','package.json','package-lock.json')
LIVE = '/home/alex/smartresponse/mcp/console-mcp'

def atomic(path, data, mode=0o600):
    tmp = path.with_name(path.name + '.tmp')
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, mode)
    with os.fdopen(fd, 'wb') as out:
        out.write(data); out.flush(); os.fsync(out.fileno())
    os.chmod(tmp, mode); os.replace(tmp, path)
    fd = os.open(path.parent, os.O_DIRECTORY); os.fsync(fd); os.close(fd)

def verify(tree):
    # This existing installed operator is already part of the protected
    # operatorHashes set. No new unpinned helper is introduced.
    import stat
    module=pathlib.Path(__file__).with_name('browsing-pair-admission.py')
    s=module.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022 or s.st_nlink!=1:
        raise PermissionError('RELEASE_INVENTORY_OPERATOR_UNTRUSTED')
    verifier=runpy.run_path(str(module),run_name='release_inventory_verifier')
    return verifier['verify_release'](tree,0)

def release(reg, key):
    name = reg[key]
    if not isinstance(name,str) or not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9._-]{0,100}',name):
        raise RuntimeError('invalid pinned release identity')
    root = STORE_SELECTOR(BASE)
    tree = root / name
    if tree.is_symlink() or not tree.resolve(strict=True).is_relative_to(root.resolve()):
        raise RuntimeError('release escapes protected root')
    return tree

def preservation_admission(tree):
    # Old releases have no preservation client; remain rollback-compatible.
    if not ((tree / 'src/engine/preservation-baseline.ts').exists() or (tree / 'dist/engine/preservation-baseline.js').exists()):
        return None
    module = pathlib.Path(__file__).with_name('preservation-admission.py')
    import stat
    st = module.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022 or st.st_nlink != 1:
        raise PermissionError('PRESERVATION_ADMISSION_OPERATOR_UNTRUSTED')
    admission = runpy.run_path(str(module))
    return admission['admission'](tree)

def pair_required(tree):
    return (tree/'dist/engine/chat-prompt-screenshot-runtime.js').exists() or (tree/'src/engine/chat-prompt-screenshot-runtime.ts').exists()

def pair_admission(tree):
    if not pair_required(tree):return None
    module=pathlib.Path(__file__).with_name('browsing-pair-admission.py')
    import stat
    s=module.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022 or s.st_nlink!=1:
        raise PermissionError('PAIR_ADMISSION_OPERATOR_UNTRUSTED')
    return runpy.run_path(str(module),run_name='paired_admission')['authorized_binding'](tree.name)

def check_pair_generation(tree,reg):
    actual=pair_admission(tree)
    if actual!=reg.get('browsingPair'):
        raise RuntimeError('PAIR_GENERATION_DRIFT')
    return actual

def pair_runtime_plan(tree,pair,show):
    if pair is None:return None
    module=pathlib.Path(__file__).with_name('browsing-pair-runtime.py')
    import stat
    s=module.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022 or s.st_nlink!=1:
        raise PermissionError('PAIR_RUNTIME_OPERATOR_UNTRUSTED')
    runtime=runpy.run_path(str(module),run_name='paired_runtime_plan')
    browsing=BASE/'browsing-releases'/pair['consoleSHA']/pair['browsingSHA']
    return runtime['initial_plan'](tree,browsing,pair,show,os.path.lexists)

def override(tree, preservation_binding=None):
    lines = ['[Service]', 'Environment=CONSOLE_MCP_MANAGED_RUNTIME=systemd CONSOLE_MCP_INTERACTIVE_UID=1000']
    required = (tree / 'src/engine/preservation-baseline.ts').exists() or (tree / 'dist/engine/preservation-baseline.js').exists()
    if required:
        if (type(preservation_binding) is not tuple or len(preservation_binding)!=3 or preservation_binding[0]!='/run/console-mcp-preservation/broker.sock' or any(type(x) is not str or not re.fullmatch('[a-f0-9]{64}',x) for x in preservation_binding[1:])):
            raise RuntimeError('PRESERVATION_ADMISSION_REQUIRED')
        socket,bundle,config=preservation_binding
        lines.extend(['Environment=CONSOLE_MCP_PRESERVATION_SOCKET='+socket,'Environment=CONSOLE_MCP_PRESERVATION_BUNDLE_SHA256='+bundle,'Environment=CONSOLE_MCP_PRESERVATION_CONFIG_SHA256='+config])
    else:
        if preservation_binding is not None:
            raise RuntimeError('PRESERVATION_ROLLBACK_BINDING')
        lines.append('UnsetEnvironment=CONSOLE_MCP_PRESERVATION_SOCKET CONSOLE_MCP_PRESERVATION_BUNDLE_SHA256 CONSOLE_MCP_PRESERVATION_CONFIG_SHA256')
    if WORKER_ENABLED and (tree / 'dist/cli/repository-write-worker.js').is_file():
        lines.append('Environment=CONSOLE_MCP_REPO_WRITE_SOCKET=/run/console-mcp-repo-write/worker.sock')
    else:
        # An older rollback release must not inherit a worker socket from a newer release.
        lines.append('UnsetEnvironment=CONSOLE_MCP_REPO_WRITE_SOCKET')
    lines += ['BindReadOnlyPaths=' + str(tree / n) + ':' + LIVE + '/' + n for n in PARTS if (tree / n).exists()]
    return ('\n'.join(lines)+'\n').encode()

def ctl(*args):
    # Isolated check startup includes all ExecStartPost witnesses. Allow the
    # unit's 90-second startup deadline plus bounded D-Bus completion margin.
    # No change to production restart, stop, or other command budgets.
    check_restart = args in (
        ('restart', 'console-mcp-candidate-check.service'),
        ('restart', 'console-mcp-rollback-check.service'),
    )
    subprocess.run(['/usr/bin/systemctl', *args], check=True, timeout=105 if check_restart else 45, stdout=subprocess.DEVNULL)
def worker_unit_installed():
    result = subprocess.run(['/usr/bin/systemctl', 'show', '--property=LoadState', '--value', WORKER_UNIT],
                            check=False, timeout=15, capture_output=True, text=True)
    return result.returncode == 0 and result.stdout.strip() == 'loaded'
def worker_pin(tree):
    # Never allow a caller-supplied path: release() and verify() establish identity.
    if not re.fullmatch(r'[0-9a-f]{40}', tree.name):
        raise RuntimeError('writable worker release SHA invalid')
    if not (tree / 'dist/cli/repository-write-worker.js').is_file():
        raise RuntimeError('sealed release lacks writable worker executable')
    payload = ('CONSOLE_MCP_REPO_WRITE_RELEASE_DIR=' + str(tree) + '\n'
               + 'CONSOLE_MCP_REPO_WRITE_POLICY_ROOT=' + str(tree) + '\n').encode()
    atomic(WORKER_PIN, payload, 0o644)

def restart(tree):
    verify(tree)
    preservation_socket = preservation_admission(tree)
    has_worker = WORKER_ENABLED and (tree / 'dist/cli/repository-write-worker.js').is_file()
    if has_worker:
        worker_pin(tree)
    atomic(DROP,override(tree,preservation_socket),0o644)
    ctl('daemon-reload')
    if has_worker:
        # Restart independent writable namespace before exposing the new MCP runtime.
        ctl('restart', WORKER_UNIT)
        import socket as unix_socket
        socket_path = '/run/console-mcp-repo-write/worker.sock'
        for _ in range(30):
            try:
                with unix_socket.socket(unix_socket.AF_UNIX, unix_socket.SOCK_STREAM) as probe:
                    probe.settimeout(0.5)
                    probe.connect(socket_path)
                    # A successful connect alone can be a stale or unrelated listener.
                    # Probe the actual worker protocol with an operation that MUST be denied.
                    challenge = str(uuid.uuid4())
                    probe.sendall((json.dumps({'id': challenge, 'operation': 'releaseReadinessProbe', 'input': {}}) + '\n').encode())
                    response = b''
                    while b'\n' not in response and len(response) < 4096:
                        part = probe.recv(4096)
                        if not part: break
                        response += part
                    answer = json.loads(response.split(b'\n', 1)[0])
                    if (answer.get('id') != challenge or answer.get('ok') is not False
                            or answer.get('error') != 'Operation denied'):
                        raise RuntimeError('writable worker protocol identity mismatch')
                break
            except (OSError, TimeoutError, ValueError, json.JSONDecodeError):
                time.sleep(0.1)
        else:
            raise RuntimeError('writable worker protocol not ready')
    else:
        # Existing sealed rollback releases predate the worker: restore their original runtime.
        # Rollback must also work when the worker unit was never installed.
        ctl('stop', WORKER_UNIT) if worker_unit_installed() else None
    ctl('restart', UNIT)

def require_paired_admission_route(reg):
    # Routing is not authority. Old generations cannot enter the new session.
    h=reg.get('operatorHashes')
    if type(h) is not dict or not isinstance(h.get('browsing-pair-activation-admission.py'),str) or not re.fullmatch('[0-9a-f]{64}',h['browsing-pair-activation-admission.py']):
        raise RuntimeError('PAIRED_CUTOVER_NOT_ADMITTED')

def paired_transaction(lock,reg,*,recover=False,expected_admission_sha256=None):
    # Existing root session validates the separate owner record before any
    # durable pending write. Never infer authority from a global boolean.
    require_paired_admission_route(reg)
    import stat
    p=pathlib.Path(__file__).with_name('browsing-pair-root-session.py')
    s=p.lstat()
    if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_nlink!=1 or s.st_mode&0o022:
        raise RuntimeError('PAIR_ROOT_SESSION_UNTRUSTED')
    if hashlib.sha256(p.read_bytes()).hexdigest()!=reg.get('operatorHashes',{}).get(p.name):
        raise RuntimeError('PAIR_ROOT_SESSION_PIN')
    return runpy.run_path(str(p),run_name='paired_root_session')['dispatch'](lock,reg,globals(),recover=recover,expected_admission_sha256=expected_admission_sha256)

def recover(reg,*,lock=None):
    state = BASE / 'transaction.json'
    if state.exists() and json.loads(state.read_text())['phase'] not in ('committed','rolled_back'):
        saved=json.loads(state.read_text())
        # Never feed paired runtime journals into the Console-only recovery path.
        paired=saved.get('kind') == 'browsing-pair-first-rollout'
        if paired or reg.get('browsingPair') is not None:
            if not paired or reg.get('browsingPair') is None:
                raise RuntimeError('PAIRED_RECOVERY_JOURNAL_MISMATCH')
            if lock is None:raise RuntimeError('PAIRED_DEPLOYMENT_LOCK_REQUIRED')
            return paired_transaction(lock,reg,recover=True)
        if any(reg.get(k) is not None for k in ('maintenanceBootstrap','guardedRollback','browsingRuntimePlan')):
            raise RuntimeError('PAIRED_RECOVERY_REGISTRY_MISMATCH')
        if saved.get('rollback',reg['rollback']) != reg['rollback']: raise RuntimeError('pending rollback identity conflicts with registry')
        old = release(reg,'rollback'); verify(old); restart(old)
        subprocess.run(['/usr/bin/python3','-I',str(BASE/'gates.py'),'rollback'],check=True,timeout=60)
        atomic(state,json.dumps({'phase':'rolled_back','at':time.time()}).encode())
        # A rolled-back journal is terminal, never restart repeatedly on boot.
        state.rename(BASE / ('rollback-receipt-'+uuid.uuid4().hex+'.json'))
        print('ROLLBACK_COMPLETE')

def apply(reg,*,lock=None,expected_admission_sha256=None):
    new = release(reg,'candidate'); old = release(reg,'rollback')
    manifest=verify(new); verify(old)
    if not re.fullmatch(r'[0-9a-f]{40}',reg.get('sourceSHA','')) or manifest.get('sourceCommit') != reg['sourceSHA']:
        raise RuntimeError('candidate source identity is not attested')
    # Route only complete paired registry metadata to the single pinned
    # controller. Never fall through to the legacy Console-only switch.
    if pair_required(new) or any(reg.get(k) is not None for k in ('browsingPair','browsingRuntimePlan','maintenanceBootstrap','guardedRollback')):
        require_paired_admission_route(reg)
        if not pair_required(new) or any(reg.get(k) is None for k in ('browsingPair','browsingRuntimePlan','maintenanceBootstrap','guardedRollback')):
            raise RuntimeError('PAIRED_APPLY_REGISTRY_MISMATCH')
        if lock is None:raise RuntimeError('PAIRED_DEPLOYMENT_LOCK_REQUIRED')
        if expected_admission_sha256 is None:return paired_transaction(lock,reg)
        return paired_transaction(lock,reg,expected_admission_sha256=expected_admission_sha256)
    if expected_admission_sha256 is not None:raise RuntimeError('PAIRED_ACTIVATION_TICKET_WITHOUT_PAIR')
    # This gate precedes the cutover journal and any runtime restart.
    if ((new / 'src/engine/preservation-baseline.ts').exists() or (new / 'dist/engine/preservation-baseline.js').exists()) and not PRESERVATION_CUTOVER_ENABLED:
        raise RuntimeError('PRESERVATION_CUTOVER_NOT_ADMITTED')
    # Reject unavailable or mismatched owner brokers before starting a cutover transaction.
    preservation_admission(new)
    preservation_admission(old)
    pair=check_pair_generation(new,reg)
    # The existing release controller has no admitted paired switch/rollback yet.
    # A verified inventory alone must never authorize a partial cutover.
    if pair is not None:raise RuntimeError('PAIRED_CUTOVER_NOT_ADMITTED')
    # Gates are refreshed by a fixed root-owned verifier, never a caller-supplied READY flag.
    subprocess.run(['/usr/bin/python3','-I',str(BASE/'gates.py'),'pre'],check=True,timeout=120)
    atomic(BASE/'transaction.json',json.dumps({'phase':'pending','at':time.time(),'candidate':reg['candidate'],'rollback':reg['rollback'],'sourceSHA':reg['sourceSHA']}).encode())
    try:
        restart(new)
        subprocess.run(['/usr/bin/python3','-I',str(BASE/'gates.py'),'post'],check=True,timeout=120)
        atomic(BASE/'transaction.json',json.dumps({'phase':'committed','at':time.time(),'candidate':reg['candidate'],'rollback':reg['rollback'],'sourceSHA':reg['sourceSHA']}).encode())
        print('CUTOVER_COMMITTED')
    except BaseException:
        recover(reg,lock=lock); raise

def main():
    if os.geteuid()!=0: raise SystemExit('root required')
    expected=None
    ticket=None
    if len(sys.argv)==6 and sys.argv[1]=='apply' and sys.argv[2]=='--registry-sha256' and sys.argv[4]=='--activation-admission-sha256' and all(re.fullmatch('[a-f0-9]{64}',v) for v in (sys.argv[3],sys.argv[5])):
        expected,ticket=sys.argv[3],sys.argv[5]
    elif len(sys.argv)==4 and sys.argv[1]=='apply' and sys.argv[2]=='--registry-sha256' and re.fullmatch('[a-f0-9]{64}',sys.argv[3]):
        expected=sys.argv[3]
    elif len(sys.argv)!=2 or sys.argv[1] not in ('verify','apply','rollback','recover','status'):
        raise SystemExit('invalid operation')
    with (BASE/'lock').open('a') as lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        registry_raw=(BASE/'registry.json').read_bytes()
        if expected is not None and hashlib.sha256(registry_raw).hexdigest()!=expected:
            raise RuntimeError('PAIRED_BROKER_REGISTRY_DRIFT')
        reg=json.loads(registry_raw)
        if sys.argv[1]=='verify':
            for key in ('candidate','rollback'): verify(release(reg,key))
            print('SEALED_RELEASES_VERIFIED')
        elif sys.argv[1]=='apply':
            if (BASE/'transaction.json').exists() and json.loads((BASE/'transaction.json').read_text())['phase'] not in ('committed','rolled_back'): raise RuntimeError('recover pending transaction first')
            apply(reg,lock=lock,expected_admission_sha256=ticket)
        elif sys.argv[1]=='rollback':
            if any(reg.get(k) is not None for k in ('browsingPair','browsingRuntimePlan','maintenanceBootstrap','guardedRollback')):
                raise RuntimeError('PAIRED_RECOVERY_ADAPTER_NOT_ADMITTED')
            state=BASE/'transaction.json'
            if state.exists() and json.loads(state.read_text()).get('kind')=='browsing-pair-first-rollout':
                raise RuntimeError('PAIRED_RECOVERY_ADAPTER_NOT_ADMITTED')
            verify(release(reg,'rollback'))
            atomic(BASE/'transaction.json',json.dumps({'phase':'pending','rollback':reg['rollback']}).encode());recover(reg,lock=lock)
        elif sys.argv[1]=='recover': recover(reg,lock=lock)
        else: print((BASE/'transaction.json').read_text() if (BASE/'transaction.json').exists() else 'NOT_STARTED')
if __name__=='__main__': main()
