import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('engine log initialization preserves custody even with group-writable umask', {skip:process.platform!=='linux',timeout:30000}, () => {
  const cwd=fileURLToPath(new URL('../../',import.meta.url));
  const run=spawnSync(process.execPath,['--input-type=module','-e',`
    import assert from 'node:assert/strict';
    import {mkdtemp,mkdir,writeFile,readFile,stat,rm,symlink} from 'node:fs/promises';
    import path from 'node:path';
    import {createEnginePaths,enqueueTask} from './dist/engine/engine-core.js';
    const root=await mkdtemp('/tmp/engine-log-custody-');
    const previous=process.umask(0o002);
    try {
      const workspace=path.join(root,'fixture');await mkdir(workspace);
      const paths=createEnginePaths(path.join(root,'runtime'),root);
      assert.equal((await enqueueTask(paths,'fixture',true,'cli',workspace)).ok,true);
      for(const log of [paths.eventLog,paths.workerLog,paths.errorLog])assert.equal((await stat(log)).mode&0o777,0o600);
      const original=await readFile(paths.eventLog);
      await rm(paths.eventLog);await writeFile(paths.eventLog,original,{mode:0o666});
      await assert.rejects(enqueueTask(paths,'fixture',true,'cli',workspace),/ENGINE_PUBLICATION_FILE_CUSTODY/);
      assert.deepEqual(await readFile(paths.eventLog),original);
      await rm(paths.eventLog);const outside=path.join(root,'outside');await writeFile(outside,'unchanged');
      await symlink(outside,paths.eventLog);
      await assert.rejects(enqueueTask(paths,'fixture',true,'cli',workspace));
      assert.equal(await readFile(outside,'utf8'),'unchanged');
      console.log('ENGINE_LOG_INITIALIZATION_CUSTODY_PASS');
    } finally {process.umask(previous);await rm(root,{recursive:true,force:true});}
  `],{cwd,encoding:'utf8',timeout:25000});
  assert.equal(run.status,0,run.error?.message||run.stderr||run.stdout);
  assert.match(run.stdout,/ENGINE_LOG_INITIALIZATION_CUSTODY_PASS/);
  console.log(run.stdout.trim());
});

test('repository remote authority uses native config and exact raw destination', {timeout:30000}, () => {
  const cwd=fileURLToPath(new URL('../../',import.meta.url));
  const run=spawnSync(process.execPath,['tool/infrastructure-rc-git-remote-regression.mjs'],
    {cwd,env:{...process.env,TMPDIR:'/tmp'},encoding:'utf8',timeout:25000});
  assert.equal(run.status,0,run.error?.message||run.stderr||run.stdout);
  assert.match(run.stdout,/RC git remote scope catalog and admission contract: PASS/);
  console.log(run.stdout.trim());
});

test('retired replacement operator cannot be enabled; historical race remains a counterexample', {skip:process.platform!=='linux',timeout:30000}, () => {
  const cwd=fileURLToPath(new URL('../../',import.meta.url));
  for(const [cmd,args,marker] of [
    [process.execPath,['tool/safe-replace-regression.mjs'],/unconditional runtime denial/],
    ['python3',['-I','-B','tool/safe-replace-race-regression.py'],/RACE_CONFIRMED: historical fixture remains vulnerable/],
  ]) {
    const run=spawnSync(cmd,args,{cwd,encoding:'utf8',timeout:10000});
    assert.equal(run.status,0,run.error?.message||run.stderr||run.stdout);
    assert.match(run.stdout,marker);console.log(run.stdout.trim());
  }
});

test('watchdog maintenance respects existing deployment lock and durable journal', {skip:process.platform!=='linux',timeout:30000}, () => {
  const root=fileURLToPath(new URL('../../',import.meta.url));
  const script=fileURLToPath(new URL('../../tool/ubuntu-observer-safety-regression.mjs',import.meta.url));
  const run=spawnSync(process.execPath,[script],{cwd:root,encoding:'utf8',timeout:25000});
  assert.equal(run.status,0,run.error?.message||run.stderr||run.stdout);
  assert.match(run.stdout,/Observer safety: PASS/);
  console.log(run.stdout.trim());
});
for (const path of ['../../tool/validation-retirement-regression.py','../../tool/safed-validation-admission-regression.py','../../tool/browsing-pair-canonical-derive-regression.py','../../tool/m7-premerge-regression.py','../../ops/ubuntu/deployment/release-broker-regression.py','../../ops/ubuntu/deployment/release-dispatch-revalidation-regression.py','../../ops/ubuntu/deployment/release-policy-cas-regression.py','../../ops/ubuntu/deployment/release-policy-snapshot-regression.py']) {
  test(path.split('/').at(-1), {skip:process.platform!=='linux',timeout:30000}, () => {
    const run=spawnSync('python3',['-I','-B',fileURLToPath(new URL(path,import.meta.url))],{env:{...process.env,TMPDIR:'/tmp'},encoding:'utf8',timeout:25000});
    assert.equal(run.status,0,run.error?.message||run.stderr||run.stdout);
    console.log((run.stdout+'\n'+run.stderr).trim());
  });
}
