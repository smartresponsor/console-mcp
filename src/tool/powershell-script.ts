import { randomUUID } from "node:crypto";
import { constants, existsSync, realpathSync, statSync, lstatSync } from "node:fs";
import { atomicRunWrite, ensureRunDirectory, openRunFile, assertRunFile, syncRunDirectory, readRunFile, readRunOutput } from "../Infrastructure/Process/AsyncRunPersistence.js";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { runSupervisedCommand, normalizeRepoPath, truncateOutput } from "../Infrastructure/Process/SupervisedCommand.js";
import { buildSafeEnv, resolveCommandExecutable, sanitizeText } from "../Infrastructure/Process/ProcessRuntime.js";
import { assertManagedExecutionAdmission } from "../Infrastructure/Process/ManagedExecutionAdmission.js";
import { useIsolatedExecution, startIsolatedExecution, isolatedLifecycle, assertIsolatedOutputRange } from "../Infrastructure/Process/IsolatedExecutionClient.js";
import { assertAllowedRoot, isWithinRoot } from "../Policy/PathGuard.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult } from "./common.js";

const allowedScriptRoots = ["tool", "bin"] as const;
const allowedExecutables = ["pwsh", "powershell"] as const;
const terminalStatuses = ["succeeded", "failed", "stopped", "timed_out"] as const;
const maxConcurrentRuns = 4;
const maxOutputBytes = 16 * 1024 * 1024;
const retentionMs = 24 * 60 * 60 * 1000;
const activeRuns = new Map<string, ChildProcess>();
const timeoutHandles = new Map<string, NodeJS.Timeout>();
// Tracks the local process that owns a stop/timeout operation; empty after a restart.
const localBindings=new Map<string,{workspace:string;pid:number}>();
const terminationIntents=new Map<string,{status:"stopped"|"timed_out";reason:string}>();

type Executable = (typeof allowedExecutables)[number];
type TerminalStatus = (typeof terminalStatuses)[number];
type RunStatus = "running" | "stopping" | TerminalStatus;

type PowerShellRunState = {
  schemaVersion: 1;
  runId: string;
  status: RunStatus;
  pid: number;
  dispatchPhase?: "prepared"|"spawned"|"recovery_required";
  processExitObserved?: boolean;
  outputPersistenceVerified?: boolean;
  executable: Executable;
  workspacePath: string;
  scriptPath: string;
  scriptRelativePath: string;
  arguments: string[];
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
};

export function registerPowerShellScriptTool(server: McpServer, policy: ConsolePolicy, authConfig: ConsoleAuthConfig): void {
  const mutationRegistration = buildConsoleMutationToolRegistration(authConfig);
  const readRegistration = buildConsoleToolRegistration(authConfig);

  server.registerTool(
    "write.repo.powershell.script.run",
    {
      ...mutationRegistration,
      description: "Run an explicitly approved repository-local .ps1 script from tool/ or bin/. The script path is confined by realpath, arguments are passed without shell interpolation, and runtime/output are bounded.",
      inputSchema: z.object({ workspacePath: z.string().min(1), scriptPath: z.string().min(1).max(500), arguments: z.array(z.string().max(1000)).max(100).optional(), executable: z.enum(allowedExecutables).optional(), timeoutMs: z.number().int().min(1000).max(1800000).optional(), confirmRun: z.boolean().optional() }).shape
    },
    async ({ workspacePath, scriptPath, arguments: scriptArguments, executable, timeoutMs, confirmRun }) => textResult(await runPowerShellScript(policy, workspacePath, scriptPath, scriptArguments, executable, timeoutMs, confirmRun))
  );

  server.registerTool(
    "write.repo.powershell.script.start",
    {
      ...mutationRegistration,
      description: "Start a bounded repository-local PowerShell script run and return a durable run ID immediately.",
      inputSchema: z.object({ workspacePath: z.string().min(1), scriptPath: z.string().min(1).max(500), arguments: z.array(z.string().max(1000)).max(100).optional(), executable: z.enum(allowedExecutables).optional(), timeoutMs: z.number().int().min(1000).max(1800000).optional(), confirmRun: z.boolean().optional(), approvalId:z.string().uuid().optional() }).shape
    },
    async (input) => textResult(await startPowerShellScript(policy, input))
  );

  server.registerTool(
    "read_.repo.powershell.script.status",
    {
      ...readRegistration,
      description: "Read the current lifecycle status of a bounded PowerShell script run.",
      inputSchema: z.object({ workspacePath: z.string().min(1), runId: z.string().uuid() }).shape
    },
    async ({ workspacePath, runId }) => textResult(await getPowerShellScriptStatus(policy, workspacePath, runId))
  );

  server.registerTool(
    "read_.repo.powershell.script.output",
    {
      ...readRegistration,
      description: "Read bounded incremental stdout and stderr chunks for a PowerShell script run using independent byte offsets.",
      inputSchema: z.object({ workspacePath: z.string().min(1), runId: z.string().uuid(), stdoutOffset: z.number().int().min(0).optional(), stderrOffset: z.number().int().min(0).optional(), limitBytes: z.number().int().min(1024).max(262144).optional() }).shape
    },
    async (input) => textResult(await getPowerShellScriptOutput(policy, input))
  );

  server.registerTool(
    "write.repo.powershell.script.stop",
    {
      ...mutationRegistration,
      description: "Request stop of a locally owned PowerShell run; recovered or unverified process trees require reconciliation.",
      inputSchema: z.object({ workspacePath: z.string().min(1), runId: z.string().uuid(), confirmStop: z.boolean().optional() }).shape
    },
    async ({ workspacePath, runId, confirmStop }) => textResult(await stopPowerShellScript(policy, workspacePath, runId, confirmStop))
  );
}

