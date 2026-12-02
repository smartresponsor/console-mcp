import assert from 'node:assert/strict';
import test from 'node:test';
import {randomUUID,createHash} from 'node:crypto';
import {mkdtemp,chmod,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {setTimeout as sleep} from 'node:timers/promises';
import {BrowserWorkflowReservations} from '../../dist/service/browser-workflow-reservation.js';
import {acquireVisibleProcessLease,withVisibleProcessLease} from '../../dist/service/visible-browser-process-lock.js';
import {runWithMcpRequestContext} from '../../dist/Infrastructure/Diagnostics/RequestContext.js';
const scope=id=>'fixture:'+createHash('sha256').update(id).digest('hex');
const client=(id,fn)=>runWithMcpRequestContext(randomUUID(),fn,scope(id));
const resource=(instance,level='target',targetId='A'.repeat(32))=>({endpoint:'http://127.0.0.1:9224',browserInstance:'/devtools/browser/'+instance,targetId,level});
const key=r=>JSON.stringify([r.endpoint,r.browserInstance]);
const reject=(promise,code)=>assert.rejects(promise,{code,automatic_retry_allowed:false});
const step=async()=>({value:'done',disposition:'verified'});

test('Console workflow reservation uses real shared kernel authority and fences authenticated clients', {skip:process.platform!=='linux',timeout:30000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'workflow-reservation-'));await chmod(dir,0o700);
 const env={CONSOLE_MCP_VISIBLE_OS_LEASES:'required',CONSOLE_MCP_VISIBLE_LEASE_ROOT:dir};
 const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 t.after(async()=>{for(const[k,v]of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await rm(dir,{recursive:true,force:true});});
 const reservations=new BrowserWorkflowReservations(),otherProcessModel=new BrowserWorkflowReservations();
 const A=resource('target'),B=resource('target','target','B'.repeat(32)),G={...A,level:'browser'};
 await reject(reservations.reserve(randomUUID(),A,1000),'WEB_WORKFLOW_AUTH_REQUIRED');
 await reject(client('',()=>reservations.reserve(randomUUID(),A,1000)),'WEB_WORKFLOW_AUTH_REQUIRED');
 const id=randomUUID(),a=await client('one',()=>reservations.reserve(id,A,10000));
 try{
  await reject(client('two',()=>reservations.reserve(id,B,10000)),'WEB_WORKFLOW_BUSY');
  await reject(client('two',()=>otherProcessModel.reserve(id,B,10000)),'CROSS_PROCESS_LEASE_BUSY');
  await reject(client('two',()=>otherProcessModel.reserve(randomUUID(),A,10000)),'CROSS_PROCESS_LEASE_BUSY');
  await reject(client('two',()=>reservations.reserve(randomUUID(),G,10000)),'CROSS_PROCESS_LEASE_BUSY');
  const b=await client('two',()=>otherProcessModel.reserve(randomUUID(),B,10000));
  try{
   assert.equal(await client('one',()=>reservations.run(a,A,false,step)),'done');
   assert.equal(await client('two',()=>otherProcessModel.run(b,B,false,step)),'done');
   await reject(client('two',()=>reservations.run(a,A,false,step)),'WEB_WORKFLOW_FENCE_STALE');
   await reject(client('one',()=>reservations.run(a,B,false,step)),'WEB_WORKFLOW_RESOURCE_MISMATCH');
   await reject(client('one',()=>reservations.run(a,A,true,step)),'WEB_WORKFLOW_MUTATION_REQUIRES_BROWSER_SCOPE');
   const renewed=await client('one',async()=>reservations.renew(a,10000));assert.ok(renewed.expiresInMs>0);
  }finally{await client('two',()=>otherProcessModel.release(b));}
 }finally{await client('one',()=>reservations.release(a));}
 const successor=await client('one',()=>reservations.reserve(id,A,10000));
 try{assert.notEqual(successor.generation,a.generation);await reject(client('one',()=>reservations.run(a,A,false,step)),'WEB_WORKFLOW_FENCE_STALE');}
 finally{await client('one',()=>reservations.release(successor));}

 const browser=resource('drain','browser');
 const fence=await client('one',()=>reservations.reserve(randomUUID(),browser,10000));
 let enter,finish;const started=new Promise(r=>{enter=r;});const gate=new Promise(r=>{finish=r;});
 const running=client('one',()=>reservations.run(fence,browser,true,async()=>{
  return withVisibleProcessLease(key(browser),async()=>{enter();await gate;return {value:'verified',disposition:'verified'};});
 }));
 await started;
 try{
  await reject(client('one',()=>reservations.run(fence,browser,true,step)),'WEB_WORKFLOW_BUSY');
  assert.deepEqual(await client('one',()=>reservations.release(fence)),{released:false,draining:true,recoveryRequired:false});
  await reject(client('two',()=>otherProcessModel.reserve(randomUUID(),browser,1000)),'CROSS_PROCESS_LEASE_BUSY');
 }finally{finish();await running;}
 const free=await acquireVisibleProcessLease(key(browser),'browser',null);assert.equal(free.ok,true);await free.release();

 const expiring=resource('expiry','browser');
 const exp=await client('one',()=>reservations.reserve(randomUUID(),expiring,100));
 let begin,end;const begun=new Promise(r=>{begin=r;});const hold=new Promise(r=>{end=r;});
 const pending=client('one',()=>reservations.run(exp,expiring,true,async()=>{begin();await hold;return {value:'done',disposition:'verified'};}));
 await begun;
 try{
  await sleep(150);
  await reject(client('two',()=>otherProcessModel.reserve(randomUUID(),expiring,1000)),'CROSS_PROCESS_LEASE_BUSY');
  await assert.rejects(client('one',async()=>reservations.renew(exp,1000)),{code:'WEB_WORKFLOW_FENCE_STALE'});
 }finally{end();await pending;}
 const next=await client('two',()=>otherProcessModel.reserve(randomUUID(),expiring,1000));
 await client('two',()=>otherProcessModel.release(next));

 const uncertain=resource('uncertain','browser');
 const u=await client('one',()=>reservations.reserve(randomUUID(),uncertain,10000));
 assert.equal(await client('one',()=>reservations.run(u,uncertain,true,async()=>({value:'manual reconciliation',disposition:'uncertain'}))),'manual reconciliation');
 await reject(client('one',()=>reservations.run(u,uncertain,true,step)),'WEB_WORKFLOW_FENCE_STALE');
 await reject(client('two',()=>otherProcessModel.reserve(randomUUID(),uncertain,1000)),'CROSS_PROCESS_LEASE_RECOVERY_REQUIRED');

 const failed=resource('throw','browser');
 const f=await client('one',()=>reservations.reserve(randomUUID(),failed,10000));
 await assert.rejects(client('one',()=>reservations.run(f,failed,true,async()=>{throw Error('uncertain external effect');})),/uncertain external effect/);
 await reject(client('two',()=>otherProcessModel.reserve(randomUUID(),failed,1000)),'CROSS_PROCESS_LEASE_RECOVERY_REQUIRED');
});

