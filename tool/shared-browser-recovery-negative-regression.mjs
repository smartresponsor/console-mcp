import assert from "node:assert/strict";
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireVisibleProcessLease } from "../dist/service/visible-browser-process-lock.js";
import { withChatPromptScreenshotLease } from "../dist/service/visible-browser-tools.js";

if (process.platform !== "linux") throw Error("Linux flock fixture required");
const root=mkdtempSync(join(tmpdir(),"shared-recovery-negative-"));
const priorRoot=process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;
const priorMode=process.env.CONSOLE_MCP_VISIBLE_OS_LEASES;
const originalSpawn=childProcess.spawn;
let child;
function substitute(program) {
  // Fixture only: replace the spawned process, not the acquisition logic,
  // timer, pipe transport or real OS termination confirmation.
  childProcess.spawn=function(file,args,options) {
    assert.equal(file,"/usr/bin/python3");
    assert.deepEqual(args.slice(0,2),["-u","-c"]);
    child=originalSpawn(file,["-u","-c",program],options);
    return child;
  };
  syncBuiltinESMExports();
}
try {
  process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=root;
  process.env.CONSOLE_MCP_VISIBLE_OS_LEASES="required";
  substitute("import signal,time; signal.signal(signal.SIGTERM,signal.SIG_IGN); time.sleep(3.5); print('ACQUIRED 1:2',flush=True); time.sleep(60)");
  const started=performance.now();
  const denied=await acquireVisibleProcessLease("timeout-fixture","browser",null);
  assert.deepEqual(denied,{ok:false,reason:"CROSS_PROCESS_LEASE_UNAVAILABLE"});
  assert.equal(child.signalCode,"SIGKILL");
  assert.ok(performance.now()-started>=3000);
  console.log("LEASE_ACQUISITION_TIMEOUT_PASS late receipt denied; real helper SIGKILL confirmed");

  const anchor={host:"fixture",os:"linux",runtimeOwner:"console-mcp",endpoint:"http://127.0.0.1:9223",browserInstance:"/devtools/browser/abc-123",browserPid:123,processStartedAt:"456",targetId:"A".repeat(32),verifiedAt:"2026-11-26T00:00:00Z"};
  const proof={ok:true,cdp_ready:true,status:"CDP_TARGET_BOUND",evidence:anchor};
  const probes={select:async()=>proof,inspect:async()=>proof};
  substitute("import sys,time,signal; signal.signal(signal.SIGTERM,signal.SIG_IGN); print('ACQUIRED 1:2',flush=True); assert sys.stdin.readline()=='ARM\\n'; time.sleep(3.5); print('ARMED',flush=True); time.sleep(60)");
  let invoked=false;
  await assert.rejects(withChatPromptScreenshotLease(async()=>{invoked=true;},probes),/BARRIER_UNAVAILABLE/);
  assert.equal(invoked,false);
  assert.equal(child.signalCode,"SIGKILL");
  console.log("LEASE_ARM_ACK_TIMEOUT_PASS late ARM acknowledgement denied; protected callback never entered");
} finally {
  childProcess.spawn=originalSpawn;syncBuiltinESMExports();
  if(child&&child.exitCode===null&&child.signalCode===null)child.kill("SIGKILL");
  if(priorRoot===undefined)delete process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;else process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=priorRoot;
  if(priorMode===undefined)delete process.env.CONSOLE_MCP_VISIBLE_OS_LEASES;else process.env.CONSOLE_MCP_VISIBLE_OS_LEASES=priorMode;
  rmSync(root,{recursive:true,force:true});
}