async function startPowerShellScript(policy: ConsolePolicy, input: { workspacePath: string; scriptPath: string; arguments?: string[]; executable?: Executable; timeoutMs?: number; confirmRun?: boolean; approvalId?: string }): Promise<Record<string, unknown>> {
  if (input.confirmRun !== true) throw new Error("PowerShell script execution requires confirmRun=true.");
  const w=realWorkspace(policy,input.workspacePath);
  if(useIsolatedExecution(w)){
    const p=normalizeRepoPath(input.scriptPath);
    if(!/^(?:tool|bin)\/[A-Za-z0-9_./-]+\.ps1$/.test(p)||p.split("/").includes("..")||(input.arguments?.length??0)!==0||(input.executable && input.executable!=="pwsh"))throw new Error("ISOLATED_POWERSHELL_PROFILE_UNADMITTED");
    return startIsolatedExecution(w,"powershell",p,input.timeoutMs??120000,input.approvalId);
  }
  const resolved = resolveScript(policy, input.workspacePath, input.scriptPath, input.arguments, input.executable, input.timeoutMs);
  // No automatic orphan termination or pruning of unverified recovery records.
  const runningCount = (await readAllRunStates(resolved.workspaceRealPath)).filter((state) => state.status === "running" || state.status === "stopping").length;
  if (runningCount >= maxConcurrentRuns) throw new Error(`PowerShell runner concurrency limit reached (${maxConcurrentRuns}).`);

  const runId = randomUUID();
  const runDir = getRunDir(resolved.workspaceRealPath, runId);
  await ensureRunDirectory(runDir);
  const stdoutPath = path.join(runDir, "stdout.log");
  const stderrPath = path.join(runDir, "stderr.log");
  for(const file of [stdoutPath,stderrPath]){
    const fd=await openRunFile(file,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL);
    try{await fd.sync();}finally{await fd.close();}
  }
  await syncRunDirectory(runDir);
  const startedAt = new Date();
  const state: PowerShellRunState = { schemaVersion: 1, runId, status: "running", pid: 0, dispatchPhase:"prepared", executable: resolved.executable, workspacePath: resolved.workspaceRealPath, scriptPath: resolved.resolvedScriptPath, scriptRelativePath: resolved.scriptPath, arguments: resolved.scriptArguments, startedAt: startedAt.toISOString(), deadlineAt: new Date(startedAt.getTime() + resolved.timeoutMs).toISOString(), finishedAt: null, exitCode: null, stopReason: null, stdoutPath, stderrPath, stdoutBytes: 0, stderrBytes: 0, stdoutTruncated: false, stderrTruncated: false };

  const executablePath = resolvePowerShellExecutable(resolved.executable);
  await writeRunState(resolved.workspaceRealPath,state);
  let child:ChildProcess|undefined,closed:Promise<number|null>|undefined,output:Promise<boolean>|undefined,transportError=false;
  try{
    child=spawn(executablePath,["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass","-File",resolved.resolvedScriptPath,...resolved.scriptArguments],{
      cwd:resolved.workspaceRealPath,windowsHide:true,env:buildSafeEnv(),stdio:["ignore","pipe","pipe"],shell:false
    });
    closed=new Promise(resolve=>child!.once("close",code=>resolve(code)));
    child.on("error",()=>{transportError=true;});
    output=Promise.all([captureBoundedOutput(child.stdout,stdoutPath,state,"stdout"),captureBoundedOutput(child.stderr,stderrPath,state,"stderr")]).then(x=>x.every(Boolean));
    await waitForSpawn(child);
    state.pid=child.pid??0;state.dispatchPhase="spawned";
    activeRuns.set(runId,child);localBindings.set(runId,{workspace:state.workspacePath,pid:state.pid});
    await writeRunState(state.workspacePath,state);
  }catch(error){
    state.pid=child?.pid??0;state.dispatchPhase="recovery_required";
    await writeRunState(state.workspacePath,state).catch(()=>undefined);
    throw new Error("POWERSHELL_START_OUTCOME_UNKNOWN");
  }
  void(async()=>{
    const code=await closed!,persisted=await output!;
    const current=await readRunState(state.workspacePath,runId);
    if(!current||isTerminal(current.status))return;
    current.processExitObserved=true;current.outputPersistenceVerified=persisted;
    current.stdoutTruncated=state.stdoutTruncated;current.stderrTruncated=state.stderrTruncated;
    const intent=terminationIntents.get(runId);
    if(transportError||!persisted)current.dispatchPhase="recovery_required";
    await finalizeRun(current,transportError||!persisted?"failed":intent?.status??(code===0?"succeeded":"failed"),code,
      transportError||!persisted?"process_outcome_unverified":intent?.reason??(code===0?null:"process_exit"));
  })().catch(()=>{/* preserve nonterminal recovery record */});
  const timer=setTimeout(()=>{
    void(async()=>{
      const current=await readRunState(state.workspacePath,runId);
      if(current&&!isTerminal(current.status))requestLocalTermination(current,"timed_out","runtime_limit_exceeded");
    })().catch(()=>{/* no unverified signal */});
  },resolved.timeoutMs);
  timer.unref();timeoutHandles.set(runId,timer);
  return summarizeState(state);
}

