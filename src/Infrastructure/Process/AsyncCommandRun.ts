import { createHash, randomUUID } from "node:crypto";
import { constants, existsSync, realpathSync, lstatSync } from "node:fs";
import { atomicRunWrite, ensureRunDirectory, openRunFile, assertRunFile, syncRunDirectory, readRunFile, readRunOutput } from "./AsyncRunPersistence.js";
import { mkdir, open, readFile, readdir, rename, rm, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { buildSafeEnv, resolveCommandInvocation, sanitizeText } from "./ProcessRuntime.js";
import { captureProcessIdentity, observeProcessIdentity, type ProcessIdentity } from "./ProcessIdentity.js";
import { assertManagedExecutionAdmission } from "./ManagedExecutionAdmission.js";

const terminalStatuses = ["succeeded", "failed", "stopped", "timed_out"] as const;
const maxOutputBytes = 16 * 1024 * 1024;
const retentionMs = 24 * 60 * 60 * 1000;
const activeRuns = new Map<string, ChildProcess>();
const timeoutHandles = new Map<string, NodeJS.Timeout>();
const localBindings = new Map<string,{workspace:string;pid:number}>();
const terminationIntents = new Map<string,{status:"stopped"|"timed_out";reason:string}>();
const capacityReleases = new Map<string,Promise<void>>();

type TerminalStatus = (typeof terminalStatuses)[number];
type RunStatus = "running" | "stopping" | TerminalStatus;
type DedupeDecision = "started_new" | "reused_running" | "reused_recent_result" | "stale_lease_recovered";

type AsyncCommandCapacityInput = {
  class: "heavy";
  rootPath: string;
  limit?: number;
};

type AsyncCommandCapacityLease = {
  class: "heavy";
  leaseId: string;
  slot: number;
  lockPath: string;
  limit: number;
  ownerPid: number;
};

type AsyncCommandRunDedupeInput = {
  operationKey: string;
  repositoryFingerprint: string;
  reuseSuccessful?: boolean;
  recentResultTtlMs?: number;
  leaseTtlMs?: number;
};

export type AsyncCommandRunState = {
  schemaVersion: 1;
  runId: string;
  kind: string;
  status: RunStatus;
  pid: number;
  processIdentity?: ProcessIdentity|null;
  processExitObserved?: boolean;
  outputPersistenceVerified?: boolean;
  dispatchPhase?: "prepared"|"spawned"|"recovery_required";
  workspacePath: string;
  command: string;
  args: string[];
  startedAt: string;
  deadlineAt: string;
  finishedAt: string | null;
  exitCode: number | null;
  stopReason: string | null;
  stdoutPath: string;
  stderrPath: string;
  stdoutBytes: number;
  stderrBytes: number;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  capacity?: AsyncCommandCapacityLease;
  dedupe?: {
    operationHash: string;
    operationKey: string;
    repositoryFingerprint: string;
    leasePath: string;
    recentResultTtlMs: number;
    reuseSuccessful: boolean;
  };
};

export type AsyncCommandRunStartInput = {
  workspacePath: string;
  command: string;
  args: string[];
  timeoutMs: number;
  kind: string;
  capacity?: AsyncCommandCapacityInput;
  dedupe?: AsyncCommandRunDedupeInput;
};

type AsyncCommandCapacityAcquireResult =
  | { ok: true; lease: AsyncCommandCapacityLease }
  | { ok: false; status: "ASYNC_COMMAND_WAITING_HEAVY_CAPACITY"; limit: number; occupied: number; retryAfterMs: number };

function resolveHeavyExecutionSlotLimit(value?: number): number {
  const configured = value ?? Number.parseInt(process.env.CONSOLE_MCP_HEAVY_EXECUTION_SLOTS ?? "2", 10);
  return Number.isInteger(configured) && configured > 0 && configured <= 16 ? configured : 2;
}

async function acquireAsyncCommandCapacity(input: AsyncCommandCapacityInput, kind: string): Promise<AsyncCommandCapacityAcquireResult> {
  const limit = resolveHeavyExecutionSlotLimit(input.limit);
  const slotDir = path.join(path.resolve(input.rootPath), "var", "run", "runtime-capacity-heavy");
  await mkdir(slotDir, { recursive: true });
  let occupied = 0;
  for (let slot = 0; slot < limit; slot += 1) {
    const lockPath = path.join(slotDir, `slot-${slot}.lock`);
    const leaseId = randomUUID();
    try {
      const handle = await open(lockPath, "wx");
      try {
        await handle.writeFile(`${JSON.stringify({ schema_version: 1, class: "heavy", lease_id: leaseId, slot, limit, owner_pid: process.pid, owner_identity: await captureProcessIdentity(process.pid), run_id: null, kind, acquired_at: new Date().toISOString() })}\n`, "utf8");
      } finally {
        await handle.close();
      }
      return { ok: true, lease: { class: "heavy", leaseId, slot, lockPath, limit, ownerPid: process.pid } };
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
      if (code !== "EEXIST") throw error;
      // Absence or unreadable metadata is not evidence of a completed run.
      // No automatic reclamation of crash-orphaned capacity.
      occupied += 1;
    }
  }
  return { ok: false, status: "ASYNC_COMMAND_WAITING_HEAVY_CAPACITY", limit, occupied, retryAfterMs: 30000 };
}

async function bindAsyncCommandCapacityToChild(lease: AsyncCommandCapacityLease, childPid: number, runId: string, kind: string): Promise<AsyncCommandCapacityLease> {
  const existing = await readAsyncCapacityLock(lease.lockPath);
  if (existing?.lease_id !== lease.leaseId) throw new Error("Heavy capacity lease ownership changed before child binding.");
  await writeFile(lease.lockPath, `${JSON.stringify({ ...existing, owner_pid: childPid, owner_identity: await captureProcessIdentity(childPid), run_id: runId, kind, child_bound_at: new Date().toISOString() })}\n`, "utf8");
  return { ...lease, ownerPid: childPid };
}

async function releaseAsyncCommandCapacity(lease: AsyncCommandCapacityLease | undefined): Promise<void> {
  if (!lease) return;
  const prior=capacityReleases.get(lease.leaseId);
  if(prior)return prior;
  const release=(async()=>{
    const existing=await readAsyncCapacityLock(lease.lockPath);
    if(existing?.lease_id!==lease.leaseId)return;
    await unlink(lease.lockPath);
  })();
  capacityReleases.set(lease.leaseId,release);
  try{await release;}finally{capacityReleases.delete(lease.leaseId);}
}

async function readAsyncCapacityLock(lockPath: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf8")) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

export async function startAsyncCommandRun(input: AsyncCommandRunStartInput): Promise<Record<string, unknown>> {
  const workspace = realpathSync(input.workspacePath);
  assertManagedExecutionAdmission(workspace, input.command, true);
  await pruneExpiredRuns(workspace);

  const dedupe = input.dedupe ? normalizeDedupeInput(workspace, input.kind, input.dedupe) : null;
  if (dedupe) {
    const existing = await resolveDedupeLease(workspace, dedupe);
    if (existing.state) {
      return withDedupeDecision(summarizeState(existing.state), existing.decision, existing.leaseRecovered);
    }
  }
  const startLock = dedupe ? await acquireDedupeStartLock(workspace, dedupe) : null;
  if (startLock?.state) {
    return withDedupeDecision(summarizeState(startLock.state), startLock.decision, startLock.leaseRecovered);
  }

  const capacityAcquire = input.capacity ? await acquireAsyncCommandCapacity(input.capacity, input.kind) : null;
  if (capacityAcquire && capacityAcquire.ok !== true) {
    await startLock?.release();
    return {
      ok: false,
      status: capacityAcquire.status,
      capacity_class: "heavy",
      capacity: { limit: capacityAcquire.limit, occupied: capacityAcquire.occupied, available: 0 },
      starts_process: false,
      retry_after_ms: capacityAcquire.retryAfterMs,
    };
  }
  let capacityLease = capacityAcquire?.ok === true ? capacityAcquire.lease : undefined;

  const runId = randomUUID();
  const runDir = getRunDir(workspace, runId);
  await ensureRunDirectory(runDir);
  const stdoutPath = path.join(runDir, "stdout.log");
  const stderrPath = path.join(runDir, "stderr.log");
  for(const file of [stdoutPath,stderrPath]){
    const fd=await openRunFile(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL);
    try{await fd.sync();}finally{await fd.close();}
  }
  await syncRunDirectory(runDir);

  const startedAt = new Date();
  const timeoutMs = clampTimeout(input.timeoutMs);
  const resolved = resolveCommandInvocation(input.command, input.args);
  const state: AsyncCommandRunState = {
    schemaVersion: 1,
    runId,
    kind: input.kind,
    status: "running",
    pid: 0,
    dispatchPhase:"prepared",
    workspacePath: workspace,
    command: resolved.command,
    args: resolved.args,
    startedAt: startedAt.toISOString(),
    deadlineAt: new Date(startedAt.getTime() + timeoutMs).toISOString(),
    finishedAt: null,
    exitCode: null,
    stopReason: null,
    stdoutPath,
    stderrPath,
    stdoutBytes: 0,
    stderrBytes: 0,
    stdoutTruncated: false,
    stderrTruncated: false,
    capacity: capacityLease,
    dedupe: dedupe ? {
      operationHash: dedupe.operationHash,
      operationKey: dedupe.operationKey,
      repositoryFingerprint: dedupe.repositoryFingerprint,
      leasePath: dedupe.leasePath,
      recentResultTtlMs: dedupe.recentResultTtlMs,
      reuseSuccessful: dedupe.reuseSuccessful,
    } : undefined,
  };

  // Publish admission before the first possible external effect.
  // A crash between publication and spawn is deliberately uncertain.
  await writeRunState(workspace,state);
  if(dedupe)await writeDedupeLease(dedupe,state);
  let child:ChildProcess|undefined;
  let closed:Promise<number|null>|undefined;
  let output:Promise<boolean>|undefined;
  let transportError=false;
  try {
    child=spawn(resolved.command,resolved.args,{
      cwd:workspace,windowsHide:true,env:buildSafeEnv(),shell:resolved.shell,
      stdio:["ignore","pipe","pipe"],
    });
    // Attach synchronously, before any await or publication.
    closed=new Promise(resolve=>child!.once("close",code=>resolve(code)));
    child.on("error",()=>{transportError=true;});
    output=Promise.all([
      captureBoundedOutput(child.stdout,stdoutPath,state,"stdout"),
      captureBoundedOutput(child.stderr,stderrPath,state,"stderr"),
    ]).then(results=>results.every(Boolean));
    await waitForSpawn(child);
    state.pid=child.pid??0;
    state.dispatchPhase="spawned";
    state.processIdentity=await captureProcessIdentity(state.pid);
    if(capacityLease){
      capacityLease=await bindAsyncCommandCapacityToChild(capacityLease,state.pid,runId,input.kind);
      state.capacity=capacityLease;
    }
    activeRuns.set(runId,child);
    localBindings.set(runId,{workspace,pid:state.pid});
    await writeRunState(workspace,state);
    await startLock?.release();
  }catch(error){
    // Only a proven lack of a spawned PID permits pre-dispatch release.
    if(!child?.pid){
      state.processExitObserved=false;
      await finalizeRun(state,"failed",null,"spawn_not_confirmed");
      await startLock?.release();
      throw error;
    }
    state.dispatchPhase="recovery_required";
    state.pid=child.pid;
    await writeRunState(workspace,state).catch(()=>undefined);
    // Keep capacity, dedupe and the exclusive lock. No persisted PID signal,
    // no replay; the attached output readers drain any admitted child.
    throw new Error("ASYNC_COMMAND_START_OUTCOME_UNKNOWN");
  }
  // The promise also records an exit that happened before publication.
  void (async()=>{
    const code=await closed!;
    const persisted=await output!;
    const current=await readRunState(workspace,runId);
    if(!current||isTerminal(current.status))return;
    current.processExitObserved=true;
    current.outputPersistenceVerified=persisted;
    current.stdoutTruncated=state.stdoutTruncated;
    current.stderrTruncated=state.stderrTruncated;
    const intent=terminationIntents.get(runId);
    const unknown=transportError||!persisted;
    await finalizeRun(current,unknown?"failed":intent?.status??(code===0?"succeeded":"failed"),
      code,unknown?"process_outcome_unverified":intent?.reason??(code===0?null:"process_exit"));
  })().catch(()=>{
    // Preserve durable nonterminal journal/lease on failed terminal persistence.
    // Recovery must not infer success or authorize replay from missing evidence.
  });

  const timer = setTimeout(async () => {
    const current = await readRunState(workspace, runId);
    if (!current || isTerminal(current.status)) return;
    requestLocalTermination(current,"timed_out","runtime_limit_exceeded");
  }, timeoutMs);
  timer.unref();
  timeoutHandles.set(runId, timer);

  return withDedupeDecision(summarizeState(state), dedupe ? "started_new" : null, dedupe?.leaseRecovered ?? false);
}

export async function getAsyncCommandRunStatus(workspacePath: string, runId: string): Promise<Record<string, unknown>> {
  const workspace = realpathSync(workspacePath);
  let state = await requireRunState(workspace, runId);
  if(!isTerminal(state.status)){
    if(!localChild(state))return recoveredSummary(state);
    if(Date.now()>=Date.parse(state.deadlineAt))requestLocalTermination(state,"timed_out","runtime_limit_exceeded");
    const intent=terminationIntents.get(runId);
    if(intent)return {...summarizeState(state),ok:false,status:"stopping",stop_reason:intent.reason,termination_confirmed:false};
  }
  refreshOutputMetadata(state);
  return summarizeState(state);
}

export async function getAsyncCommandRunOutput(input: { workspacePath: string; runId: string; stdoutOffset?: number; stderrOffset?: number; limitBytes?: number }): Promise<Record<string, unknown>> {
  const workspace = realpathSync(input.workspacePath);
  const state = await requireRunState(workspace, input.runId);
  const limit = Math.max(1024, Math.min(262144, input.limitBytes ?? 65536));
  const stdout = await readOutputChunk(state.stdoutPath, input.stdoutOffset ?? 0, limit);
  const stderr = await readOutputChunk(state.stderrPath, input.stderrOffset ?? 0, limit);
  return {
    ok: true,
    run_id: state.runId,
    kind: state.kind,
    status: state.status,
    stdout: stdout.text,
    stderr: stderr.text,
    stdout_offset: stdout.offset,
    stderr_offset: stderr.offset,
    next_stdout_offset: stdout.nextOffset,
    next_stderr_offset: stderr.nextOffset,
    stdout_eof: stdout.nextOffset >= stdout.totalBytes,
    stderr_eof: stderr.nextOffset >= stderr.totalBytes,
    stdout_truncated: state.stdoutTruncated,
    stderr_truncated: state.stderrTruncated,
    output_limit_reached: state.stdoutTruncated || state.stderrTruncated,
  };
}

export async function stopAsyncCommandRun(workspacePath: string, runId: string, confirmStop: boolean | undefined): Promise<Record<string, unknown>> {
  if (confirmStop !== true) throw new Error("Async command stop requires confirmStop=true.");
  const workspace = realpathSync(workspacePath);
  const state = await requireRunState(workspace, runId);
  if (isTerminal(state.status)) return { ...summarizeState(state), already_terminal: true };
  if(!localChild(state))return {...await recoveredSummary(state,true),already_terminal:false};
  requestLocalTermination(state,"stopped","requested");
  // Only the original ChildProcess close handler may finalize a local stop.
  for(let attempt=0;attempt<40;attempt++){
    const current=await requireRunState(workspace,runId);
    if(isTerminal(current.status))return {...summarizeState(current),already_terminal:false,termination_confirmed:false, direct_child_exit_observed:current.processExitObserved===true};
    await delay(25);
  }
  return {...await getAsyncCommandRunStatus(workspace,runId),already_terminal:false};
}

function getRunsRoot(workspace: string): string { return path.join(workspace, ".console-mcp", "command-run"); }
function getRunDir(workspace: string, runId: string): string { if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId))throw new Error("ASYNC_RUN_ID_INVALID");return path.join(getRunsRoot(workspace), runId); }
function getStatePath(workspace: string, runId: string): string { return path.join(getRunDir(workspace, runId), "state.json"); }
function getLeaseRoot(workspace: string): string { return path.join(workspace, ".console-mcp", "command-run-lease"); }
function getLeasePath(workspace: string, operationHash: string): string { return path.join(getLeaseRoot(workspace), `${operationHash}.json`); }

