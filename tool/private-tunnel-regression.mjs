import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadPrivateTunnel, privateTunnelRequested } from "../dist/Security/Auth/PrivateTunnel.js";
import { getToolAdmissionDeclaration } from "../dist/engine/tool-admission.js";

const token = randomBytes(32).toString("hex");
const env = {CONSOLE_MCP_AUTH_MODE:"bearer",CONSOLE_MCP_PRIVATE_TUNNEL:"1",
  CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN:token,CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE:"read"};
assert.equal(privateTunnelRequested({}),false);
assert.throws(()=>privateTunnelRequested({CONSOLE_MCP_PRIVATE_TUNNEL:"true"}),/MODE_INVALID/);
assert.throws(()=>loadPrivateTunnel(env,"0.0.0.0",3336,false),/LISTENER_INVALID/);
assert.throws(()=>loadPrivateTunnel(env,"127.0.0.1",3334,false),/LISTENER_INVALID/);
assert.throws(()=>loadPrivateTunnel({...env,CONSOLE_MCP_BEARER_TOKEN:"anything"},"127.0.0.1",55000,true),/INCOMPATIBLE/);
assert.throws(()=>loadPrivateTunnel({...env,CONSOLE_MCP_REPO_OWNER_ROUTING:"1"},"127.0.0.1",55000,true),/INCOMPATIBLE/);
assert.throws(()=>loadPrivateTunnel({...env,CONSOLE_MCP_REPO_TUNNEL_SOCKET:"/tmp/repo.sock"},"127.0.0.1",55000,true),/INCOMPATIBLE/);
assert.throws(()=>loadPrivateTunnel({...env,CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE:"all"},"127.0.0.1",55000,true),/SCOPE_INVALID/);
assert.throws(()=>loadPrivateTunnel({...env,CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN:"weak"},"127.0.0.1",55000,true),/CREDENTIAL_INVALID/);
assert.throws(()=>loadPrivateTunnel(env,"127.0.0.1",3336,false),/CREDENTIAL_CUSTODY/);
console.log("PASS private mode rejects public address, Codex port/token, owner/legacy socket, unknown scope and unprotected production credential");

async function freeHighPort(){
  for(let i=0;i<20;i++){
    const srv=createServer(); const p=49152+Math.floor(Math.random()*16384);
    try{await new Promise((ok,no)=>{srv.once("error",no);srv.listen(p,"127.0.0.1",ok)});await new Promise(ok=>srv.close(ok));return p}catch{}
  }
  throw Error("no high-port fixture");
}
async function run(scope, forbiddenWrite){
 const port=await freeHighPort(), root=await mkdtemp(path.join(tmpdir(),"mcpp42-private-"));
 const child=spawn(process.execPath,["dist/index.js"],{stdio:["ignore","pipe","pipe"],env:{
  PATH:process.env.PATH,HOME:root,...env,CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE:scope,CONSOLE_MCP_MANAGED_RUNTIME:"smoke-test",
  CONSOLE_MCP_RELEASE_PROBE:"1",CONSOLE_MCP_HOST:"127.0.0.1",CONSOLE_MCP_PORT:String(port),
  CONSOLE_MCP_WORKSPACE_ROOT:root,CONSOLE_MCP_TRANSCRIPT_DIR:path.join(root,"trace")
 }});
 let log="";for(const out of [child.stdout,child.stderr])out.on("data",b=>log=(log+String(b)).slice(-4000));
 let client;
 const url=`http://127.0.0.1:${port}/mcp`;
 async function rpc(name, params={}, credential=token, target=url){
  return fetch(target,{method:"POST",headers:{"content-type":"application/json",accept:"application/json, text/event-stream",...(credential?{authorization:`Bearer ${credential}`}:{})},body:JSON.stringify({jsonrpc:"2.0",id:11,method:name,params})})
 }
 try{
  for(let i=0;!log.includes("chatgpt-private-tunnel listening")&&i<200;i++){
   if(child.exitCode!==null)throw Error(`fixture exit ${child.exitCode}: ${log}`);await new Promise(r=>setTimeout(r,100));
  }
  assert.match(log,/chatgpt-private-tunnel listening/);
  assert.equal((await rpc("tools/list",{},null)).status,401);
  assert.equal((await rpc("tools/list",{},randomBytes(32).toString("hex"))).status,401);
  assert.equal((await rpc("tools/list",{},token,url+"/repo")).status,404);
  assert.equal((await rpc("tools/list",{},token,`http://127.0.0.1:${port}/.well-known/oauth-protected-resource`)).status,404);
  client=new Client({name:"mcpp42-test",version:"1"});
  await client.connect(new StreamableHTTPClientTransport(new URL(url),{requestInit:{headers:{Authorization:`Bearer ${token}`}}}));
  const listed=(await client.listTools()).tools;
  if(scope==="read")assert.ok(listed.every(t=>t.annotations?.readOnlyHint===true),"read catalog annotations");
  const names=listed.map(x=>x.name);
  assert.ok(names.length>0 && names.length<=256);
  const health=await client.callTool({name:"read_.system.console.health",arguments:{}});
  assert.equal(health.structuredContent?.ok,true);
  const writes=names.filter(n=>getToolAdmissionDeclaration(n).risk==="write");
  assert.equal(scope==="read"?writes.length===0:writes.length>0,true);
  assert.equal((await rpc("tools/call",{name:"not.a.real.tool",arguments:{}})).status,403);
  if(forbiddenWrite){
    assert.equal((await rpc("tools/call",{name:forbiddenWrite,arguments:{}})).status,403);
    console.log("PASS read-only token refuses a known write tool before dispatch");
  }
  console.log(`PASS ${scope}: ${names.length} tools, ${writes.length} write, authenticated health and unknown-tool rejection`);
  return {names,writes};
 }finally{if(client)await client.close().catch(()=>{});if(child.exitCode===null){child.kill("SIGTERM");await Promise.race([once(child,"exit"),new Promise(r=>setTimeout(r,2000))]);if(child.exitCode===null)child.kill("SIGKILL")}await rm(root,{recursive:true,force:true})}
}
let write=await run("read-write"), read=await run("read",write.writes[0]);
assert.deepEqual(new Set(read.names),new Set(write.names.filter(n=>!write.writes.includes(n))));
console.log("PASS private read projection is exact subset of scoped read-write catalog");
