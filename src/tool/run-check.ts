import { linuxSiteConfig } from "../Policy/LinuxSiteConfig.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { existsSync, lstatSync, realpathSync, readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import type { AllowedCheck, ConsolePolicy } from "../Policy/ConsolePolicy.js";
import { assertAllowedRoot } from "../Policy/PathGuard.js";
import { runNamedCheck, sanitizeText } from "../Infrastructure/Process/ProcessRuntime.js";
import { useIsolatedExecution, startIsolatedExecution, isolatedLifecycle, assertIsolatedOutputRange } from "../Infrastructure/Process/IsolatedExecutionClient.js";
import { getAsyncCommandRunOutput, getAsyncCommandRunStatus, stopAsyncCommandRun } from "../Infrastructure/Process/AsyncCommandRun.js";
import { buildRepositoryExecutionFingerprint } from "../Infrastructure/Process/RepositoryExecutionFingerprint.js";
import { startRepositoryWorkerCommand } from "../Infrastructure/Process/RepositoryWorkerHost.js";
import { resolveRepositoryScopeWithBinding } from "../service/repository-binding.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult, truncateText } from "./common.js";

export function registerRunCheckTool(server: McpServer, policy: ConsolePolicy, baseDir: string, authConfig: ConsoleAuthConfig): void {
  const registration = buildConsoleToolRegistration(authConfig);
  const mutationRegistration = buildConsoleMutationToolRegistration(authConfig);
  server.registerTool(
    "read_.repo.gate.check.run",
    {
      description: "Run a named check from policy/allowed-check.json only.",
      inputSchema: z.object({ workspacePath: z.string().min(1), checkName: z.string().min(1) }).strict(),
      ...registration,
    },
    async ({ workspacePath, checkName }) => textResult(await executeNamedCheck(policy, baseDir, workspacePath, checkName))
  );

  server.registerTool(
    "write.repo.gate.check.start",
    {
      description: "Start a named allowed check asynchronously and return a durable run ID immediately.",
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        checkName: z.string().min(1),
        timeoutMs: z.number().int().min(1000).max(1800000).optional(),
        approvalId: z.string().uuid().optional(),
      }).strict(),
      ...mutationRegistration,
    },
    async ({ workspacePath, checkName, timeoutMs, approvalId }) => textResult(await startNamedCheck(policy, baseDir, workspacePath, checkName, timeoutMs, approvalId))
  );

  server.registerTool(
    "read_.repo.gate.check.status",
    {
      description: "Read lifecycle status for an asynchronous named check run.",
      inputSchema: z.object({ workspacePath: z.string().min(1), runId: z.string().uuid() }).strict(),
      ...registration,
    },
    async ({ workspacePath, runId }) => { const w=assertAllowedRoot(workspacePath, policy.allowedRoots); return textResult(useIsolatedExecution(w) ? await isolatedLifecycle("status",w,"gate-check",runId) : await getAsyncCommandRunStatus(w,runId)); }
  );

  server.registerTool(
    "read_.repo.gate.check.output",
    {
      description: "Read incremental stdout/stderr for an asynchronous named check run.",
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        runId: z.string().uuid(),
        stdoutOffset: z.number().int().min(0).optional(),
        stderrOffset: z.number().int().min(0).optional(),
        limitBytes: z.number().int().min(1024).max(262144).optional(),
      }).strict(),
      ...registration,
    },
    async (input) => { const w=assertAllowedRoot(input.workspacePath, policy.allowedRoots); if(useIsolatedExecution(w)){assertIsolatedOutputRange(input);return textResult(await isolatedLifecycle("output",w,"gate-check",input.runId));}return textResult(await getAsyncCommandRunOutput({...input,workspacePath:w})); }
  );

  server.registerTool(
    "write.repo.gate.check.stop",
    {
      description: "Stop an asynchronous named check run.",
      inputSchema: z.object({ workspacePath: z.string().min(1), runId: z.string().uuid(), confirmStop: z.boolean().default(false) }).strict(),
      ...mutationRegistration,
    },
    async ({ workspacePath, runId, confirmStop }) => { const w=assertAllowedRoot(workspacePath,policy.allowedRoots); if(useIsolatedExecution(w)){if(confirmStop!==true)throw new Error("Async command stop requires confirmStop=true.");return textResult(await isolatedLifecycle("cancel",w,"gate-check",runId));} return textResult(await stopAsyncCommandRun(w,runId,confirmStop)); }
  );
}

