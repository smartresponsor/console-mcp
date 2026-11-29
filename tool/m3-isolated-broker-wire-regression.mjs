import assert from "node:assert/strict";
import {createServer} from "node:net";
import {once} from "node:events";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import * as wire from "../dist/Infrastructure/Process/IsolatedExecutionClient.js";
assert.equal(wire.requestIsolatedExecution,undefined);
wire.assertIsolatedOutputRange({stdoutOffset:0,stderrOffset:0,limitBytes:65536});
for(const input of [{stdoutOffset:1},{stderrOffset:1},{limitBytes:1024},{limitBytes:NaN}])assert.throws(()=>wire.assertIsolatedOutputRange(input),/PAGINATION_UNSUPPORTED/);
const root=await mkdtemp(path.join(os.tmpdir(),"broker-wire-"));
let count=0;
try{
 const req={op:"status",runId:"fixture"};
 async function check(reply,expected){
   const endpoint=path.join(root,String(++count)+".sock");
   const server=createServer(socket=>{socket.on("error",()=>{});socket.once("data",()=>socket.end(reply));});
   server.listen(endpoint);await once(server,"listening");
   try{
     if(expected)await assert.rejects(wire.exchange(endpoint,req,1000),expected);
     else assert.equal((await wire.exchange(endpoint,req,1000)).ok,true);
   }finally{await new Promise(resolve=>server.close(resolve));}
 }
 const valid={ok:true,status:"OK",run_id:"fixture",applyAllowed:false};
 await check(JSON.stringify(valid)+"\n",null);
 for(const invalid of [{...valid,ok:"true"},{...valid,applyAllowed:true},{...valid,status:""},{...valid,run_id:"other"},{status:"OK",applyAllowed:false}]){
  await check(JSON.stringify(invalid)+"\n",/RESPONSE_INVALID/);
 }
 await check(JSON.stringify(valid)+"\n"+JSON.stringify(valid)+"\n",/RESPONSE_INVALID/);
 await assert.rejects(wire.exchange(path.join(root,"absent.sock"),{op:"status",payload:"x".repeat(17000)},1000),/REQUEST_LIMIT/);
 console.log("ISOLATED_BROKER_WIRE_PASS strict boolean and run correlation, bounded request, coalesced trailing frame, no ignored cursor");
}finally{await rm(root,{recursive:true,force:true});}