async function getPowerShellScriptStatus(policy: ConsolePolicy, workspacePath: string, runId: string): Promise<Record<string, unknown>> {
  const workspace = realWorkspace(policy, workspacePath);
  if(useIsolatedExecution(workspace))return isolatedLifecycle("status",workspace,"powershell",runId);
  const state=await requireRunState(workspace,runId);
  if(!isTerminal(state.status)){
    if(!localChild(state))return recoverySummary(state);
    if(Date.now()>=Date.parse(state.deadlineAt))requestLocalTermination(state,"timed_out","runtime_limit_exceeded");
    const intent=terminationIntents.get(runId);
    if(intent)return {...summarizeState(state),ok:false,status:"stopping",stop_reason:intent.reason,termination_confirmed:false};
  }
  return summarizeState(state);
}

async function getPowerShellScriptOutput(policy: ConsolePolicy, input: { workspacePath: string; runId: string; stdoutOffset?: number; stderrOffset?: number; limitBytes?: number }): Promise<Record<string, unknown>> {
  const workspace = realWorkspace(policy, input.workspacePath);
  if(useIsolatedExecution(workspace)){assertIsolatedOutputRange(input);return isolatedLifecycle("output",workspace,"powershell",input.runId);}
  const state = await requireRunState(workspace, input.runId);
  const limit = input.limitBytes ?? 65536;
  const stdout = await readOutputChunk(state.stdoutPath, input.stdoutOffset ?? 0, limit);
  const stderr = await readOutputChunk(state.stderrPath, input.stderrOffset ?? 0, limit);
  return { ok: true, run_id: state.runId, status: state.status, stdout: stdout.text, stderr: stderr.text, stdout_offset: stdout.offset, stderr_offset: stderr.offset, next_stdout_offset: stdout.nextOffset, next_stderr_offset: stderr.nextOffset, stdout_eof: stdout.nextOffset >= stdout.totalBytes, stderr_eof: stderr.nextOffset >= stderr.totalBytes, stdout_truncated: state.stdoutTruncated, stderr_truncated: state.stderrTruncated };
}

