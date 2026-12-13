#!/usr/bin/env python3
"""Source-level installer/worker layout parity; never run the privileged installer."""
import ast
from pathlib import Path
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[1]
INSTALLER = ROOT / 'ops/ubuntu/script/install-visible-runtime.sh'
WORKER = ROOT / 'ops/ubuntu/script/visible-worker.py'


class LayoutParityTest(unittest.TestCase):
    def test_canonical_path(self):
        source = INSTALLER.read_text()
        tree = ast.parse(WORKER.read_text())
        entry = next(ast.literal_eval(node.value) for node in tree.body
                     if isinstance(node, ast.Assign)
                     and any(isinstance(t, ast.Name) and t.id == 'worker_entry'
                             for t in node.targets))
        root = '/home/alex/smartresponse/mcp/browser-mcp/playwright-worker'
        self.assertEqual(entry, root + '/src/worker.js')
        self.assertIn('worker_root=' + root, source)
        self.assertNotIn('worker_layout', source)
        self.assertNotIn('BROWSER_MCP_VISIBLE_WORKER_LAYOUT', source)
        self.assertNotIn('/mcp/looping/browsing/', source)
        self.assertNotIn('/mcp/browsing/', source)
        self.assertNotIn('/mcp/browsing-mcp/', source)
        subprocess.run(['bash', '-n', str(INSTALLER)], check=True)

    def test_config_and_access_alignment(self):
        source = INSTALLER.read_text()
        self.assertIn('VISIBLE_WORKER_ENTRY_UNAVAILABLE', source)
        self.assertIn('setfacl -R -m u:console-mcp-visible:r-X "$worker_root/src" "$worker_root/node_modules"', source)
        self.assertIn('[[ $EUID == 0 ]]', source)
        self.assertIn('sha256sum --check --quiet reviewed.sha256', source)
        self.assertIn('os.chmod(p, 0o640)', source)


if __name__ == '__main__':
    unittest.main()
