import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { createServer, request } from "node:http";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { acquireVisibleProcessLease, inspectVisibleProcessLeaseRoot } from "../dist/service/visible-browser-process-lock.js";
const worker = readFileSync(process.argv[2],"utf8");
const start=worker.indexOf("const visibleRequest = new AsyncLocalStorage();"),end=worker.indexOf("app.post('/browser-status'",start);
assert.ok(start>=0&&end>start);
const source=worker.slice(start,end);
const imp="const { acquireVisibleProcessLease, inspectVisibleProcessLeaseRoot } = await import('../../../../console-mcp/dist/service/visible-browser-process-lock.js');";
assert.equal(source.split(imp).length,2);
assert.equal(worker.match(/^app\.post\(.+, guardedPost\(async \(/gm)?.length,27);
assert.ok(!source.includes("res.once('finish'"));
const root=mkdtempSync(join(tmpdir(),"worker-delegation-"));
const priorRoot=process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT,priorMode=process.env.CONSOLE_MCP_VISIBLE_OS_LEASES;
process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=root;process.env.CONSOLE_MCP_VISIBLE_OS_LEASES="required";
const anchor={endpoint:"http://127.0.0.1:9223",browserInstance:"/devtools/browser/fixture",targetId:"A".repeat(32)};
const key=JSON.stringify([anchor.endpoint,anchor.browserInstance]),proof={ok:true,evidence:anchor};
let middleware,entered,finishRoute,finishPost,routeDone,postEntered,count=0,probes=0,holdPost=false;
let releaseEntered, releaseGate, releaseFailure=false, earlyResponse, finishHandler;
const acquireForWorker=async (...args)=>{
  const lease=await acquireVisibleProcessLease(...args);
  if (!lease.ok) return lease;
  return {...lease,release:async()=>{
    if(releaseGate){releaseEntered.resolve();await releaseGate.promise;}
    await lease.release();
    if(releaseFailure)throw Error("fixture release unverified");
  }};
};
const defer=()=>{let resolve;const promise=new Promise(r=>resolve=r);return {promise,resolve};};
const app={use(fn){middleware=fn;}};
const build=new Function("app","AsyncLocalStorage","randomUUID","getPolicy","parseBrowserWorkerToken","grantsPolicy","isTargetedReadCapture","page","getPageTargetId","inspectVisibleTarget","selectVisibleTarget","readPostconditionTargetId","acquireVisibleProcessLease","inspectVisibleProcessLeaseRoot",source.replace(imp,"")+"\nreturn guardedPost;");
const guarded=build(app,AsyncLocalStorage,randomUUID,()=>({remoteDebuggingPort:9223}),()=>"fixture-token",null,()=>false,null,async()=>anchor.targetId,async()=>{
  probes++;if(holdPost&&probes>=2){postEntered.resolve();await finishPost.promise;}return proof;
},async()=>proof,(_preserve,id)=>id,acquireForWorker,inspectVisibleProcessLeaseRoot);
const route=guarded(async(_req,res)=>{count++;entered.resolve();await finishRoute.promise;res.json({ok:true});if(finishHandler){earlyResponse.resolve();await finishHandler.promise;}});
const server=createServer(async(req,res)=>{
  req.body={targetId:anchor.targetId};
  Object.defineProperty(req,"path",{get(){return new URL(req.url,"http://fixture").pathname;}});
  res.status=code=>{res.statusCode=code;return res;};
  res.json=body=>{res.setHeader("content-type","application/json");res.end(JSON.stringify(body));return res;};
  try{await middleware(req,res,()=>route(req,res));}catch{if(!res.destroyed&&!res.headersSent)res.status(500).json({ok:false});}
  finally{routeDone?.resolve();}
});
const send=(path,headers={})=>new Promise((resolve,reject)=>{
  const q=request({host:"127.0.0.1",port:server.address().port,path,method:"POST",headers},res=>{let text="";res.on("data",c=>text+=c);res.on("end",()=>resolve({status:res.statusCode,body:JSON.parse(text)}));});q.on("error",reject);q.end();
});
try{
  server.listen(0,"127.0.0.1");await once(server,"listening");
  assert.equal((await send("/click")).body.status,"WEB_SHARED_LEASE_PROTOCOL_REQUIRED");
  assert.equal((await send("/lease-v1/unknown")).status,404);
  assert.equal((await send("/lease-v1/click")).body.status,"WEB_SHARED_LEASE_ROOT_MISMATCH");assert.equal(count,0);
  entered=defer();finishRoute=defer();finishPost=defer();postEntered=defer();routeDone=defer();holdPost=true;probes=0;
  const q=request({host:"127.0.0.1",port:server.address().port,path:"/lease-v1/click",method:"POST",headers:{"x-console-browser-lease-root":inspectVisibleProcessLeaseRoot().identity}});
  q.on("error",()=>{});q.end();
  await entered.promise;q.destroy();await delay(25);
  assert.equal((await acquireVisibleProcessLease(key,"browser",null)).reason,"CROSS_PROCESS_LEASE_BUSY");
  finishRoute.resolve();await postEntered.promise;
  assert.equal((await acquireVisibleProcessLease(key,"browser",null)).reason,"CROSS_PROCESS_LEASE_BUSY");
  finishPost.resolve();await routeDone.promise;
  const recovered=await acquireVisibleProcessLease(key,"browser",null);assert.equal(recovered.ok,true);await recovered.release();
  assert.equal(count,1);
  // A connected client must not observe success while release is pending.
  if (process.argv.includes("--release-order")) {
    const headers={"x-console-browser-lease-root":inspectVisibleProcessLeaseRoot().identity};
    for (const shouldFail of [false,true]) {
      holdPost=false;probes=0;entered=defer();finishRoute=defer();routeDone=defer();
      earlyResponse=defer();finishHandler=defer();
      releaseEntered=defer();releaseGate=defer();releaseFailure=shouldFail;
      let responded=false;
      const response=send("/lease-v1/click",headers).then(value=>{responded=true;return value;});
      await entered.promise;
      // A previously bound runtime adds a pre-admission inspection; sample
      // the count at handler entry, before any response or postcondition.
      const admissionProbes=probes;
      assert.ok(admissionProbes===1||admissionProbes===2);
      finishRoute.resolve();await earlyResponse.promise;
      await delay(30);assert.equal(probes,admissionProbes);assert.equal(responded,false);
      finishHandler.resolve();await releaseEntered.promise;assert.equal(probes,admissionProbes+1);
      await delay(30);assert.equal(responded,false);
      assert.equal((await acquireVisibleProcessLease(key,"browser",null)).reason,"CROSS_PROCESS_LEASE_BUSY");
      releaseGate.resolve();
      const result=await response;await routeDone.promise;
      assert.equal(result.status,shouldFail?409:200);
      assert.equal(result.body.ok,!shouldFail);
      if(shouldFail)assert.equal(result.body.status,"WEB_SHARED_LEASE_RELEASE_UNVERIFIED");
      releaseGate=null;releaseFailure=false;finishHandler=null;
    }
    const owner=await acquireVisibleProcessLease(key,"browser",null);
    assert.equal(owner.ok,true);await owner.armRecoveryBarrier();await owner.release();
    const blocked=await send("/lease-v1/click",headers);
    assert.equal(blocked.status,409);assert.equal(blocked.body.status,"CROSS_PROCESS_LEASE_RECOVERY_REQUIRED");
    assert.equal(count,3);
    console.log("WORKER_RESPONSE_RELEASE_ORDER_PASS delayed release, release failure, recovery barrier");
  }
  console.log("WORKER_DELEGATED_LEASE_PASS real HTTP disconnect; lease held through handler and postcondition; mock browser admission");
}finally{
  finishRoute?.resolve();finishPost?.resolve();releaseGate?.resolve();finishHandler?.resolve();server.closeAllConnections();await new Promise(r=>server.close(r));
  if(priorRoot===undefined)delete process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;else process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=priorRoot;
  if(priorMode===undefined)delete process.env.CONSOLE_MCP_VISIBLE_OS_LEASES;else process.env.CONSOLE_MCP_VISIBLE_OS_LEASES=priorMode;
  rmSync(root,{recursive:true,force:true});
}