async function writeRunState(workspace: string, state: AsyncCommandRunState): Promise<void> {
  await ensureRunDirectory(getRunDir(workspace,state.runId));
  await atomicWriteText(getStatePath(workspace, state.runId), `${JSON.stringify(state, null, 2)}\n`);
}

async function readRunState(workspace: string, runId: string): Promise<AsyncCommandRunState | null> {
  const parsed = await readJsonWithRetry<AsyncCommandRunState>(getStatePath(workspace, runId));


  if(!parsed)return null;
  const dir=getRunDir(workspace,runId);
  if(parsed.schemaVersion!==1||parsed.runId!==runId||parsed.workspacePath!==workspace||
     parsed.stdoutPath!==path.join(dir,"stdout.log")||parsed.stderrPath!==path.join(dir,"stderr.log")||
     !["running","stopping",...terminalStatuses].includes(parsed.status))
    throw new Error("ASYNC_RUN_STATE_IDENTITY_MISMATCH");
  return parsed;
}

async function requireRunState(workspace: string, runId: string): Promise<AsyncCommandRunState> {
  const state = await readRunState(workspace, runId);
  if (!state) throw new Error(`Async command run was not found: ${runId}`);
  if (realpathSync(state.workspacePath) !== workspace) throw new Error("Async command run workspace mismatch.");
  return state;
}

