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
    def test_selection(self):
        source = INSTALLER.read_text()
        begin = source.index('worker_layout=')
        end = source.index('\nesac\n', begin) + len('\nesac\n')
        selection = source[begin:end]
        tree = ast.parse(WORKER.read_text())
        entries = next(ast.literal_eval(node.value) for node in tree.body
                       if isinstance(node, ast.Assign)
                       and any(isinstance(t, ast.Name) and t.id == 'worker_entries'
                               for t in node.targets))
        for mode in ('legacy', 'standalone', None):
            args = ['bash', '-c', selection + '\nprintf "%s\\n%s\\n" "$worker_layout" "$worker_root"', 'fixture']
            if mode is not None:
                args.extend(['fixture', mode])
            result = subprocess.run(args, capture_output=True, text=True, check=True)
            selected, directory = result.stdout.splitlines()
            self.assertEqual(selected, mode or 'legacy')
            self.assertEqual(directory + '/src/worker.js', entries[selected])
        denied = subprocess.run(['bash', '-c', selection, 'fixture', 'fixture', 'invalid'],
                                capture_output=True, text=True)
        self.assertEqual(denied.returncode, 2)
        self.assertIn('VISIBLE_WORKER_LAYOUT_INVALID', denied.stderr)

    def test_config_and_access_alignment(self):
        source = INSTALLER.read_text()
        self.assertIn('python3 - "$worker_layout" <<\'CONFIG\'', source)
        self.assertIn("'BROWSER_MCP_VISIBLE_WORKER_LAYOUT=' + sys.argv[1]", source)
        self.assertIn('setfacl -R -m u:console-mcp-visible:r-X "$worker_root/src" "$worker_root/node_modules"', source)
        self.assertIn('[[ $EUID == 0 ]]', source)
        self.assertIn('sha256sum --check --quiet reviewed.sha256', source)
        self.assertIn('os.chmod(p, 0o640)', source)


if __name__ == '__main__':
    unittest.main()
