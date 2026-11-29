import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {inspectWebBrowserStatus,registerWebBrowserBridgeTools} from '../dist/tool/web-browser-bridge.js';
const target='A'.repeat(32),other='B'.repeat(32);
const requests=[];
let mode='normal';
const server=createServer((req,res)=>{
 requests.push({method:req.method,url:req.url});
 if(mode==='stream'){
   res.writeHead(200);res.write('[');
   const timer=setInterval(()=>res.write(' '),10);
   res.on('close',()=>clearInterval(timer));return;
 }
 if(mode==='oversize'){res.end(' '.repeat(2*1024*1024+1));return;}
 if(mode==='malformed'){res.end('{}');return;}
 const item={id:target,type:'page',url:'https://fixture.invalid',webSocketDebuggerUrl:'ws://127.0.0.1:'+server.address().port+'/devtools/page/'+target};
 res.end(JSON.stringify(mode==='duplicate'?[item,item]:mode==='foreign'?[{...item,webSocketDebuggerUrl:'ws://example.invalid:9224/devtools/page/'+target}]:[item,{...item,id:other,webSocketDebuggerUrl:'ws://127.0.0.1:'+server.address().port+'/devtools/page/'+other}]));
});
server.listen(0,'127.0.0.1');await once(server,'listening');
const port=server.address().port;
const denied=(s)=>{assert.equal(s.visibility_verified,false);assert.equal(s.user_interaction_ready,false);assert.equal(s.foreground_target_proof?.ok,false);};
let agentCalls=[];
const desktop=async(p,budget)=>{agentCalls.push({p,budget});return {ok:true,status:'FIXTURE_DESKTOP_ELIGIBLE',desktopEligible:true,visibilityVerified:false,userInteractionReady:false};};
try{
 const handlers=new Map();registerWebBrowserBridgeTools({registerTool(n,c,f){handlers.set(n,{c,f});}},{mode:'bearer',bearerTokens:['fixture']});
 const schema=handlers.get('read_.web.browser.status').c.inputSchema;
 assert.equal(schema.safeParse({ports:[port],targetId:target,timeoutMs:500}).success,true);
 assert.equal(schema.safeParse({targetId:'invalid'}).success,false);
 const call=(id=target,timeoutMs=500,probe=desktop)=>inspectWebBrowserStatus({ports:[port],targetId:id,timeoutMs},probe);
 const exact=await call();denied(exact);assert.equal(exact.ok,true);assert.equal(exact.target_observation.status,'EXACT_CDP_TARGET_OBSERVED');
 assert.equal(exact.target_observation.target_id,target);assert.equal(exact.foreground_target_proof.status,'WEB_FOREGROUND_PROBE_UNAVAILABLE');
 assert.equal(agentCalls.length,1);assert.ok(agentCalls[0].budget>0&&agentCalls[0].budget<=500);
 assert.equal((await call('C'.repeat(32))).target_observation.status,'EXACT_CDP_TARGET_NOT_FOUND');
 mode='duplicate';assert.equal((await call()).target_observation.status,'EXACT_CDP_TARGET_AMBIGUOUS');
 mode='foreign';assert.equal((await call()).target_observation.status,'EXACT_CDP_TARGET_ENDPOINT_UNVERIFIED');
 mode='malformed';const malformed=await call();assert.equal(malformed.ok,false);
 mode='oversize';const big=await call();assert.equal(big.ok,false);
 mode='stream';const before=agentCalls.length;const start=performance.now();
 const slow=await call(target,250);denied(slow);assert.equal(slow.ok,false);assert.equal(agentCalls.length,before);assert.ok(performance.now()-start<1000);
 mode='normal';const started=performance.now();const pending=await call(target,250,()=>new Promise(()=>{}));denied(pending);
 assert.equal(pending.desktop_agent.status,'DESKTOP_DIAGNOSTIC_DEADLINE_EXHAUSTED');assert.ok(performance.now()-started<1000);
 assert.ok(requests.every(r=>r.method==='GET'&&r.url==='/json/list'));
 console.log('BROWSER_STATUS_DEADLINE_PASS exact, absent, duplicate, foreign endpoint, malformed, bounded response, streaming deadline, stalled passive diagnostic, no foreground admission');
}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