test('crashed workflow owner leaves durable browser recovery barrier', {skip:process.platform!=='linux',timeout:15000},async t=>{
 const {spawn}=await import('node:child_process');
 const {once}=await import('node:events');
 const dir=await mkdtemp(join(tmpdir(),'workflow-crash-'));await chmod(dir,0o700);
 const old=process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=dir;
 const R=resource('crash','browser');
 const moduleUrl=new URL('../../dist/service/browser-workflow-reservation.js',import.meta.url).href;
 const contextUrl=new URL('../../dist/Infrastructure/Diagnostics/RequestContext.js',import.meta.url).href;
 const code='import {browserWorkflowReservations as registry} from '+JSON.stringify(moduleUrl)+'; import {runWithMcpRequestContext as ctx} from '+JSON.stringify(contextUrl)+'; await ctx("fixture",()=>registry.reserve('+JSON.stringify(randomUUID())+','+JSON.stringify(R)+',30000),'+JSON.stringify(scope('crashed'))+'); console.log("HELD"); process.stdin.resume();';
 const child=spawn(process.execPath,['--input-type=module','-e',code],{env:{...process.env,CONSOLE_MCP_VISIBLE_OS_LEASES:'required'},stdio:['pipe','pipe','pipe']});
 const exited=once(child,'exit');
 t.after(async()=>{if(child.exitCode===null&&child.signalCode===null){child.kill('SIGKILL');await exited;}if(old===undefined)delete process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;else process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=old;await rm(dir,{recursive:true,force:true});});
 child.stderr.resume();
 await new Promise((resolve,reject)=>{
  let output='';const timer=setTimeout(()=>reject(Error('workflow child readiness timeout')),5000);
  child.stdout.on('data',data=>{output+=data;if(output.includes('HELD\n')){clearTimeout(timer);resolve();}});
  child.once('error',error=>{clearTimeout(timer);reject(error);});
  child.once('exit',()=>{clearTimeout(timer);reject(Error('workflow child exited'));});
 });
 assert.equal((await acquireVisibleProcessLease(key(R),'browser',null)).reason,'CROSS_PROCESS_LEASE_BUSY');
 child.kill('SIGKILL');await exited;
 let verdict;
 for(let i=0;i<40;i++){
  verdict=await acquireVisibleProcessLease(key(R),'browser',null);
  if(verdict.ok){await verdict.release();assert.fail('crashed workflow silently reopened');}
  if(verdict.reason!=='CROSS_PROCESS_LEASE_BUSY')break;
  await sleep(25);
 }
 assert.equal(verdict.reason,'CROSS_PROCESS_LEASE_RECOVERY_REQUIRED');
});
