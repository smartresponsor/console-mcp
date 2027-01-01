import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createServer} from "node:http";
import {randomBytes} from "node:crypto";
import {mkdtemp,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {once} from "node:events";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {loadLoopConsumer,LOOP_ATOMIC_TOOLS} from "../dist/Security/Auth/LoopConsumer.js";
const privateToken=randomBytes(32).toString("hex"),loopToken=randomBytes(32).toString("hex");
const primary={authConfig:{mode:"bearer",bearerTokens:[privateToken]},scopes:["console:read","console:write"]};
const conf={CONSOLE_MCP_LOOP_CONSUMER:"1",CONSOLE_MCP_LOOP_CONSUMER_PORT:"50001",CONSOLE_MCP_LOOP_CONSUMER_TEST_TOKEN:loopToken};
assert.equal(loadLoopConsumer({},primary,50000,true),null);
assert.throws(()=>loadLoopConsumer(conf,null,50000,true),/PROFILE_INVALID/);
assert.throws(()=>loadLoopConsumer(conf,{...primary,scopes:["console:read"]},50000,true),/PROFILE_INVALID/);
assert.throws(()=>loadLoopConsumer({...conf,CONSOLE_MCP_LOOP_CONSUMER_PORT:"3336"},primary,50000,true),/PORT_INVALID/);
assert.throws(()=>loadLoopConsumer({...conf,CONSOLE_MCP_LOOP_CONSUMER_TEST_TOKEN:privateToken},primary,50000,true),/REUSE/);
assert.throws(()=>loadLoopConsumer(conf,primary,3336,false),/CUSTODY/);
async function free(){
 for(let i=0;i<30;i++){const s=createServer(),p=49152+Math.floor(Math.random()*16384);
 try{await new Promise((ok,no)=>{s.once("error",no);s.listen(p,"127.0.0.1",ok)});await new Promise(ok=>s.close(ok));return p}catch{}}
 throw Error("no high port");
}
const main=await free();let internal=await free();while(internal===main)internal=await free();
const temp=await mkdtemp(path.join(os.tmpdir(),"console-loop-consumer-"));
const child=spawn(process.execPath,["dist/index.js"],{stdio:["ignore","pipe","pipe"],env:{
 PATH:process.env.PATH,HOME:temp,CONSOLE_MCP_RELEASE_PROBE:"1",CONSOLE_MCP_MANAGED_RUNTIME:"smoke-test",CONSOLE_MCP_AUTH_MODE:"bearer",
 CONSOLE_MCP_PRIVATE_TUNNEL:"1",CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE:"read-write",CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN:privateToken,
 CONSOLE_MCP_LOOP_CONSUMER:"1",CONSOLE_MCP_LOOP_CONSUMER_PORT:String(internal), CONSOLE_MCP_LOOP_CONSUMER_TEST_TOKEN:loopToken,
 CONSOLE_MCP_HOST:"127.0.0.1",CONSOLE_MCP_PORT:String(main),CONSOLE_MCP_WORKSPACE_ROOT:temp,CONSOLE_MCP_TRANSCRIPT_DIR:path.join(temp,"trace")
}});
let log="",a,b;for(const s of [child.stdout,child.stderr])s.on("data",x=>log=(log+String(x)).slice(-6000));
const url=p=>new URL(`http://127.0.0.1:${p}/mcp`);
async function rpc(p,token,method="tools/list",params={},suffix=""){
 return fetch(String(url(p))+suffix,{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream",...(token?{authorization:"Bearer "+token}:{})},body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})})
}
async function connect(p,token){const c=new Client({name:"loop-consumer-fixture",version:"1"});await c.connect(new StreamableHTTPClientTransport(url(p),{requestInit:{headers:{authorization:"Bearer "+token}}}));return c}
try{
 for(let i=0;i<250&&!log.includes("loop-consumer listening");i++){if(child.exitCode!==null)throw Error(log);await new Promise(r=>setTimeout(r,100));}
 assert.match(log,/chatgpt-private-tunnel listening/);assert.match(log,/loop-consumer listening/);
 for(const [p,t] of [[main,loopToken],[internal,privateToken],[internal,null]])assert.equal((await rpc(p,t)).status,401);
 assert.equal((await rpc(internal,loopToken,"tools/list",{},"/repo")).status,404);
 assert.equal((await rpc(internal,loopToken,"tools/list",{},"?forbidden=1")).status,404);
 for(const name of ["write.engine.cycle.run","write.browser.chatgpt.chat.adopt_go","write.repo.patch.apply","read_.repo.workspace.status"]){
  assert.equal((await rpc(internal,loopToken,"tools/call",{name,arguments:{}})).status,403);
 }
 a=await connect(main,privateToken);b=await connect(internal,loopToken);
 const mainTools=(await a.listTools()).tools,internalTools=(await b.listTools()).tools;
 assert.equal(mainTools.length,228,"main projection unchanged");
 assert.deepEqual(new Set(internalTools.map(t=>t.name)),new Set(LOOP_ATOMIC_TOOLS));
 assert.equal(b.getServerVersion()?.name,"console-loop-consumer");
 const mainHealth=(await a.callTool({name:"read_.system.console.health",arguments:{}})).structuredContent;
 const innerHealth=(await b.callTool({name:"read_.system.console.health",arguments:{}})).structuredContent;
 assert.equal(mainHealth.pid,child.pid);assert.equal(innerHealth.pid,child.pid);
 console.log("PASS same canonical Console process, 228 external tools and 8 internal exact atomic/status tools");
 console.log("PASS independent keys, no legacy cycles or arbitrary repo tools, no facade path");
}finally{if(a)await a.close().catch(()=>{});if(b)await b.close().catch(()=>{});if(child.exitCode===null){child.kill("SIGTERM");await Promise.race([once(child,"exit"),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null)child.kill("SIGKILL");}await rm(temp,{recursive:true,force:true});}