async function stopPowerShellScript(policy: ConsolePolicy, workspacePath: string, runId: string, confirmStop: boolean | undefined): Promise<Record<string, unknown>> {
  if (confirmStop !== true) throw new Error("PowerShell script stop requires confirmStop=true.");
  const workspace = realWorkspace(policy, workspacePath);
  if(useIsolatedExecution(workspace))return isolatedLifecycle("cancel",workspace,"powershell",runId);
  const state=await requireRunState(workspace,runId);
  if(isTerminal(state.status))return {...summarizeState(state),already_terminal:true,termination_confirmed:false};
  if(!localChild(state))return {...recoverySummary(state),already_terminal:false};
  requestLocalTermination(state,"stopped","requested");
  for(let i=0;i<60;i++){
    const current=await requireRunState(workspace,runId);
    if(isTerminal(current.status))return {...summarizeState(current),already_terminal:false,termination_confirmed:false};
    await new Promise(resolve=>setTimeout(resolve,25));
  }
  return {...summarizeState(state),ok:false,status:"stopping",termination_confirmed:false,recovery_required:true,already_terminal:false};
}

async function runPowerShellScript(policy: ConsolePolicy, workspacePath: string, scriptPathInput: string, scriptArgumentsInput: string[] | undefined, executableInput: Executable | undefined, timeoutMsInput: number | undefined, confirmRun: boolean | undefined): Promise<Record<string, unknown>> {
  if (confirmRun !== true) throw new Error("PowerShell script execution requires confirmRun=true.");
  const resolved = resolveScript(policy, workspacePath, scriptPathInput, scriptArgumentsInput, executableInput, timeoutMsInput);
  const args = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", resolved.resolvedScriptPath, ...resolved.scriptArguments];
  const result = await runSupervisedCommand(resolved.workspaceRealPath, resolved.executable, args, resolved.timeoutMs, 4 * 1024 * 1024);
  const stdout = truncateOutput(sanitizeText(result.stdout), 24000);
  const stderr = truncateOutput(sanitizeText(result.stderr), 24000);
  return { ok: result.exitCode === 0, status: result.exitCode === 0 ? "POWERSHELL_SCRIPT_COMPLETED" : "POWERSHELL_SCRIPT_FAILED", mode: "guarded-repository-powershell-script-runner", executable: resolved.executable, cwd: resolved.workspaceRealPath, script_path: resolved.resolvedScriptPath, script_relative_path: resolved.scriptPath, arguments: resolved.scriptArguments, allowed_script_roots: allowedScriptRoots, exitCode: result.exitCode, timeoutMs: resolved.timeoutMs, stdout: stdout.text, stdoutTruncated: stdout.truncated, stderr: stderr.text, stderrTruncated: stderr.truncated };
}

function resolveScript(policy: ConsolePolicy, workspacePath: string, scriptPathInput: string, scriptArgumentsInput: string[] | undefined, executableInput: Executable | undefined, timeoutMsInput: number | undefined) {
  const workspace = assertAllowedRoot(workspacePath, policy.allowedRoots);
  const workspaceRealPath = realpathSync(workspace);
  assertManagedExecutionAdmission(workspaceRealPath, "pwsh");
  const scriptPath = normalizeRepoPath(scriptPathInput);
  const firstSegment = scriptPath.split("/")[0]?.toLowerCase();
  if (!allowedScriptRoots.includes(firstSegment as (typeof allowedScriptRoots)[number])) throw new Error(`PowerShell scripts may run only from: ${allowedScriptRoots.join(", ")}.`);
  if (path.posix.extname(scriptPath).toLowerCase() !== ".ps1") throw new Error("scriptPath must reference a .ps1 file.");
  const candidatePath = path.resolve(workspace, ...scriptPath.split("/"));
  if (!existsSync(candidatePath) || !statSync(candidatePath).isFile()) throw new Error(`PowerShell script was not found: ${scriptPath}`);
  const resolvedScriptPath = realpathSync(candidatePath);
  if (!isWithinRoot(resolvedScriptPath, workspaceRealPath)) throw new Error("Resolved script path escapes the workspace.");
  const scriptArguments = (scriptArgumentsInput ?? []).map((argument) => { if (argument.includes("\0")) throw new Error("PowerShell script arguments must not contain null bytes."); return argument; });
  return { workspaceRealPath, scriptPath, resolvedScriptPath, scriptArguments, executable: executableInput ?? "pwsh", timeoutMs: clampTimeout(timeoutMsInput) };
}

