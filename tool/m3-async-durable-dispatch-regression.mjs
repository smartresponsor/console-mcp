import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,rm,symlink,link,readdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {startAsyncCommandRun,getAsyncCommandRunStatus,getAsyncCommandRunOutput} from "../dist/Infrastructure/Process/AsyncCommandRun.js";
import {readRunFile,readRunOutput,atomicRunWrite} from "../dist/Infrastructure/Process/AsyncRunPersistence.js";
const root=await mkdtemp(path.join(os.tmpdir(),"async-durable-dispatch-"));
const input={workspacePath:root,command:process.execPath,args:["-e","process.stdout.write('0123456789'.repeat(1000))"],timeoutMs:5000,kind:"fixture",dedupe:{operationKey:"fixture",repositoryFingerprint:"fixture",reuseSuccessful:true}};
try{
 const started=await startAsyncCommandRun(input);
 let status;
 for(let i=0;i<200;i++){
  status=await getAsyncCommandRunStatus(root,started.run_id);
  if(!["running","stopping"].includes(status.status))break;
  await new Promise(r=>setTimeout(r,25));
 }
 assert.equal(status.status,"succeeded");assert.equal(status.process_exit_observed,true);assert.equal(status.output_persistence_verified,true);
 assert.equal(status.descendant_tree_termination_verified,false);
 const dir=path.join(root,".console-mcp","command-run",started.run_id),state=path.join(dir,"state.json"),out=path.join(dir,"stdout.log");
 const raw=await readFile(state,"utf8"),record=JSON.parse(raw);
 assert.equal(record.stdoutBytes,10000);
 const chunk=await getAsyncCommandRunOutput({workspacePath:root,runId:started.run_id,stdoutOffset:9000,limitBytes:1024});
 assert.equal(chunk.stdout.length,1000);assert.equal(chunk.next_stdout_offset,10000);
 assert.equal((await readRunOutput(out,500,10)).bytes.toString(),"0123456789");
 await assert.rejects(getAsyncCommandRunStatus(root,"../escape"),/ID_INVALID/);
 const other=path.join(root,"outside");await writeFile(other,"synthetic-private-fixture");
 await atomicRunWrite(state,JSON.stringify({...record,stdoutPath:other}));
 await assert.rejects(getAsyncCommandRunOutput({workspacePath:root,runId:started.run_id}),/STATE_IDENTITY_MISMATCH/);
 await atomicRunWrite(state,raw);
 await rm(out);await symlink(other,out);
 await assert.rejects(getAsyncCommandRunOutput({workspacePath:root,runId:started.run_id}));
 await rm(out);await link(other,out);
 await assert.rejects(getAsyncCommandRunOutput({workspacePath:root,runId:started.run_id}),/CUSTODY/);
 await rm(out);await writeFile(out,"0123456789".repeat(1000));
 await atomicRunWrite(state,JSON.stringify({...record,outputPersistenceVerified:false,finishedAt:"2000-01-01T00:00:00Z"}));
 await assert.rejects(startAsyncCommandRun(input),/RECOVERY_REQUIRED/);
 assert((await readdir(path.dirname(dir))).includes(started.run_id));
 await atomicRunWrite(state,raw);
 assert.equal((await startAsyncCommandRun(input)).run_id,started.run_id);
 const large=path.join(root,"large");await writeFile(large,Buffer.alloc(4194305));
 await assert.rejects(readRunFile(large,4194304),/RECORD_LIMIT/);
 console.log("ASYNC_DURABLE_DISPATCH_PASS bounded state and output, path binding, fsynced completion, no unverified reuse or prune");
}finally{await rm(root,{recursive:true,force:true});}
