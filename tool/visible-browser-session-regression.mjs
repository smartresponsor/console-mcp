import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { classifyVisibleSession, classifyCdpSession, inspectVisibleTarget, sameCdpRuntime, sameVisibleRuntime, resolveVisibleCandidates, selectVisibleTarget, readLocalCdpJson } from '../dist/service/visible-browser-session.js';
import { enforceVisibleBrowserTools, requiresVisibleBrowser } from '../dist/service/visible-browser-tools.js';
const facts = { cdp:true,target:true,process:true,gui:true,window:true,headless:false,sameUser:true,sameDisplay:true,sameWindow:true,locked:false,sessionStateKnown:true,ambiguous:false };
for (const [patch, reason] of [
  [{window:false},'WINDOW_NOT_VERIFIED'], [{headless:true},'SESSION_NOT_VISIBLE'],
  [{process:false},'VISIBILITY_UNKNOWN'], [{gui:false},'GUI_SESSION_UNAVAILABLE'],
  [{sameUser:false},'TARGET_BELONGS_TO_ANOTHER_SESSION'], [{sameDisplay:false},'TARGET_BELONGS_TO_ANOTHER_SESSION'],
  [{target:false},'BROWSER_TARGET_STALE'], [{ambiguous:true},'AMBIGUOUS_VISIBLE_SESSIONS'],
  [{locked:true},'SESSION_LOCKED'],
]) assert.equal(classifyVisibleSession({...facts,...patch}),reason);
for (const patch of [{headless:true,gui:false,window:false,sameDisplay:false,locked:true}, {gui:false,window:false,sameDisplay:false}]) {
 assert.equal(classifyCdpSession({...facts,...patch}),null,'CDP transport identity must not depend on native desktop admission');
 assert.notEqual(classifyVisibleSession({...facts,...patch}),null,'Native GUI must still fail closed');
}
assert.equal(classifyCdpSession({...facts,process:false}),'VISIBILITY_UNKNOWN');
assert.equal(classifyCdpSession({...facts,target:false}),'BROWSER_TARGET_STALE');
assert.equal(classifyVisibleSession(facts),null,'Matching native identity and visible window must permit binding');
assert.equal(classifyVisibleSession({...facts,authenticationRequired:true}),null,'A login form must not invalidate a healthy GUI session');
const evidence={host:'fixture-host',os:'linux',runtimeOwner:'console-mcp',interactiveUser:'fixture-user',userId:1000,guiSessionId:'1',browserPid:123,processStartedAt:'444',profile:'/fixture/profile',display:':0',windowId:'0x123',cdpWindowId:1,endpoint:'http://127.0.0.1:9223',browserInstance:'/devtools/browser/fixture',targetId:'fixture-target',verifiedAt:new Date().toISOString()};
const candidate = (targetId, windowId, cdpWindowId) => ({
  ok:true, status:'VISIBLE_TARGET_BOUND', reason:'VERIFIED', states:['CDP_CONNECTED'],
  evidence:{...evidence,targetId,windowId,cdpWindowId}, correlationId:'test',
  visibility_verified:true,user_interaction_ready:true
});
const ambiguous = resolveVisibleCandidates([
  candidate('tab-a','0x123',1),candidate('tab-b','0x456',2)
],candidate('tab-a','0x123',1));
assert.equal(ambiguous.reason,'VISIBLE_DISCOVERY_CHANGED');
assert.equal(ambiguous.discovery_diagnostic.inspected_count,2);
assert.equal(ambiguous.discovery_diagnostic.eligible_count,2);
assert.deepEqual(ambiguous.discovery_diagnostic.distinct_window_ids,['0x123','0x456']);
assert.deepEqual(ambiguous.discovery_diagnostic.candidates.map(c=>c.target_id),['tab-a','tab-b']);
assert.equal(ambiguous.visibility_verified,false);
assert.equal(sameVisibleRuntime(evidence,{...evidence}),true);
for (const key of ['host','os','userId','guiSessionId','browserPid','processStartedAt','profile','display','endpoint','browserInstance']) assert.equal(sameVisibleRuntime(evidence,{...evidence,[key]:'changed'}),false,key);
assert.equal(sameVisibleRuntime(evidence,{...evidence,profile:null}),false);
const headlessEvidence = {...evidence,interactiveUser:null,userId:null,guiSessionId:null,profile:null,display:null,windowId:null};
assert.equal(sameCdpRuntime(headlessEvidence,{...headlessEvidence}),true,'Headless CDP must accept stable process/socket identity without GUI');
assert.equal(sameVisibleRuntime(headlessEvidence,{...headlessEvidence}),false,'Native GUI must reject absent graphical evidence');
for (const key of ['host','os','browserPid','processStartedAt','endpoint','browserInstance']) {
  assert.equal(sameCdpRuntime(headlessEvidence,{...headlessEvidence,[key]:'changed'}),false,key);
  assert.equal(sameCdpRuntime(headlessEvidence,{...headlessEvidence,[key]:null}),false,key+' missing');
}

