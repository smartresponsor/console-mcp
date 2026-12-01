#!/usr/bin/python3
"""POSIX deployment contract tests; no system services or production paths are changed."""
import sys
if not sys.flags.isolated:
    raise SystemExit('Use python3 -I')
import fcntl
import hashlib
import http.server
import json
import multiprocessing
import os
from pathlib import Path
import runpy
import subprocess
import tempfile
import threading
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
D = runpy.run_path(str(HERE / 'deploy.py'), run_name='deployment_test')
G = runpy.run_path(str(HERE / 'gates.py'), run_name='gate_test')
P = runpy.run_path(str(HERE / 'prepare.py'), run_name='preparation_test')


def contender(path, result):
    with open(path, 'a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            result.put('acquired')
        except BlockingIOError:
            result.put('denied')


class DeploymentContract(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix='console-deployment-contract-')
        self.addCleanup(self.temp.cleanup)
        self.base = Path(self.temp.name)
        (self.base / 'releases').mkdir()
        self.sha = 'a' * 40
        self.reg = dict(candidate=self.sha, rollback='previous', sourceSHA=self.sha)
        for name in (self.sha, 'previous'):
            (self.base / 'releases' / name).mkdir()
        self.globals = D['apply'].__globals__
        self.patch = patch.dict(self.globals, BASE=self.base)
        self.patch.start()
        self.addCleanup(self.patch.stop)
        self.actions = []

    def test_check_start_deadline_covers_systemd_startup(self):
        with patch.object(subprocess, 'run') as run:
            for role in ('candidate', 'rollback'):
                unit = 'console-mcp-' + role + '-check.service'
                D['ctl']('restart', unit)
                run.assert_called_once_with(['/usr/bin/systemctl', 'restart', unit],
                                            check=True, timeout=105, stdout=subprocess.DEVNULL)
                run.reset_mock()
            for args in (('restart', 'console-mcp.service'), ('stop', 'console-mcp-candidate-check.service'), ('daemon-reload',)):
                D['ctl'](*args)
                run.assert_called_once_with(['/usr/bin/systemctl', *args],
                                            check=True, timeout=45, stdout=subprocess.DEVNULL)
                run.reset_mock()
        unit = 'console-mcp-candidate-check.service'
        with patch.object(subprocess, 'run', side_effect=subprocess.TimeoutExpired(['systemctl', 'restart', unit], 105)):
            with self.assertRaises(subprocess.TimeoutExpired):
                D['ctl']('restart', unit)

    def test_native_proof_diagnostic_preserves_reason_and_safe_evidence(self):
        result = {
            'ok': False, 'status': 'WEB_VISIBLE_SESSION_REQUIRED',
            'reason': 'TARGET_WINDOW_MISMATCH', 'correlationId': 'proof-123',
            'requestId': 'deployment-gates', 'states': ['CDP_CONNECTED', 'GUI_SESSION_IDENTIFIED'],
            'evidence': {'targetId': 'a' * 32, 'browserPid': 2471645,
                         'windowId': '0x1400004', 'x11Diagnostic': {'activeWindowIsBrowser': False},
                         'secret': 'must-not-be-copied'},
        }
        summary = P['native_proof_diagnostic'](result, 'a' * 32)
        self.assertEqual(summary['reason'], 'TARGET_WINDOW_MISMATCH')
        self.assertEqual(summary['correlationId'], 'proof-123')
        self.assertEqual(summary['evidence']['browserPid'], 2471645)
        self.assertNotIn('secret', summary['evidence'])

    def test_desktop_agent_timeout_is_a_structured_denial(self):
        with patch.object(G['subprocess'], 'run', side_effect=subprocess.TimeoutExpired('agent', 20)):
            result = G['agent']('verify', targetId='a' * 32)
        self.assertEqual(result['status'], 'DESKTOP_AGENT_CLIENT_TIMEOUT')
        self.assertEqual(result['reason'], 'CLIENT_TIMEOUT')
        self.assertFalse(result['ok'])

    def test_desktop_agent_response_id_must_match(self):
        completed = subprocess.CompletedProcess([], 0, json.dumps({'ok': False, 'status': 'WEB_VISIBLE_SESSION_REQUIRED', 'reason': 'TARGET_WINDOW_MISMATCH', 'requestId': 'wrong'}), '')
        with patch.object(G['subprocess'], 'run', return_value=completed):
            result = G['agent']('verify', targetId='a' * 32)
        self.assertEqual(result['status'], 'DESKTOP_AGENT_INVALID_RESPONSE')
        self.assertEqual(result['reason'], 'RESPONSE_ID_MISMATCH')

    def verify(self, tree):
        self.actions.append(('verify', tree.name))
        return {'sourceCommit': self.sha}

    def restart(self, tree):
        self.actions.append(('restart', tree.name))

    def gates(self, command, **kwargs):
        mode = command[-1]
        self.actions.append(('gate', mode))
        if mode == getattr(self, 'fail', None):
            raise subprocess.CalledProcessError(1, command)

    def execute(self, function):
        with patch.dict(self.globals, verify=self.verify, restart=self.restart), patch.object(subprocess, 'run', self.gates):
            function(self.reg)

    def test_successful_activation(self):
        self.execute(D['apply'])
        self.assertEqual(json.loads((self.base / 'transaction.json').read_text())['phase'], 'committed')
        self.assertEqual([a for a in self.actions if a[0] != 'verify'],
                         [('gate', 'pre'), ('restart', self.sha), ('gate', 'post')])

    def test_preparation_accepts_only_a_confirmed_missing_sandbox_unit(self):
        completed = subprocess.CompletedProcess
        with patch.object(subprocess, 'run', side_effect=[
            completed([], 5, '', 'Unit not loaded'),
            completed([], 0, 'not-found\n', ''),
        ]) as invoked:
            P['stop_check']('console-mcp-candidate-check.service')
        self.assertEqual(invoked.call_count, 2)

        with patch.object(subprocess, 'run', side_effect=[
            completed([], 1, '', 'access denied'),
            completed([], 0, 'loaded\n', ''),
        ]):
            with self.assertRaises(subprocess.CalledProcessError):
                P['stop_check']('console-mcp-candidate-check.service')

    def test_bearer_release_checks_strip_inherited_facade_tunnel_sockets(self):
        # Regression: production's OAuth Unix tunnel drop-in is copied to both
        # isolated systemd units, which intentionally run in bearer-only mode.
        # UnsetEnvironment is applied last, even after inherited EnvironmentFile.
        import ast
        source = (HERE / 'prepare.py').read_text()
        module = ast.parse(source)
        check = next(node for node in module.body
                     if isinstance(node, ast.FunctionDef) and node.name == 'configure_check')
        literals = [node.value for node in ast.walk(check)
                    if isinstance(node, ast.Constant) and isinstance(node.value, str)]
        self.assertIn(
            'UnsetEnvironment=CONSOLE_MCP_NETWORK_TUNNEL_SOCKET CONSOLE_MCP_NETWORK_TUNNEL_GID CONSOLE_MCP_LOOPING_TUNNEL_SOCKET CONSOLE_MCP_LOOPING_TUNNEL_GID CONSOLE_MCP_REPO_TUNNEL_SOCKET CONSOLE_MCP_REPO_TUNNEL_GID CONSOLE_MCP_PRESERVATION_SOCKET CONSOLE_MCP_PRESERVATION_BUNDLE_SHA256 CONSOLE_MCP_PRESERVATION_CONFIG_SHA256',
            literals)
        self.assertIn('CONSOLE_MCP_AUTH_MODE', literals)
        self.assertIn('bearer', literals)
        self.assertNotIn('UnsetEnvironment=CONSOLE_MCP_NETWORK_TUNNEL_SOCKET CONSOLE_MCP_NETWORK_TUNNEL_GID CONSOLE_MCP_LOOPING_TUNNEL_SOCKET CONSOLE_MCP_LOOPING_TUNNEL_GID CONSOLE_MCP_REPO_TUNNEL_SOCKET CONSOLE_MCP_REPO_TUNNEL_GID CONSOLE_MCP_PRESERVATION_SOCKET CONSOLE_MCP_PRESERVATION_BUNDLE_SHA256 CONSOLE_MCP_PRESERVATION_CONFIG_SHA256',
                         [node.value for node in ast.walk(module)
                          if isinstance(node, ast.Constant) and isinstance(node.value, str)
                          and node not in list(ast.walk(check))])

    def test_isolated_repo_cold_start_does_not_inherit_listener(self):
        dropin = (HERE.parent / 'systemd/console-mcp.service.d/66-repo-tunnel.conf').read_text()
        directives = [line.strip() for line in dropin.splitlines() if line.strip() and not line.startswith('#')]
        self.assertEqual(directives, ['[Service]', 'UnsetEnvironment=CONSOLE_MCP_REPO_TUNNEL_SOCKET CONSOLE_MCP_REPO_TUNNEL_GID'])
        self.assertNotIn('ReadWritePaths=/run/console-mcp-repo', dropin)

    def test_failed_activation_rolls_back(self):
        self.fail = 'post'
        with self.assertRaises(subprocess.CalledProcessError):
            self.execute(D['apply'])
        self.assertIn(('restart', 'previous'), self.actions)
        self.assertFalse((self.base / 'transaction.json').exists())
        self.assertEqual(len(list(self.base.glob('rollback-receipt-*.json'))), 1)

    def test_pre_gate_failure_never_mutates_production(self):
        self.fail = 'pre'
        with self.assertRaises(subprocess.CalledProcessError):
            self.execute(D['apply'])
        self.assertFalse(any(a[0] == 'restart' for a in self.actions))
        self.assertFalse((self.base / 'transaction.json').exists())

    def test_interrupted_activation_recovers_once(self):
        (self.base / 'transaction.json').write_text(json.dumps(dict(phase='pending', rollback='previous')))
        self.execute(D['recover'])
        self.execute(D['recover'])
        self.assertEqual(self.actions.count(('restart', 'previous')), 1)

    def test_pre_gate_reuses_bounded_candidate_check_startup(self):
        check=G['restart_candidate_check']
        with patch.dict(check.__globals__,show=lambda unit,prop: {'ActiveState':'active','MainPID':'123'}[prop]):
            with patch.object(subprocess,'run') as run:
                self.assertEqual(check(D),123)
                run.assert_called_once_with(['/usr/bin/systemctl','restart','console-mcp-candidate-check.service'],
                                            check=True,timeout=105,stdout=subprocess.DEVNULL)
        with patch.dict(check.__globals__,show=lambda unit,prop:'inactive'):
            with patch.object(subprocess,'run') as run:
                with self.assertRaisesRegex(RuntimeError,'SANDBOX_CANDIDATE_CHECK_INACTIVE'):
                    check(D)
                self.assertEqual(run.call_count,1)

    def test_process_death_leaves_recoverable_durable_journal(self):
        script = ('import os,runpy,pathlib\n'
                  f'd=runpy.run_path({str(HERE / "deploy.py")!r});g=d["apply"].__globals__\n'
                  f'g["BASE"]=pathlib.Path({str(self.base)!r})\n'
                  f'g["verify"]=lambda tree:{{"sourceCommit":{self.sha!r}}}\n'
                  'g["subprocess"].run=lambda *a,**kw:None\n'
                  'g["restart"]=lambda tree:os._exit(9)\n'
                  f'd["apply"]({self.reg!r})\n')
        result = subprocess.run([sys.executable, '-I', '-c', script], timeout=10)
        self.assertEqual(result.returncode, 9)
        state = json.loads((self.base / 'transaction.json').read_text())
        self.assertEqual((state['phase'], state['rollback']), ('pending', 'previous'))
        self.execute(D['recover'])
        self.assertEqual(self.actions.count(('restart', 'previous')), 1)

    def test_terminal_journals_do_not_restart(self):
        for phase in ('committed', 'rolled_back'):
            (self.base / 'transaction.json').write_text(json.dumps(dict(phase=phase)))
            self.execute(D['recover'])
        self.assertEqual(self.actions, [])

    def test_pending_rollback_cannot_be_retargeted(self):
        (self.base / 'transaction.json').write_text(json.dumps(dict(phase='pending', rollback='other')))
        with self.assertRaisesRegex(RuntimeError, 'conflicts'):
            self.execute(D['recover'])
        self.assertEqual(self.actions, [])

    def test_paths_and_source_attestation_fail_closed(self):
        for value in ('../elsewhere', '/etc', '.', '..', 'a/b'):
            with self.assertRaises(RuntimeError):
                D['release']({'candidate': value}, 'candidate')
        self.reg['sourceSHA'] = 'b' * 40
        with self.assertRaisesRegex(RuntimeError, 'source identity'):
            self.execute(D['apply'])
        self.assertFalse(any(a[0] == 'restart' for a in self.actions))

    def test_runtime_prompt_is_sealed_without_breaking_legacy_rollback(self):
        candidate=self.base/'releases'/self.sha
        (candidate/'prompt').mkdir()
        new_override=D['override'](candidate).decode()
        self.assertIn('BindReadOnlyPaths='+str(candidate/'prompt')+':'+D['LIVE']+'/prompt',new_override)
        old_override=D['override'](self.base/'releases'/'previous').decode()
        self.assertNotIn('/prompt',old_override)

    def test_seal_detects_content_tampering(self):
        tree = self.base / 'releases' / self.sha
        content = tree / 'payload'
        content.write_bytes(b'original')
        manifest = tree / 'release.json'
        manifest.write_text(json.dumps({'files': {'payload': hashlib.sha256(b'original').hexdigest()}}))
        # The production wrapper may not execute an untrusted operator.
        # Actual content verification is exercised with this private UID,
        # never by mocking stat ownership or weakening production checks.
        if os.geteuid() != 0:
            with self.assertRaisesRegex(PermissionError, 'OPERATOR_UNTRUSTED'):
                D['verify'](tree)
        verifier=runpy.run_path(str(HERE/'browsing-pair-admission.py'))
        if os.geteuid() == 0:
            # /tmp is intentionally not accepted as a root production ancestor.
            with self.assertRaises((ValueError,OSError)):
                verifier['verify_release'](tree,0)
        else:
            tree.chmod(0o700);tree.parent.chmod(0o700)
            content.chmod(0o600);manifest.chmod(0o600)
            verifier['verify_release'](tree,os.geteuid())
            content.write_bytes(b'tampered')
            with self.assertRaisesRegex(ValueError,'INVENTORY_DRIFT'):
                verifier['verify_release'](tree,os.geteuid())

    def test_concurrent_attempt_is_denied_by_real_posix_lock(self):
        context = multiprocessing.get_context('fork')
        result = context.Queue()
        with (self.base / 'lock').open('a') as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            process = context.Process(target=contender, args=(str(self.base / 'lock'), result))
            process.start()
            try:
                self.assertEqual(result.get(timeout=5), 'denied')
            finally:
                process.join(5)
                if process.is_alive():
                    process.terminate(); process.join()
            self.assertEqual(process.exitcode, 0)

    def test_dynamic_exact_browser_baseline(self):
        snapshot = {'windows': [['one', 42], ['two', 42]],
                    'cdp': {'9224': {'targets': [[str(i), 'page'] for i in range(17)]}}}
        processes = {'9224': {'pid':42,'startTicks':'123','uid':1000}}
        (self.base / 'browser-baseline.json').write_text(json.dumps(snapshot))
        (self.base / 'browser-processes.json').write_text(json.dumps(processes))
        with patch.dict(G['verify_browser_snapshot'].__globals__, B=self.base, browser=lambda:snapshot, browser_processes=lambda:processes):
            reg = dict(expectedWindowCount=2, expectedPageCount=17)
            G['verify_browser_snapshot'](reg)
            snapshot['cdp']['9224']['targets'].pop()
            with self.assertRaisesRegex(AssertionError, 'identity drift'):
                G['verify_browser_snapshot'](reg)

    def test_child_target_churn_does_not_replace_page_identity(self):
        pages=[{'id':'page-a','type':'page'},{'id':'page-b','type':'page'}]
        before=G['session_targets'](pages+[{'id':'old-frame','type':'iframe'},{'id':'old-js','type':'worker'}])
        after=G['session_targets'](pages+[{'id':'new-frame','type':'iframe'},{'id':'new-js','type':'worker'}])
        self.assertEqual(before, after)
        changed=G['session_targets']([{'id':'page-replaced','type':'page'},pages[1]])
        self.assertNotEqual(before, changed)
        with self.assertRaisesRegex(RuntimeError, 'ambiguous'):
            G['session_targets']([pages[0],pages[0]])

    def test_preparation_rejects_pending_transaction(self):
        (self.base / 'transaction.json').write_text('{"phase":"pending"}')
        with patch.dict(P['check_pending'].__globals__, B=self.base):
            with self.assertRaisesRegex(RuntimeError, 'Recover'):
                P['check_pending']()

    def test_preparation_uses_loaded_binding_instead_of_old_registry(self):
        loaded = self.base / 'releases' / 'previous'
        with patch.dict(P['current_release'].__globals__, B=self.base):
            result = P['current_release']({'show':lambda *args:str(loaded / 'dist') + ':' + str(P['L'] / 'dist')})
            self.assertEqual(result, loaded)
            with self.assertRaisesRegex(RuntimeError, 'ambiguous'):
                P['current_release']({'show':lambda *args:''})


class AuthenticatedTransport(unittest.TestCase):
    def request(self, mode):
        requests = []
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers['Content-Length'])))
                requests.append(body['method'])
                if mode == 'redirect':
                    self.send_response(307); self.send_header('Location', '/redirected'); self.end_headers(); return
                if body['method'] == 'initialize':
                    data = json.dumps({'jsonrpc':'2.0','id':body['id'],'result':{'protocolVersion':'2024-11-05'}}).encode()
                    kind = 'application/json'
                elif body['method'] == 'notifications/initialized':
                    self.send_response(202); self.end_headers(); return
                elif mode == 'oversize':
                    data = b'x' * 1048577; kind = 'application/json'
                else:
                    data = ('data: ' + json.dumps({'jsonrpc':'2.0','id':body['id'],'result':{'content':[{'type':'text','text':'{"ok":true}'}]}}) + '\n\n').encode()
                    kind = 'text/event-stream'
                self.send_response(200); self.send_header('Content-Type',kind)
                self.send_header('Content-Length',str(len(data))); self.end_headers()
                try:self.wfile.write(data)
                except (BrokenPipeError, ConnectionResetError):pass
        server = http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
        worker = threading.Thread(target=server.serve_forever, daemon=True); worker.start()
        try:
            with patch.dict(G['rpc'].__globals__, env=lambda pid:{'CONSOLE_MCP_BEARER_TOKEN':'synthetic-fixture-only'}), patch.dict(os.environ, HTTP_PROXY='http://127.0.0.1:1', NO_PROXY=''):
                return G['rpc'](123, server.server_port, 'read_.system.console.health'), requests
        finally:
            server.shutdown(); server.server_close(); worker.join(3)

    def test_negotiated_sse_and_proxy_isolation(self):
        value, requests = self.request('sse')
        self.assertEqual(value, {'ok':True})
        self.assertEqual(requests, ['initialize','notifications/initialized','tools/call'])

    def test_response_size_limit(self):
        with self.assertRaisesRegex(RuntimeError, 'method=tools/call cause=RuntimeError') as error:
            self.request('oversize')
        self.assertIn('size limit', str(error.exception.__cause__))

    def test_authenticated_redirect_is_refused(self):
        import urllib.error
        with self.assertRaisesRegex(RuntimeError, 'method=initialize cause=HTTPError') as error:
            self.request('redirect')
        self.assertIsInstance(error.exception.__cause__, urllib.error.HTTPError)
        self.assertEqual(error.exception.__cause__.code, 307)
        error.exception.__cause__.close()


if __name__ == '__main__':
    unittest.main(verbosity=2)
