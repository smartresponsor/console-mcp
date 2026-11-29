import assert from "node:assert/strict";
import {createRequire,syncBuiltinESMExports} from "node:module";
import {mkdtemp,readFile,writeFile,readdir,rm,stat} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
const cp=createRequire(import.meta.url)("node:child_process"),original=cp.spawn;
const children=[];let breakBinding=false,slotPath;
cp.spawn=function(...args){
 const child=original.apply(this,args);children.push(child);
 if(breakBinding){
  // Fault injection affects only the fixture's capacity file, after spawn.
  breakBinding=false;
  const fs=createRequire(import.meta.url)("node:fs");
  fs.writeFileSync(slotPath,JSON.stringify({lease_id:"fixture-replaced"}));
 }
 return child;
};
syncBuiltinESMExports();
const {startAsyncCommandRun,getAsyncCommandRunStatus,getAsyncCommandRunOutput}=await import("../dist/Infrastructure/Process/AsyncCommandRun.js");
const root=await mkdtemp(path.join(os.tmpdir(),"cmcp-supervision-startup-"));
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const input=(code,kind)=>({workspacePath:root,command:process.execPath,args:["-e",code],timeoutMs:8000,kind,capacity:{class:"heavy",rootPath:root,limit:1}});
async function terminal(id){for(let i=0;i<300;i++){const r=await getAsyncCommandRunStatus(root,id);if(!["running","stopping"].includes(r.status))return r;await delay(20);}throw Error("fixture terminal wait");}
try{
 for(let i=0;i<10;i++){
  const run=await startAsyncCommandRun(input("process.stdout.write('quick');", "fast-"+i));
  const result=await terminal(run.run_id);assert.equal(result.status,"succeeded");assert.equal(result.stdout_bytes,5);
  assert.equal((await getAsyncCommandRunOutput({workspacePath:root,runId:run.run_id})).stdout,"quick");
 }
 const large=await startAsyncCommandRun(input("process.stdout.write('x'.repeat(20*1024*1024));","bounded-output"));
 const done=await terminal(large.run_id);assert.equal(done.status,"succeeded");assert.equal(done.stdout_bytes,16*1024*1024);assert.equal(done.stdout_truncated,true);
 const log=path.join(root,".console-mcp","command-run",large.run_id,"stdout.log");assert.equal((await stat(log)).size,16*1024*1024);
 slotPath=path.join(root,"var","run","runtime-capacity-heavy","slot-0.lock");
 breakBinding=true;
 const bad={...input("setTimeout(()=>{},400);","post-spawn-fault"),dedupe:{operationKey:"post-spawn",repositoryFingerprint:"fixture"}};
 await assert.rejects(()=>startAsyncCommandRun(bad),/ASYNC_COMMAND_START_OUTCOME_UNKNOWN/);
 const count=children.length;
 const leaseRoot=path.join(root,".console-mcp","command-run-lease");
 const leases=(await readdir(leaseRoot)).filter(n=>n.endsWith(".json"));
 assert.equal(leases.length,1);
 const lease=JSON.parse(await readFile(path.join(leaseRoot,leases[0]),"utf8"));
 const statePath=path.join(root,".console-mcp","command-run",lease.runId,"state.json");
 const state=JSON.parse(await readFile(statePath,"utf8"));
 assert.equal(state.dispatchPhase,"recovery_required");
 assert.ok(state.pid>0);
 await assert.rejects(()=>startAsyncCommandRun(bad),/ASYNC_COMMAND_RECOVERY_REQUIRED/);
 assert.equal(children.length,count,"no duplicate dispatch after publication fault");
 assert.deepEqual(JSON.parse(await readFile(statePath,"utf8")),state,"uncertain journal unchanged");
 assert.ok((await readdir(leaseRoot)).includes(leases[0]+".lock"),"dedupe lock retained");
 assert.equal(JSON.parse(await readFile(slotPath,"utf8")).lease_id,"fixture-replaced");
 const blocked=await startAsyncCommandRun(input("process.exit(0)","capacity-hold"));assert.equal(blocked.starts_process,false);
 await delay(700);
 console.log("ASYNC_SUPERVISION_STARTUP_PASS 10 fast exits, exact output bound, post-spawn binding failure preserves journal and denies replay");
}finally{
 cp.spawn=original;syncBuiltinESMExports();
 for(const c of children)if(c.exitCode===null&&c.signalCode===null)c.kill();
 await delay(300);await rm(root,{recursive:true,force:true});
}
