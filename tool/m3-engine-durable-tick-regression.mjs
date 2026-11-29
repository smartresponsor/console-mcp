import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,readFile,readdir,rm,symlink,link,chmod} from "node:fs/promises";
import {spawn} from "node:child_process";
import {once} from "node:events";
import os from "node:os";
import path from "node:path";
import {createEnginePaths,workerTick} from "../dist/engine/engine-core.js";
import {durableEngineWrite,durableEngineAppend,readEngineRevision,acquireDurableEngineLock,releaseDurableEngineLock} from "../dist/engine/EngineDurablePublication.js";
import {withSharedAdmissionSession} from "../dist/Infrastructure/Process/DeploymentAdmission.js";
const root=await mkdtemp(path.join(os.tmpdir(),"engine-durable-tick-"));
const paths=createEnginePaths(path.join(root,"runtime"),root);
const id="engine-fixture-durable";
const fixture={task_id:id,source:"cli",component:"fixture",component_label:"Fixture",workspace_path:root,status:"queued",created_at:new Date().toISOString(),updated_at:new Date().toISOString(),attempt:0,dry_run:true,next_action:"fixture",last_event_id:null,phase_index:0};
const file=path.join(paths.taskDir,id+".json");
const markerRoot=path.join(root,"fence");
let child,closed;
try{
 for(const d of [paths.taskDir,paths.lockDir,paths.sessionDir,paths.workerDir,paths.logDir,markerRoot])await mkdir(d,{recursive:true,mode:0o700});
 await durableEngineWrite(file,JSON.stringify(fixture)+"\n",false);
 assert.equal(JSON.parse(await readEngineRevision(file)).task_id,id);
 await assert.rejects(durableEngineWrite(file,"replacement",false),e=>e.code==="EEXIST");
 assert.equal(JSON.parse(await readFile(file,"utf8")).task_id,id);
 const linked=path.join(paths.taskDir,"hardlink");await link(file,linked);await assert.rejects(readEngineRevision(file),/CUSTODY/);await rm(linked);
 const alias=path.join(root,"alias");await symlink(file,alias);await assert.rejects(readEngineRevision(alias));await assert.rejects(durableEngineAppend(alias,"bad"));await rm(alias);
 const lock=path.join(paths.lockDir,id+".lock");
 const fd=await acquireDurableEngineLock(lock);
 await assert.rejects(acquireDurableEngineLock(lock),e=>e.code==="EEXIST");
 assert.equal((await workerTick(paths,id)).status,"locked");
 await releaseDurableEngineLock(lock,fd);
 // Exact real helper with the same durable Linux workerTick path. This is
 // a fixture, not the fixed installed root helper or mixed-UID authority.
 await writeFile(path.join(markerRoot,"admission.lock"),"fixture",{mode:0o640});
 await chmod(path.join(markerRoot,"admission.lock"),0o640);
 await mkdir(path.join(markerRoot,"admission-inflight"),{mode:0o700});
 const helper=path.resolve("ops/ubuntu/deployment/admission-lock.py");
 const code="import importlib.util,sys,os,pathlib\ns=importlib.util.spec_from_file_location('f',sys.argv[1]);m=importlib.util.module_from_spec(s);sys.modules[s.name]=m;s.loader.exec_module(m);m.hold_session(m.Boundary(pathlib.Path(sys.argv[2]),os.getuid(),os.getuid(),os.getgid()),'shared',15,.2)";
 child=spawn("/usr/bin/python3",["-I","-B","-c",code,helper,markerRoot],{stdio:"pipe"});closed=once(child,"close");
 const result=await withSharedAdmissionSession(child,async()=>{
  assert.equal((await readdir(path.join(markerRoot,"admission-inflight"))).length,1);
  const value=await workerTick(paths,id);
  assert.equal(value.ok,true);
  const task=JSON.parse(await readFile(file,"utf8"));
  assert.equal(task.phase_index,1);assert.equal(task.executor_request_id,value.executor_request.request_id);
  assert.equal(JSON.parse(await readFile(task.executor_request_path,"utf8")).mode,"prepare_only");
  const events=(await readFile(paths.eventLog,"utf8")).trim().split("\n").map(JSON.parse);
  assert(events.some(e=>e.event_id===task.last_event_id));
  assert(!(await readdir(paths.lockDir)).includes(id+".lock"));
  return {value,disposition:"release_confirmed"};
 },3000);
 assert.equal(result.ok,true);assert.equal((await closed)[0],0);
 assert.deepEqual(await readdir(path.join(markerRoot,"admission-inflight")),[]);
 // Concurrent tick attempts must not both advance the same revision.
 const results=await Promise.all([workerTick(paths,id),workerTick(paths,id)]);
 const advanced=results.filter(v=>v.ok===true&&v.phase_after);
 const final=JSON.parse(await readFile(file,"utf8"));assert.equal(final.phase_index,1+advanced.length);
 assert.equal(new Set(advanced.map(v=>v.executor_request.request_id)).size,advanced.length);
 // A failed event publication leaves the task lock and task revision intact.
 const current=await readFile(file,"utf8");
 await rm(paths.eventLog);await symlink(file,paths.eventLog);
 await assert.rejects(workerTick(paths,id));
 assert.equal(await readFile(file,"utf8"),current);
 assert((await readdir(paths.lockDir)).includes(id+".lock"));
 await assert.rejects(workerTick(paths,"../escape"),/IDENTITY_INVALID/);
 console.log("ENGINE_DURABLE_TICK_PASS exclusive lock, durable publication, revision advance, real admission fixture, failed publication recovery");
}finally{
 if(child&&child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");
 if(closed)await closed;
 await rm(root,{recursive:true,force:true});
}
