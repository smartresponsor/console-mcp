import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, chmod, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireDelegatedAdmission } from '../src/delegated-admission.js';

const rootIdentity='1:2', instance='/devtools/browser/fixture-instance';
const version = path => ({webSocketDebuggerUrl:'ws://127.0.0.1:9223'+path});
const key=JSON.stringify(['http://127.0.0.1:9223',instance]);
function fixture({versions=[version(instance),version(instance)], reason, root=()=>({identity:rootIdentity})}={}) {
  const events=[];let held=true;
  const lease={ok:true,isHeld:()=>held,release:async()=>{events.push('release');held=false;}};
  const options={port:9223,rootIdentity,inspectRoot:root,
    readVersion:async(port,route)=>{events.push('version');assert.equal(port,9223);assert.equal(route,'/json/version');return versions.shift();},
    acquire:async(k,level,target)=>{events.push('acquire');assert.equal(k,key);assert.equal(level,'browser');assert.equal(target,null);return reason?{ok:false,reason}:lease;}};
  return {events,lease,options};
}
test('delegated discovery acquires before second identity observation and hands off held lease',async()=>{
  const f=fixture();const result=await acquireDelegatedAdmission(f.options);
  assert.equal(result.ok,true);assert.equal(result.lease,f.lease);assert.ok(result.lease.isHeld());
  assert.deepEqual(f.events,['version','acquire','version']);
  await result.lease.release();
});
test('busy, unavailable and recovery barrier are distinct; no second observation on denial',async()=>{
  for(const reason of ['CROSS_PROCESS_LEASE_BUSY','CROSS_PROCESS_LEASE_UNAVAILABLE','CROSS_PROCESS_LEASE_RECOVERY_REQUIRED']){
    const f=fixture({reason});assert.deepEqual(await acquireDelegatedAdmission(f.options),{ok:false,reason});
    assert.deepEqual(f.events,['version','acquire']);
  }
});
test('identity drift releases lease and never admits',async()=>{
  const f=fixture({versions:[version(instance),version('/devtools/browser/replacement')]});
  assert.deepEqual(await acquireDelegatedAdmission(f.options),{ok:false,reason:'WEB_BROWSER_TARGET_STALE'});
  assert.deepEqual(f.events,['version','acquire','version','release']);assert.equal(f.lease.isHeld(),false);
});
test('foreign CDP socket and wrong lease root deny before acquisition',async()=>{
  const f=fixture({versions:[{webSocketDebuggerUrl:'ws://example.invalid:9223'+instance}]});
  assert.deepEqual(await acquireDelegatedAdmission(f.options),{ok:false,reason:'WEB_CDP_SESSION_UNAVAILABLE'});
  assert.deepEqual(f.events,['version']);
  const g=fixture({root:()=>({identity:'wrong'})});
  assert.deepEqual(await acquireDelegatedAdmission(g.options),{ok:false,reason:'WEB_SHARED_LEASE_ROOT_MISMATCH'});
  assert.deepEqual(g.events,[]);
});
test('worker middleware admits before native proof and releases only after handler completion',async()=>{
  const source=await readFile(new URL('../src/worker.js',import.meta.url),'utf8');
  const guard=source.slice(source.indexOf('const guardedRoutes ='),source.indexOf('const guardedPost ='));
  assert.ok(guard.indexOf('await acquireDelegatedAdmission(')>0);
  assert.ok(guard.indexOf('await acquireDelegatedAdmission(')<guard.indexOf('const observedBefore ='));
  assert.ok(guard.indexOf('browserInstance !== delegatedAdmission.browserInstance')<guard.indexOf('visibleRequest.run(state, next)'));
  assert.match(guard,/finally \{ if \(!dispatched\) await release\(\); \}/);
});
test('two independent kernel lock holders cannot enter the same delegated browser', {skip:process.platform!=='linux'},async t=>{
  const {acquireVisibleProcessLease,inspectVisibleProcessLeaseRoot}=await import('../../dist/service/visible-browser-process-lock.js');
  const dir=await mkdtemp(join(tmpdir(),'delegated-lock-'));await chmod(dir,0o700);
  const previous=process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=dir;
  t.after(async()=>{if(previous===undefined)delete process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;else process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=previous;await rm(dir,{recursive:true,force:true});});
  const options={port:9223,rootIdentity:inspectVisibleProcessLeaseRoot().identity,
    inspectRoot:inspectVisibleProcessLeaseRoot,readVersion:async()=>version(instance),acquire:acquireVisibleProcessLease};
  const first=await acquireDelegatedAdmission(options);assert.equal(first.ok,true);
  try {
    assert.deepEqual(await acquireDelegatedAdmission(options),{ok:false,reason:'CROSS_PROCESS_LEASE_BUSY'});
  } finally {await first.lease.release();}
  const successor=await acquireDelegatedAdmission(options);assert.equal(successor.ok,true);await successor.lease.release();
});
