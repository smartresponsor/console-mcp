import assert from 'node:assert/strict';
import { enforceVisibleBrowserTools } from '../dist/service/visible-browser-tools.js';
const calls=[]; const handlers=new Map();
const availablePort=process.platform==='win32'?9223:9224;
const expectedCalls=process.platform==='win32'?[9223]:[9223,9224];
const evidence=port=>({host:'fixture',os:'linux',runtimeOwner:'console-mcp',interactiveUser:'alex',userId:1000,guiSessionId:'351',processStartedAt:'1',profile:'/fixture',display:':1',windowId:'0x1',cdpWindowId:1,endpoint:`http://127.0.0.1:${port}`,browserInstance:`instance-${port}`,targetId:'nelis-target',browserPid:42});
const select=async ports=>{ const port=ports[0];calls.push(port);return {ok:port===availablePort,status:'VISIBLE_TARGET_BOUND',reason:port===availablePort?'VERIFIED':'BROWSER_TARGET_STALE',states:['CDP_CONNECTED'],evidence:evidence(port),correlationId:'test',visibility_verified:port===availablePort,user_interaction_ready:port===availablePort};};
const guard=enforceVisibleBrowserTools({registerTool(name,_config,handler){handlers.set(name,handler)}},{select,inspect:async ({port})=>({ok:port===availablePort,status:'VISIBLE_TARGET_BOUND',reason:'VERIFIED',states:['CDP_CONNECTED'],evidence:evidence(port),visibility_verified:true,user_interaction_ready:true})});
guard.registerTool('write.web.browser.bind',{},async input=>({content:[{type:'text',text:JSON.stringify({ok:true,status:'WEB_TARGET_BOUND',targetId:input.targetId})}]}));
const result=JSON.parse((await handlers.get('write.web.browser.bind')({targetId:'nelis-target'})).content[0].text);
assert.equal(result.ok,true); assert.equal(result.visible_session.evidence.endpoint,`http://127.0.0.1:${availablePort}`);
assert.deepEqual(calls,expectedCalls);
guard.registerTool('read_.web.page.capture',{},async input=>({content:[{type:'text',text:JSON.stringify({ok:true,status:'PAGE_CAPTURED',browserSession:input.browserSession,targetId:input.targetId})}]}));
calls.length=0;
const captured=JSON.parse((await handlers.get('read_.web.page.capture')({screenshot:false})).content[0].text);
assert.equal(captured.ok,true);
assert.equal(captured.browserSession,process.platform==='win32'?'isolated':'visible');
assert.equal(captured.targetId,'nelis-target');
assert.deepEqual(calls,[],'A bound capture must reverify its pin instead of rediscovering other CDP ports');
guard.registerTool('write.web.browser.open',{},async input=>({content:[{type:'text',text:JSON.stringify({ok:true,targetId:input.targetId})}]}));
calls.length=0;
const opened=JSON.parse((await handlers.get('write.web.browser.open')({targetId:'nelis-target',url:'https://fixture.invalid',confirmOpen:true})).content[0].text);
assert.equal(opened.ok,true);
assert.equal(opened.visible_session.evidence.endpoint,`http://127.0.0.1:${availablePort}`);
assert.deepEqual(calls,expectedCalls,'An explicit new-tab target must resolve its exact Console-owned session');

// Native open defaults to the desktop endpoint, pins the exact verified tab,
 // and never silently falls back from an explicitly selected runtime.
