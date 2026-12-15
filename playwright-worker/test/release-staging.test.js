import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

for (const name of ['browsing-pair-admission-regression.py', 'browsing-pair-runtime-regression.py']) {
  test(name, { skip: process.platform !== 'linux' }, () => {
    const script = fileURLToPath(new URL('../../tool/' + name, import.meta.url));
    const result = spawnSync('python3', ['-I', '-B', script], { encoding: 'utf8', timeout: 30000 });
    assert.equal(result.status, 0, result.error?.message || result.stderr || result.stdout);
    console.log(result.stderr.trim());
  });
}
