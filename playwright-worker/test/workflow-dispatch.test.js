import assert from 'node:assert/strict';
import test from 'node:test';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,chmod,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {runWithMcpRequestContext} from '../../dist/Infrastructure/Diagnostics/RequestContext.js';
import {enforceVisibleBrowserTools} from '../../dist/service/visible-browser-tools.js';
import {registerWebDomainBridgeTools,consoleWebDomainToolNames} from '../../dist/tool/web-domain-bridge.js';

test('workflow MCP dispatch: real schemas, authenticated HTTP clients, kernel contention and uncertain recovery', {skip:process.platform!=='linux',timeout:30000},async t=>{
 const root=await mkdtemp(join(tmpdir(),'workflow-dispatch-'));await chmod(root,0o700);
 const fixture=await mkdtemp(fileURLToPath(new URL('../.workflow-dispatch-fixture-',import.meta.url)));
 const definitions=join(fixture,'definitions.cjs');
 await writeFile(definitions,"const {z}=require('zod');module.exports.createWebCoreDomainToolDefinitions=()=>"+JSON.stringify(consoleWebDomainToolNames)+".map(consoleName=>({consoleName,canonicalName:'web.fixture',capabilityName:'web.fixture',route:'/fixture',access:consoleName.startsWith('read_.')?'read':'write',description:'fixture',inputSchema:z.object({targetId:z.string().optional(),expectedTargetId:z.string().optional(),approved:z.boolean().optional(),fields:z.array(z.record(z.unknown())).optional(),screenshot:z.boolean().optional()}).strict(),toPayload:x=>x}));");
 const env={CONSOLE_MCP_VISIBLE_OS_LEASES:'required',CONSOLE_MCP_VISIBLE_LEASE_ROOT:root,BROWSER_MCP_CORE_DOMAIN_DEFINITIONS_PATH:definitions};
 const previous=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));Object.assign(process.env,env);
 const clients=[];let http;
 t.after(async()=>{await Promise.allSettled(clients.map(c=>c.close()));if(http?.listening){http.close();http.closeAllConnections();await once(http,'close').catch(()=>{});}for(const[k,v]of Object.entries(previous)){if(v===undefined)delete process.env[k];else process.env[k]=v;}await rm(root,{recursive:true,force:true});await rm(fixture,{recursive:true,force:true});});
 const registered=new Map();
 registerWebDomainBridgeTools({registerTool(name,config,handler){registered.set(name,{config,handler});}},{mode:'bearer',bearerTokens:['fixture']});
 const A='A'.repeat(32), B='B'.repeat(32), endpoint='http://127.0.0.1:9224',instance='/devtools/browser/fixture';
 const bind='write.web.browser.bind',capture='read_.web.page.capture',proposal='write.web.form.proposal.preview',fill='write.web.form.fill',click='write.web.page.click';
 const proof=id=>({ok:true,status:'VISIBLE_TARGET_BOUND',reason:'VERIFIED',evidence:{host:'fixture',os:'linux',runtimeOwner:'console-mcp',userId:1000,interactiveUser:'fixture',guiSessionId:'1',browserPid:123,processStartedAt:'1',profile:'/fixture',display:':0',endpoint,browserInstance:instance,targetId:id,windowId:'0x1',cdpWindowId:1,verifiedAt:new Date().toISOString()},states:['CDP_CONNECTED','VISIBLE_TARGET_BOUND','USER_INTERACTION_READY'],visibility_verified:true,user_interaction_ready:true,page_authentication_observation:'NOT_CHECKED'});
 const probes={readVersion:async()=>({webSocketDebuggerUrl:'ws://127.0.0.1:9224'+instance}),select:async(_ports,id)=>proof(id??A),inspect:async({targetId})=>proof(targetId??A)};
 const body=x=>({structuredContent:x,content:[{type:'text',text:JSON.stringify(x)}],isError:x.ok===false});
 const calls=[];let uncertain=false;
 const scope=id=>'fixture:'+createHash('sha256').update(id).digest('hex');
 const auth=new Map([['Bearer first',['first',true]],['Bearer second',['second',true]],['Bearer no-workflow',['third',false]]]);
 http=createServer((req,res)=>{
  const identity=auth.get(req.headers.authorization);
  if(!identity){res.writeHead(401).end();return;}
  void runWithMcpRequestContext(randomUUID(),async()=>{
   const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
   const server=enforceVisibleBrowserTools(new McpServer({name:'workflow-fixture',version:'1'}),probes);
   for(const name of [bind,capture,proposal,fill,click]){
    const {config}=registered.get(name);
    server.registerTool(name,config,async input=>{
     calls.push({name,input});
     assert.equal(input.workflowFence,undefined);assert.equal(input.workflowControl,undefined);
     const id=input.targetId??input.expectedTargetId??A;
     if(name===fill&&!input.approved)return body({ok:false,status:'WEB_APPROVAL_REQUIRED',mutation_attempted:false});
     if(name===fill&&uncertain)return body({ok:true,status:'WEB_FORM_MUTATION_VERIFIED',after:{targetId:id},visible_session:proof(B)});
     return body({ok:true,status:name===proposal?'WEB_PROPOSAL_READY':name===fill?'WEB_FORM_MUTATION_VERIFIED':'FIXTURE_CAPTURE',targetId:id,visible_session:proof(id)});
    });
   }
   res.once('close',()=>{void server.close();});
   await server.connect(transport);await transport.handleRequest(req,res);
  },scope(identity[0]),identity[1]).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});
 });
 http.listen(0,'127.0.0.1');await once(http,'listening');
 for(const authorization of auth.keys()){const client=new Client({name:'fixture',version:'1'});clients.push(client);await client.connect(new StreamableHTTPClientTransport(new URL('http://127.0.0.1:'+http.address().port+'/mcp'),{requestInit:{headers:{authorization}}}));}
 const [one,two,noWorkflow]=clients;
 const call=async(c,name,args)=>{const result=await c.callTool({name,arguments:args});const raw=result.content[0].text;assert.ok(raw.startsWith('{'),name+': '+raw);return JSON.parse(raw);};
 const reserve=(c,id,targetId,level)=>call(c,bind,{browserSession:'visible',targetId,workflowControl:{action:'reserve',workflowId:id,level,ttlMs:30000}});
 const fence=r=>({workflowId:r.workflowId,generation:r.generation});
 const release=(c,r)=>call(c,bind,{workflowControl:{action:'release',...fence(r)}});
 const step=(c,name,r,targetId=A,extra={})=>call(c,name,{browserSession:'visible',...(name===fill?{expectedTargetId:targetId}:{targetId}),workflowFence:fence(r),...extra});
 assert.equal((await reserve(noWorkflow,randomUUID(),A,'browser')).status,'WEB_WORKFLOW_AUTH_REQUIRED');
 const id=randomUUID(),a=await reserve(one,id,A,'target');assert.equal(a.status,'WEB_WORKFLOW_RESERVED');
 try{
  assert.equal((await reserve(two,id,B,'target')).status,'WEB_WORKFLOW_BUSY');
  assert.equal((await reserve(two,randomUUID(),A,'target')).status,'CROSS_PROCESS_LEASE_BUSY');
  const b=await reserve(two,randomUUID(),B,'target');assert.equal(b.ok,true);
  try{
   assert.equal((await step(one,capture,a)).ok,true);
   assert.equal((await step(two,capture,b,B)).ok,true);
   assert.equal((await step(two,capture,a)).status,'WEB_WORKFLOW_FENCE_STALE');
   assert.equal((await step(one,capture,a,B)).status,'WEB_WORKFLOW_RESOURCE_MISMATCH');
   assert.equal((await step(one,fill,a,A,{approved:true})).status,'WEB_WORKFLOW_MUTATION_REQUIRES_BROWSER_SCOPE');
   assert.equal((await step(one,capture,a,A,{screenshot:true})).status,'WEB_WORKFLOW_ROUTE_DENIED');
  }finally{assert.equal((await release(two,b)).released,true);}
 }finally{assert.equal((await release(one,a)).released,true);}
 const r=await reserve(one,id,A,'browser');assert.equal(r.ok,true);assert.notEqual(r.generation,a.generation);
 assert.equal((await step(one,capture,a)).status,'WEB_WORKFLOW_FENCE_STALE');
 const count=calls.length;
 const blocked=await call(two,click,{browserSession:'visible',expectedTargetId:A});assert.equal(blocked.ok,false);assert.equal(blocked.mutation_attempted,false);assert.equal(calls.length,count);
 assert.equal((await step(one,capture,r)).ok,true);
 assert.equal((await step(one,proposal,r)).status,'WEB_PROPOSAL_READY');
 assert.equal((await step(one,fill,r,A,{approved:false})).status,'WEB_APPROVAL_REQUIRED');
 assert.equal((await step(one,fill,r,A,{approved:true})).status,'WEB_FORM_MUTATION_VERIFIED');
 assert.equal((await call(one,bind,{workflowControl:{action:'renew',...fence(r),ttlMs:30000}})).status,'WEB_WORKFLOW_RENEWED');
 assert.equal((await release(one,r)).released,true);
 const u=await reserve(one,randomUUID(),A,'browser');assert.equal(u.ok,true);uncertain=true;
 const failed=await step(one,fill,u,A,{approved:true});assert.equal(failed.status,'WEB_WORKFLOW_OUTCOME_UNKNOWN');assert.equal(failed.outcome_unknown,true);assert.equal(failed.automatic_retry_allowed,false);
 assert.equal((await reserve(two,randomUUID(),A,'browser')).status,'CROSS_PROCESS_LEASE_RECOVERY_REQUIRED');
 assert.equal((await step(one,fill,u,A,{approved:true})).status,'WEB_WORKFLOW_FENCE_STALE');
});
