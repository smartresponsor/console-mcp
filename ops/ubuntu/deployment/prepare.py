#!/usr/bin/python3
"""Root-owned preparation and isolated proof; never restart the production unit."""
import sys
if not sys.flags.isolated:
    raise SystemExit('Use /usr/bin/python3 -I')
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import shutil
import subprocess
import time
import uuid

B = Path('/opt/console-mcp-deploy')
L = Path('/home/alex/smartresponse/mcp/console-mcp')
SYSTEM = Path('/etc/systemd/system')
OPERATORS = ('deploy.py', 'gates.py', 'permissions-check.py', 'lease-check.mjs', 'diagnostic-test.ps1', 'prepare.py', 'release-store-selector.py', 'preservation-admission.py', 'browsing-pair-admission.py', 'browsing-pair-runtime.py', 'browsing-pair-cutover.py', 'browsing-pair-live-witness.py', 'browsing-pair-publication.py', 'browsing-pair-lifecycle.py', 'browsing-pair-checkpoint.py', 'browsing-pair-ingress-publication.py', 'browsing-pair-maintenance.py', 'browsing-pair-replay-publication.py', 'browsing-pair-host-fence.py', 'browsing-pair-legacy-unix-fence.py', 'browsing-pair-startup-transition.py', 'browsing-pair-diagnostic-receiver.py', 'browsing-pair-diagnostic-host.py', 'browsing-pair-host-files.py', 'browsing-pair-resume.py', 'browsing-pair-journal-adoption.py', 'browsing-pair-repo-tunnel-transition.py', 'browsing-pair-host-service.py', 'browsing-pair-guarded-rollback.py', 'browsing-pair-producer-transition.py', 'browsing-pair-runtime-switch.py', 'browsing-pair-guarded-host-operations.py', 'browsing-pair-root-session.py', 'browsing-pair-root-boundaries.py', 'browsing-pair-fixed-host.py', 'browsing-pair-independent-witness.py')
STORE_SELECTOR = runpy.run_path(str(Path(__file__).with_name('release-store-selector.py')))['store']


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def protected(path):
    st = path.lstat()
    if path.is_symlink() or st.st_uid != 0 or st.st_mode & 0o022:
        raise RuntimeError('Untrusted administrative path: ' + str(path))


def load(path):
    return json.loads(path.read_text())


def check_pending():
    state = B / 'transaction.json'
    if state.exists() and load(state)['phase'] not in ('committed', 'rolled_back'):
        raise RuntimeError('Recover the pending production transaction before preparation')


def current_release(gates):
    # Read the actual loaded mount namespace contract, never the historical registry.
    bindings = gates['show']('console-mcp.service', 'BindReadOnlyPaths').split()
    sources = [entry.split(':')[0] for entry in bindings
               if len(entry.split(':')) >= 2 and entry.split(':')[1] == str(L / 'dist')]
    if len(sources) != 1:
        raise RuntimeError('Active release binding is ambiguous')
    tree = Path(sources[0]).parent
    if tree.is_symlink() or tree.resolve().parent != STORE_SELECTOR(B).resolve():
        raise RuntimeError('Active runtime is not a protected versioned release')
    return tree


