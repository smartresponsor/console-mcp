import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {randomBytes} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import {once} from "node:events";
import os from "node:os";
import path from "node:path";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {loadBrowserConsumer,BROWSER_ATOMIC_READ_TOOLS,BROWSER_FIXTURE_TOOL,browserConsumerToolNames} from "../dist/Security/Auth/BrowserConsumer.js";
const token=()=>randomBytes(32).toString("hex");
const mainToken=token(),loopToken=token(),browserToken=token();
const priv={authConfig:{mode:"bearer",bearerTokens:[mainToken]},scopes:["console:read","console:write"]};
const loop={port:50001,authConfig:{mode:"bearer",bearerTokens:[loopToken]}};
const config={CONSOLE_MCP_BROWSER_CONSUMER:"1",CONSOLE_MCP_BROWSER_CONSUMER_PORT:"50002",CONSOLE_MCP_BROWSER_CONSUMER_TEST_TOKEN:browserToken};
assert.equal(loadBrowserConsumer({},priv,50000,true,loop),null);
for(const t of [mainToken,loopToken])assert.throws(()=>loadBrowserConsumer({...config,CONSOLE_MCP_BROWSER_CONSUMER_TEST_TOKEN:t},priv,50000,true,loop),/REUSE/);
assert.throws(()=>loadBrowserConsumer({...config,CONSOLE_MCP_BROWSER_CONSUMER_PORT:"50001"},priv,50000,true,loop),/PORT_INVALID/);
assert.throws(()=>loadBrowserConsumer(config,priv,3336,false,loop),/CUSTODY/);
async function free(){for(let i=0;i<40;i++){const s=createServer(),p=49152+Math.floor(Math.random()*16384);try{await new Promise((ok,no)=>{s.once("error",no);s.listen(p,"127.0.0.1",ok)});await new Promise(ok=>s.close(ok));return p}catch{}}throw Error("no port");}
const main=await free();let l=await free(),b=await free();while(l===main)l=await free();while(b===main||b===l)b=await free();
const temp=await mkdtemp(path.join(os.tmpdir(),"console-browser-consumer-"));
const fixtureTest=process.env.BROWSER_CONSUMER_FIXTURE_TEST==="1";
const child=spawn(process.execPath,["dist/index.js"],{stdio:["ignore","pipe","pipe"],env:{
 PATH:process.env.PATH,HOME:temp,CONSOLE_MCP_RELEASE_PROBE:"1",CONSOLE_MCP_MANAGED_RUNTIME:"smoke-test",CONSOLE_MCP_AUTH_MODE:"bearer",
 CONSOLE_MCP_PRIVATE_TUNNEL:"1",CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE:"read-write",CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN:mainToken,
 CONSOLE_MCP_LOOP_CONSUMER:"1",CONSOLE_MCP_LOOP_CONSUMER_PORT:String(l),CONSOLE_MCP_LOOP_CONSUMER_TEST_TOKEN:loopToken,
 CONSOLE_MCP_BROWSER_CONSUMER:"1",CONSOLE_MCP_BROWSER_CONSUMER_MODE:"node-router",CONSOLE_MCP_BROWSER_CONSUMER_PORT:String(b),CONSOLE_MCP_BROWSER_CONSUMER_TEST_TOKEN:browserToken,
 ...(fixtureTest?{CONSOLE_MCP_BROWSER_FIXTURE_TEST:"1"}:{}),
 CONSOLE_MCP_HOST:"127.0.0.1",CONSOLE_MCP_PORT:String(main),CONSOLE_MCP_WORKSPACE_ROOT:temp,CONSOLE_MCP_TRANSCRIPT_DIR:path.join(temp,"trace"),
 ...(process.env.BROWSER_MCP_CORE_DOMAIN_DEFINITIONS_PATH?{BROWSER_MCP_CORE_DOMAIN_DEFINITIONS_PATH:process.env.BROWSER_MCP_CORE_DOMAIN_DEFINITIONS_PATH}:{})
}});
let log="";for(const s of [child.stdout,child.stderr])s.on("data",x=>log=(log+String(x)).slice(-6000));
const url=p=>new URL(`http://127.0.0.1:${p}/mcp`);
async function rpc(p,t,method="tools/list",params={},suffix=""){return fetch(String(url(p))+suffix,{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream",...(t?{authorization:"Bearer "+t}:{})},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})});}
let clients=[];
async function connect(p,t){const c=new Client({name:"fixture",version:"1"});clients.push(c);await c.connect(new StreamableHTTPClientTransport(url(p),{requestInit:{headers:{authorization:"Bearer "+t}}}));return c;}
try{
 for(let i=0;i<250&&!log.includes("browser-consumer listening");i++){if(child.exitCode!==null)throw Error(log);await new Promise(r=>setTimeout(r,100));}
 assert.match(log,/browser-consumer listening/);
 for(const [p,t] of [[b,mainToken],[b,loopToken],[b,null],[main,browserToken],[l,browserToken]])assert.equal((await rpc(p,t)).status,401);
 assert.equal((await rpc(b,browserToken,"tools/list",{},"/repo")).status,404);
 for(const name of ["write.engine.cycle.run","read_.repo.workspace.status"])assert.equal((await rpc(b,browserToken,"tools/call",{name,arguments:{}})).status,403);
 const [m,lo,browser]=await Promise.all([connect(main,mainToken),connect(l,loopToken),connect(b,browserToken)]);
 const mainTools=(await m.listTools()).tools; assert.ok(mainTools.length<=256); assert.ok(mainTools.some(t=>t.name==="write.web.artifact.import"));
 assert.equal((await lo.listTools()).tools.length,8);
 assert.equal(browser.getServerVersion().name,"console-browser-consumer");
 const tools=(await browser.listTools()).tools;
 assert.deepEqual(new Set(tools.map(t=>t.name)),browserConsumerToolNames(fixtureTest,"node-router"));
 for(const t of tools)assert.equal(t.annotations.readOnlyHint,t.name.startsWith("read_."));
 assert.equal((await rpc(l,loopToken,"tools/call",{name:BROWSER_FIXTURE_TOOL,arguments:{}})).status,403);
 if(!fixtureTest)assert.equal((await rpc(b,browserToken,"tools/call",{name:BROWSER_FIXTURE_TOOL,arguments:{}})).status,403);
 if(fixtureTest){const r=await browser.callTool({name:BROWSER_FIXTURE_TOOL,arguments:{nodeId:"unregistered",targetId:"a".repeat(32),expectedPageRevision:"b".repeat(64),expectedFormRevision:"c".repeat(64),operationId:"00000000-0000-4000-8000-000000000001",step:"fill",confirmTestAction:true}});assert.equal(r.structuredContent.mutation_attempted,false);assert.equal(r.structuredContent.status,"REMOTE_NODE_NOT_CONFIGURED");}
 if(process.env.BROWSER_MCP_CORE_DOMAIN_DEFINITIONS_PATH)assert.ok(tools.every(t=>!t.description.includes("definitions could not be loaded")));
 assert.equal((await browser.callTool({name:"read_.system.console.health",arguments:{}})).structuredContent.pid,child.pid);
 const artifact={approved:true,approvalText:"IMPORT",filename:"fixture.pdf",encoded:"JVBERi0xLjQK",expectedSha256:"a".repeat(64)};
 const noNode=await browser.callTool({name:"write.web.artifact.import",arguments:artifact});
 assert.equal(noNode.structuredContent.status,"REMOTE_NATIVE_NODE_REQUIRED");
 const unknownNode=await browser.callTool({name:"write.web.artifact.import",arguments:{...artifact,nodeId:"unregistered"}});
 assert.equal(unknownNode.structuredContent.mutation_attempted,false);
 const denied=await browser.callTool({name:"write.web.form.fill",arguments:{approved:false,approvalText:"",fields:[],browserSession:"visible"}});assert.equal(denied.structuredContent.status,"REMOTE_NATIVE_NODE_REQUIRED"); console.log("NATIVE_NODE_ROUTER_REAL_CATALOG_AND_LOCAL_DENIAL_PASS");
}finally{for(const c of clients)await c.close().catch(()=>{});if(child.exitCode===null){child.kill("SIGTERM");await Promise.race([once(child,"exit"),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null)child.kill("SIGKILL");}await rm(temp,{recursive:true,force:true});}