async function readAllRunStates(workspace: string): Promise<AsyncCommandRunState[]> {
  const root = getRunsRoot(workspace);
  if (!existsSync(root)) return [];
  const states = await Promise.all((await readdir(root, { withFileTypes: true }))
    .filter((entry) => entry.isDirectory())
    .map((entry) => readRunState(workspace, entry.name)));
  return states.filter((state): state is AsyncCommandRunState => state !== null);
}

async function pruneExpiredRuns(_workspace:string):Promise<void>{
  // No current terminal state proves descendant-tree termination. Preserve
  // all recovery journals, including old successful records, until reviewed
  // containment and retention policy are available.
}

type NormalizedDedupe = {
  operationHash: string;
  operationKey: string;
  repositoryFingerprint: string;
  leasePath: string;
  recentResultTtlMs: number;
  reuseSuccessful: boolean;
  leaseTtlMs: number;
  leaseRecovered: boolean;
};

type DedupeLease = {
  schemaVersion: 1;
  operationHash: string;
  operationKey: string;
  repositoryFingerprint: string;
  workspacePath: string;
  runId: string;
  createdAt: string;
  updatedAt: string;
};

function normalizeDedupeInput(workspace: string, kind: string, input: AsyncCommandRunDedupeInput): NormalizedDedupe {
  const operationKey = stableStringify({ kind, operationKey: input.operationKey });
  const repositoryFingerprint = input.repositoryFingerprint.trim();
  const operationHash = createHash("sha256")
    .update(stableStringify({ workspace, operationKey, repositoryFingerprint }))
    .digest("hex");
  return {
    operationHash,
    operationKey,
    repositoryFingerprint,
    leasePath: getLeasePath(workspace, operationHash),
    recentResultTtlMs: Math.max(0, Math.min(60 * 60 * 1000, input.recentResultTtlMs ?? 10 * 60 * 1000)),
    reuseSuccessful: input.reuseSuccessful === true,
    leaseTtlMs: Math.max(60 * 1000, Math.min(24 * 60 * 60 * 1000, input.leaseTtlMs ?? retentionMs)),
    leaseRecovered: false,
  };
}

