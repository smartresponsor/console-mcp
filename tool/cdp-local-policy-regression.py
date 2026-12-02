"""Unit tests for fixed-scope CDP policy; no host mutations."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "cdp_policy", Path(__file__).resolve().parent.parent / "ops/ubuntu/deployment/cdp-local-policy.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
IDS = {"alex": 1000, "console-mcp": 993, "console-mcp-visible": 992,
       "console-mcp-grants": 991, "nobody": 65534}


class Policy(unittest.TestCase):
    def test_matrix(self):
        self.assertEqual(m.allowed(IDS, 9223), (0, 993, 1000))
        self.assertEqual(m.allowed(IDS, 9224), (0, 992, 993, 1000))
        self.assertEqual(m.allowed(IDS, 9230), (0, 991, 993, 1000))
        self.assertTrue(all(65534 not in m.allowed(IDS, p) for p in m.PORTS))

    def test_scope_and_deny_order(self):
        text = m.render(IDS).decode()
        self.assertIn('iifname != "lo" tcp dport { 9223, 9224, 9230 } reject', text)
        self.assertEqual(text.count("fib daddr type local tcp dport"), 4)
        self.assertEqual(text.count("meta skuid"), 3)
        self.assertIn("fib daddr type local tcp dport { 9223, 9224, 9230 } reject", text)
        self.assertNotIn("flush", text)
        self.assertNotIn("9222", text)
        self.assertNotIn("3334", text)
        self.assertEqual(m.render(dict(reversed(list(IDS.items())))), m.render(IDS))

    def test_bad_identities(self):
        for ids in (dict(IDS, nobody=993), dict(IDS, nobody=0),
                    dict(IDS, nobody=True), dict(IDS, alex=1001),
                    dict(IDS, unexpected=123)):
            with self.assertRaises(RuntimeError):
                m.render(ids)
        with self.assertRaises(RuntimeError):
            m.allowed(IDS, 22)

    def test_lab_refuses_host(self):
        with patch.object(m.os, "geteuid", return_value=0), \
             patch.object(m, "ns_identity", return_value=("host", "host")), \
             patch.object(m, "command") as command:
            with self.assertRaisesRegex(RuntimeError, "LAB_ISOLATED"):
                m.isolated_lab()
            command.assert_not_called()

    def test_plan_refuses_foreign_namespace(self):
        with patch.object(m.os, "geteuid", return_value=0), \
             patch.object(m, "ns_identity", return_value=("lab", "host")), \
             patch.object(m, "command") as command:
            with self.assertRaisesRegex(RuntimeError, "HOST_NAMESPACE"):
                m.host_plan()
            command.assert_not_called()

    def test_existing_table_refusal(self):
        with patch.object(m.os, "geteuid", return_value=0), \
             patch.object(m, "ns_identity", return_value=("host", "host")), \
             patch.object(m, "table_present", return_value=True), \
             patch.object(m, "command") as command:
            with self.assertRaisesRegex(RuntimeError, "EXISTING_TABLE"):
                m.host_plan()
            command.assert_not_called()


if __name__ == "__main__":
    unittest.main()
