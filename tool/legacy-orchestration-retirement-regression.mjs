import assert from "node:assert/strict";
import {mkdtemp,rm,readdir} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {spawnSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {legacyOrchestrationAdmission,legacyOrchestrationHeld} from "../dist/engine/legacy-orchestration-admission.js";
import {maintenanceReplayHeld,maintenanceReplayNewTaskSuffix} from "../dist/engine/maintenance-replay-hold.js";
import {authorizeEngineTaskExecution,createEnginePaths,enqueueTask,workerTick,recordEngineGatewayDecision,recordEngineExecutionSpecification,recordEnginePromptSubmit,bindEngineChatSession,buildEnginePhasePrompt,getEngineTaskStatus} from "../dist/engine/engine-core.js";
import {startChatGptRunLoopDaemon} from "../dist/tool/implementation-run-capture.js";
import {registerChatGptChatOpenTool} from "../dist/tool/chatgpt-chat-open.js";
assert.equal(legacyOrchestrationAdmission("legacy-console-engine").legacy_execution_admitted,true);
assert.equal(legacyOrchestrationAdmission("loop-mcp").legacy_execution_admitted,false);
assert.equal(legacyOrchestrationAdmission("typo").legacy_execution_admitted,false);
assert.equal(legacyOrchestrationAdmission("loop-mcp").dispatch_authorized,false);
assert.equal(legacyOrchestrationHeld(),true);
assert.equal(maintenanceReplayHeld("engine-test"),true);
assert.equal(maintenanceReplayNewTaskSuffix(),null);
const root=await mkdtemp(path.join(os.tmpdir(),"legacy-retirement-"));
try{
 const p=createEnginePaths(root,root);
 const check=x=>assert.equal(x.status,"LEGACY_ORCHESTRATION_RETIRED_OR_INVALID",JSON.stringify(x));
 check(await enqueueTask(p,"fixture",true,"mcp",root));
 check(await authorizeEngineTaskExecution(p,"engine-fixture",{authorizedBy:"go",maxAutoIterations:1}));
 check(await workerTick(p,"engine-fixture"));
 for(const operation of [
   ()=>recordEngineGatewayDecision(p,"engine-fixture",{}),
   ()=>recordEngineExecutionSpecification(p,"engine-fixture",{content:"fixture",sourcePrompt:"fixture"}),
   ()=>recordEnginePromptSubmit(p,"engine-fixture",{}),
   ()=>bindEngineChatSession(p,"engine-fixture",{})
 ]) await assert.rejects(operation(),/LEGACY_ORCHESTRATION_RETIRED_OR_INVALID/);
 check(await buildEnginePhasePrompt(p,"engine-fixture"));
 assert.equal((await getEngineTaskStatus(p,"engine-fixture")).ok,false);

 check(await startChatGptRunLoopDaemon({allowedRoots:[root]},root,{}));
 const handlers=new Map();
 registerChatGptChatOpenTool({registerTool(name,config,handler){handlers.set(name,handler)}},{allowedRoots:[root],transcriptDir:root},root,{});
 const read=r=>r.structuredContent??JSON.parse(r.content[0].text);
 check(read(await handlers.get("write.browser.chatgpt.chat.adopt_go")({componentName:"fixture",confirmGo:true})));
 assert.deepEqual(await readdir(root),[]);
 const cli=spawnSync(process.execPath,[fileURLToPath(new URL("../dist/engine/engine-cli.js",import.meta.url)),"go","fixture","M1","--live"],{encoding:"utf8"});
 assert.equal(cli.status,1,cli.stderr);check(JSON.parse(cli.stdout));
 console.log("LEGACY_ORCHESTRATION_RETIREMENT_ENTRYPOINT_DENIAL_PASS");
}finally{await rm(root,{recursive:true,force:true})}