async function resolveDedupeLease(workspace: string, dedupe: NormalizedDedupe): Promise<{ state: AsyncCommandRunState | null; decision: DedupeDecision | null; leaseRecovered: boolean }> {
  const lease = await readDedupeLease(dedupe.leasePath);
  if (!lease) {
    return { state: null, decision: null, leaseRecovered: false };
  }

  if(lease.operationHash!==dedupe.operationHash||lease.workspacePath!==workspace||lease.repositoryFingerprint!==dedupe.repositoryFingerprint)throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");
  const state=await readRunState(workspace,lease.runId);
  if(!state||state.workspacePath!==workspace)throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");
  // A live PID is not a successful dispatch publication. An uncertain
  // start must never be reused as a positively admitted running operation.
  if(state.dispatchPhase==="prepared"||state.dispatchPhase==="recovery_required")
    throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");
  if(!isTerminal(state.status)){
    if(localChild(state))return {state,decision:"reused_running",leaseRecovered:false};
    const observed=await observeProcessIdentity(state.pid,state.processIdentity);
    if(observed==="alive"&&Date.now()<Date.parse(state.deadlineAt))return {state,decision:"reused_running",leaseRecovered:false};
    throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");
  }
  if(state.processExitObserved!==true||state.outputPersistenceVerified!==true)throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");
  if(state.status==="succeeded"&&state.exitCode===0&&dedupe.reuseSuccessful&&state.finishedAt&&Date.now()-Date.parse(state.finishedAt)<=dedupe.recentResultTtlMs)
    return {state,decision:"reused_recent_result",leaseRecovered:false};
  // Only a known ordinary exit can retain the historical re-request contract.
  // Termination, lost processes, missing state and ambiguous outcomes need review.
  const knownExit=(state.status==="succeeded"&&state.exitCode===0)||(state.status==="failed"&&state.stopReason==="process_exit"&&typeof state.exitCode==="number");
  if(!knownExit)throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");
  dedupe.leaseRecovered=true;
  return {state:null,decision:null,leaseRecovered:true};
}

