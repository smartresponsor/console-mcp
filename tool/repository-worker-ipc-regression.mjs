import assert from "node:assert/strict";
import {createRequire,syncBuiltinESMExports} from "node:module";
import {mkdtemp,mkdir,readFile,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
const cp=createRequire(import.meta.url)("node:child_process"),original=cp.fork;
const children=[];let sawBackpressure=false,disconnectNext=false;
cp.fork=function(...args){
 const child=original.apply(this,args);children.push(child);
 const send=child.send.bind(child);
 child.send=function(message,callback){
  const cut=disconnectNext;disconnectNext=false;
  const queued=send(message,error=>{
   if(cut&&!error&&child.connected)child.disconnect();
   callback?.(error);
  });
  if(!queued)sawBackpressure=true;
  return queued;
 };
 return child;
};
syncBuiltinESMExports();
const {startRepositoryWorkerCommand,getRepositoryWorkerSnapshot}=await import("../dist/Infrastructure/Process/RepositoryWorkerHost.js");
const {resolveRepositoryScope}=await import("../dist/service/repository-registry.js");
const temp=await mkdtemp(path.join(os.tmpdir(),"cmcp-ipc-fault-"));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,limit=8000){
 const end=Date.now()+limit;
 while(Date.now()<end){const result=await fn();if(result)return result;await delay(25);}
 throw new Error("FIXTURE_WAIT_TIMEOUT");
}
try{
 const repo=path.join(temp,"Locating");await mkdir(path.join(repo,".git"),{recursive:true});
 const scope=await resolveRepositoryScope({workspaceRoot:temp,allowedRoots:[temp],transcriptDir:path.join(temp,"transcript")},{componentName:"Locating"});
 const start=(input)=>startRepositoryWorkerCommand(scope,input,{enforceRuntimeCapacity:false,enforceHeavySemaphore:false,idleWorkerTtlMs:50});
 const input=(label,ms)=>({workspacePath:repo,command:process.execPath,args:["-e","setTimeout(()=>console.log("+JSON.stringify(label)+"),"+ms+")"],timeoutMs:6000,kind:"ipc-fixture:"+label});
 const first=await start({...input("first",2400),fixturePadding:"x".repeat(2*1024*1024)});
 assert.equal(first.status,"running");
 assert.equal(sawBackpressure,true,"native send must return false under backpressure");
 assert.equal(children.length,1);
 disconnectNext=true;
 await assert.rejects(()=>start(input("uncertain",100)),/REPOSITORY_WORKER_DISCONNECTED_OUTCOME_UNKNOWN|REPOSITORY_WORKER_IPC_OUTCOME_UNKNOWN/);
 assert.equal(children[0].connected,false);
 await assert.rejects(()=>start(input("must-not-start",100)),/REPOSITORY_WORKER_DISCONNECTED_OUTCOME_UNKNOWN/);
 assert.equal(children.length,1,"no replacement before old worker exit");
 const terminal=await until(async()=>{
  const s=JSON.parse(await readFile(path.join(repo,".console-mcp","command-run",first.run_id,"state.json"),"utf8"));
  return s.status!=="running"&&s.status!=="stopping"?s:null;
 });
 assert.equal(terminal.status,"succeeded");
 await until(()=>children[0].exitCode!==null||children[0].signalCode!==null);
 assert.equal(getRepositoryWorkerSnapshot().length,0);
 const next=await start(input("replacement",100));
 assert.equal(next.status,"running");assert.equal(children.length,2);
 assert.notEqual(next.repository_worker.worker_pid,first.repository_worker.worker_pid);
 await until(async()=>{
  const s=JSON.parse(await readFile(path.join(repo,".console-mcp","command-run",next.run_id,"state.json"),"utf8"));
  return s.status==="succeeded";
 });
 await until(()=>getRepositoryWorkerSnapshot().length===0);
 console.log("REPOSITORY_WORKER_IPC_NATIVE_PASS backpressure accepted; disconnect uncertain; no premature replacement; admitted work drained; replacement after exit");
}finally{
 cp.fork=original;syncBuiltinESMExports();
 // All handles belong exclusively to this disposable fixture.
 for(const child of children)if(child.exitCode===null&&child.signalCode===null)child.kill();
 await delay(300);await rm(temp,{recursive:true,force:true});
}
