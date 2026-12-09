import contextlib
import importlib.util
import io
import pathlib
from unittest.mock import patch

source = pathlib.Path(__file__).with_name('repo-facade-rollback-regression.py')
spec = importlib.util.spec_from_file_location('repo_facade_rollback', source)
lab = importlib.util.module_from_spec(spec)
spec.loader.exec_module(lab)
err = io.StringIO()
args = [str(source), '--baseline', 'a' * 40, '--candidate', 'b' * 40]
def which(command):
    return '/fixture/git' if command == 'git' else None

with (patch.object(lab.platform, 'system', return_value='Linux'),
      patch.object(lab.sys, 'version_info', (3, 12, 0)),
      patch.object(lab.sys, 'argv', args),
      patch.object(lab.shutil, 'which', side_effect=which),
      patch.object(lab.tempfile, 'TemporaryDirectory', side_effect=AssertionError('scratch opened before preflight')),
      patch.object(lab.subprocess, 'Popen', side_effect=AssertionError('subprocess invoked before preflight')),
      contextlib.redirect_stderr(err)):
    try:
        lab.main()
    except SystemExit as exc:
        assert exc.code == 2, exc.code
    else:
        raise AssertionError('Missing prerequisites were accepted')
assert 'Required tools missing from PATH: node, npm' in err.getvalue(), err.getvalue()
print('REPO_ROLLBACK_PREREQUISITES_REGRESSION_PASS')