async function readDedupeLease(leasePath:string):Promise<DedupeLease|null>{
  let raw:string;
  try{raw=(await readRunFile(leasePath,4194304)).toString("utf8");}
  catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return null;throw e;}
  let parsed:DedupeLease;
  try{parsed=JSON.parse(raw);}
  catch{throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");}
  if(!parsed||parsed.schemaVersion!==1||typeof parsed.runId!=="string"||! /^[0-9a-f-]{36}$/i.test(parsed.runId))throw new Error("ASYNC_COMMAND_RECOVERY_REQUIRED");
  return parsed;
}

async function writeDedupeLease(dedupe: NormalizedDedupe, state: AsyncCommandRunState): Promise<void> {
  await ensureRunDirectory(path.dirname(dedupe.leasePath));
  const now = new Date().toISOString();
  const lease: DedupeLease = {
    schemaVersion: 1,
    operationHash: dedupe.operationHash,
    operationKey: dedupe.operationKey,
    repositoryFingerprint: dedupe.repositoryFingerprint,
    workspacePath: state.workspacePath,
    runId: state.runId,
    createdAt: now,
    updatedAt: now,
  };
  await atomicWriteText(dedupe.leasePath, `${JSON.stringify(lease, null, 2)}\n`);
}

async function acquireDedupeStartLock(workspace: string, dedupe: NormalizedDedupe): Promise<{ release: () => Promise<void>; state?: never; decision?: never; leaseRecovered?: never } | { release?: never; state: AsyncCommandRunState; decision: DedupeDecision; leaseRecovered: boolean }> {
  const lockPath=dedupe.leasePath+".lock";
  await ensureRunDirectory(path.dirname(lockPath));
  for(let attempt=0;attempt<25;attempt++){
    const existing=await resolveDedupeLease(workspace,dedupe);
    if(existing.state)return {state:existing.state,decision:existing.decision??"reused_running",leaseRecovered:existing.leaseRecovered};
    const token=randomUUID();
    try{
      await writeFile(lockPath,JSON.stringify({token,pid:process.pid,identity:await captureProcessIdentity(process.pid),createdAt:new Date().toISOString()})+"\n",{flag:"wx"});
    }catch(e){
      if((e as NodeJS.ErrnoException).code!=="EEXIST")throw e;
      await delay(50);continue;
    }
    let released=false;
    const release=async()=>{
      if(released)return;released=true;
      const record=await readJsonWithRetry<{token:string}>(lockPath);
      if(record?.token!==token)throw new Error("ASYNC_COMMAND_DEDUPE_LOCK_OWNERSHIP_CHANGED");
      await unlink(lockPath);
    };
    // Recheck under the acquired lock. No unlocked lease deletion.
    try{
      const current=await resolveDedupeLease(workspace,dedupe);
      if(current.state){await release();return {state:current.state,decision:current.decision??"reused_running",leaseRecovered:current.leaseRecovered};}
      return {release};
    }catch(e){await release();throw e;}
  }
  throw new Error("ASYNC_COMMAND_DEDUPE_LOCK_RECOVERY_REQUIRED");
}

