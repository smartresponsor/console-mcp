import argparse, hashlib, http.client, json, os, pathlib, platform, re, secrets, shutil, socket, stat, subprocess, sys, tarfile, tempfile, time

EXPECTED = {
    'write.repo.git.merge.reviewed', 'write.repo.git.archive.ref.push',
    'write.repo.git.push.current.branch', 'write.repo.git.branch.push',
    'write.repo.git.safe.directory.add', 'write.repo.git.worktree.create',
    'read_.repo.git.worktree.list', 'write.repo.git.worktree.remove',
}
ENTRY = 'dist/engine/repo-standalone-runtime.js'
PINS = {}
REMOTE = 'https://github.com/smartresponsor/console-mcp.git'

def digest(p):
    return hashlib.sha256(p.read_bytes()).hexdigest()

def inventory(root):
    out = {}
    for p in sorted(root.rglob('*')):
        name = p.relative_to(root).as_posix()
        if name == 'manifest.json':
            continue
        if p.is_symlink():
            target = os.readlink(p)
            if not p.resolve().is_relative_to(root) or not p.resolve().is_file() or os.path.isabs(target):
                raise RuntimeError('Unsafe or unresolved symlink: ' + name)
            out[name] = {'link':target}
        elif p.is_file():
            out[name] = {'sha256':digest(p), 'mode':stat.S_IMODE(p.stat().st_mode) & 0o777}
        elif not p.is_dir():
            raise RuntimeError('Unsupported payload member: ' + name)
    return out

def make_manifest(root, label):
    files = inventory(root)
    m = {'format':'repo-facade-lab-v1', 'approval':'none', 'label':label,
        'source_commit':PINS[label], 'platform':platform.system(), 'machine':platform.machine(),
        'node':subprocess.check_output(['node','--version'], text=True).strip(),
        'entry_point':ENTRY, 'payload_files':files,
        'lock_sha256':files['package-lock.json']['sha256']}
    (root/'manifest.json').write_text(json.dumps(m,sort_keys=True,indent=2)+'\n')
    return m

def verify(root, label):
    m = json.loads((root/'manifest.json').read_text())
    if m['source_commit'] != PINS[label] or m['label'] != label or m['payload_files'] != inventory(root):
        raise RuntimeError('Payload tree differs from manifest')
    return m

class UnixHTTP(http.client.HTTPConnection):
    def __init__(self, p):
        super().__init__('localhost', timeout=3)
        self.unix = str(p)
    def connect(self):
        self.sock = socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        self.sock.settimeout(3)
        self.sock.connect(self.unix)

def rpc(sock, token, method, params=None):
    conn = UnixHTTP(sock)
    try:
        req = {'jsonrpc':'2.0','id':1,'method':method}
        if params is not None:
            req['params'] = params
        conn.request('POST','/mcp/repo',json.dumps(req),{'Content-Type':'application/json',
            'Accept':'application/json, text/event-stream','Authorization':'Bearer '+token})
        response = conn.getresponse()
        raw = response.read().decode()
        if response.status != 200:
            raise RuntimeError('Expected HTTP 200, got ' + str(response.status))
        if raw.startswith('event:'):
            raw = next(line.removeprefix('data: ') for line in raw.splitlines() if line.startswith('data: '))
        data = json.loads(raw)
        if 'error' in data or data.get('result',{}).get('isError'):
            raise RuntimeError('Lab MCP call failed: '+method+' '+json.dumps(data)[:800])
        return data['result']
    finally:
        conn.close()

def atest(bundle, label, scratch, gitroot):
    m = verify(bundle,label)
    sockets = scratch/'sockdir'
    sockets.mkdir(mode=0o710,exist_ok=True)
    sockets.chmod(0o710)
    sock = sockets/'repo.sock'
    if sock.exists():
        raise RuntimeError('Expected a fresh lab socket path')
    log = scratch/f'{label}-{time.monotonic_ns()}.log'
    token = secrets.token_hex(32)
    env = {'PATH':os.environ['PATH'], 'HOME':str(scratch), 'LANG':'C.UTF-8',
        'NET282_SOCKET_PATH':str(sock), 'NET282_BEARER_TOKEN':token,
        'NET282_POLICY_ROOT':str(bundle), 'NET282_TRANSCRIPT_DIR':str(scratch/'transcript'),
        'CONSOLE_MCP_WORKSPACE_ROOT':str(scratch)}
    with log.open('wb') as stream:
        child = subprocess.Popen(['node',ENTRY],cwd=bundle,env=env,stdout=stream,stderr=stream)
        try:
            end = time.monotonic()+8
            while not sock.exists() or 'NET282_REPO_RUNTIME_READY' not in log.read_text():
                if child.poll() is not None or time.monotonic()>end:
                    raise RuntimeError('Startup failed: '+log.read_text()[-1200:])
                time.sleep(.05)
            assert stat.S_ISSOCK(sock.stat().st_mode) and stat.S_IMODE(sock.stat().st_mode)==0o600
            init = rpc(sock,token,'initialize',{'protocolVersion':'2024-11-05','capabilities':{},
                'clientInfo':{'name':'repo-d6-isolated','version':'1'}})
            assert init.get('protocolVersion')
            tools = [t['name'] for t in rpc(sock,token,'tools/list')['tools']]
            assert len(tools)==8 and set(tools)==EXPECTED
            result = rpc(sock,token,'tools/call',{'name':'read_.repo.git.worktree.list','arguments':{'workspacePath':str(gitroot)}})
            data = result.get('structuredContent')
            if not data:
                data = json.loads(result['content'][0]['text'])
            assert data['status']=='GIT_WORKTREES_LISTED', data
            assert len(data['worktrees'])==1 and pathlib.Path(data['worktrees'][0]['path']).resolve()==gitroot
            return {'source_commit':PINS[label], 'mcp_initialize':'pass','exact_tools':len(tools),
                'read_only_worktree_list':'pass','socket_mode':'0600','payload_verified':True,
                'payload_members':len(m['payload_files'])}
        finally:
            if child.poll() is None:
                child.terminate()
                try:
                    child.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    child.kill()
                    child.wait(timeout=5)
            if sock.is_socket():
                sock.unlink()

