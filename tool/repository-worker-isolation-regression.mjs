import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const root = process.cwd();
const { runWithMcpRequestContext, getMcpRequestContext } = await import(pathToFileURL(path.join(root, "dist", "Infrastructure", "Diagnostics", "RequestContext.js")));
const { getAsyncCommandRunStatus, getAsyncCommandRunOutput } = await import(pathToFileURL(path.join(root, "dist", "Infrastructure", "Process", "AsyncCommandRun.js")));
const { startRepositoryWorkerCommand, getRepositoryWorkerSnapshot } = await import(pathToFileURL(path.join(root, "dist", "Infrastructure", "Process", "RepositoryWorkerHost.js")));
const { resolveRepositoryScope } = await import(pathToFileURL(path.join(root, "dist", "service", "repository-registry.js")));
const startWorkerCommand = (scope, input, options = {}) => startRepositoryWorkerCommand(scope, input, { enforceRuntimeCapacity: false, enforceHeavySemaphore: false, ...options });

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "console-mcp-repo-worker-"));

try {
  const locating = path.join(tempRoot, "Locating");
  const cataloging = path.join(tempRoot, "Cataloging");
  await Promise.all([
    mkdir(path.join(locating, ".git"), { recursive: true }),
    mkdir(path.join(cataloging, ".git"), { recursive: true }),
  ]);

  const policy = {
    workspaceRoot: tempRoot,
    allowedRoots: [tempRoot],
    transcriptDir: path.join(tempRoot, ".console-mcp", "transcript"),
  };
  const locatingScope = await resolveRepositoryScope(policy, { componentName: "Locating" });
  const catalogingScope = await resolveRepositoryScope(policy, { componentName: "Cataloging" });

  if(process.platform==="linux"){
    const caseAlias=path.join(tempRoot,"locating");await mkdir(caseAlias);
    await assert.rejects(()=>startWorkerCommand(locatingScope,{...slowCommand(caseAlias,"case-mismatch",100)}),/workspace mismatch/);
  }
  const longRun = await startWorkerCommand(
    locatingScope,
    slowCommand(locatingScope.workspacePath, "worker-idle-ttl", 600),
    { idleWorkerTtlMs: 50 },
  );
  assert.equal(longRun.status, "running");
  await delay(150);
  const retainedWorker = getRepositoryWorkerSnapshot().find((item) => item.scope_id === locatingScope.scopeId);
  assert.ok(retainedWorker, "worker must remain alive while its asynchronous child command is running");
  assert.equal(retainedWorker.active_runs, 1, "worker must track its active child command");
  if(process.platform==="linux"){
    const stat=await readFile("/proc/"+retainedWorker.pid+"/stat","utf8");
    const fields=stat.slice(stat.lastIndexOf(")")+2).split(" ");
    assert.equal(Number(fields[2]),retainedWorker.pid,"worker process group must be its own PID");
    assert.equal(Number(fields[3]),retainedWorker.pid,"worker session must be its own PID");
    const gateway=(await readFile("/proc/self/stat","utf8"));
    assert.notEqual(Number(gateway.slice(gateway.lastIndexOf(")")+2).split(" ")[2]),retainedWorker.pid);
  }
  const longRunState = await waitForPersistedTerminal(locatingScope.workspacePath, longRun.run_id);
  assert.equal(longRunState.status, "succeeded", "worker-owned command must complete despite idle IPC interval");
  await waitForWorkerRetirement(locatingScope.scopeId);

  await assert.rejects(
    () => startWorkerCommand(locatingScope, {
      workspacePath: catalogingScope.workspacePath,
      command: process.execPath,
      args: ["-e", "console.log('wrong repo')"],
      timeoutMs: 5000,
      kind: "worker-cross-scope-rejection",
    }),
    /workspace mismatch/,
    "worker dispatch must reject cross-repository workspace drift",
  );

  const dispatchStarted = Date.now();
  const [locatingRun, catalogingRun, observations] = await runWithMcpRequestContext("worker-regression-correlation", async () => {
    const [left, right] = await Promise.all([
      startWorkerCommand(locatingScope, slowCommand(locatingScope.workspacePath, "locating", 1400)),
      startWorkerCommand(catalogingScope, slowCommand(catalogingScope.workspacePath, "cataloging", 1400)),
    ]);
    return [left, right, getMcpRequestContext()?.repositoryExecutions ?? []];
  });
  const concurrentDispatchMs = Date.now() - dispatchStarted;

  assert.equal(locatingRun.status, "running");
  assert.equal(catalogingRun.status, "running");
  assert.notEqual(locatingRun.run_id, catalogingRun.run_id);
  assert.equal(locatingRun.repository_worker.scope_id, locatingScope.scopeId);
  assert.equal(catalogingRun.repository_worker.scope_id, catalogingScope.scopeId);
  assert.notEqual(locatingRun.repository_worker.worker_pid, catalogingRun.repository_worker.worker_pid, "repositories should use independent worker process hosts");
  assert.equal(observations.length, 2, "worker dispatch must propagate correlation observations");
  assert.deepEqual(new Set(observations.map((item) => path.resolve(item.cwd).toLowerCase())), new Set([path.resolve(locating).toLowerCase(), path.resolve(cataloging).toLowerCase()]));

  const snapshotStarted = Date.now();
  const activeSnapshot = getRepositoryWorkerSnapshot();
  const gatewaySnapshotLatencyMs = Date.now() - snapshotStarted;
  assert.ok(gatewaySnapshotLatencyMs < 500, `gateway-local worker snapshot was slow under load: ${gatewaySnapshotLatencyMs}ms`);
  assert.equal(activeSnapshot.filter((item) => item.scope_id === locatingScope.scopeId || item.scope_id === catalogingScope.scopeId).length, 2);

  const locatingWorkerPid = Number(locatingRun.repository_worker.worker_pid);
  assert.ok(Number.isSafeInteger(locatingWorkerPid) && locatingWorkerPid > 0, 'worker PID must be valid');
  assert.notEqual(locatingWorkerPid, process.pid, 'regression must never terminate itself');
  assert.notEqual(locatingWorkerPid, process.ppid, 'regression must never terminate its supervisor');
  console.log(JSON.stringify({ stage: 'before_intentional_worker_kill', regression_pid: process.pid, supervisor_pid: process.ppid, target_worker_pid: locatingWorkerPid, other_worker_pid: catalogingRun.repository_worker.worker_pid }));
  if(process.platform==="linux"){
    const stat=await readFile("/proc/"+locatingWorkerPid+"/stat","utf8");
    const fields=stat.slice(stat.lastIndexOf(")")+2).split(" ");
    assert.equal(Number(fields[1]),process.pid,"intentional crash target must be direct fixture child");
    assert.equal(Number(fields[2]),locatingWorkerPid,"intentional crash target group identity");
  }
  process.kill(locatingWorkerPid);
  console.log(JSON.stringify({ stage: 'after_intentional_worker_kill', regression_pid: process.pid, target_worker_pid: locatingWorkerPid }));
  await waitForWorkerExit(locatingScope.scopeId, locatingWorkerPid);

  const rightStatusStarted = Date.now();
  const rightStatusAfterLeftCrash = await getAsyncCommandRunStatus(catalogingScope.workspacePath, catalogingRun.run_id);
  const statusLatencyAfterCrashMs = Date.now() - rightStatusStarted;
  assert.ok(statusLatencyAfterCrashMs < 1000, `status was slow after unrelated worker crash: ${statusLatencyAfterCrashMs}ms`);
  assert.equal(rightStatusAfterLeftCrash.status, "running");

  const recreated = await startWorkerCommand(locatingScope, slowCommand(locatingScope.workspacePath, "locating-recreated", 150));
  assert.equal(recreated.status, "running");
  assert.notEqual(recreated.repository_worker.worker_pid, locatingWorkerPid, "failed repository worker should be recreated on demand");
  assert.equal(recreated.repository_worker.worker_created, true);

  const reused = await startWorkerCommand(locatingScope, slowCommand(locatingScope.workspacePath, "locating-reused", 150));
  assert.equal(reused.repository_worker.worker_pid, recreated.repository_worker.worker_pid, "same repository should reuse a live worker");
  assert.equal(reused.repository_worker.worker_reused, true);

  const [rightDone, recreatedDone, reusedDone] = await Promise.all([
    waitForTerminal(catalogingScope.workspacePath, catalogingRun.run_id),
    waitForTerminal(locatingScope.workspacePath, recreated.run_id),
    waitForTerminal(locatingScope.workspacePath, reused.run_id),
  ]);
  assert.equal(rightDone.status, "succeeded", "unrelated repository run must survive another worker crash");
  assert.equal(recreatedDone.status, "succeeded");
  assert.equal(reusedDone.status, "succeeded");

  const rightOutput = await getAsyncCommandRunOutput({ workspacePath: catalogingScope.workspacePath, runId: catalogingRun.run_id });
  assert.match(rightOutput.stdout, /cataloging:/);
  assert.match(rightOutput.stdout, new RegExp(escapeRegex(path.resolve(catalogingScope.workspacePath))));

  const leftCrashStatus = await waitForTerminal(locatingScope.workspacePath, locatingRun.run_id,true);
  assert.equal(leftCrashStatus.recovery_required,true,"lost worker outcome requires recovery review");
  assert.equal(leftCrashStatus.stop_reason,"process_recovery_required");

  const eventLoopStarted = Date.now();
  let timerDelayMs = null;
  await new Promise((resolve) => setTimeout(() => {
    timerDelayMs = Date.now() - eventLoopStarted;
    resolve();
  }, 25));
  assert.ok(timerDelayMs < 250, `gateway event loop responsiveness regressed: ${timerDelayMs}ms`);

  console.log(JSON.stringify({
    ok: true,
    concurrent_dispatch_ms: concurrentDispatchMs,
    gateway_snapshot_latency_ms: gatewaySnapshotLatencyMs,
    status_latency_after_worker_crash_ms: statusLatencyAfterCrashMs,
    event_loop_timer_delay_ms: timerDelayMs,
    locating_worker_pid: locatingWorkerPid,
    cataloging_worker_pid: catalogingRun.repository_worker.worker_pid,
    recreated_worker_pid: recreated.repository_worker.worker_pid,
    worker_reuse_dispatch_ms: reused.repository_worker.dispatch_ms,
    right_status_after_left_crash: rightStatusAfterLeftCrash.status,
    left_crash_recovered_status: leftCrashStatus.status,
    left_crash_stop_reason: leftCrashStatus.stop_reason,
  }, null, 2));
} finally {
  for (const worker of getRepositoryWorkerSnapshot()) {
    if (typeof worker.pid === "number") {
      try { process.kill(worker.pid); } catch {}
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  await rm(tempRoot, { recursive: true, force: true, maxRetries: 20, retryDelay: 150 });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function slowCommand(workspacePath, label, delayMs) {
  return {
    workspacePath,
    command: process.execPath,
    args: ["-e", `setTimeout(() => { console.log(${JSON.stringify(label)} + ':' + process.cwd()); }, ${delayMs})`],
    timeoutMs: 5000,
    kind: `worker-regression:${label}`,
  };
}

async function waitForPersistedTerminal(workspacePath, runId) {
  const statePath = path.join(workspacePath, ".console-mcp", "command-run", runId, "state.json");
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = JSON.parse(await readFile(statePath, "utf8"));
    if (state.status !== "running" && state.status !== "stopping") return state;
    await delay(25);
  }
  throw new Error(`persisted run did not finish: ${runId}`);
}

async function waitForWorkerRetirement(scopeId) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    if (!getRepositoryWorkerSnapshot().some((item) => item.scope_id === scopeId)) return;
    await delay(25);
  }
  throw new Error(`idle repository worker was not retired: ${scopeId}`);
}

async function waitForTerminal(workspacePath, runId,allowRecovery=false) {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const state = await getAsyncCommandRunStatus(workspacePath, runId);
    if ((allowRecovery&&state.recovery_required===true) || (state.status !== "running" && state.status !== "stopping")) return state;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`run did not finish: ${runId}`);
}

async function waitForWorkerExit(scopeId, pid) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const snapshot = getRepositoryWorkerSnapshot();
    if (!snapshot.some((item) => item.scope_id === scopeId && item.pid === pid)) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`worker did not exit: ${pid}`);
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