export async function executeNamedCheck(policy: ConsolePolicy, baseDir: string, workspacePath: string, checkName: string): Promise<Record<string, unknown>> {
  const workspace = assertAllowedRoot(workspacePath, policy.allowedRoots);
  const check = await resolveCheckDefinition(policy, baseDir, workspace, checkName);

  if (!check) {
    throw new Error(`Unknown check name: ${checkName}`);
  }

  const result = await runNamedCheck(baseDir, checkName, workspace, check);
  const stdout = truncateText(sanitizeText(result.stdout), 12000);
  const stderr = truncateText(sanitizeText(result.stderr), 12000);

  const targetCapabilityMissing = isTargetCapabilityMissing(checkName, stderr.text);
  const ok = result.exitCode === 0 || targetCapabilityMissing;

  return {
    ok,
    status: targetCapabilityMissing ? "SKIPPED" : result.exitCode === 0 ? "PASS" : "FAIL",
    classification: targetCapabilityMissing ? "TARGET_CAPABILITY_MISSING" : result.exitCode === 0 ? "PASSED" : "CHECK_FAILED",
    gate_effect: targetCapabilityMissing ? "NEUTRAL" : result.exitCode === 0 ? "PASS" : "BLOCKING",
    check_name: checkName,
    command: [result.command, ...result.args].join(" "),
    cwd: result.cwd,
    exit_code: result.exitCode,
    signal: result.signal,
    duration_ms: result.durationMs,
    stdout: stdout.text,
    stdout_truncated: stdout.truncated,
    stderr: stderr.text,
    stderr_truncated: stderr.truncated,
    transcript_path: result.transcriptPath,
  };
}

async function startNamedCheck(policy: ConsolePolicy, baseDir: string, workspacePath: string, checkName: string, timeoutMs?: number, approvalId?: string): Promise<Record<string, unknown>> {
  const workspace = assertAllowedRoot(workspacePath, policy.allowedRoots);
  if(checkName==="messaging.phpunit.catalog"){
    if(!useIsolatedExecution(workspace)||workspace!==linuxSiteConfig()?.messagingRoot)throw new Error("ISOLATED_CATALOG_SCOPE_REQUIRED");
    return startIsolatedExecution(workspace,"gate-check",checkName,timeoutMs??120000,approvalId);
  }
  const check = await resolveCheckDefinition(policy, baseDir, workspace, checkName);
  if (!check) {
    throw new Error(`Unknown check name: ${checkName}`);
  }
  if(useIsolatedExecution(workspace)){
    // The separate isolated executor resolves its own policy by ID. It has
    // not been qualified to consume the runtime-bound scanner assets.
    if (isScannerCheck(checkName)) throw new Error("SCANNER_ISOLATED_SOURCE_BINDING_UNQUALIFIED");
    return startIsolatedExecution(workspace,"gate-check",checkName,timeoutMs ?? check.timeoutMs ?? policy.allowedChecks.defaultTimeoutMs,approvalId);
  }
  const scope = await resolveRepositoryScopeWithBinding(policy, { workspacePath: workspace });
  const operationInputs = {
    operation: "repo.gate.check",
    checkName,
    command: check.command,
    args: check.args,
    timeoutMs: timeoutMs ?? check.timeoutMs ?? policy.allowedChecks.defaultTimeoutMs,
    ...(isScannerCheck(checkName) ? { runtimeAssetSha256: check.runtimeAssetSha256 } : {}),
  };
  const repositoryFingerprint = await buildRepositoryExecutionFingerprint(workspace, operationInputs);

  return {
    check_name: checkName,
    ...(await startRepositoryWorkerCommand(scope, {
      workspacePath: workspace,
      command: check.command,
      args: check.args,
      timeoutMs: operationInputs.timeoutMs,
      kind: `gate-check:${checkName}`,
      dedupe: {
        operationKey: JSON.stringify(operationInputs),
        repositoryFingerprint,
        reuseSuccessful: !isScannerCheck(checkName),
        recentResultTtlMs: 10 * 60 * 1000,
      },
    })),
  };
}

