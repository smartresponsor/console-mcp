import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
for (const path of ['../../tool/validation-retirement-regression.py','../../tool/safed-validation-admission-regression.py','../../ops/ubuntu/deployment/release-broker-regression.py']) {
  test(path.split('/').at(-1), {skip:process.platform!=='linux',timeout:30000}, () => {
    const run=spawnSync('python3',['-I','-B',fileURLToPath(new URL(path,import.meta.url))],{encoding:'utf8',timeout:25000});
    assert.equal(run.status,0,run.error?.message||run.stderr||run.stdout);
    console.log((run.stdout+'\n'+run.stderr).trim());
  });
}