def rollback(output):
    with tempfile.TemporaryDirectory(prefix='rd6-') as raw:
        scratch=pathlib.Path(raw)
        gitroot=scratch/'fixture'
        subprocess.run(['git','init','-q',str(gitroot)],check=True)
        subprocess.run(['git','-C',str(gitroot),'-c','user.name=Repo lab','-c','user.email=lab@example.invalid',
            'commit','-q','--allow-empty','-m','Synthetic worktree fixture'],check=True,
            env={'HOME':str(scratch),'PATH':os.environ['PATH'],'GIT_CONFIG_NOSYSTEM':'1'})
        phases=[]
        for phase,label in [('baseline','baseline'),('candidate','candidate'),('restore_baseline','baseline')]:
            parent=scratch/phase
            parent.mkdir()
            archive=output/f'repo-facade-{label}-linux-lab.tar.gz'
            with tarfile.open(archive,'r:gz') as tar:
                tar.extractall(parent,filter='data')
            package=parent/label
            phases.append({'phase':phase,'archive_sha256':digest(archive),**atest(package,label,scratch,gitroot)})
        assert phases[0]['archive_sha256']==phases[-1]['archive_sha256']
        return {'status':'PASS','phases':phases,
            'limits':'Isolated restore mechanics only. No production unit, connector configuration, credentials, policy override, or official signing/sealing tested.'}


def run(args, cwd=None, env=None):
    subprocess.run(args, cwd=cwd, env=env, check=True, stdout=subprocess.DEVNULL, timeout=180)

def build_archive(work, out, label, env):
    pin = PINS[label]
    src = work / ('source-' + label)
    run(['git', 'init', '-q', str(src)], env=env)
    run(['git', 'fetch', '--quiet', '--depth=1', REMOTE, pin], cwd=src, env=env)
    run(['git', 'checkout', '--quiet', '--detach', 'FETCH_HEAD'], cwd=src, env=env)
    actual = subprocess.check_output(['git', 'rev-parse', 'HEAD'], cwd=src, env=env, text=True).strip()
    if actual != pin:
        raise RuntimeError('Unexpected revision for ' + label)
    npm_ci = ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund']
    run(npm_ci, cwd=src, env=env)
    run(['npm', 'run', 'build'], cwd=src, env=env)
    dest = out / label
    dest.mkdir()
    for name in ('dist', 'policy'):
        shutil.copytree(src / name, dest / name, symlinks=True)
    for name in ('package.json', 'package-lock.json'):
        shutil.copy2(src / name, dest / name)
    run(npm_ci + ['--omit=dev', '--offline'], cwd=dest, env=env)
    # Match tarfile's safe extraction modes before recording the payload.
    for member in dest.rglob('*'):
        if not member.is_symlink() and member.is_file():
            member.chmod(0o755 if member.stat().st_mode & stat.S_IXUSR else 0o644)
    make_manifest(dest, label)
    with tarfile.open(out / f'repo-facade-{label}-linux-lab.tar.gz', 'w:gz') as tar:
        tar.add(dest, arcname=label)

def main():
    parser = argparse.ArgumentParser(description='Test Repo Facade recovery from two exact canonical Git revisions.')
    parser.add_argument('--baseline', required=True, help='Full SHA of a trusted baseline revision.')
    parser.add_argument('--candidate', required=True, help='Full SHA of a trusted candidate revision.')
    args = parser.parse_args()
    if platform.system() != 'Linux' or sys.version_info < (3, 12) or not __debug__:
        parser.error('Use Linux and ordinary (non-optimized) Python 3.12+.')
    for label in ('baseline', 'candidate'):
        pin = getattr(args, label)
        if not re.fullmatch('[0-9a-f]{40}', pin):
            parser.error(label + ' must be a complete lowercase commit SHA')
        PINS[label] = pin
    if PINS['baseline'] == PINS['candidate']:
        parser.error('Baseline and candidate must be two distinct revisions')
    missing = [tool for tool in ('git', 'node', 'npm') if shutil.which(tool) is None]
    if missing:
        parser.error('Required tools missing from PATH: ' + ', '.join(missing))
    with tempfile.TemporaryDirectory(prefix='rd6-build-') as raw:
        work = pathlib.Path(raw)
        out, home = work / 'out', work / 'home'
        out.mkdir()
        home.mkdir()
        env = {**os.environ, 'HOME':str(home), 'GIT_CONFIG_NOSYSTEM':'1',
            'GIT_TERMINAL_PROMPT':'0', 'NPM_CONFIG_CACHE':str(work/'npm-cache'),
            'NPM_CONFIG_USERCONFIG':os.devnull, 'npm_config_fetch_retries':'0'}
        for label in PINS:
            build_archive(work, out, label, env)
        print(json.dumps(rollback(out), indent=2))

if __name__ == '__main__':
    main()