const opens=[];
guard.registerTool('write.web.browser.open',{},async input=>{
 opens.push(input); return {content:[{type:'text',text:JSON.stringify({ok:true})}]};
});
calls.length=0;
const defaultOpen=JSON.parse((await handlers.get('write.web.browser.open')({url:'https://fixture.invalid',confirmOpen:true})).content[0].text);
if (process.platform==='linux') {
 assert.equal(defaultOpen.ok,true);
 assert.deepEqual(calls,[9224]);
 assert.deepEqual(opens[0].ports,[9224]); assert.equal(opens[0].targetId,'nelis-target');
 calls.length=0;
 const wrongPort=JSON.parse((await handlers.get('write.web.browser.open')({ports:[9223],targetId:'nelis-target',url:'https://fixture.invalid',confirmOpen:true})).content[0].text);
 assert.equal(wrongPort.ok,false); assert.deepEqual(calls,[9223]); assert.equal(opens.length,1);
}

 // Exact unbound DOM capture must route to the independently verified owner.
 const domTarget = 'A'.repeat(32);
 async function captureDomFixture(owners, browserSession, nativeProof = true) {
   const inspected = [], dispatched = [];
   let handler;
   const probes = [];
   const proof = (port, target, background) => {
     probes.push({port, target, background});
     const visible = nativeProof && !background && owners.includes(port);
     return {
     ok: owners.includes(port) && (background || visible), status: background ? 'BACKGROUND_TARGET_BOUND' : 'VISIBLE_TARGET_BOUND',
     reason: !owners.includes(port) ? 'BROWSER_TARGET_STALE' : nativeProof || background ? 'VERIFIED' : 'VISIBILITY_UNKNOWN',
     states: ['CDP_CONNECTED'], evidence: {...evidence(port), targetId: domTarget},
     visibility_verified: visible, user_interaction_ready: visible
     };
   };
   const server = enforceVisibleBrowserTools({registerTool(_n,_c,h){handler=h;}}, {
     select: async (ports, target, _id, background) => { inspected.push(ports[0]); return proof(ports[0], target, background); },
     inspect: async ({port, targetId, background}) => proof(port, targetId, background)
   });
   server.registerTool('read_.web.page.capture.dom',{},async input => {
     dispatched.push(input);
     return {content:[{type:'text',text:JSON.stringify({ok:true,status:'PAGE_CAPTURED',targetId:input.targetId})}]};
   });
   const response = await handler({targetId:domTarget,...(browserSession ? {browserSession} : {})});
   return {body:JSON.parse(response.content[0].text),inspected,dispatched,probes};
 }
 for (const port of expectedCalls) {
   const result = await captureDomFixture([port]);
   assert.equal(result.body.ok,true);
   assert.deepEqual(result.inspected,expectedCalls);
   assert.equal(result.dispatched.length,1);
   assert.equal(result.dispatched[0].targetId,domTarget);
   assert.equal(result.dispatched[0].browserSession,port===9224?'visible':'isolated');
   assert.equal(result.body.visible_session.evidence.endpoint,'http://127.0.0.1:'+port);
 }
 const missing = await captureDomFixture([]);
 assert.equal(missing.body.ok,false);
 assert.equal(missing.dispatched.length,0);
 if (process.platform !== 'win32') {
   const expected = {port:9224, target:domTarget, background:false};
   const visible = await captureDomFixture([9224], 'visible');
   assert.deepEqual(visible.probes, [expected, expected]);
   assert.equal(visible.body.visible_session.visibility_verified, true);
   assert.equal(visible.dispatched.length, 1);
   const unknown = await captureDomFixture([9224], 'visible', false);
   assert.deepEqual(unknown.probes, [expected]);
   assert.equal(unknown.body.ok, false);
   assert.equal(unknown.dispatched.length, 0);
   const isolated = await captureDomFixture([9223], 'isolated');
   assert.equal(isolated.body.ok, true);
   assert.deepEqual(isolated.inspected, [9223]);
   const passive = await captureDomFixture([9224]);
   assert.equal(passive.body.visible_session.status, 'BACKGROUND_TARGET_BOUND');
   assert.equal(passive.body.visible_session.visibility_verified, false);
   const mismatch = await captureDomFixture([9223],'visible');
   assert.equal(mismatch.body.ok,false);
   assert.deepEqual(mismatch.inspected,[9224]);
   assert.equal(mismatch.dispatched.length,0);
   const reverse = await captureDomFixture([9224],'isolated');
   assert.equal(reverse.body.ok,false);
   assert.deepEqual(reverse.inspected,[9223]);
   assert.equal(reverse.dispatched.length,0);
   const duplicate = await captureDomFixture([9223,9224]);
   assert.equal(duplicate.body.ok,false);
   assert.equal(duplicate.dispatched.length,0);
 }

console.log('Visible exact-target bind and read-only capture routing regression passed');