let calls=0; let preOk=false; let postOk=true;
const session=()=>({ok:preOk,status:preOk?'VISIBLE_TARGET_BOUND':'WEB_VISIBLE_SESSION_REQUIRED',reason:preOk?'VERIFIED':'VISIBILITY_UNKNOWN',states:['CDP_CONNECTED','BROWSER_TARGET_EXISTS'],evidence,correlationId:'fixture',visibility_verified:preOk,user_interaction_ready:preOk});
const handlers=new Map();
const guarded=enforceVisibleBrowserTools({registerTool(name,_config,h){handlers.set(name,h)}},{select:async()=>session(),inspect:async()=>({...session(),ok:postOk,reason:postOk?'VERIFIED':'VISIBILITY_UNKNOWN',visibility_verified:postOk,user_interaction_ready:postOk})});
guarded.registerTool('write.web.form.submit',{},async input=>{calls++; assert.equal(input.approved,false); return {content:[{type:'text',text:JSON.stringify({ok:false,status:'WEB_APPROVAL_REQUIRED'})}]};});
const parse=r=>JSON.parse(r.content[0].text);
{
 const bindHandlers = new Map();
 const bindEvidence = {...evidence,endpoint:'http://127.0.0.1:9224',windowId:'0x123',cdpWindowId:123};
 const proven = {...session(),ok:true,reason:'VERIFIED',visibility_verified:true,user_interaction_ready:true,evidence:bindEvidence};
 const unknown = {...proven,ok:false,reason:'VISIBILITY_UNKNOWN',cdp_observation:'AVAILABLE',visibility_verified:false,user_interaction_ready:false};
 let count = 0, bindCalls = 0, recovery = proven, first = unknown, workerTarget = bindEvidence.targetId, submitCalls=0;
 const guard = enforceVisibleBrowserTools({registerTool(n,_c,h){bindHandlers.set(n,h)}},{
  select:async()=>proven,
  inspect:async options=>{
   assert.equal(options.targetId,bindEvidence.targetId);
   assert.equal(options.expected.windowId,bindEvidence.windowId);
   if (++count === 1) return first;
   assert.ok(options.signal,'Recovery observation must have a deadline');
   return recovery;
  },
 });
 guard.registerTool('write.web.browser.bind',{},async()=>{
  bindCalls++;
  return {content:[{type:'text',text:JSON.stringify({ok:true,status:'WEB_TARGET_BOUND',bound:{targetId:workerTarget}})}]};
 });
 guard.registerTool('write.web.page.click',{},async()=>{
  submitCalls++;
  return {content:[{type:'text',text:JSON.stringify({ok:true,status:'WEB_CLICKED'})}]};
 });
 const input={browserSession:'visible',targetId:bindEvidence.targetId};
 const bind=async()=>{count=0;bindCalls=0;return parse(await bindHandlers.get('write.web.browser.bind')(input));};
 count=0;first=unknown;
 assert.equal(parse(await bindHandlers.get('write.web.page.click')(input)).ok,false);
 assert.equal(count,1);assert.equal(submitCalls,1,'Never retry an external mutation');
 assert.equal((await bind()).ok,true);
 assert.equal(count,2);assert.equal(bindCalls,1);
 recovery={...proven,evidence:{...bindEvidence,windowId:'0x456'}};
 assert.equal((await bind()).reasonCode,'WEB_VISIBLE_TARGET_IDENTITY_CHANGED');
 assert.equal(count,2);assert.equal(bindCalls,1);
 recovery=unknown;
 assert.equal((await bind()).ok,false);
 assert.equal(count,2);assert.equal(bindCalls,1);
 first={...unknown,reason:'SESSION_LOCKED'};
 assert.equal((await bind()).ok,false);
 assert.equal(count,1);assert.equal(bindCalls,1);
 first=proven;workerTarget='other-target';
 assert.equal((await bind()).reasonCode,'WEB_VISIBLE_TARGET_IDENTITY_CHANGED');
 assert.equal(count,1);assert.equal(bindCalls,1);
}