function realWorkspace(policy: ConsolePolicy, workspacePath: string): string { return realpathSync(assertAllowedRoot(workspacePath, policy.allowedRoots)); }
function getRunsRoot(workspace: string): string { return path.join(workspace, ".console-mcp", "powershell-script-run"); }
function getRunDir(workspace: string, runId: string): string { if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(runId))throw new Error("POWERSHELL_RUN_ID_INVALID");return path.join(getRunsRoot(workspace),runId); }
function getStatePath(workspace: string, runId: string): string { return path.join(getRunDir(workspace, runId), "state.json"); }

async function writeRunState(workspace: string, state: PowerShellRunState): Promise<void> {
  const statePath = getStatePath(workspace, state.runId);
  await ensureRunDirectory(path.dirname(statePath));
  await atomicRunWrite(statePath,JSON.stringify(state,null,2)+"\n");
}

async function readRunState(workspace:string,runId:string):Promise<PowerShellRunState|null>{
  const file=getStatePath(workspace,runId),dir=getRunDir(workspace,runId);
  for(let attempt=0;attempt<5;attempt++){
    try{
      const state=JSON.parse((await readRunFile(file,4194304)).toString("utf8")) as PowerShellRunState;
      if(!state||state.schemaVersion!==1||state.runId!==runId||state.workspacePath!==workspace||
        state.stdoutPath!==path.join(dir,"stdout.log")||state.stderrPath!==path.join(dir,"stderr.log")||
        !["running","stopping",...terminalStatuses].includes(state.status))throw new Error("POWERSHELL_RUN_STATE_IDENTITY_MISMATCH");
      return state;
    }catch(error){
      const missing=(error as NodeJS.ErrnoException).code==="ENOENT";
      const drift=error instanceof Error&&["ASYNC_FILE_CUSTODY","ASYNC_RECORD_DRIFT"].includes(error.message);
      if(!missing&&!drift)throw error;
      if(attempt===4){if(missing&&!existsSync(file))return null;throw error;}
      await new Promise(resolve=>setTimeout(resolve,10));
    }
  }
  throw new Error("POWERSHELL_RUN_STATE_UNAVAILABLE");
}

async function requireRunState(workspace: string, runId: string): Promise<PowerShellRunState> {
  const state = await readRunState(workspace, runId);
  if (!state) throw new Error(`PowerShell run was not found: ${runId}`);
  if (realpathSync(state.workspacePath) !== workspace) throw new Error("PowerShell run workspace mismatch.");
  return state;
}

async function readAllRunStates(workspace: string): Promise<PowerShellRunState[]> {
  const root = getRunsRoot(workspace);
  if (!existsSync(root)) return [];
  const states = await Promise.all((await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => readRunState(workspace, entry.name)));
  return states.filter((state): state is PowerShellRunState => state !== null);
}

