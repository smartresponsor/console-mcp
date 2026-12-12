#!/usr/bin/env python3
"""Offline visible-worker lifecycle regression; no actual browser or subprocess."""
import io
import os
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

SOURCE = Path(__file__).resolve().parents[1] / 'ops/ubuntu/script/visible-worker.py'

class WorkerLayoutTest(unittest.TestCase):
    def exercise(self, layout):
        environment = {'BROWSER_MCP_BROWSER_WORKER_TOKEN': 'fixture'}
        if layout is not None:
            environment['BROWSER_MCP_VISIBLE_WORKER_LAYOUT'] = layout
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
        selected = ('browsing-mcp' if layout == 'standalone' else 'looping/browsing')
        for invocation in launch.call_args_list:
            self.assertEqual(invocation.args[0], ['/usr/bin/node',
                '/home/alex/smartresponse/mcp/' + selected + '/playwright-worker/src/worker.js'])
            self.assertEqual(invocation.kwargs['env']['BROWSER_MCP_BROWSER_WORKER_TOKEN'], 'fixture')
            self.assertEqual(invocation.kwargs['env']['BROWSER_MCP_REMOTE_DEBUGGING_PORT'], '9224')
            self.assertEqual(invocation.kwargs['env']['PORT'], '8793')
        for child in children:
            child.terminate.assert_called_once_with()
            child.wait.assert_called_once_with(timeout=10)

    def test_default(self):
        self.exercise(None)

    def test_standalone(self):
        self.exercise('standalone')

    def test_invalid(self):
        with patch.dict(os.environ, {'BROWSER_MCP_VISIBLE_WORKER_LAYOUT': '/other/path'}, clear=True), \
                patch('urllib.request.urlopen') as probe, patch('subprocess.Popen') as launch:
            with self.assertRaisesRegex(RuntimeError, 'VISIBLE_WORKER_LAYOUT_INVALID'):
                runpy.run_path(str(SOURCE))
            probe.assert_not_called()
            launch.assert_not_called()

    def test_missing_credential(self):
        with patch.dict(os.environ, {'BROWSER_MCP_VISIBLE_WORKER_LAYOUT': 'standalone'}, clear=True), \
                patch('signal.signal'), patch('urllib.request.urlopen', return_value=io.StringIO('{"webSocketDebuggerUrl":"fixture"}')), \
                patch('subprocess.Popen') as launch:
            with self.assertRaisesRegex(RuntimeError, 'Worker authentication required'):
                runpy.run_path(str(SOURCE))
            launch.assert_not_called()

if __name__ == '__main__':
    unittest.main()
