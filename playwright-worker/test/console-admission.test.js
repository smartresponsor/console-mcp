import assert from 'node:assert/strict';
import test from 'node:test';
import {mkdtemp,chmod,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {enforceVisibleBrowserTools} from '../../dist/service/visible-browser-tools.js';
import {acquireVisibleProcessLease,getDelegatedAdmissionPin} from '../../dist/service/visible-browser-process-lock.js';
const A='A'.repeat(32), instance='/devtools/browser/console-fixture';
const key=port=>JSON.stringify(['http://127.0.0.1:'+port,instance]);
const proof=(port,patch={})=>({ok:true,status:'VISIBLE_TARGET_BOUND',reason:'VERIFIED',states:['CDP_CONNECTED','VISIBLE_WINDOW_VERIFIED'],
 evidence:{host:'fixture',os:'linux',runtimeOwner:'console-mcp',interactiveUser:'fixture',userId:1000,guiSessionId:'1',browserPid:123,processStartedAt:'1',profile:'/fixture',display:':1',windowId:'1',cdpWindowId:1,endpoint:'http://127.0.0.1:'+port,browserInstance:instance,targetId:A,verifiedAt:new Date().toISOString(),...patch},
 correlationId:'fixture',visibility_verified:true,user_interaction_ready:true,page_authentication_observation:'NOT_CHECKED'});
const parse=r=>JSON.parse(r.content[0].text);
test('protected Console admission: real kernel contention, exact handoff, stale identity and cleanup', {skip:process.platform!=='linux',timeout:30000},async t=>{
 const dir=await mkdtemp(join(tmpdir(),'console-admission-'));await chmod(dir,0o700);
 const env={CONSOLE_MCP_VISIBLE_LEASE_ROOT:dir,CONSOLE_MCP_VISIBLE_OS_LEASES:'required',BROWSER_MCP_REMOTE_DEBUGGING_PORT:'9223'};
 const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 t.after(async()=>{for(const[k,v]of Object.entries(prior)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await rm(dir,{recursive:true,force:true});});
 let selections=0,handlers=0,replace=false,fail=false;
 let pause,entered;
 const probes={readVersion:async port=>({webSocketDebuggerUrl:'ws://127.0.0.1:'+port+instance}),
 select:async ports=>{selections++;const port=ports[0];if(entered)entered();if(pause)await pause;
  if(fail)throw Error('fixture proof failure');
  return proof(port,replace?{browserInstance:'/devtools/browser/replaced'}:{});},
 inspect:async ({port})=>proof(port)};
 async function call(session='visible'){
  let invoke;
  const server=enforceVisibleBrowserTools({registerTool(_n,_c,h){invoke=h;}},probes);
  server.registerTool('write.web.page.click',{},async input=>{
   handlers++;
   const port=session==='isolated'?9223:9224;
   const other=await acquireVisibleProcessLease(key(port),'browser',null);
   if(session==='isolated'){
    assert.deepEqual(getDelegatedAdmissionPin(),{browserInstance:instance,targetId:A});
    assert.equal(input.browserSession,'isolated');assert.equal(other.ok,true);await other.release();
   }else{assert.equal(getDelegatedAdmissionPin(),undefined);assert.equal(other.reason,'CROSS_PROCESS_LEASE_BUSY');}
   return {content:[{type:'text',text:JSON.stringify({ok:true,status:'OK'})}]};
  });
  return parse(await invoke({browserSession:session}));
 }
 const external=await acquireVisibleProcessLease(key(9224),'browser',null);assert.equal(external.ok,true);
 try{const denied=await call();assert.equal(denied.reason,'CROSS_PROCESS_LEASE_BUSY');assert.equal(selections,0);assert.equal(handlers,0);}finally{await external.release();}
 let proceed;pause=new Promise(resolve=>{proceed=resolve;});const inNative=new Promise(resolve=>{entered=resolve;});
 const first=call();await inNative;const denied=await call();assert.equal(denied.reason,'VISIBLE_SESSION_BUSY');assert.equal(selections,1);
 pause=null;entered=null;proceed();assert.equal((await first).ok,true);
 replace=true;assert.equal((await call()).reason,'VISIBLE_TARGET_IDENTITY_CHANGED');assert.equal(handlers,1);replace=false;
 fail=true;await assert.rejects(call(),/fixture proof failure/);fail=false;
 assert.equal((await call()).ok,true,'lease must release on exception');
 assert.equal((await call('isolated')).ok,true,'delegated worker can acquire after pinned preflight release');
 assert.equal(getDelegatedAdmissionPin(),undefined);
 const free=await acquireVisibleProcessLease(key(9224),'browser',null);assert.equal(free.ok,true);await free.release();
});
