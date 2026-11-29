import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { createHash } from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createEnginePaths, enqueueTask, recordEngineExecutionSpecification, getEngineTaskStatus, recoverEnginePreSubmitBaseline, authorizeEngineTaskExecution, hasEngineGitBaseline } from "../dist/engine/engine-core.js";
import { runEngineCycleStep } from "../dist/engine/engine-cycle.js";

const root = await mkdtemp(path.join(tmpdir(), "engine-baseline-recovery-"));
const workspace = path.join(root, "fixture");
const paths = createEnginePaths(path.join(root, "runtime"), root);
const hash = text => createHash("sha256").update(text).digest("hex");
try {
  // Deliberately place the fixture inside a parent Git repository.
  execFileSync("git", ["init", "--quiet"], {cwd:root});
  execFileSync("git", ["-c","commit.gpgsign=false","-c","core.hooksPath=/dev/null","-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--allow-empty","-qm","parent"], {cwd:root});
  await mkdir(workspace);
  const enqueue = await enqueueTask(paths, "fixture", true, "cli", workspace);
  assert.equal(enqueue.ok, true);
  const id = enqueue.task_id;
  const spec = await recordEngineExecutionSpecification(paths, id, {content:"Read only fixture", sourcePrompt:"Read only fixture", mutationPolicy:"read_only"});
  assert.equal(spec.ok, true);
  const initial = (await getEngineTaskStatus(paths, id)).task;
  assert.equal(hasEngineGitBaseline(initial), false);
  assert.equal((await authorizeEngineTaskExecution(paths, id, {authorizedBy:"go", maxAutoIterations:2})).ok, false);
  assert.equal((await recoverEnginePreSubmitBaseline(paths, id)).status, "ENGINE_READ_ONLY_BASELINE_UNAVAILABLE");
  const original = await readFile(initial.run_spec_path, "utf8");
  const taskFile = path.join(paths.taskDir, id + ".json");
  const bound = {...initial, chat_id:"fixture-chat", target_id:"fixture-target", composer_ready_at:new Date().toISOString(), composer_preflight_target_id:"fixture-target"};
  await writeFile(taskFile, JSON.stringify(bound));
  let called = false;
  const blocked = await runEngineCycleStep(paths, {taskId:id, mode:"execute"}, {executeStage:async()=>{called=true; return {ok:true};}});
  assert.equal(blocked.reason, "ENGINE_READ_ONLY_BASELINE_UNAVAILABLE");
  assert.equal(called,false);
  execFileSync("git", ["init", "--quiet"], {cwd:workspace});
  execFileSync("git", ["-c","commit.gpgsign=false","-c","core.hooksPath=/dev/null","-c","user.name=Fixture","-c","user.email=fixture@example.invalid","commit","--allow-empty","-qm","fixture"], {cwd:workspace});
  // Simulate a crashed preparer: an orphan revision must not be treated as
  // published while the task still references its original RunSpec.
  const orphan = path.join(paths.sessionDir, "run-spec-" + id + "-" + "0".repeat(64) + ".json");
  await writeFile(orphan, "{}");
  const busyLock = path.join(paths.lockDir,id+".cycle.lock");
  await writeFile(busyLock, "{}");
  assert.equal((await recoverEnginePreSubmitBaseline(paths,id)).status,"ENGINE_TASK_BUSY");
  await rm(busyLock);
  if(process.platform==="linux"){
    // Mock only fixed replay-marker reads, never create or change host markers.
    const open=fs.openSync, read=fsp.readFile;
    const marker="/var/lib/console-mcp-maintenance-replay-hold";
    const resume="/var/lib/console-mcp-maintenance-replay-resume";
    const beforeTask=await readFile(taskFile),beforeSpec=await readFile(initial.run_spec_path);
    const beforeEvents=await readFile(paths.eventLog);
    let held=true;
    fs.openSync=function(file,...args){
      if(file===marker||file===resume){
        const error=Object.assign(new Error("fixture marker"),{code:held?"EACCES":"ENOENT"});throw error;
      }
      return open.call(this,file,...args);
    };
    try{
      assert.equal((await recoverEnginePreSubmitBaseline(paths,id)).status,"ENGINE_MAINTENANCE_REPLAY_HOLD");
      held=false;
      fsp.readFile=async function(file,...args){
        const result=await read.call(this,file,...args);
        if(file===initial.run_spec_path)held=true;
        return result;
      };
      syncBuiltinESMExports();
      assert.equal((await recoverEnginePreSubmitBaseline(paths,id)).status,"ENGINE_MAINTENANCE_REPLAY_HOLD");
      assert.deepEqual(await readFile(taskFile),beforeTask);
      assert.deepEqual(await readFile(initial.run_spec_path),beforeSpec);
      assert.deepEqual(await readFile(paths.eventLog),beforeEvents);
      console.log("ENGINE_BASELINE_REPLAY_HOLD_PASS entry and pre-publication denial");
    }finally{fs.openSync=open;fsp.readFile=read;syncBuiltinESMExports();}
  }
 } finally {
  await rm(root,{recursive:true,force:true});
}
