import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {randomUUID} from 'node:crypto';
import {registerWebDomainBridgeTools} from '../dist/tool/web-domain-bridge.js';
import {enforceVisibleBrowserTools} from '../dist/service/visible-browser-tools.js';
import {classifyWebConsumerOutcome} from '../dist/Consumer/Web/WebOutcomePolicy.js';
let mode='valid',last=null,requests=0;
const server=http.createServer(async(req,res)=>{
 let raw='';for await(const c of req)raw+=c;
 last={route:req.url,body:JSON.parse(raw)};requests++;
 const id=last.body.actionEvidenceId;
 if(req.url==='/action-evidence-status')return res.end(JSON.stringify({ok:true,status:'WEB_ACTION_EVIDENCE_OBSERVED',id,disposition:'verified',terminalPresent:true,actionEvidenceScope:'worker',automaticRetryAllowed:false}));
 if(mode==='abort'){res.writeHead(200,{'content-type':'application/json','content-length':10000});res.write('{');res.destroy();return;}
 if(mode==='badjson'){res.writeHead(200,{'content-type':'text/plain'});res.end('not JSON');return;}
 const q={ok:true,status:'WEB_SUBMIT_VERIFIED',verified:true,retrySafe:false,actionEvidenceId:id,actionEvidenceScope:'worker',actionEvidenceSha256:'a'.repeat(64)};
 if(mode==='foreign')q.actionEvidenceId=randomUUID();
 if(mode==='missing')delete q.actionEvidenceSha256;
 res.end(JSON.stringify(q));
});
server.listen(0,'127.0.0.1');await once(server,'listening');
process.env.BROWSER_MCP_BROWSER_WORKER_URL='http://127.0.0.1:'+server.address().port;
process.env.BROWSER_MCP_BROWSER_WORKER_TOKEN='fixture';
delete process.env.CONSOLE_MCP_VISIBLE_OS_LEASES;
delete process.env.CONSOLE_WEB_SECRET_ROOT;
const registry=new Map();
const raw={registerTool(name,config,handler){registry.set(name,{config,handler});}};
try{
 registerWebDomainBridgeTools(raw,{mode:'bearer',bearerTokens:['fixture']});
 const call=async(name,input)=>JSON.parse((await registry.get(name).handler(registry.get(name).config.inputSchema.parse(input))).content[0].text);
 const input={approved:true,approvalText:'SUBMIT',browserSession:'isolated'};
 const success=await call('write.web.form.submit',input);
 assert.equal(success.ok,true);assert.equal(success.actionEvidenceId,last.body.actionEvidenceId);
 for(const v of ['abort','badjson','foreign','missing']){
  mode=v;const q=await call('write.web.form.submit',input);
  assert.equal(q.ok,false,v);assert.equal(q.outcome_unknown,true,v);assert.equal(q.automatic_retry_allowed,false,v);
  assert.equal(q.actionEvidenceId,last.body.actionEvidenceId,v);assert.equal(q.browserSession,'isolated');
 }
 const recoverId=success.actionEvidenceId;
 const recovered=await call('read_.web.page.capture',{browserSession:'isolated',actionEvidenceId:recoverId});
 assert.equal(last.route,'/action-evidence-status');assert.equal(recovered.manual_reconciliation_required,true);
 assert.equal(classifyWebConsumerOutcome(recovered).disposition,'terminal_uncertain');
 assert.equal(classifyWebConsumerOutcome(recovered).automaticRetryAllowed,false);
 const prior=requests;
 for(const v of [{actionEvidenceId:recoverId},{actionEvidenceId:recoverId,browserSession:'background'},{actionEvidenceId:recoverId,browserSession:'isolated',screenshot:true}]){
  assert.equal((await call('read_.web.page.capture',v)).status,'WEB_ACTION_EVIDENCE_LOOKUP_DENIED');
 }
 assert.equal(requests,prior);
 const wrappedRegistry=new Map();
 const wrapped=enforceVisibleBrowserTools({registerTool(n,c,f){wrappedRegistry.set(n,{config:c,handler:f});}},{select:async()=>{throw Error('BROWSER_MUST_NOT_BE_TOUCHED');},inspect:async()=>{throw Error('BROWSER_MUST_NOT_BE_TOUCHED');}});
 registerWebDomainBridgeTools(wrapped,{mode:'bearer',bearerTokens:['fixture']});
 const handler=wrappedRegistry.get('read_.web.page.capture');
 const proof=JSON.parse((await handler.handler({browserSession:'isolated',actionEvidenceId:recoverId})).content[0].text);
 assert.equal(proof.ok,true);assert.equal(last.route,'/action-evidence-status');
 console.log('CONSOLE_ACTION_RECOVERY_HTTP_PASS response loss, malformed response, foreign ID, missing hash, exact scope, no browser probe, no auto retry');
}finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
