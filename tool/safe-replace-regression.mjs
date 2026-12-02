import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
const root=mkdtempSync(join("/tmp","safe-replace-"));
try {
  const workspace=join(root,"workspace");mkdirSync(workspace);
  const target=join(workspace,"file.txt");writeFileSync(target,"alpha");
  const input=JSON.stringify({workspace,path:target,before_sha256:createHash("sha256").update("alpha").digest("hex"),updated:"must not write"});
  for (const flags of [
    {},
    {CONSOLE_MCP_UNSAFE_REPLACE_TEST_ONLY:"1"},
    {CONSOLE_MCP_UNSAFE_REPLACE_TEST_ONLY:"1",CONSOLE_MCP_MANAGED_RUNTIME:"systemd"},
    {CONSOLE_MCP_UNSAFE_REPLACE_TEST_ONLY:"1",CONSOLE_MCP_MANAGED_RUNTIME:"smoke-test"},
    {CONSOLE_MCP_UNSAFE_REPLACE_TEST_ONLY:"1",CONSOLE_MCP_DEPLOYMENT_ADMISSION:"required"},
    {CONSOLE_MCP_UNSAFE_REPLACE_TEST_ONLY:"1",CONSOLE_MCP_MANAGED_RUNTIME:"",CONSOLE_MCP_DEPLOYMENT_ADMISSION:""},
  ]) {
    const run=spawnSync("python3",["-I","-B","ops/ubuntu/deployment/safe-replace.py"],{
      input,env:{...process.env,...flags},encoding:"utf8"});
    assert.equal(run.status,1,run.stderr);assert.equal(JSON.parse(run.stdout).ok,false);
    assert.match(run.stdout,/disabled until filesystem confinement/);
    assert.equal(readFileSync(target,"utf8"),"alpha");assert.deepEqual(readdirSync(workspace),["file.txt"]);
  }
  console.log("Safe replace regression: PASS (unconditional runtime denial, no side effects)");
} finally {rmSync(root,{recursive:true,force:true});}