async function delay(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function atomicWriteText(filePath:string,content:string):Promise<void>{
  await atomicRunWrite(filePath,content);
}

async function readJsonWithRetry<T>(filePath: string): Promise<T | null> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (!existsSync(filePath)) {
      if (attempt < 4) {
        await delay(10);
        continue;
      }
      return null;
    }
    try {
      return JSON.parse((await readRunFile(filePath,4194304)).toString("utf8")) as T;
    } catch (error) {
      // Atomic rename can replace a state inode between open and lstat.
      // Retry only by opening and revalidating the complete record again.
      const transient = error instanceof SyntaxError ||
        (error instanceof Error && ["ASYNC_FILE_CUSTODY","ASYNC_RECORD_DRIFT"].includes(error.message)) ||
        (error as NodeJS.ErrnoException).code === "ENOENT";
      if (!transient || attempt === 4) {
        throw error;
      }
      await delay(10);
    }
  }
  return null;
}

async function captureBoundedOutput(stream:NodeJS.ReadableStream|null,outputPath:string,state:AsyncCommandRunState,channel:"stdout"|"stderr"):Promise<boolean>{
  const byteKey=channel==="stdout"?"stdoutBytes":"stderrBytes";
  const truncatedKey=channel==="stdout"?"stdoutTruncated":"stderrTruncated";
  let verified=true,fd:Awaited<ReturnType<typeof open>>|undefined;
  try{fd=await openRunFile(outputPath,constants.O_WRONLY|constants.O_APPEND);}
  catch{verified=false;}
  try{
    if(stream)for await(const chunk of stream){
      const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
      const remaining=Math.max(0,maxOutputBytes-state[byteKey]);
      if(buffer.length>remaining)state[truncatedKey]=true;
      if(verified&&fd&&remaining>0){
        const accepted=buffer.subarray(0,remaining);
        try{
          const {bytesWritten}=await fd.write(accepted,0,accepted.length,null);
          if(bytesWritten!==accepted.length)throw new Error("ASYNC_OUTPUT_SHORT_WRITE");
          state[byteKey]+=bytesWritten;
        }catch{verified=false;}
      }
    }
    if(fd&&verified){
      await fd.sync();await assertRunFile(fd,outputPath);
      if((await fd.stat()).size!==state[byteKey])verified=false;
    }
  }catch{verified=false;}
  finally{if(fd)try{await fd.close();}catch{verified=false;}}
  return verified&&!!fd;
}

