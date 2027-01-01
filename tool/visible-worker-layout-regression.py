#!/usr/bin/env python3
"""Offline visible-worker lifecycle regression; no actual browser or subprocess."""
import io
import os
from pathlib import Path
import runpy
import sys
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).resolve().parents[1] / 'ops/ubuntu/script/visible-worker.py'

CONSOLE = '/opt/console-mcp-deploy/releases/' + 'a'*40
ENTRY = '/opt/console-mcp-deploy/browsing-releases/' + 'a'*40 + '/' + 'b'*40 + '/playwright-worker/src/worker.js'
sys.path.insert(0,str(SOURCE.parent))
SITE={'deploymentRoot':CONSOLE,'desktop':{'profileRoot':'/fixture/desktop/profile','nodeExecutable':'/usr/bin/node'}}
PAIR = {'BROWSER_MCP_CONSOLE_ROOT': CONSOLE, 'BROWSER_MCP_VISIBLE_WORKER_ENTRY': ENTRY}

class WorkerLayoutTest(unittest.TestCase):
    def setUp(self):
        for key,value in (("desktop_site",SITE),("desktop_node","/usr/bin/node")):
            mock=patch("site_config."+key,return_value=value)
            mock.start();self.addCleanup(mock.stop)

    def exercise(self, extra_env=None):
        environment = dict(PAIR, BROWSER_MCP_BROWSER_WORKER_TOKEN='fixture')
        environment.update(extra_env or {})
        responses = [
            io.StringIO('{"webSocketDebuggerUrl":"fixture-one"}'),
            io.StringIO('{"webSocketDebuggerUrl":"fixture-one"}'),
            io.StringIO('{"webSocketDebuggerUrl":"fixture-two"}'),
            OSError('fixture disconnect'),
        ]
        children = [Mock(), Mock()]
        for child in children:
            child.poll.return_value = None
        with patch.dict(os.environ, environment, clear=True), \
                patch('os.path.isfile', return_value=True), \
                patch('os.access', return_value=True), \
                patch('signal.signal') as signal, \
                patch('urllib.request.urlopen', side_effect=responses) as probe, \
                patch('subprocess.Popen', side_effect=children) as launch, \
                patch('time.sleep') as sleep:
            # Stop after four observations through the existing SIGTERM callback.
            def step(_):
                if sleep.call_count == 4:
                    signal.call_args.args[1]()
            sleep.side_effect = step
            runpy.run_path(str(SOURCE))
        self.assertEqual(probe.call_count, 4)
        self.assertEqual(launch.call_count, 2)
        for invocation in launch.call_args_list:
            self.assertEqual(invocation.args[0], ['/usr/bin/node',
                ENTRY])
            self.assertEqual(invocation.kwargs['env']['BROWSER_MCP_BROWSER_WORKER_TOKEN'], 'fixture')
            self.assertEqual(invocation.kwargs['env']['BROWSER_MCP_REMOTE_DEBUGGING_PORT'], '9224')
            self.assertEqual(invocation.kwargs['env']['PORT'], '8793')
        for child in children:
            child.terminate.assert_called_once_with()
            child.wait.assert_called_once_with(timeout=10)

    def test_transient_misses_and_confirmed_instance_changes(self):
        def version(value):
            return io.StringIO('{"webSocketDebuggerUrl":"' + value + '"}')
        responses = [version('one'), OSError(), OSError(), version('one'),
                     version('two'), OSError(), OSError(), OSError(), version('two')]
        children = [Mock(), Mock(), Mock()]
        for child in children:
            child.poll.return_value = None
        trace = []
        with patch.dict(os.environ, dict(PAIR, BROWSER_MCP_BROWSER_WORKER_TOKEN='fixture'), clear=True), \
                patch('os.path.isfile', return_value=True), patch('os.access', return_value=True), \
                patch('signal.signal') as term, patch('urllib.request.urlopen', side_effect=responses), \
                patch('subprocess.Popen', side_effect=children) as launch, patch('time.sleep') as sleep:
            def step(_):
                trace.append((launch.call_count, sum(c.terminate.call_count for c in children)))
                if len(trace) == len(responses):
                    term.call_args.args[1]()
            sleep.side_effect = step
            runpy.run_path(str(SOURCE))
        self.assertEqual(trace, [(1, 0), (1, 0), (1, 0), (1, 0), (2, 1),
                                 (2, 1), (2, 1), (2, 2), (3, 2)])
        children[2].terminate.assert_called_once_with()

    def test_canonical(self):
        self.exercise()

    def test_obsolete_layout_cannot_redirect(self):
        self.exercise({'BROWSER_MCP_VISIBLE_WORKER_LAYOUT': 'legacy'})

    def test_pair_required(self):
        for env in ({}, dict(PAIR, BROWSER_MCP_VISIBLE_WORKER_ENTRY='/home/alex/smartresponse/mcp/browser-mcp/playwright-worker/src/worker.js'),
                    dict(PAIR, BROWSER_MCP_CONSOLE_ROOT=CONSOLE[:-40]+'c'*40)):
            with self.subTest(env=env), patch.dict(os.environ, env, clear=True), patch('subprocess.Popen') as launch:
                with self.assertRaisesRegex(RuntimeError, 'VISIBLE_WORKER_RELEASE_PAIR_REQUIRED'):
                    runpy.run_path(str(SOURCE))
                launch.assert_not_called()

    def test_release_preflight_no_launch(self):
        with patch.dict(os.environ, PAIR, clear=True), patch.object(sys, 'argv', ['visible-worker.py','--check-release']), \
                patch('os.path.isfile', return_value=True), patch('os.access', return_value=True), \
                patch('urllib.request.urlopen') as probe, patch('subprocess.Popen') as launch:
            with self.assertRaises(SystemExit) as result:
                runpy.run_path(str(SOURCE))
            self.assertEqual(result.exception.code, 0)
            probe.assert_not_called()
            launch.assert_not_called()

    def test_missing_entry(self):
        with patch.dict(os.environ, PAIR, clear=True), \
                patch('os.path.isfile', return_value=False), \
                patch('urllib.request.urlopen') as probe, patch('subprocess.Popen') as launch:
            with self.assertRaisesRegex(RuntimeError, 'VISIBLE_WORKER_ENTRY_UNAVAILABLE'):
                runpy.run_path(str(SOURCE))
            probe.assert_not_called()
            launch.assert_not_called()

    def test_missing_credential(self):
        with patch.dict(os.environ, PAIR, clear=True), \
                patch('os.path.isfile', return_value=True), \
                patch('os.access', return_value=True), \
                patch('signal.signal'), patch('urllib.request.urlopen', return_value=io.StringIO('{"webSocketDebuggerUrl":"fixture"}')), \
                patch('subprocess.Popen') as launch:
            with self.assertRaisesRegex(RuntimeError, 'Worker authentication required'):
                runpy.run_path(str(SOURCE))
            launch.assert_not_called()

if __name__ == '__main__':
    unittest.main()