async function captureBoundedOutput(stream:NodeJS.ReadableStream|null,outputPath:string,state:PowerShellRunState,channel:"stdout"|"stderr"):Promise<boolean>{
  const byteKey=channel==="stdout"?"stdoutBytes":"stderrBytes";
  const truncatedKey=channel==="stdout"?"stdoutTruncated":"stderrTruncated";
  let verified=true,fd:Awaited<ReturnType<typeof openRunFile>>|undefined;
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

async function finalizeRun(state: PowerShellRunState, status: TerminalStatus, exitCode: number | null, stopReason: string | null): Promise<void> {
  if (isTerminal(state.status)) return;
  refreshOutputMetadata(state);
  state.status = status;
  state.exitCode = exitCode;
  state.stopReason = stopReason;
  state.finishedAt = new Date().toISOString();
  await writeRunState(state.workspacePath, state);
  activeRuns.delete(state.runId);localBindings.delete(state.runId);terminationIntents.delete(state.runId);
  const timer = timeoutHandles.get(state.runId);
  if (timer) clearTimeout(timer);
  timeoutHandles.delete(state.runId);
}

function refreshOutputMetadata(state:PowerShellRunState):void{
  for(const [file,key] of [[state.stdoutPath,"stdoutBytes"],[state.stderrPath,"stderrBytes"]] as const){
    const st=lstatSync(file);if(!st.isFile()||st.nlink!==1||st.size>maxOutputBytes)throw new Error("POWERSHELL_OUTPUT_CUSTODY");
    state[key]=st.size;
  }
}
function localChild(state:PowerShellRunState):ChildProcess|undefined{
  const binding=localBindings.get(state.runId),child=activeRuns.get(state.runId);
  return binding&&child&&binding.workspace===state.workspacePath&&binding.pid===state.pid&&child.pid===state.pid?child:undefined;
}
function requestLocalTermination(state:PowerShellRunState,status:"stopped"|"timed_out",reason:string):void{
  const child=localChild(state);
  if(!child||terminationIntents.has(state.runId)||child.exitCode!==null||child.signalCode!==null)return;
  terminationIntents.set(state.runId,{status,reason});
  try{child.kill("SIGTERM");}catch{/* no terminal claim without close */}
}
function recoverySummary(state:PowerShellRunState):Record<string,unknown>{
  return {...summarizeState(state),ok:false,recovery_required:true,retry_safe:false,termination_confirmed:false,stop_reason:"process_recovery_required"};
}
async function readOutputChunk(filePath:string,offset:number,limit:number):Promise<{text:string;offset:number;nextOffset:number;totalBytes:number}>{
  const out=await readRunOutput(filePath,offset,limit);
  return {text:sanitizeText(out.bytes.toString("utf8")),offset:out.offset,nextOffset:out.nextOffset,totalBytes:out.totalBytes};
}

function summarizeState(state: PowerShellRunState): Record<string, unknown> {
  return { ok: state.status === "running" || (state.status === "succeeded" && state.processExitObserved===true && state.outputPersistenceVerified===true), process_exit_observed:state.processExitObserved===true, output_persistence_verified:state.outputPersistenceVerified===true, descendant_tree_termination_verified:false, termination_confirmed:false, dispatch_phase:state.dispatchPhase??null, run_id: state.runId, status: state.status, pid: state.pid, workspace_path: state.workspacePath, script_relative_path: state.scriptRelativePath, started_at: state.startedAt, deadline_at: state.deadlineAt, finished_at: state.finishedAt, duration_ms: (state.finishedAt ? Date.parse(state.finishedAt) : Date.now()) - Date.parse(state.startedAt), exit_code: state.exitCode, stop_reason: state.stopReason, stdout_bytes: state.stdoutBytes, stderr_bytes: state.stderrBytes, stdout_truncated: state.stdoutTruncated, stderr_truncated: state.stderrTruncated, max_output_bytes_per_stream: maxOutputBytes, max_concurrent_runs: maxConcurrentRuns, retention_ms: retentionMs };
}

function isTerminal(status: RunStatus): status is TerminalStatus { return terminalStatuses.includes(status as TerminalStatus); }
function clampTimeout(value: number | undefined): number { if (!Number.isFinite(value ?? Number.NaN)) return 300000; return Math.max(1000, Math.min(1800000, Math.trunc(value as number))); }

function resolvePowerShellExecutable(executable: Executable): string {
  if (process.platform !== "win32") {
    if (executable !== "pwsh") throw new Error("Windows PowerShell is unavailable on Linux; use pwsh.");
    return resolveCommandExecutable("pwsh").replaceAll('"', "");
  }
  if (executable === "powershell") {
    const systemPowerShell = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (existsSync(systemPowerShell)) return systemPowerShell;
  }

  const resolved = resolveCommandExecutable(executable).replaceAll("\"", "");
  if (path.extname(resolved).toLowerCase() !== ".exe") {
    throw new Error(`PowerShell executable must resolve to a native .exe, received: ${resolved}`);
  }
  return resolved;
}

async function waitForSpawn(child: ChildProcess): Promise<void> {
  if (child.pid && child.pid > 0) return;
  await new Promise<void>((resolve, reject) => {
    child.once("spawn", resolve);
    child.once("error", reject);
  });
}