async function finalizeRun(state: AsyncCommandRunState, status: TerminalStatus, exitCode: number | null, stopReason: string | null): Promise<void> {
  if (isTerminal(state.status)) return;
  refreshOutputMetadata(state);
  state.status = status;
  state.exitCode = exitCode;
  state.stopReason = stopReason;
  state.finishedAt = new Date().toISOString();
  await writeRunState(state.workspacePath, state);
  activeRuns.delete(state.runId);
  localBindings.delete(state.runId);
  terminationIntents.delete(state.runId);
  await releaseAsyncCommandCapacity(state.capacity);
  const timer = timeoutHandles.get(state.runId);
  if (timer) clearTimeout(timer);
  timeoutHandles.delete(state.runId);
}

function refreshOutputMetadata(state:AsyncCommandRunState):void{
  for(const [file,key] of [[state.stdoutPath,"stdoutBytes"],[state.stderrPath,"stderrBytes"]] as const){
    const st=lstatSync(file);
    if(!st.isFile()||st.nlink!==1||st.size>maxOutputBytes)throw new Error("ASYNC_OUTPUT_CUSTODY");
    state[key]=st.size;
  }
}

function localChild(state:AsyncCommandRunState):ChildProcess|undefined{
  const binding=localBindings.get(state.runId),child=activeRuns.get(state.runId);
  return binding&&child&&binding.workspace===state.workspacePath&&binding.pid===state.pid&&child.pid===state.pid?child:undefined;
}
function requestLocalTermination(state:AsyncCommandRunState,status:"stopped"|"timed_out",reason:string):void{
  const child=localChild(state);
  if(!child||terminationIntents.has(state.runId)||child.exitCode!==null||child.signalCode!==null)return;
  terminationIntents.set(state.runId,{status,reason});
  // Signal the retained local child handle only; never signal a persisted PID.
  // Descendant-tree termination is not established by this operation.
  try{child.kill("SIGTERM");}catch{/* keep pending until close or recovery review */}
}
async function recoveredSummary(state:AsyncCommandRunState,forceReview=false):Promise<Record<string,unknown>>{
  const observation=await observeProcessIdentity(state.pid,state.processIdentity);
  const review=forceReview||observation!=="alive"||Date.now()>=Date.parse(state.deadlineAt);
  return {...summarizeState(state),ok:!review&&state.status==="running",process_identity_status:observation,recovery_required:review,retry_safe:false,termination_confirmed:false,...(review?{stop_reason:"process_recovery_required"}:{})};
}

