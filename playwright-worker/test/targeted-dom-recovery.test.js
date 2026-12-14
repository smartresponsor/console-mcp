import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { withExactDomCaptureRecovery } from '../src/targeted-capture-policy.js';
const source = await readFile(new URL('../src/worker.js',import.meta.url),'utf8');

const targetId = 'A'.repeat(32);
const otherId = 'B'.repeat(32);
const anchor = {endpoint:'http://127.0.0.1:9223',browserInstance:'/devtools/browser/fixture',targetId};
const closed = () => new Error('page.evaluate: Target page, context or browser has been closed');
const routeStart = source.indexOf("app.post(['/page-capture', '/page-capture-dom', '/page-capture-form']");
const routeEnd = source.indexOf("\napp.post('/wait-for-ready'",routeStart);
assert.ok(routeStart >= 0 && routeEnd > routeStart);
const register = new Function('app','guardedPost','visibleRequest','getPolicy','process','ensurePage',
  'capturePageArtifact','getPageTargetId','withExactDomCaptureRecovery','inspectVisibleTarget',
  'chromium','revisionError','sendWebError','AbortSignal',source.slice(routeStart,routeEnd));

async function fixture({initialError=closed(),proof={ok:true,cdp_ready:true,evidence:anchor},
  candidates=[targetId],freshError,platform='win32',external=true,
  request={targetId,captureView:'dom'},route='/page-capture',preserve=true}={}) {
  const events=[];
  const makePage=(id,error,label)=>({
    id,isClosed:()=>false,
    bringToFront:async()=>{events.push('focus:'+label);},
    evaluate:async()=>{events.push('evaluate:'+label);if(error)throw error;return {links:[]};}
  });
  const oldPage=makePage(targetId,initialError,'old');
  const freshPages=candidates.map(id=>makePage(id,freshError,'fresh'));
  const guard={ok:true,evidence:anchor,preserveActiveTarget:preserve,correlationId:'fixture'};
  let handler,response;
  register({post(_routes,h){handler=h;}},h=>h,{getStore:()=>guard},
    ()=>({remoteDebuggingPort:9223,externalVisibleChrome:external}),{platform},
    async()=>oldPage,async target=>({ok:true,targetId:target.id,visibleText:'fixture',pageRevision:'p',formRevision:'f'}),
    async target=>target.id,withExactDomCaptureRecovery,
    async options=>{events.push('verify');assert.equal(options.expected,anchor);assert.equal(options.targetId,targetId);assert.equal(options.capability,'cdp');return proof;},
    {connectOverCDP:async(url,opts)=>{events.push('attach');assert.equal(url,'ws://127.0.0.1:9223/devtools/browser/fixture');assert.equal(opts.timeout,5000);return {
      contexts:()=>[{pages:()=>freshPages.slice(0,1)},{pages:()=>freshPages.slice(1)}],
      close:async()=>{events.push('disconnect');}
    };}},
    (code,message)=>Object.assign(new Error(message),{webStatus:code}),
    (_res,error,status)=>{response={ok:false,status:error.webStatus??status,message:error.message};},
    {timeout:ms=>({timeout:ms})});
  await handler({path:route,body:request},{json(value){response=value;}});
  return {response,events};
}

test('exact Windows DOM: closed handle reattaches to same browser and target once, without focus',async()=>{
  const f=await fixture({candidates:[otherId,targetId]});
  assert.equal(f.response.ok,true,JSON.stringify(f));
  assert.equal(f.response.targetId,targetId);
  assert.equal(f.response.pageRevision,'p');
  assert.equal(f.response.formRevision,'f');
  assert.deepEqual(f.events,['evaluate:old','verify','attach','evaluate:fresh','disconnect']);
});
test('healthy handle does not reconnect',async()=>{
  const f=await fixture({initialError:null});
  assert.equal(f.response.ok,true);
  assert.deepEqual(f.events,['evaluate:old']);
});
test('explicit DOM alias uses the same exact recovery contract',async()=>{
  const f=await fixture({route:'/page-capture-dom',request:{targetId}});
  assert.equal(f.response.ok,true);
  assert.deepEqual(f.events,['evaluate:old','verify','attach','evaluate:fresh','disconnect']);
});
test('identity drift stops before attachment',async()=>{
  for(const proof of [{ok:false},{ok:true,cdp_ready:true,evidence:{...anchor,targetId:otherId}},
    {ok:true,cdp_ready:true,evidence:{...anchor,browserInstance:'/devtools/browser/replaced'}},
    {ok:true,cdp_ready:true,evidence:{...anchor,endpoint:'http://127.0.0.1:9224'}}]){
    const f=await fixture({proof});
    assert.equal(f.response.status,'WEB_TARGET_STALE');
    assert.deepEqual(f.events,['evaluate:old','verify']);
  }
});
test('missing or duplicate exact target never falls back to another page',async()=>{
  for(const candidates of [[otherId],[targetId,targetId]]){
    const f=await fixture({candidates});
    assert.equal(f.response.status,'WEB_TARGET_STALE');
    assert.deepEqual(f.events,['evaluate:old','verify','attach','disconnect']);
  }
});
test('second closed handle fails without repeated attach and always disconnects',async()=>{
  const f=await fixture({freshError:closed()});
  assert.equal(f.response.status,'WEB_PAGE_CAPTURE_FAILED');
  assert.deepEqual(f.events,['evaluate:old','verify','attach','evaluate:fresh','disconnect']);
});
test('no recovery for screenshot, non-exact target, other platforms, or human boundary',async()=>{
  for(const options of [{request:{targetId,captureView:'dom',screenshot:true}},
    {request:{targetId:otherId,captureView:'dom'}},{request:{captureView:'dom'}},
    {platform:'linux'},{external:false},{initialError:new Error('other failure')},
    {initialError:Object.assign(closed(),{webStatus:'WEB_HUMAN_ACTION_REQUIRED'})}]){
    const f=await fixture(options);
    assert.equal(f.response.ok,false);
    assert.deepEqual(f.events,['evaluate:old']);
  }
});
test('exact capture postcondition never touches unrelated cached active page',()=>{
  assert.ok(source.includes('const activeTargetId = !preserveActiveTarget && page && !page.isClosed()'));
});
