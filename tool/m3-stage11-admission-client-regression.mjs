import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp,mkdir,writeFile,chmod,readdir,rm,readFile} from "node:fs/promises";
import {once} from "node:events";
import path from "node:path";
import os from "node:os";
import {withSharedAdmissionSession,deploymentAdmissionRequired,assertDeploymentProducerSupported} from "../dist/Infrastructure/Process/DeploymentAdmission.js";
const root=await mkdtemp(path.join(os.tmpdir(),"client-admission-"));
const helper=path.resolve("ops/ubuntu/deployment/admission-lock.py");
const code="import importlib.util,sys,os,pathlib\ns=importlib.util.spec_from_file_location('fence_fixture',sys.argv[1]);m=importlib.util.module_from_spec(s);sys.modules[s.name]=m;s.loader.exec_module(m)\nm.hold_session(m.Boundary(pathlib.Path(sys.argv[2]),os.getuid(),os.getuid(),os.getgid()),'shared',15,.2)\n";
const children=[];
async function fixture(name){
 const dir=path.join(root,name);await mkdir(dir,{mode:0o700});
 await writeFile(path.join(dir,"admission.lock"),"fixture",{mode:0o640});await chmod(path.join(dir,"admission.lock"),0o640);
 await mkdir(path.join(dir,"admission-inflight"),{mode:0o700});
 const p=spawn("/usr/bin/python3",["-I","-B","-c",code,helper,dir],{stdio:"pipe"});
 const done=once(p,"close");children.push({p,done});
 return {p,done,dir,markers:()=>readdir(path.join(dir,"admission-inflight"))};
}
const saved=process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION;
try{
 let f=await fixture("success");
 const value=await withSharedAdmissionSession(f.p,async()=>{assert.equal((await f.markers()).length,1);return {value:42,disposition:"release_confirmed"};},3000);
 assert.equal(value,42);assert.deepEqual(await f.markers(),[]);assert.equal((await f.done)[0],0);
 f=await fixture("throw");await assert.rejects(withSharedAdmissionSession(f.p,async()=>{throw Error("fixture callback");},3000),/fixture callback/);await f.done;assert.equal((await f.markers()).length,1);
 f=await fixture("retain");await assert.rejects(withSharedAdmissionSession(f.p,async()=>({value:1,disposition:"retain_recovery"}),3000),/RECOVERY_REQUIRED/);await f.done;assert.equal((await f.markers()).length,1);
 f=await fixture("loss");let settled=false;
 await assert.rejects(withSharedAdmissionSession(f.p,async()=>{f.p.kill("SIGKILL");await f.done;await new Promise(r=>setTimeout(r,30));settled=true;return {value:1,disposition:"release_confirmed"};},3000),/LOST_FENCE/);
 assert.equal(settled,true);assert.equal((await f.markers()).length,1);
 const p=spawn(process.execPath,["-e","process.stdout.write('x'.repeat(4097));setTimeout(()=>{},10000)"],{stdio:"pipe"});const done=once(p,"close");children.push({p,done});
 let called=false;await assert.rejects(withSharedAdmissionSession(p,async()=>{called=true;return {value:1,disposition:"release_confirmed"};},3000),/PROTOCOL_LIMIT/);await done;assert.equal(called,false);
 delete process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION;assert.equal(deploymentAdmissionRequired(),false);assertDeploymentProducerSupported("fixture");
 process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION="bad";assert.throws(deploymentAdmissionRequired,/CONFIGURATION_INVALID/);
 process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION="required";assert.throws(()=>assertDeploymentProducerSupported("fixture"),/PRODUCER_NOT_ADMITTED/);
 const {startAsyncCommandRun}=await import("../dist/Infrastructure/Process/AsyncCommandRun.js");
 const {runSupervisedCommand}=await import("../dist/Infrastructure/Process/SupervisedCommand.js");
 const workspace=path.join(root,"workspace");await mkdir(workspace);
 await assert.rejects(startAsyncCommandRun({workspacePath:workspace,command:process.execPath,args:["-e","throw Error('must not execute')"],timeoutMs:1000,kind:"fixture"}),/PRODUCER_NOT_ADMITTED/);
 await assert.rejects(runSupervisedCommand(workspace,process.execPath,["-e","throw Error('must not execute')"]),/PRODUCER_NOT_ADMITTED/);
 assert.deepEqual(await readdir(workspace),[]);
 const {enqueueTask,workerTick}=await import("../dist/engine/engine-core.js");
 await assert.rejects(enqueueTask({},"fixture"),/PRODUCER_NOT_ADMITTED/);
 await assert.rejects(workerTick({}),/PRODUCER_NOT_ADMITTED/);
 console.log("STAGE11_CLIENT_PASS real helper handshake, callback failure, retained marker, helper loss, protocol bound, required-mode pre-dispatch denial");
}finally{
 if(saved===undefined)delete process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION;else process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION=saved;
 for(const {p,done} of children){if(p.exitCode===null&&p.signalCode===null)p.kill("SIGKILL");await done;}
 await rm(root,{recursive:true,force:true});
}
