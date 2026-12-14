#!/usr/bin/env python3
"""Console source boundary; provisioning belongs to Infrastructure."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]

class LayoutParityTest(unittest.TestCase):
    def test_no_duplicate_provisioner(self):
        self.assertFalse((ROOT/'ops/ubuntu/script/install-visible-runtime.sh').exists())
        self.assertFalse((ROOT/'ops/ubuntu/systemd/console-mcp-visible-worker.service').exists())
        for name in ('console-mcp-desktop-agent.service','console-mcp-visible-edge.service'):
            self.assertFalse((ROOT/'ops/ubuntu/systemd/user'/name).exists())
            self.assertFalse((ROOT/'ops/ubuntu/systemd'/name).exists())
        source=(ROOT/'ops/ubuntu/script/visible-worker.py').read_text()
        self.assertIn('BROWSER_MCP_VISIBLE_WORKER_ENTRY', source)
        self.assertIn('BROWSER_MCP_CONSOLE_ROOT', source)
        self.assertNotIn('/smartresponse/mcp/', source)
        self.assertNotIn('setfacl', source)

if __name__ == '__main__':
    unittest.main()