def checkpoint(generation, pid):
    dest = B / 'checkpoints' / generation
    dest.mkdir(parents=True, mode=0o700)
    shutil.copyfile(SYSTEM / 'console-mcp.service', dest / 'console-mcp.service')
    shutil.copytree(SYSTEM / 'console-mcp.service.d', dest / 'dropins')
    shutil.copyfile('/etc/console-mcp/console-mcp.env', dest / 'environment')
    (dest / 'process-environment').write_bytes(Path(f'/proc/{pid}/environ').read_bytes())
    originals = dest / 'deployment-controller'
    originals.mkdir(mode=0o700)
    for name in (*OPERATORS, 'registry.json', 'transaction.json', 'browser-baseline.json', 'browser-processes.json', 'target-id', 'sandbox-result.json', 'rollback-sandbox-result.json'):
        if (B / name).is_file():
            shutil.copyfile(B / name, originals / name)
    sandbox = dest / 'sandbox-units'
    sandbox.mkdir(mode=0o700)
    for role in ('candidate', 'rollback'):
        unit = Path('/run/systemd/system/console-mcp-' + role + '-check.service')
        if unit.is_file():
            shutil.copyfile(unit, sandbox / unit.name)
        dropins = unit.with_name(unit.name + '.d')
        if dropins.is_dir():
            shutil.copytree(dropins, sandbox / dropins.name)
    for path in dest.rglob('*'):
        path.chmod(0o700 if path.is_dir() else 0o600)
    return dest


def stop_check(unit):
    command = ['/usr/bin/systemctl', 'stop', unit]
    stopped = subprocess.run(command, capture_output=True, text=True, timeout=45, check=False)
    if stopped.returncode == 0:
        return
    loaded = subprocess.run(
        ['/usr/bin/systemctl', 'show', unit, '-p', 'LoadState', '--value'],
        capture_output=True, text=True, timeout=10, check=False,
    )
    if loaded.returncode == 0 and loaded.stdout.strip() == 'not-found':
        return
    raise subprocess.CalledProcessError(
        stopped.returncode, command, output=stopped.stdout, stderr=stopped.stderr,
    )


def configure_check(role, tree, port, deploy, reg):
    unit = 'console-mcp-' + role + '-check.service'
    stop_check(unit)
    path = Path('/run/systemd/system') / unit
    dropins = path.with_name(unit + '.d')
    dropins.mkdir(exist_ok=True)
    allowed = {'90-validation.conf'} | {p.name for p in (SYSTEM / 'console-mcp.service.d').glob('*.conf') if p.name != '90-versioned-runtime.conf'}
    if any(p.name not in allowed for p in dropins.iterdir()):
        raise RuntimeError('Unexpected sandbox drop-in preserved; review before preparation')
    deploy['atomic'](path, (SYSTEM / 'console-mcp.service').read_bytes(), 0o644)
    for source in (SYSTEM / 'console-mcp.service.d').glob('*.conf'):
        if source.name != '90-versioned-runtime.conf':
            deploy['atomic'](dropins / source.name, source.read_bytes(), 0o644)
    scratch = Path('/var/lib/console-mcp/deployment-check') / reg['checkpoint'] / role
    import pwd
    owner = pwd.getpwnam('console-mcp')
    for directory in (scratch.parent, scratch):
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chown(directory, owner.pw_uid, owner.pw_gid)
    for name in ('run', 'log', 'transcript', 'workspace'):
        directory = scratch / name
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chown(directory, owner.pw_uid, owner.pw_gid)
    env_path = B / (role + '-probe.env')
    values = {
        'CONSOLE_MCP_BEARER_TOKEN': secrets.token_urlsafe(48),
        'CONSOLE_MCP_AUTH_MODE': 'bearer', 'CONSOLE_MCP_HOST': '127.0.0.1',
        'CONSOLE_MCP_PORT': str(port), 'CONSOLE_MCP_MANAGED_RUNTIME': 'smoke-test',
        'CONSOLE_MCP_RELEASE_PROBE': '1', 'CONSOLE_MCP_INTERACTIVE_UID': '1000',
        'CONSOLE_MCP_DEPLOY_ROLE': role,
        'CONSOLE_MCP_WORKSPACE_ROOT': str(scratch / 'workspace'),
    }
    deploy['atomic'](env_path, ''.join(k + '=' + v + '\n' for k, v in values.items()).encode())
    # Sandbox probes intentionally use bearer auth. Production's inherited Network
    # Tunnel Unix socket belongs only to the OAuth runtime and must never leak
    # into rollback/candidate isolated checks (systemd applies UnsetEnvironment last).
    lines = ['[Service]', 'BindPaths=', 'BindReadOnlyPaths=', 'ExecStartPost=', 'Restart=no',
             'EnvironmentFile=' + str(env_path),
             'UnsetEnvironment=CONSOLE_MCP_NETWORK_TUNNEL_SOCKET CONSOLE_MCP_NETWORK_TUNNEL_GID CONSOLE_MCP_LOOPING_TUNNEL_SOCKET CONSOLE_MCP_LOOPING_TUNNEL_GID CONSOLE_MCP_REPO_TUNNEL_SOCKET CONSOLE_MCP_REPO_TUNNEL_GID CONSOLE_MCP_PRESERVATION_SOCKET CONSOLE_MCP_PRESERVATION_BUNDLE_SHA256 CONSOLE_MCP_PRESERVATION_CONFIG_SHA256']
    lines.extend('BindReadOnlyPaths=' + str(tree / n) + ':' + str(L / n)
                 for n in deploy['PARTS'] if (tree / n).exists())
    lines.extend('BindPaths=' + str(scratch / n) + ':' + str(L / 'var' / n)
                 for n in ('run', 'log', 'transcript'))
    lines += ['ExecStartPost=/usr/bin/python3 -I ' + str(B / 'permissions-check.py'),
              'ExecStartPost=/usr/bin/pwsh -NoProfile -File ' + str(B / 'diagnostic-test.ps1'),
              'ExecStartPost=/usr/bin/node ' + str(B / 'lease-check.mjs')]
    deploy['atomic'](dropins / '90-validation.conf', ('\n'.join(lines) + '\n').encode(), 0o644)