async function readOutputChunk(filePath:string,offset:number,limit:number):Promise<{text:string;offset:number;nextOffset:number;totalBytes:number}>{
  const out=await readRunOutput(filePath,offset,limit);
  return {text:sanitizeText(out.bytes.toString("utf8")),offset:out.offset,nextOffset:out.nextOffset,totalBytes:out.totalBytes};
}

function summarizeState(state: AsyncCommandRunState): Record<string, unknown> {
  return {
    ok: state.status === "running" || state.status === "succeeded",
    run_id: state.runId,
    kind: state.kind,
    status: state.status,
    pid: state.pid,
    workspace_path: state.workspacePath,
    command: state.command,
    args: state.args,
    started_at: state.startedAt,
    deadline_at: state.deadlineAt,
    finished_at: state.finishedAt,
    duration_ms: (state.finishedAt ? Date.parse(state.finishedAt) : Date.now()) - Date.parse(state.startedAt),
    exit_code: state.exitCode,
    stop_reason: state.stopReason,
    stdout_bytes: state.stdoutBytes,
    stderr_bytes: state.stderrBytes,
    stdout_truncated: state.stdoutTruncated,
    stderr_truncated: state.stderrTruncated,
    output_limit_reached: state.stdoutTruncated || state.stderrTruncated,
    child_timeout: state.status === "timed_out",
    dispatch_phase:state.dispatchPhase??null,
    process_exit_observed:state.processExitObserved===true,
    descendant_tree_termination_verified:false,
    output_persistence_verified:state.outputPersistenceVerified??null,
    capacity_class: state.capacity?.class ?? null,
    capacity_slot: state.capacity?.slot ?? null,
    capacity_limit: state.capacity?.limit ?? null,
    dedupe_operation_hash: state.dedupe?.operationHash ?? null,
    repository_fingerprint: state.dedupe?.repositoryFingerprint ?? null,
    max_output_bytes_per_stream: maxOutputBytes,
    retention_ms: retentionMs,
  };
}

function isTerminal(status: RunStatus): status is TerminalStatus { return terminalStatuses.includes(status as TerminalStatus); }
function clampTimeout(value: number): number { return Math.max(1000, Math.min(1800000, Math.trunc(value))); }

function withDedupeDecision(state: Record<string, unknown>, decision: DedupeDecision | null, leaseRecovered: boolean): Record<string, unknown> {
  if (!decision) return state;
  return {
    ...state,
    dedupe: {
      decision,
      started_new: decision === "started_new",
      reused_running: decision === "reused_running",
      reused_recent_result: decision === "reused_recent_result",
      stale_lease_recovered: decision === "stale_lease_recovered" || leaseRecovered,
    },
    job_reused: decision === "reused_running" || decision === "reused_recent_result",
    lease_recovered: decision === "stale_lease_recovered" || leaseRecovered,
  };
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function waitForSpawn(child: ChildProcess): Promise<void> {
  if (child.pid && child.pid > 0) return;
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
}