assert.equal(parse(await handlers.get('write.web.form.submit')({approved:false})).status,'WEB_VISIBILITY_PROOF_UNDETERMINED');
assert.equal(calls,0,'Invisible CDP must never invoke mutations');
preOk=true;
assert.equal(parse(await handlers.get('write.web.form.submit')({approved:false})).status,'WEB_APPROVAL_REQUIRED','Visibility cannot confer approval');
postOk=false;
const uncertain=parse(await handlers.get('write.web.form.submit')({approved:false}));
assert.equal(uncertain.ok,false);assert.equal(uncertain.status,'WEB_VISIBILITY_PROOF_UNDETERMINED');assert.equal(uncertain.outcome_unknown,true);assert.equal(uncertain.automatic_retry_allowed,false);
guarded.registerTool('read_.web.browser.inventory',{},async()=>{calls++;return {content:[{type:'text',text:'{"ok":true,"visibility_verified":false}'}]};});
preOk=false;assert.equal(parse(await handlers.get('read_.web.browser.inventory')({})).visibility_verified,false);
assert.equal(requiresVisibleBrowser('write.dev.console.command.run',{command:'watchdog-heal'}),false,'Watchdog recovery must not be blocked by a provider login page');
for (const command of ['browser-ensure-visible','chatgpt-ensure-page','desktop-preflight','desktop-heal-plan','desktop-agent-heartbeat','desktop-agent-start-loop']) {
 assert.equal(requiresVisibleBrowser('write.dev.console.command.run',{command}),false,`${command} recovery must work without an already visible session`);
}
for (const command of ['browser-status','chatgpt-page-status','desktop-agent-stop-loop']) {
 assert.equal(requiresVisibleBrowser('write.dev.console.command.run',{command}),false,`${command} diagnostic/stop must not require GUI visibility`);
}
for (const name of ['write.engine.worker.tick','read_.engine.task.status','read_.engine.worker.status']) assert.equal(requiresVisibleBrowser(name,{}),false,`${name} must work headlessly`);
for (const name of ['write.engine.chat.bind','write.engine.prompt.draft','write.engine.prompt.submit','write.engine.reply.submit','write.engine.cycle.step']) assert.equal(requiresVisibleBrowser(name,{}),true,`${name} must retain browser gate`);
guarded.registerTool('write.engine.worker.tick',{},async()=>({content:[{type:'text',text:'{"ok":true,"after_status":"running"}'}]}));
preOk=false;
assert.equal(parse(await handlers.get('write.engine.worker.tick')({taskId:'headless-fixture'})).after_status,'running','Headless tick must reach handler without visible session');
for (const name of ['write.web.browser.open','write.web.browser.bind','write.web.target.open','write.web.job.open','write.web.page.click','read_.web.form.inspect','read_.web.form.extract','write.web.form.fill','write.web.form.upload','write.web.form.submit','write.browser.session.open']) assert.equal(requiresVisibleBrowser(name,{}),true,name);
preOk=true;postOk=true;
let release;
const pending=new Promise(resolve=>{release=resolve});
guarded.registerTool('write.web.page.click',{},async()=>{await pending;return {content:[{type:'text',text:'{"ok":true}'}]}});
const first=handlers.get('write.web.page.click')({});
await new Promise(resolve=>setImmediate(resolve));
const busy=parse(await handlers.get('write.web.page.click')({}));
assert.equal(busy.reason,'VISIBLE_SESSION_BUSY','Concurrent operations cannot share a target lease');
assert.equal(busy.lease_diagnostic.holder_tool,'write.web.page.click');
assert.equal(typeof busy.lease_diagnostic.holder_correlation_id,'string');
assert.ok(busy.lease_diagnostic.held_ms >= 0);
release();await first;
assert.equal(parse(await handlers.get('write.web.page.click')({})).ok,true,'Sequential operation must acquire the lease after previous completion');
// Closure is terminal: disappearance/relaunch must not turn a verified close into failure.
let closePreOk=true;let closePostChecks=0;let closePid=evidence.browserPid;let closeCalls=0;
const closeHandlers=new Map();
const closeGuard=enforceVisibleBrowserTools({registerTool(n,_c,h){closeHandlers.set(n,h)}},{
 select:async()=>({...session(),ok:closePreOk}),
 inspect:async()=>{closePostChecks++;return {...session(),ok:false,visibility_verified:false,user_interaction_ready:false};},
});
closeGuard.registerTool('write.web.browser.close',{},async()=>{closeCalls++;return {content:[{type:'text',text:JSON.stringify({ok:true,status:'WEB_BROWSER_INSTANCE_CLOSED',previous_pid:closePid})}]};});
const closeInput={browserSession:'visible',targetId:evidence.targetId,confirmClose:true};
const closed=parse(await closeHandlers.get('write.web.browser.close')(closeInput));
assert.equal(closed.ok,true);assert.equal(closed.status,'WEB_BROWSER_INSTANCE_CLOSED');
assert.deepEqual(closed.closed_session,evidence);assert.equal(closed.user_interaction_ready,false);
assert.equal(closePostChecks,0,'Closed target must not be required to remain visible');
closePreOk=false;
assert.equal(parse(await closeHandlers.get('write.web.browser.close')(closeInput)).ok,false);
assert.equal(closeCalls,1,'Close still requires the native pre-gate');
closePreOk=true;closePid++;
assert.equal(parse(await closeHandlers.get('write.web.browser.close')(closeInput)).ok,false);
assert.equal(closePostChecks,1,'A different PID must not bypass post-verification');
const cdp=createServer((req,res)=>{res.setHeader('content-type','application/json');res.end(JSON.stringify(req.url==='/json/list'?[{id:'fixture-target',type:'page'}]:{webSocketDebuggerUrl:`ws://127.0.0.1:${cdp.address().port}/devtools/browser/new-instance`}));});
cdp.listen(0,'127.0.0.1');await once(cdp,'listening');
try {
 const port=cdp.address().port;
 const invisible=await inspectVisibleTarget({port,targetId:'fixture-target'});
 assert.equal(invisible.ok,false);assert.equal(invisible.visibility_verified,false);assert.ok(invisible.states.includes('CDP_CONNECTED'));
 const stale=await inspectVisibleTarget({port,targetId:'fixture-target',expected:evidence});
 assert.equal(stale.reason,'BROWSER_TARGET_STALE');
} finally {cdp.close();await once(cdp,'close');}
let redirected = false;
const redirectFixture = createServer((req,res) => {
 if (req.url === '/json/list') {
  res.writeHead(302,{location:'/unexpected'});
  res.end();
 } else {
  redirected = true;
  res.end('[]');
 }
});
redirectFixture.listen(0,'127.0.0.1');
await once(redirectFixture,'listening');
try {
 await assert.rejects(readLocalCdpJson(redirectFixture.address().port,'/json/list'));
 await assert.rejects(readLocalCdpJson(redirectFixture.address().port,'/unexpected'),/Invalid local CDP endpoint/);
 assert.equal(redirected,false,'Local diagnostics must not follow redirects');
} finally {
 redirectFixture.close();
 await once(redirectFixture,'close');
}
const fetchBeforeDiscovery = globalThis.fetch;
const timeoutBeforeDiscovery = globalThis.setTimeout;
try {
 let probes = 0;
 globalThis.fetch = async () => { probes++; throw new Error('fixture endpoint down'); };
 const unavailable = await selectVisibleTarget([12001,12002,12001], undefined, 'discovery-fixture', true);
 assert.equal(probes,2,'Duplicate ports and failed inventories must not be probed twice');
 assert.deepEqual(unavailable.discovery_diagnostic.candidates.map(candidate => candidate.reason), ['SESSION_UNAVAILABLE','SESSION_UNAVAILABLE']);
 assert.equal(unavailable.reason,'SESSION_UNAVAILABLE');

 globalThis.setTimeout = (callback, delay, ...args) => timeoutBeforeDiscovery(callback, delay === 20000 ? 10 : delay, ...args);
 globalThis.fetch = async (_url, {signal}) => new Promise((_, reject) => {
  signal.addEventListener('abort', () => reject(signal.reason), {once:true});
 });
 const expired = await selectVisibleTarget([12001,12002], undefined, 'discovery-deadline', true);
 assert.equal(expired.reason,'VISIBLE_DISCOVERY_TIMEOUT');
 assert.equal(expired.status,'WEB_VISIBLE_DISCOVERY_TIMEOUT');
 assert.equal(expired.ok,false);
 assert.equal(expired.user_interaction_ready,false);
 assert.deepEqual(expired.discovery_diagnostic.candidates.map(candidate => candidate.reason), ['VISIBLE_DISCOVERY_TIMEOUT']);
} finally {
 globalThis.fetch = fetchBeforeDiscovery;
 globalThis.setTimeout = timeoutBeforeDiscovery;
}
if (process.platform === 'linux' && process.env.CONSOLE_MCP_DESKTOP_LOCAL !== '1') {
 const originalFetch = globalThis.fetch;
 const originalSocket = globalThis.WebSocket;
 const targetId = 'A'.repeat(32);
 let listed = targetId;
 let socketAvailable = true;
 try {
  globalThis.WebSocket = class extends EventTarget {
   constructor(url) {
    super();
    assert.equal(url,'ws://127.0.0.1:9224/devtools/browser/fixture');
    queueMicrotask(() => this.dispatchEvent(new Event(socketAvailable ? 'open' : 'error')));
   }
   send(data) {
    const request = JSON.parse(data);
    assert.equal(request.method,'Browser.getVersion');
    this.dispatchEvent(new MessageEvent('message',{data:JSON.stringify({id:request.id,result:{protocolVersion:'1.3'}})}));
   }
   close() {}
  };
  globalThis.fetch = async url => Response.json(url.endsWith('/json/list')
   ? [{type:'page',id:listed}]
   : {webSocketDebuggerUrl:'ws://127.0.0.1:9224/devtools/browser/fixture'});
  for (const status of ['SOCKET_MISSING','SOCKET_PERMISSION_DENIED','CONNECTION_REFUSED','IPC_TIMEOUT',
    'INVALID_REPLY','PEER_MISMATCH','CORRELATION_MISMATCH','SUBPROCESS_FAILED']) {
   const reason = 'DESKTOP_AGENT_' + status;
   const denied = await inspectVisibleTarget({port:9224,targetId}, async () => ({ok:false,status:reason}));
   assert.equal(denied.reason,reason);
   assert.equal(denied.status,'WEB_'+reason);
   assert.equal(denied.cdp_observation,'AVAILABLE');
   assert.equal(denied.cdp_ready,false);
   assert.equal(denied.user_interaction_ready,false);
  }
  const incomplete = {ok:false,status:'WEB_VISIBILITY_PROOF_UNDETERMINED',reason:'VISIBILITY_UNKNOWN',
   states:['CDP_CONNECTED','BROWSER_TARGET_EXISTS'],
   evidence:{endpoint:'http://127.0.0.1:9224',targetId,userId:null,windowId:'unverified',
    x11Diagnostic:{stage:'socket_owner_unresolved',candidateCount:0},verificationStage:'CDP_OR_NATIVE_VERIFICATION_FAILED'}};
  const diagnostic = await inspectVisibleTarget({port:9224,targetId}, async () => incomplete);
  assert.equal(diagnostic.reason,'VISIBILITY_UNKNOWN');
  assert.deepEqual(diagnostic.evidence.x11Diagnostic,{stage:'socket_owner_unresolved',candidateCount:0});
  assert.equal(diagnostic.evidence.verificationStage,'CDP_OR_NATIVE_VERIFICATION_FAILED');
  assert.equal(diagnostic.evidence.windowId,null);
  assert.equal(diagnostic.cdp_observation,'AVAILABLE');
  assert.equal(diagnostic.visibility_verified,false);
  assert.equal(diagnostic.user_interaction_ready,false);
  const wrongTarget = await inspectVisibleTarget({port:9224,targetId}, async () => ({
   ...incomplete,evidence:{...incomplete.evidence,targetId:'C'.repeat(32)}}));
  assert.equal(wrongTarget.reason,'DESKTOP_AGENT_IDENTITY_MISMATCH');
  assert.equal(wrongTarget.evidence.x11Diagnostic,undefined);
  listed = 'B'.repeat(32);
  const mismatch = await inspectVisibleTarget({port:9224,targetId}, async () => ({ok:true,status:'VISIBLE_TARGET_BOUND',evidence:{targetId:listed}}));
  assert.equal(mismatch.reason,'DESKTOP_AGENT_IDENTITY_MISMATCH');
  assert.equal(mismatch.cdp_observation,'TARGET_STALE');
  socketAvailable = false;
  const socketDown = await inspectVisibleTarget({port:9224,targetId}, async () => ({ok:false,status:'DESKTOP_AGENT_IPC_TIMEOUT'}));
  assert.equal(socketDown.cdp_observation,'UNAVAILABLE','HTTP metadata does not prove a healthy CDP socket');
  globalThis.fetch = async () => { throw new Error('fixture CDP down'); };
  const unavailable = await inspectVisibleTarget({port:9224,targetId}, async () => ({ok:false,status:'DESKTOP_AGENT_IPC_TIMEOUT'}));
  assert.equal(unavailable.cdp_observation,'UNAVAILABLE');
  assert.equal(unavailable.visibility_verified,false);
 } finally {
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
 }
}
for (const test of ['windows-native-session-regression.mjs','windows-cdp-readiness-regression.mjs','windows-foreground-regression.mjs','windows-passive-status-regression.mjs']) {
 const run=spawnSync(process.execPath,[`tool/${test}`],{cwd:process.cwd(),encoding:'utf8',timeout:20000});
 assert.equal(run.status,0,`${test} failed:\\n${run.stdout}\\n${run.stderr}`);
 process.stdout.write(run.stdout);
}
console.log('Visible session regression PASS: native policy, matching identity, headless/service/CDP blockers, wrong session, restart, ambiguity, authentication, pre/post gates, diagnostics, restoration and approvals.');