def native_proof_diagnostic(result, target):
    if not isinstance(result, dict):
        return {'status': 'DESKTOP_AGENT_INVALID_RESPONSE', 'reason': 'RESULT_NOT_OBJECT', 'targetId': target}
    evidence = result.get('evidence') if isinstance(result.get('evidence'), dict) else {}
    evidence_fields = ('host', 'os', 'userId', 'guiSessionId', 'browserPid', 'processStartedAt',
                       'profile', 'display', 'windowId', 'cdpWindowId', 'endpoint', 'browserInstance',
                       'targetId', 'verificationStage', 'x11Diagnostic')
    diagnostic_fields = ('reason', 'correlationId', 'states', 'discovery_diagnostic')
    summary = {'status': result.get('status', 'DESKTOP_AGENT_UNKNOWN'),
               'targetId': target, 'requestId': result.get('requestId')}
    for key in diagnostic_fields:
        if key in result:
            summary[key] = result[key]
    summary['evidence'] = {key: evidence[key] for key in evidence_fields if key in evidence}
    return summary


def prepare(sha, source, deploy, gates):
    check_pending()
    candidate = STORE_SELECTOR(B) / sha
    manifest = deploy['verify'](candidate)
    if manifest.get('sourceCommit') != sha or source != candidate / 'ops/ubuntu/deployment':
        raise RuntimeError('Run the preparation controller from the exact sealed candidate')
    old = current_release(gates)
    if old == candidate:
        raise RuntimeError('Candidate is already the loaded release')
    old_manifest = deploy['verify'](old)
    pair = deploy['pair_admission'](candidate)
    deploy['preservation_admission'](candidate)
    deploy['preservation_admission'](old)
    pid = int(gates['show']('console-mcp.service', 'MainPID'))
    health = gates['rpc'](pid, 3334, 'read_.system.console.health')
    if not health.get('ok') or health.get('pid') != pid or health.get('buildFingerprint') != old_manifest['buildFingerprint']:
        raise RuntimeError('Actual production health does not match the sealed rollback')
    gates['queue']()
    browser = gates['browser']()
    processes = gates['browser_processes']()
    target = (B / 'target-id').read_text().strip()
    if not any(t[0] == target and t[1] == 'page' for t in browser['cdp']['9224']['targets']):
        raise RuntimeError('Preserved visible target is no longer present')
    proof = gates['agent']('verify', targetId=target)
    if not isinstance(proof, dict) or proof.get('ok') is not True:
        detail = native_proof_diagnostic(proof, target)
        raise RuntimeError('NATIVE_PROOF_DENIED:' + json.dumps(detail, sort_keys=True, separators=(',', ':')))
    runtime_plan = deploy['pair_runtime_plan'](candidate,pair,gates['show']) if pair is not None else None
    if runtime_plan is not None and runtime_plan['baseline']['consolePid'] != pid:
        raise RuntimeError('PAIR_RUNTIME_PID_DRIFT')
    generation = time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + uuid.uuid4().hex
    saved_checkpoint=checkpoint(generation, pid)
    checkpoint_pin=None
    if pair is not None:
        checkpoint_module=runpy.run_path(str(source/'browsing-pair-checkpoint.py'),run_name='pair_checkpoint')
        checkpoint_pin=checkpoint_module['seal'](saved_checkpoint,generation)
        checkpoint_module['verify_console_config'](saved_checkpoint,generation,checkpoint_pin,SYSTEM/'console-mcp.service',SYSTEM/'console-mcp.service.d',Path('/etc/console-mcp/console-mcp.env'))
    reg = dict(schemaVersion=2, candidate=sha, sourceSHA=sha, rollback=old.name, oldPid=pid,
               checkpoint=generation, preparedAt=time.time(), probePort=53446, rollbackProbePort=53447,
               targetPort=9224, expectedWindowCount=len(browser['windows']),
               expectedPageCount=sum(t[1] == 'page' for c in browser['cdp'].values() for t in c['targets']),
               rollbackRegistryFingerprint=health['canonicalRegistryFingerprint'],
               operatorHashes={name: digest(source / name) for name in OPERATORS})
    if pair is not None:
        reg['checkpointManifestSha256']=checkpoint_pin
        reg['browsingPair']=pair
        reg['browsingRuntimePlan']=runtime_plan
    for name in OPERATORS:
        deploy['atomic'](B / name, (source / name).read_bytes(), 0o644)
    deploy['atomic'](B / 'browser-baseline.json', json.dumps(browser).encode(), 0o644)
    deploy['atomic'](B / 'browser-processes.json', json.dumps(processes).encode(), 0o644)
    deploy['atomic'](B / 'registry.json', json.dumps(reg, indent=2).encode(), 0o644)
    configure_check('rollback', old, reg['rollbackProbePort'], deploy, reg)
    configure_check('candidate', candidate, reg['probePort'], deploy, reg)
    deploy['ctl']('daemon-reload')
    if int(gates['show']('console-mcp.service', 'MainPID')) != pid:
        raise RuntimeError('Production PID changed during preparation')
    print(json.dumps(dict(prepared=True, sourceSHA=sha, rollback=old.name, checkpoint=generation, productionRestarted=False)))


