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
import {loadPrivateNetworkConsumer,privateNetworkConsumerToolNames,NETWORK_PRIVATE_ATOMIC_TOOLS} from "../dist/Security/Auth/PrivateNetworkConsumer.js";
const token=()=>randomBytes(32).toString("hex");
const mainToken=token(),networkToken=token(),loopToken=token(),browserToken=token();
const primary={authConfig:{mode:"bearer",bearerTokens:[mainToken]},scopes:["console:read","console:write"]};
const loop={port:50001,authConfig:{mode:"bearer",bearerTokens:[loopToken]}};
const browser={port:50002,authConfig:{mode:"bearer",bearerTokens:[browserToken]}};
const conf={CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER:"1",CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_PORT:"50003",CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_TEST_TOKEN:networkToken};
const check=(c=conf,p=primary,isolated=true,l=loop,b=browser)=>loadPrivateNetworkConsumer(c,p,50000,isolated,l,b);
assert.equal(check({}),null);
assert.equal(check({CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER:"0"}),null);
assert.equal(check()?.port,50003);
assert.ok(check(conf,{...primary,scopes:["console:read"]}));
assert.throws(()=>check(conf,null),/PROFILE_INVALID/);
assert.throws(()=>check(conf,{...primary,scopes:["console:write"]}),/PROFILE_INVALID/);
assert.throws(()=>check({...conf,CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER:"0"}),/PROFILE_INVALID/);
for(const p of ["3336","49151","65536","50000","50001","50002"])assert.throws(()=>check({...conf,CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_PORT:p}),/(PORT|PROFILE)_INVALID/);
for(const t of [mainToken,loopToken,browserToken])assert.throws(()=>check({...conf,CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_TEST_TOKEN:t}),/REUSE_DENIED/);
assert.throws(()=>check({...conf,CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_TEST_TOKEN:"too-short"}),/CREDENTIAL_INVALID/);
assert.throws(()=>check(conf,primary,false),/CREDENTIAL_CUSTODY/);
for(const key of ["CONSOLE_MCP_NETWORK_FACADE_ENABLED","CONSOLE_MCP_NETWORK_FACADE_CUTOVER","CONSOLE_MCP_NETWORK_TUNNEL_SOCKET","CONSOLE_MCP_NETWORK_TUNNEL_GID","CONSOLE_MCP_NETWORK_CONSUMER_PORT","CONSOLE_MCP_NETWORK_CONSUMER_CREDENTIAL_FILE"])assert.throws(()=>check({...conf,[key]:"1"}),/LEGACY_PROFILE_DENIED/);
assert.deepEqual(privateNetworkConsumerToolNames(),new Set(NETWORK_PRIVATE_ATOMIC_TOOLS));
console.log("PASS fail-closed profile, exact seven registry declarations, independent credentials/ports, legacy split denied");
async function free(){
 for(let i=0;i<30;i++){const s=createServer(),p=49152+Math.floor(Math.random()*16384);
 try{await new Promise((ok,no)=>{s.once("error",no);s.listen(p,"127.0.0.1",ok)});await new Promise(ok=>s.close(ok));return p}catch{}}
 throw Error("no high port");
}
const ports=new Set();while(ports.size<4)ports.add(await free());
const [main,internal,loopPort,browserPort]=[...ports];
const temp=await mkdtemp(path.join(os.tmpdir(),"console-private-network-"));
const child=spawn(process.execPath,["dist/index.js"],{stdio:["ignore","pipe","pipe"],env:{
 PATH:process.env.PATH,HOME:temp,CONSOLE_MCP_RELEASE_PROBE:"1",CONSOLE_MCP_MANAGED_RUNTIME:"smoke-test",CONSOLE_MCP_AUTH_MODE:"bearer",
 CONSOLE_MCP_PRIVATE_TUNNEL:"1",CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE:"read-write",CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN:mainToken,
 CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER:"1",CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_PORT:String(internal),CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_TEST_TOKEN:networkToken,
 CONSOLE_MCP_LOOP_CONSUMER:"1",CONSOLE_MCP_LOOP_CONSUMER_PORT:String(loopPort),CONSOLE_MCP_LOOP_CONSUMER_TEST_TOKEN:loopToken,
 CONSOLE_MCP_BROWSER_CONSUMER:"1",CONSOLE_MCP_BROWSER_CONSUMER_PORT:String(browserPort),CONSOLE_MCP_BROWSER_CONSUMER_TEST_TOKEN:browserToken,
 CONSOLE_MCP_HOST:"127.0.0.1",CONSOLE_MCP_PORT:String(main),CONSOLE_MCP_WORKSPACE_ROOT:temp,CONSOLE_MCP_TRANSCRIPT_DIR:path.join(temp,"trace")
}});
let log="",a,b,l,c;for(const s of [child.stdout,child.stderr])s.on("data",x=>log=(log+String(x)).slice(-6000));
const url=p=>new URL("http://127.0.0.1:"+p+"/mcp");
async function rpc(p,t,method="tools/list",params={},suffix="",verb="POST"){
 const headers={"content-type":"application/json",accept:"application/json, text/event-stream",...(t?{authorization:"Bearer "+t}:{})};
 return fetch(String(url(p))+suffix,{method:verb,headers,...(verb==="POST"?{body:JSON.stringify({jsonrpc:"2.0",id:1,method,params})}:{}),signal:AbortSignal.timeout(10000)})
}
async function connect(p,t){
 const client=new Client({name:"private-network-consumer-fixture",version:"1"});
 await client.connect(new StreamableHTTPClientTransport(url(p),{requestInit:{headers:{authorization:"Bearer "+t}}}));return client;
}
try{
 for(let i=0;i<250&&!log.includes("private-network-consumer listening");i++){if(child.exitCode!==null)throw Error(log);await new Promise(r=>setTimeout(r,100));}
 for(const name of ["chatgpt-private-tunnel","loop-consumer","browser-consumer","private-network-consumer"])assert.ok(log.includes(name+" listening"),name+":"+log);
 for(const [p,t] of [[main,networkToken],[internal,mainToken],[internal,loopToken],[internal,browserToken],[internal,null],[loopPort,networkToken],[browserPort,networkToken]])assert.equal((await rpc(p,t)).status,401);
 for(const suffix of ["/network","/repo","?forbidden=1"])assert.equal((await rpc(internal,networkToken,"tools/list",{},suffix)).status,404);
 assert.equal((await rpc(internal,networkToken,"tools/list",{},"","GET")).status,404);
 const legacy=await fetch("http://127.0.0.1:"+internal+"/internal/network/mcp",{method:"POST",headers:{"authorization":"Bearer "+networkToken,"content-type":"application/json"},body:"{}"});
 assert.equal(legacy.status,404);
 for(const name of ["write.browser.session.submit","read_.system.console.health","read_.repo.workspace.status"])assert.equal((await rpc(internal,networkToken,"tools/call",{name,arguments:{}})).status,403);
 assert.equal((await rpc(main,mainToken,"tools/call",{name:"read_.network.host.interfaces",arguments:{}})).status,403);
 a=await connect(main,mainToken);b=await connect(internal,networkToken);l=await connect(loopPort,loopToken);c=await connect(browserPort,browserToken);
 const mainTools=(await a.listTools()).tools,internalTools=(await b.listTools()).tools;
 assert.equal(mainTools.length,228,"main projection unchanged");
 assert.equal((await l.listTools()).tools.length,8,"Loop projection unchanged");
 assert.equal((await c.listTools()).tools.length,6,"Browser projection unchanged");
 assert.ok(mainTools.every(t=>!t.name.includes(".network.")),"main has no Network names");
 assert.deepEqual(new Set(internalTools.map(t=>t.name)),new Set(NETWORK_PRIVATE_ATOMIC_TOOLS));
 assert.equal(internalTools.length,7);
 assert.ok(internalTools.every(t=>t.annotations?.readOnlyHint===true));
 assert.equal(b.getServerVersion()?.name,"console-network-private-consumer");
 const invalid=await b.callTool({name:"read_.network.http.probe",arguments:{url:"http://127.0.0.1:1"}});
 assert.equal(invalid.structuredContent?.status,"PRIVATE_NETWORK_HTTP_SITE_POLICY_REQUIRED","private active HTTP refused before dispatch");
 console.log("PASS one Console process: 228 main / 8 Loop / 6 Browser / 7 Network tools; independent tokens and route fence");
 console.log("PASS private HTTP fails closed without site policy; no approved HTTP or SSH probes executed");
}finally{for(const client of [a,b,l,c])if(client)await client.close().catch(()=>{});if(child.exitCode===null){child.kill("SIGTERM");await Promise.race([once(child,"exit"),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null)child.kill("SIGKILL");}await rm(temp,{recursive:true,force:true});}
