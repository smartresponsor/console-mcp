import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const preparer = fileURLToPath(new URL('../../ops/ubuntu/script/prepare-console-release.py', import.meta.url));
const root = fileURLToPath(new URL('../..', import.meta.url));

test('release staging admits only complete, pinned Console worker sources', { skip: process.platform !== 'linux' }, () => {
  const script = `
import json, pathlib, runpy, sys, tempfile
from pathlib import Path
module = runpy.run_path(sys.argv[1], run_name='release_fixture')
worker_package = module['worker_package']
actual = Path(sys.argv[2])
assert worker_package(actual) == actual / 'playwright-worker'
with tempfile.TemporaryDirectory() as directory:
    stage = Path(directory)
    assert worker_package(stage) is None
    worker = stage / 'playwright-worker'
    worker.mkdir()
    def reject(message):
        try:
            worker_package(stage)
        except RuntimeError as exc:
            assert message in str(exc)
        else:
            raise AssertionError('Invalid worker package was admitted')
    reject('CONSOLE_WORKER_SOURCE_INCOMPLETE')
    (worker / 'src').mkdir()
    (worker / 'src/worker.js').write_text('')
    (worker / 'package.json').write_text('{}')
    lock = worker / 'package-lock.json'
    lock.write_text(json.dumps({'packages': {'node_modules/unpinned': {'resolved': 'file:/tmp/fixture'}}}))
    reject('Unpinned dependency')
    lock.write_text(json.dumps({'packages': {'node_modules/pinned': {'resolved': 'https://registry.npmjs.org/pinned/-/pinned-1.0.0.tgz', 'integrity': 'sha512-fixture'}}}))
    assert worker_package(stage) == worker
`;
  const result = spawnSync('python3', ['-I', '-B', '-c', script, preparer, root], {
    encoding: 'utf8', timeout: 10000,
  });
  assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
});

for (const name of ['browsing-pair-admission-regression.py', 'browsing-pair-runtime-regression.py']) {
  test(name, { skip: process.platform !== 'linux' }, () => {
    const script = fileURLToPath(new URL('../../tool/' + name, import.meta.url));
    const result = spawnSync('python3', ['-I', '-B', script], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    console.log(result.stderr.trim());
  });
}