def validate(sha, deploy, gates):
    check_pending()
    reg = load(B / 'registry.json')
    if reg['sourceSHA'] != sha or reg['candidate'] != sha:
        raise RuntimeError('Prepared source identity mismatch')
    for name, expected in reg['operatorHashes'].items():
        protected(B / name)
        if digest(B / name) != expected:
            raise RuntimeError('Administrative controller drift')
    pair=deploy['check_pair_generation'](deploy['release'](reg,'candidate'),reg)
    if pair is not None:
        checkpoint_module=runpy.run_path(str(B/'browsing-pair-checkpoint.py'),run_name='pair_checkpoint')
        checkpoint_module['verify_console_config'](B/'checkpoints'/reg['checkpoint'],reg['checkpoint'],reg['checkpointManifestSha256'],SYSTEM/'console-mcp.service',SYSTEM/'console-mcp.service.d',Path('/etc/console-mcp/console-mcp.env'))
    if pair is not None and deploy['pair_runtime_plan'](deploy['release'](reg,'candidate'),pair,gates['show'])!=reg.get('browsingRuntimePlan'):
        raise RuntimeError('PAIR_RUNTIME_PLAN_DRIFT')
    gates['queue']()
    gates['verify_browser_snapshot'](reg)
    for role, port in (('rollback', reg['rollbackProbePort']), ('candidate', reg['probePort'])):
        tree = deploy['release'](reg, role)
        manifest = deploy['verify'](tree)
        unit = 'console-mcp-' + role + '-check.service'
        try:
            deploy['ctl']('restart', unit)
            if gates['show'](unit, 'ActiveState') != 'active':
                raise RuntimeError('Isolated check unit is not active')
            pid = int(gates['show'](unit, 'MainPID'))
            health = gates['rpc'](pid, port, 'read_.system.console.health')
            if not health.get('ok') or health.get('pid') != pid or health.get('buildFingerprint') != manifest['buildFingerprint']:
                raise RuntimeError('Isolated authenticated build verification failed')
            if role == 'rollback' and health['canonicalRegistryFingerprint'] != reg['rollbackRegistryFingerprint']:
                raise RuntimeError('Rollback registry differs from current production')
            gates['verify_browser_snapshot'](reg)
            proof = dict(passed=True, at=time.time(), registryFingerprint=health['canonicalRegistryFingerprint'],
                         buildFingerprint=health['buildFingerprint'], pid=pid, sourceSHA=sha, **{role:reg[role]})
            if pair is not None:
                proof['browsingPair']=pair
                proof['browsingRuntimePlan']=reg['browsingRuntimePlan']
            deploy['atomic'](B / ('sandbox-result.json' if role == 'candidate' else 'rollback-sandbox-result.json'), json.dumps(proof, indent=2).encode())
        finally:
            deploy['ctl']('stop', unit)
    deploy['check_pair_generation'](deploy['release'](reg,'candidate'),reg)
    if pair is not None and deploy['pair_runtime_plan'](deploy['release'](reg,'candidate'),pair,gates['show'])!=reg.get('browsingRuntimePlan'):
        raise RuntimeError('PAIR_RUNTIME_PLAN_DRIFT')
    if int(gates['show']('console-mcp.service', 'MainPID')) != reg['oldPid']:
        raise RuntimeError('Production PID changed during isolated validation')
    print(json.dumps(dict(validated=True, sourceSHA=sha, productionRestarted=False)))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('prepare', 'validate'))
    parser.add_argument('--sha', required=True)
    args = parser.parse_args()
    if os.geteuid() != 0 or not re.fullmatch('[0-9a-f]{40}', args.sha):
        raise RuntimeError('Root and exact master SHA required')
    for path in (B, STORE_SELECTOR(B), B / 'deploy.py', B / 'gates.py'):
        protected(path)
    source = Path(__file__).resolve().parent
    # Only installed protected code or the fully verified sealed candidate may run.
    if source not in (B, STORE_SELECTOR(B) / args.sha / 'ops/ubuntu/deployment'):
        raise RuntimeError('Unsealed preparation controller')
    deploy = runpy.run_path(str(B / 'deploy.py'), run_name='controller_library')
    if source != B:
        manifest = deploy['verify'](STORE_SELECTOR(B) / args.sha)
        if manifest.get('sourceCommit') != args.sha:
            raise RuntimeError('Candidate source attestation mismatch')
        # The installed verifier authenticates the new controller first. Preparation
        # then uses that sealed controller's runtime parts, not stale loaded constants.
        deploy = runpy.run_path(str(source / 'deploy.py'), run_name='sealed_controller_library')
    gates = runpy.run_path(str(source / 'gates.py'), run_name='gate_library')
    with (B / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action == 'prepare':
            prepare(args.sha, source, deploy, gates)
        else:
            validate(args.sha, deploy, gates)


if __name__ == '__main__':
    main()
