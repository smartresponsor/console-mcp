#!/usr/bin/python3
"""No services or production state are changed by these readiness fixtures."""
import os
from pathlib import Path
import runpy
import types
import unittest
from unittest.mock import Mock, patch

OPS = Path(__file__).resolve().parents[1] / 'ops/ubuntu/deployment'
SWITCH = runpy.run_path(str(OPS / 'browsing-pair-runtime-switch.py'))
LIVE = runpy.run_path(str(OPS / 'browsing-pair-live-witness.py'))


class Readiness(unittest.TestCase):
    def setUp(self):
        self.switch = SWITCH['RuntimeSwitch'].__new__(SWITCH['RuntimeSwitch'])
        self.switch.show = Mock()
        self.now = 0
        self.unit_pid = Mock(return_value=123)
        self.ticks = Mock(return_value='456')
        self.listener = Mock(side_effect=[None, 123])
        self.verify = Mock(return_value=123)
        self.switch.m = {'live': dict(unit_pid=self.unit_pid, startup_ticks=self.ticks,
                                      listener_pid=self.listener)}
        clock = types.SimpleNamespace(monotonic=lambda: self.now, sleep=self.advance)
        patcher = patch.dict(SWITCH['RuntimeSwitch'].wait_for_started_listener.__globals__, time=clock,
                             STARTUP_WAIT_SECONDS=1)
        patcher.start()
        self.addCleanup(patcher.stop)

    def advance(self, duration):
        self.now += duration

    def wait(self, unit='console-mcp.service', port=3334):
        return self.switch.wait_for_started_listener(unit, port, self.verify)

    def test_console_and_worker_wait_for_unbound_port(self):
        self.assertEqual(self.wait(), 123)
        self.assertEqual(self.now, 0.25)
        self.verify.assert_called_once_with()
        self.listener.assert_called_with(3334, allow_absent=True)
        self.listener.side_effect = [None, 123]
        self.assertEqual(self.wait('browser-mcp-worker.service', 8791), 123)
        self.listener.assert_called_with(8791, allow_absent=True)

    def test_unbound_timeout_never_runs_identity_verifier(self):
        self.listener.side_effect = None
        self.listener.return_value = None
        with self.assertRaisesRegex(RuntimeError, 'SWITCH_STARTUP_LISTENER_TIMEOUT'):
            self.wait()
        self.assertEqual(self.now, 1)
        self.verify.assert_not_called()

    def test_foreign_listener_fails_without_wait(self):
        self.listener.side_effect = [124, 123]
        with self.assertRaisesRegex(RuntimeError, 'SWITCH_STARTUP_FOREIGN_LISTENER'):
            self.wait()
        self.listener.assert_called_once()
        self.verify.assert_not_called()

    def test_observation_error_is_not_absence(self):
        self.listener.side_effect = RuntimeError('PAIR_WITNESS_LISTENER_COUNT')
        with self.assertRaisesRegex(RuntimeError, 'PAIR_WITNESS_LISTENER_COUNT'):
            self.wait()
        self.listener.assert_called_once()
        self.verify.assert_not_called()

    def test_changed_pid_or_reused_pid_fails(self):
        self.unit_pid.side_effect = [123, 123, 124]
        with self.assertRaisesRegex(RuntimeError, 'SWITCH_STARTUP_PROCESS_DRIFT'):
            self.wait()
        self.unit_pid.side_effect = None
        self.ticks.side_effect = ['456', '456', '457']
        with self.assertRaisesRegex(RuntimeError, 'SWITCH_STARTUP_PROCESS_DRIFT'):
            self.wait()
        self.verify.assert_not_called()

    def test_uid_and_loaded_identity_fail_closed(self):
        for error in ('PAIR_WITNESS_UID', 'SWITCH_LOADED_GUARDS', 'SWITCH_WORKER_MODULE'):
            self.listener.side_effect = [123, 123]
            self.verify.side_effect = RuntimeError(error)
            with self.subTest(error=error), self.assertRaisesRegex(RuntimeError, error):
                self.wait()
            self.assertEqual(self.now, 0)

    def test_process_drift_after_full_verification_is_denied(self):
        self.listener.side_effect = [123]
        self.ticks.side_effect = ['456', '456', '456', '457']
        with self.assertRaisesRegex(RuntimeError, 'SWITCH_STARTUP_PROCESS_DRIFT'):
            self.wait()
        self.verify.assert_called_once()

    def test_absence_is_opt_in_and_listener_format_stays_exact(self):
        listener = LIVE['listener_pid']
        def result(raw):
            return lambda *args, **kwargs: raw
        self.assertIsNone(listener(3334, result(''), allow_absent=True))
        with self.assertRaisesRegex(RuntimeError, 'PAIR_WITNESS_LISTENER_COUNT'):
            listener(3334, result(''))
        row = 'LISTEN 0 511 127.0.0.1:3334 0.0.0.0:* users:(("node",pid=123,fd=21))'
        self.assertEqual(listener(3334, result(row), allow_absent=True), 123)
        with self.assertRaisesRegex(RuntimeError, 'PAIR_WITNESS_LISTENER_COUNT'):
            listener(3334, result(row+'\n'+row), allow_absent=True)
        with self.assertRaisesRegex(RuntimeError, 'PAIR_WITNESS_LISTENER_ADDRESS'):
            listener(3334, result(row.replace('127.0.0.1:3334','0.0.0.0:3334')), allow_absent=True)

    def test_real_proc_start_time_is_stable_and_not_a_uid_witness(self):
        ticks = LIVE['startup_ticks'](os.getpid())
        self.assertTrue(ticks.isdigit())
        self.assertEqual(ticks, LIVE['startup_ticks'](os.getpid()))


if __name__ == '__main__':
    unittest.main(verbosity=2)
