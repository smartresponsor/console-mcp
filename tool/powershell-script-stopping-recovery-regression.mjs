import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { registerPowerShellScriptTool } from "../dist/tool/powershell-script.js";

const workspace = await mkdtemp(path.join(os.tmpdir(), "powershell-stopping-recovery-"));
await mkdir(path.join(workspace, "tool"), { recursive: true });
await writeFile(path.join(workspace, "tool", "quick.ps1"), "Write-Output RECOVERY_SLOT_AVAILABLE\n");
const server = new McpServer({ name: "stopping-recovery", version: "1.0.0" });
registerPowerShellScriptTool(server, { allowedRoots: [workspace] }, { mode: "bearer", bearerTokens: ["test"] });
const client = new Client({ name: "stopping-recovery-client", version: "1.0.0" });
const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
const children = [];
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const call = async (name, args) => {
  const reply = await client.callTool({ name, arguments: args });
  assert.ok(reply.structuredContent);
  return reply.structuredContent;
};
const alive = pid => {
  try { process.kill(pid, 0); return true; }
  catch (error) { if (error.code === "ESRCH") return false; if (error.code === "EPERM") return true; throw error; }
};
const waitForDead = async pid => {
  for (let i = 0; i < 50; i++) {
    if (!alive(pid)) return;
    await sleep(100);
  }
  throw Error("Recovered child process still alive: " + pid);
};
const seedStoppingRun = async (pid, reason, deadlineOffsetMs) => {
  const runId = randomUUID();
  const directory = path.join(workspace, ".console-mcp", "powershell-script-run", runId);
  await mkdir(directory, { recursive: true });
  const stdoutPath = path.join(directory, "stdout.log");
  const stderrPath = path.join(directory, "stderr.log");
  await writeFile(stdoutPath, "");
  await writeFile(stderrPath, "");
  const state = {
    schemaVersion: 1, runId, status: "stopping", pid, executable: "pwsh",
    workspacePath: workspace, scriptPath: path.join(workspace, "tool", "quick.ps1"),
    scriptRelativePath: "tool/quick.ps1", arguments: [],
    startedAt: new Date(Date.now() - 2000).toISOString(),
    deadlineAt: new Date(Date.now() + deadlineOffsetMs).toISOString(),
    finishedAt: null, exitCode: null, stopReason: reason,
    stdoutPath, stderrPath, stdoutBytes: 0, stderrBytes: 0,
    stdoutTruncated: false, stderrTruncated: false,
  };
  await writeFile(path.join(directory, "state.json"), JSON.stringify(state));
  return runId;
};

try {
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  for (const reason of ["requested", "runtime_limit_exceeded"]) {
    const child=spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"});
    children.push(child);
    const id=await seedStoppingRun(child.pid,reason,reason==="requested"?120000:-1000);
    const file=path.join(workspace,".console-mcp","powershell-script-run",id,"state.json");
    const before=await readFile(file);
    for(const route of ["read_.repo.powershell.script.status","write.repo.powershell.script.stop"]){
      const result=await call(route,{workspacePath:workspace,runId:id,...(route.startsWith("write.")?{confirmStop:true}:{})});
      assert.equal(result.status,"stopping");assert.equal(result.ok,false);assert.equal(result.recovery_required,true);
      assert.equal(result.termination_confirmed,false);assert.ok(alive(child.pid));assert.deepEqual(await readFile(file),before);
    }
  }
  for(let i=0;i<2;i++)await seedStoppingRun(0,"requested",120000);
  const denied=await client.callTool({name:"write.repo.powershell.script.start",arguments:{workspacePath:workspace,scriptPath:"tool/quick.ps1",executable:"pwsh",confirmRun:true,timeoutMs:15000}});
  assert.equal(denied.isError,true);assert.match(JSON.stringify(denied),/concurrency limit/);
  console.log("POWERSHELL_RECOVERY_DENIAL_PASS no recovered PID signals, no state rewrite, no orphan slot reuse");
} finally {
  for(const child of children){
    if(child.exitCode===null&&child.signalCode===null){
      const done=new Promise(resolve=>child.once("close",resolve));child.kill("SIGKILL");await done;
    }
  }
  await client.close().catch(()=>{});
  await server.close().catch(()=>{});
  await rm(workspace, { recursive: true, force: true });
}
