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
import {loadPrivateLoopFacade,privateLoopFacadeToolNames,LOOP_FACADE_ATOMIC_TOOLS} from "../dist/Security/Auth/PrivateLoopFacade.js";
const token=()=>randomBytes(32).toString("hex");
const [mainKey,loopKey,browserKey,networkKey,facadeKey]=Array.from({length:5},token);
const primary={authConfig:{mode:"bearer",bearerTokens:[mainKey]},scopes:["console:read","console:write"]};
const peers=[loopKey,browserKey,networkKey].map((key,i)=>({port:50001+i,authConfig:{mode:"bearer",bearerTokens:[key]}}));
const conf={CONSOLE_MCP_PRIVATE_LOOP_FACADE:"1",CONSOLE_MCP_PRIVATE_LOOP_FACADE_PORT:"50004",CONSOLE_MCP_PRIVATE_LOOP_FACADE_TEST_TOKEN:facadeKey};
const check=(c=conf,p=primary,isolate=true)=>loadPrivateLoopFacade(c,p,50000,isolate,peers);
assert.equal(check({}),null);
assert.equal(check()?.port,50004);
for(const p of ["1","3336","49151","65536","50000","50001","50002","50003"])assert.throws(()=>check({...conf,CONSOLE_MCP_PRIVATE_LOOP_FACADE_PORT:p}),/INVALID/);
for(const k of [mainKey,loopKey,browserKey,networkKey])assert.throws(()=>check({...conf,CONSOLE_MCP_PRIVATE_LOOP_FACADE_TEST_TOKEN:k}),/REUSE_DENIED/);
assert.throws(()=>check(conf,null),/PROFILE_INVALID/);
assert.throws(()=>check(conf,{...primary,scopes:["console:read"]}),/PROFILE_INVALID/);
assert.throws(()=>check(conf,primary,false),/CUSTODY/);
assert.equal(privateLoopFacadeToolNames().size,10);
assert.deepEqual(privateLoopFacadeToolNames(),new Set(LOOP_FACADE_ATOMIC_TOOLS));
async function free(){
 for(let i=0;i<30;i++){const s=createServer(),p=49152+Math.floor(Math.random()*16384);try{
 await new Promise((ok,no)=>{s.once("error",no);s.listen(p,"127.0.0.1",ok)});await new Promise(ok=>s.close(ok));return p
 }catch{}}
 throw Error("no high port");
}
const ports=new Set();while(ports.size<5)ports.add(await free());
const [main,loop,browser,network,facade]=[...ports];
const temp=await mkdtemp(path.join(os.tmpdir(),"console-private-loop-facade-"));
const child=spawn(process.execPath,["dist/index.js"],{stdio:["ignore","pipe","pipe"],env:{
 PATH:process.env.PATH,HOME:temp,CONSOLE_MCP_RELEASE_PROBE:"1",CONSOLE_MCP_MANAGED_RUNTIME:"smoke-test",CONSOLE_MCP_AUTH_MODE:"bearer",
 CONSOLE_MCP_PRIVATE_TUNNEL:"1",CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE:"read-write",CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN:mainKey,
 CONSOLE_MCP_LOOP_CONSUMER:"1",CONSOLE_MCP_LOOP_CONSUMER_PORT:String(loop),CONSOLE_MCP_LOOP_CONSUMER_TEST_TOKEN:loopKey,
 CONSOLE_MCP_BROWSER_CONSUMER:"1",CONSOLE_MCP_BROWSER_CONSUMER_PORT:String(browser),CONSOLE_MCP_BROWSER_CONSUMER_TEST_TOKEN:browserKey,
 CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER:"1",CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_PORT:String(network),CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_TEST_TOKEN:networkKey,
 CONSOLE_MCP_PRIVATE_LOOP_FACADE:"1",CONSOLE_MCP_PRIVATE_LOOP_FACADE_PORT:String(facade),CONSOLE_MCP_PRIVATE_LOOP_FACADE_TEST_TOKEN:facadeKey,
 CONSOLE_MCP_HOST:"127.0.0.1",CONSOLE_MCP_PORT:String(main),CONSOLE_MCP_WORKSPACE_ROOT:temp,CONSOLE_MCP_TRANSCRIPT_DIR:path.join(temp,"trace")
}});
let log="";const clients=[];for(const s of [child.stdout,child.stderr])s.on("data",x=>log=(log+String(x)).slice(-16000));
const url=p=>new URL("http://127.0.0.1:"+p+"/mcp");
async function rpc(p,k,method="tools/list",params={},suffix="",verb="POST"){
 const headers={"content-type":"application/json",accept:"application/json, text/event-stream",...(k?{authorization:"Bearer "+k}:{})};
 return fetch(String(url(p))+suffix,{method:verb,headers,...(verb==="POST"?{body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}:{}),signal:AbortSignal.timeout(10000)});
}
async function connect(p,k){const c=new Client({name:"loop-facade-fixture",version:"1"});clients.push(c);await c.connect(new StreamableHTTPClientTransport(url(p),{requestInit:{headers:{authorization:"Bearer "+k}}}));return c}
try{
 for(let i=0;i<250&&!log.includes("private-loop-facade listening");i++){if(child.exitCode!==null)throw Error(log);await new Promise(r=>setTimeout(r,100))}
 for(const name of ["chatgpt-private-tunnel","loop-consumer","browser-consumer","private-network-consumer","private-loop-facade"])assert.ok(log.includes(name+" listening"),name+":"+log);
 for(const [p,k] of [[facade,null],[facade,mainKey],[facade,loopKey],[facade,browserKey],[facade,networkKey],[main,facadeKey],[loop,facadeKey],[browser,facadeKey],[network,facadeKey]])assert.equal((await rpc(p,k)).status,401);
 for(const suffix of ["/looping","/repo","?other=1"])assert.equal((await rpc(facade,facadeKey,"tools/list",{},suffix)).status,404);
 assert.equal((await rpc(facade,facadeKey,"tools/list",{},"","GET")).status,404);
 for(const name of ["write.engine.cycle.run","read_.system.console.health","write.repo.patch.apply","read_.network.host.interfaces","read_.loop.system.status"])assert.equal((await rpc(facade,facadeKey,"tools/call",{name,arguments:{}})).status,403);
 const [a,l,b,n,f]=await Promise.all([[main,mainKey],[loop,loopKey],[browser,browserKey],[network,networkKey],[facade,facadeKey]].map(([p,k])=>connect(p,k)));
 const original=(await a.listTools()).tools,projected=(await f.listTools()).tools;
 assert.equal(original.length,228);
 assert.equal((await l.listTools()).tools.length,8);
 assert.equal((await b.listTools()).tools.length,6);
 assert.equal((await n.listTools()).tools.length,7);
 assert.equal(f.getServerVersion()?.name,"loop-facade");
 assert.equal(projected.length,10);
 assert.deepEqual(new Set(projected.map(x=>x.name)),new Set(LOOP_FACADE_ATOMIC_TOOLS));
 for(const t of projected)assert.deepEqual(t,original.find(x=>x.name===t.name),t.name);
 console.log("PASS private Loop Facade exact ten canonical schemas; other four profiles unchanged; token/route/nonprojected call denial.");
 console.log("PASS no legacy Engine commands, no actual browser actions or dispatch; original handler grants unchanged.");
}finally{
 for(const c of clients)await c.close().catch(()=>{});
 if(child.exitCode===null){child.kill("SIGTERM");await Promise.race([once(child,"exit"),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null)child.kill("SIGKILL")}
 await rm(temp,{recursive:true,force:true});
}