function isScannerCheck(name: string): boolean {
  return name === "security_static_scan" || name === "security_fleet_scan";
}

/** Fixed scanner IDs bind only their release-local assets, never target scripts.
 * The runtime root/policy are selected by the existing deployment authority.
 * Hash checks complement that custody; they are not a replacement for sealing.
 */
function bindScannerCheck(baseDir: string, workspace: string, name: string, check: AllowedCheck): AllowedCheck {
  const single = "tool/security-scan.ps1";
  const fleet = "tool/security-scan-fleet.ps1";
  const entry = name === "security_static_scan" ? single : fleet;
  const members = name === "security_static_scan" ? [single] : [single, fleet];
  const prefix = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", entry];
  const pins = check.runtimeAssetSha256;
  if (check.command !== "pwsh" || check.cwdMode !== "workspaceRoot" ||
      JSON.stringify(check.args) !== JSON.stringify(prefix) || !pins ||
      Object.keys(pins).sort().join("\n") !== [...members].sort().join("\n")) {
    throw new Error("SCANNER_RUNTIME_POLICY_INVALID");
  }
  if (!path.isAbsolute(baseDir) || !path.isAbsolute(workspace)) throw new Error("SCANNER_RUNTIME_ROOT_INVALID");
  const root = realpathSync(baseDir);
  const folder = path.join(root, "tool");
  const folderStat = lstatSync(folder);
  if (!folderStat.isDirectory() || folderStat.isSymbolicLink() || realpathSync(folder) !== folder)
    throw new Error("SCANNER_RUNTIME_ASSET_UNSAFE");
  for (const relative of members) {
    const file = path.join(root, relative);
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || realpathSync(file) !== file)
      throw new Error("SCANNER_RUNTIME_ASSET_UNSAFE");
    const expected = pins[relative];
    if (!/^[a-f0-9]{64}$/.test(expected) || createHash("sha256").update(readFileSync(file)).digest("hex") !== expected)
      throw new Error("SCANNER_RUNTIME_ASSET_DRIFT");
  }
  return { ...check, args: [...prefix.slice(0, -1), path.join(root, entry),
    name === "security_static_scan" ? "-Repository" : "-Root", workspace] };
}

export async function resolveCheckDefinition(policy: ConsolePolicy, baseDir: string, workspace: string, checkName: string): Promise<AllowedCheck | null> {
  const direct = policy.allowedChecks.checks[checkName];
  if (direct) {
    return isScannerCheck(checkName) ? bindScannerCheck(baseDir, workspace, checkName, direct) : direct;
  }
  // A missing scanner policy must not fall through to a target Composer script.
  if (isScannerCheck(checkName)) throw new Error("SCANNER_RUNTIME_POLICY_INVALID");

  if (!isSafeComposerScriptName(checkName)) {
    return null;
  }

  const composerPath = path.join(workspace, "composer.json");
  if (!existsSync(composerPath)) {
    return null;
  }

  try {
    const parsed = JSON.parse(await readFile(composerPath, "utf8")) as { scripts?: Record<string, unknown> };
    if (!parsed.scripts || typeof parsed.scripts !== "object" || Array.isArray(parsed.scripts)) {
      return null;
    }

    if (!(checkName in parsed.scripts)) {
      return null;
    }
  } catch {
    return null;
  }

  return {
    command: "composer",
    args: ["run-script", checkName],
    cwdMode: "workspaceRoot",
    timeoutMs: policy.allowedChecks.defaultTimeoutMs,
  };
}

function isSafeComposerScriptName(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9:._-]{0,120}$/.test(name);
}

function isTargetCapabilityMissing(checkName: string, stderr: string): boolean {
  if (!checkName.includes(".composer.script.")) {
    return false;
  }

  return /Script \"[^\"]+\" is not defined in this package/i.test(stderr);
}

