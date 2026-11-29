import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir,mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {createEnginePaths,enqueueTask,bindEngineChatSession,getEngineTaskStatus,promotePreparedEngineAdoption,captureGitWorktreeFingerprint} from "../dist/engine/engine-core.js";
assert.equal(process.platform,"linux");assert.equal(process.getuid(),993);
assert.equal(process.env.CONSOLE_MCP_PRESERVATION_SOCKET,undefined);
const root=await mkdtemp(path.join(os.tmpdir(),"m3-owner-denial-"));
try{
 const workspace=path.join(root,"workspace","component");await mkdir(workspace,{recursive:true});
 execFileSync("git",["init","-q",workspace]);
 execFileSync("git",["-C",workspace,"-c","user.name=Fixture","-c","user.email=fixture@invalid.example","-c","commit.gpgsign=false","commit","--allow-empty","-qm","fixture"]);
 const fingerprint=await captureGitWorktreeFingerprint(workspace);
 assert.equal(fingerprint.fingerprint,null);assert.equal(fingerprint.statusHash,null);
 const paths=createEnginePaths(path.join(root,"engine"),path.join(root,"workspace"));
 const task=await enqueueTask(paths,"console-mcp",false,"mcp",workspace);
 assert.equal(task.ok,true);
 const chat="22222222-2222-2222-2222-222222222222";
 await bindEngineChatSession(paths,task.task_id,{chat_id:chat,target_id:"fixture-target",current_url:"https://chatgpt.com/c/"+chat});
 const before=await getEngineTaskStatus(paths,task.task_id);
 const result=await promotePreparedEngineAdoption(paths,task.task_id);
 assert.equal(result.ok,false);assert.equal(result.status,"ENGINE_ADOPTION_PROMOTION_BASELINE_UNAVAILABLE");
 const after=await getEngineTaskStatus(paths,task.task_id);
 assert.deepEqual(after.task,before.task);
 console.log("M3_UID993_OWNER_BASELINE_AND_ADOPTION_DENIAL_PASS");
}finally{await rm(root,{recursive:true,force:true});}
