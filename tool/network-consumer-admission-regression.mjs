import assert from "node:assert/strict";
import {test} from "node:test";
import {createServer,request} from "node:http";
import {randomBytes} from "node:crypto";
import {mkdtemp,chmod,rm,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {composeNetworkConsumer,networkConsumerPath} from "../dist/engine/network-consumer-admission.js";
const token=randomBytes(32).toString("hex"), unrelated=randomBytes(32).toString("hex");
function listen(server,...args){return new Promise((resolve,reject)=>{server.once("error",reject);server.listen(...args,resolve);});}
function close(server){return new Promise(resolve=>server.close(resolve));}
const expected=["host.interfaces","host.routes","host.neighbors","serial.inventory"].map(n=>"read_.network."+n).sort();
test("distinct credential required",()=>{
 assert.throws(()=>composeNetworkConsumer(token,[token],tmpdir()));
 assert.throws(()=>composeNetworkConsumer("short",[],tmpdir()));
});
test("canonical passive HTTP endpoint and admission",async()=>{
 const candidate=composeNetworkConsumer(token,[unrelated],tmpdir());
 const s=createServer((req,res)=>void candidate.handle(req,res));
 await listen(s,0,"127.0.0.1");
 const url=new URL(networkConsumerPath,"http://127.0.0.1:"+s.address().port);
 const client=new Client({name:"netmcp-test",version:"1"});
 try{
  for(const credential of [undefined,unrelated]){
   const response=await fetch(url,{method:"POST",headers:credential?{authorization:"Bearer "+credential}:{}});
   assert.equal(response.status,401);
  }
  const wrong=await fetch(new URL("/mcp",url),{method:"POST",headers:{authorization:"Bearer "+token}});
  assert.equal(wrong.status,404);
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers:{authorization:"Bearer "+token}}}));
  const list=await client.listTools();
  assert.deepEqual(list.tools.map(t=>t.name).sort(),expected);
  assert.ok(list.tools.every(t=>t.inputSchema.additionalProperties===false));
  for(const name of ["read_.network.http.probe","read_.network.ssh.inspect","write.network.config","read_.system.console.describe"]){
   await assert.rejects(async()=>{const result=await client.callTool({name,arguments:{}});if(result.isError)throw Error("denied");});
  }
 }finally{await client.close();await close(s);}
});
function unixCall(socketPath,credential,body){
 return new Promise((resolve,reject)=>{
  const data=JSON.stringify(body);
  const req=request({socketPath,path:networkConsumerPath,method:"POST",headers:{"content-type":"application/json","accept":"application/json, text/event-stream","content-length":Buffer.byteLength(data),...(credential?{authorization:"Bearer "+credential}:{})}},res=>{
   let text="";res.on("data",c=>text+=c);res.on("end",()=>resolve({status:res.statusCode,body:JSON.parse(text)}));
  });
  req.on("error",reject);req.end(data);
 });
}
test("private Unix socket uses independent bearer and exact registry",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"netmcp-"));
 await chmod(dir,0o700);
 const socket=join(dir,"mcp.sock");
 const candidate=composeNetworkConsumer(token,[unrelated],dir);
 const s=createServer((req,res)=>void candidate.handle(req,res));
 try{
  await listen(s,socket);await chmod(socket,0o600);
  assert.equal((await stat(socket)).mode&0o777,0o600);
  const body={jsonrpc:"2.0",id:1,method:"tools/list"};
  assert.equal((await unixCall(socket,unrelated,body)).status,401);
  assert.equal((await unixCall(socket,undefined,body)).status,401);
  const answer=await unixCall(socket,token,body);
  assert.equal(answer.status,200);
  assert.deepEqual(answer.body.result.tools.map(t=>t.name).sort(),expected);
 }finally{await close(s);await rm(dir,{recursive:true,force:true});}
});
