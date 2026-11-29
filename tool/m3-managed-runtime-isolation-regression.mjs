import assert from "node:assert/strict";
import {mkdtemp,readFile,writeFile,symlink,rm,mkdir} from "node:fs/promises";
import {createServer} from "node:net";
import {once} from "node:events";
import os from "node:os";
import path from "node:path";
import {inspectManagedRuntimeMarker,stopWithoutNativeOwnership,runtimeStartHold,reserveManagedRuntimeStart,recordManagedRuntimeObservation} from "../dist/Infrastructure/Process/ManagedRuntimeRecovery.js";
import {exchange} from "../dist/Infrastructure/Process/IsolatedExecutionClient.js";
const root=await mkdtemp(path.join(os.tmpdir(),"runtime-recovery-"));
const marker=path.join(root,"state.json");
const server=createServer(s=>s.end());
server.listen(0,"127.0.0.1");await once(server,"listening");
const port=server.address().port;
try{
 assert.equal((await stopWithoutNativeOwnership(marker)).ok,true);
 assert.equal((await stopWithoutNativeOwnership(marker)).termination_confirmed,false);
 assert.equal((await runtimeStartHold(marker,"127.0.0.1",port)).status,"MANAGED_PORT_NOT_PROVEN_FREE");
 const original=JSON.stringify({pid:process.pid,processCreationTicks:"123456789012345678"});
 await writeFile(marker,original);
 assert.equal((await stopWithoutNativeOwnership(marker)).ok,false);
 assert.equal(await readFile(marker,"utf8"),original);
 assert.equal((await runtimeStartHold(marker,"127.0.0.1",port)).status,"MANAGED_STATE_RECOVERY_REQUIRED");
 await rm(marker);
 await symlink(path.join(root,"missing"),marker);
 assert.equal(await inspectManagedRuntimeMarker(marker),"present");
 assert.equal((await stopWithoutNativeOwnership(marker)).ok,false);
 await rm(marker);
 const results=await Promise.allSettled([reserveManagedRuntimeStart(marker),reserveManagedRuntimeStart(marker)]);
 assert.equal(results.filter(x=>x.status==="fulfilled").length,1);
 const fd=results.find(x=>x.status==="fulfilled").value;
 await recordManagedRuntimeObservation(fd,{pid:process.pid});
 await fd.close();
 assert.equal(JSON.parse(await readFile(marker,"utf8")).ownership_verified,false);
 assert.equal((await stopWithoutNativeOwnership(marker)).ok,false);
 for(const name of ["local-php-server","mobile-edge-server","visual-gallery-server"]){
  const source=await readFile(new URL("../src/tool/"+name+".ts",import.meta.url),"utf8");
  assert.doesNotMatch(source,/"taskkill"/i);
  assert.match(source,/if \(stopped\.ok !== true\) return/);
  assert.match(source,/reserveManagedRuntimeStart\(statePath\)/);
  assert.match(source,/assertManagedExecutionAdmission\(/);
 }
 console.log("MANAGED_RUNTIME_RECOVERY_PASS no signal; preserved fake PID, dangling marker, occupied port, exclusive reservation and restart denial");
}finally{server.close();await rm(root,{recursive:true,force:true});}
const tmp=await mkdtemp(path.join(os.tmpdir(),"isolated-wire-"));
try{
 const endpoint=path.join(tmp,"peer.sock");
 async function fixture(handler,fn){
  const peer=createServer(handler);const sockets=new Set();
  peer.on("connection",s=>{sockets.add(s);s.on("error",()=>{});s.on("close",()=>sockets.delete(s));});
  peer.listen(endpoint);await once(peer,"listening");
  try{await fn();}finally{for(const s of sockets)s.destroy();await new Promise(resolve=>peer.close(resolve));}
 }
 const request={op:"cancel",runId:"fixture-run"};
 await fixture(s=>s.once("data",()=>s.end(JSON.stringify({ok:true,status:"CANCEL_REQUESTED",applyAllowed:false,run_id:"fixture-run"})+"\n")),async()=>{
  assert.equal((await exchange(endpoint,request,1000)).status,"CANCEL_REQUESTED");
 });
 await fixture(s=>s.once("data",()=>s.end(JSON.stringify({ok:true,status:"OK",applyAllowed:false,run_id:"other"})+"\n")),async()=>{
  await assert.rejects(exchange(endpoint,request,1000),/ISOLATED_BROKER_RESPONSE_INVALID/);
 });
 await fixture(s=>s.once("data",()=>s.end()),async()=>{
  await assert.rejects(exchange(endpoint,request,1000),/AMBIGUOUS_RECONCILE/);
 });
 await fixture(s=>s.once("data",()=>{
  const timer=setInterval(()=>s.write(" "),10);s.on("close",()=>clearInterval(timer));
 }),async()=>{
  const before=performance.now();await assert.rejects(exchange(endpoint,request,100),/AMBIGUOUS_RECONCILE/);
  assert(performance.now()-before<1500);
 });
 console.log("ISOLATED_WIRE_DEADLINE_PASS correlated cancel, wrong run, EOF and slow trickle");
}finally{await rm(tmp,{recursive:true,force:true});}
