#!/usr/bin/env python3
"""Console source boundary; provisioning belongs to Infrastructure."""
from pathlib import Path
import unittest

ROOT = Path(__file__).resolve().parents[1]

class LayoutParityTest(unittest.TestCase):
    def test_no_duplicate_provisioner(self):
        self.assertFalse((ROOT/'ops/ubuntu/script/install-visible-runtime.sh').exists())
        self.assertFalse(any(p.is_file() for p in (ROOT/'ops/ubuntu/systemd').rglob('*')),
                         'systemd source ownership belongs to Infrastructure')
        source=(ROOT/'ops/ubuntu/script/visible-worker.py').read_text()
        self.assertIn('BROWSER_MCP_VISIBLE_WORKER_ENTRY', source)
        self.assertIn('BROWSER_MCP_CONSOLE_ROOT', source)
        self.assertNotIn('/smartresponse/mcp/', source)
        self.assertNotIn('setfacl', source)

if __name__ == '__main__':
    unittest.main()
