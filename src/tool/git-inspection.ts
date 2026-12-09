import { registerGitRemoteAddDraft } from "./infrastructure-rc-git-remote-draft.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { buildSafeEnv, resolveCommandInvocation } from "../Infrastructure/Process/ProcessRuntime.js";
import { assertManagedExecutionAdmission } from "../Infrastructure/Process/ManagedExecutionAdmission.js";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import { assertAllowedRoot } from "../Policy/PathGuard.js";
import { buildWorkspaceUmbrellaWarning, assertNotWorkspaceUmbrellaRoot, isWorkspaceUmbrellaRoot } from "../Application/CodeMemory/CodeMemoryScope.js";
import { normalizeRepoPath, runSupervisedCommand, truncateOutput } from "../Infrastructure/Process/SupervisedCommand.js";
import { admitNewOwnerRepository, prepareNewPrivateGitDirectory, assertPrivateGitDirectory, isOwnerManagedGitPath, nativeGitArguments } from "../Infrastructure/Process/GitOwnershipContract.js";
import { requireRepositoryOwnerActor } from "../Infrastructure/Process/RepositoryMutationContract.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult } from "./common.js";

const outputLimit = 30000;
const protectedPushBranches = new Set(["main"]);
const fullyProtectedLocalBranches = new Set(["main"]);
const defaultRemoteName = "origin";

export function registerGitInspectionTools(server: McpServer, policy: ConsolePolicy, authConfig: ConsoleAuthConfig): void {
  const registration = buildConsoleToolRegistration(authConfig);
  const mutationRegistration = buildConsoleMutationToolRegistration(authConfig);

  registerGitDiffTool(server, policy, registration, "read_.repo.git.diff", "Show git diff for a workspace, optionally limited to one repository path.");
  registerGitDiffStatTool(server, policy, registration, "read_.repo.git.diff.stat", "Show git diff --stat for a workspace.");
  registerGitGrepTool(server, policy, registration, "read_.repo.git.grep", "Run git grep with an optional repository pathspec.");
  registerGitLogFileTool(server, policy, registration, "read_.repo.git.file.log", "Show recent git log entries for a repository file.");
  registerGitReflogSearchTool(server, policy, registration, "read_.repo.git.reflog.search", "Search recent git reflog entries for a text fragment.");
  registerGitShowFileTool(server, policy, registration, "read_.repo.git.file.show", "Show file content from a specific git commit using commit:path syntax.");
  registerGitInitTool(server, policy, mutationRegistration, "write.repo.git.init", "Initialize Git in an existing workspace directory under the allowed root.");
  registerGitCommitTool(server, policy, mutationRegistration, "write.repo.git.commit.signed", "Stage explicit repository files and create a signed git commit with the provided message.");
  registerGitBranchCreateTool(server, policy, mutationRegistration, "write.repo.git.branch.create", "Create a guarded checkpoint branch at an explicit start point.");
  registerGitBranchSwitchTool(server, policy, mutationRegistration, "write.repo.git.branch.switch", "Create and switch to a guarded feature branch, switch to an existing safe local branch including master, or explicitly realign existing local master to origin/master after preservation checks by using startPoint=origin/master.");
  registerGitRebaseTool(server, policy, mutationRegistration, "write.repo.git.rebase", "Run a guarded Git rebase lifecycle action: start, continue, abort, or skip.");
  registerGitMergeTool(server, policy, mutationRegistration, "write.repo.git.merge.reviewed", "Guarded two-parent Git merge with exact SHA checks, explicit conflict review, and no automatic resolution.");
  registerGitStageTool(server, policy, mutationRegistration, "write.repo.git.stage", "Stage only explicitly listed repository file paths.");
  registerGitUntrackTool(server, policy, mutationRegistration, "write.repo.git.untrack", "Remove explicit repository paths from the Git index while preserving working-tree content.");
  registerGitCheckoutFileTool(server, policy, mutationRegistration, "write.repo.git.checkout.file", "Resolve one conflicted file using Git ours or theirs after semantic analysis.");
  registerGitBranchStatusTool(server, policy, registration, "read_.repo.git.branch.status", "Inspect current Git branch, upstream, cleanliness, and ahead/behind status.");
  registerGitRemoteSummaryTool(server, policy, registration, "read_.repo.git.remote.summary", "Inspect Git remotes and current branch upstream mapping.");
  registerGitSyncPlanTool(server, policy, registration, "read_.repo.git.sync.plan", "Plan the safest Git synchronization action without mutating repository state.");
  registerGitRemoteAddDraft(server, policy, authConfig);
  registerGitFetchTool(server, policy, mutationRegistration, "write.repo.git.fetch", "Run guarded git fetch for the selected remote after confirmation.");
  registerGitPullFastForwardOnlyTool(server, policy, mutationRegistration, "write.repo.git.pull.ff.only", "Run guarded git pull --ff-only for the current branch after confirmation.");
  registerGitArchiveRefPushTool(server, policy, authConfig);
  registerGitPushCurrentTool(server, policy, mutationRegistration, "write.repo.git.push.current.branch", "Push the currently checked-out Git branch to its configured upstream after confirmation.");
  registerGitPushCurrentTool(server, policy, mutationRegistration, "write.repo.git.push.current", "Compatibility alias: push the currently checked-out branch to its configured upstream after confirmation.");
  registerGitPushNamedBranchTool(server, policy, authConfig);
  registerGitPushCurrentSetUpstreamTool(server, policy, mutationRegistration, "write.repo.git.push.current.set.upstream", "Push the current branch to origin HEAD and set upstream after confirmation.");
  registerGitSafeDirectoryAddTool(server, policy, mutationRegistration, "write.repo.git.safe.directory.add", "Add one existing repository under the allowed workspace root to Git global safe.directory after confirmation.");

}

function registerGitSafeDirectoryAddTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), confirmAdd: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, confirmAdd }) => textResult(await gitSafeDirectoryAdd(policy, workspacePath, Boolean(confirmAdd)))
  );
}

async function gitSafeDirectoryAdd(policy: ConsolePolicy, workspacePath: string, confirmAdd: boolean): Promise<Record<string, unknown>> {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  assertNotWorkspaceUmbrellaRoot(policy, cwd, "git.safe.directory.add");
  if (isOwnerManagedGitPath(cwd)) return { ok: false, status: "GIT_PERSISTENT_TRUST_DISABLED", cwd, remediation: "Use native owner runtime or reviewed ownership migration." };

  if (!existsSync(path.join(cwd, ".git"))) {
    return { ok: false, status: "GIT_SAFE_DIRECTORY_REPOSITORY_REQUIRED", cwd };
  }

  const readSafeDirectories = async (): Promise<string[]> => {
    const result = await runSupervisedCommand(cwd, "git", ["config", "--global", "--get-all", "safe.directory"], 30000, 1024 * 1024);
    if (!result.ok && result.exitCode !== 1) return [];
    return result.stdout.split(/\r?\n/).map((value) => value.trim()).filter(Boolean);
  };

  const before = await readSafeDirectories();
  if (before.includes(cwd)) {
    return { ok: true, status: "GIT_SAFE_DIRECTORY_ALREADY_CONFIGURED", cwd, safeDirectories: before };
  }

  const args = ["config", "--global", "--add", "safe.directory", cwd];
  if (!confirmAdd) {
    return {
      ok: false,
      status: "CONFIRM_GIT_SAFE_DIRECTORY_ADD_REQUIRED",
      command: ["git", ...args].join(" "),
      cwd,
      requires: { workspacePath: cwd, confirmAdd: true },
      policy: { globalConfigKey: "safe.directory", workspaceRootConfined: true, arbitraryGitConfigForbidden: true },
    };
  }

  const result = await gitDeliveryCommand(cwd, args, 30000);
  const after = await readSafeDirectories();
  const verified = result.ok === true && after.includes(cwd);
  return {
    ...result,
    ok: verified,
    status: verified ? "GIT_SAFE_DIRECTORY_ADDED" : "GIT_SAFE_DIRECTORY_ADD_VERIFICATION_FAILED",
    safeDirectories: after,
    verified,
    policy: { globalConfigKey: "safe.directory", workspaceRootConfined: true, arbitraryGitConfigForbidden: true },
  };
}

function registerGitInitTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        initialBranch: z.string().min(1).max(120).regex(/^[A-Za-z0-9._\/-]+$/).default("master"),
        dryRun: z.boolean().default(true),
        confirmInit: z.boolean().default(false),
      }).strict(),
      ...registration,
    },
    async ({ workspacePath, initialBranch, dryRun, confirmInit }) => textResult(await gitInitExistingWorkspace(policy, workspacePath, initialBranch, Boolean(dryRun), Boolean(confirmInit)))
  );
}

export async function gitInitExistingWorkspace(policy: ConsolePolicy, workspacePath: string, initialBranch: string, dryRun: boolean, confirmInit: boolean): Promise<Record<string, unknown>> {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  assertNotWorkspaceUmbrellaRoot(policy, cwd, "git.init");
  const normalizedBranch = initialBranch.trim();
  let managed: boolean;
  try { managed = requireRepositoryOwnerActor(cwd); }
  catch (error) { return { ok: false, status: error instanceof Error ? error.message : "GIT_OWNER_EXECUTION_REQUIRED", cwd }; }
  if (managed) {
    try { admitNewOwnerRepository(cwd, false); }
    catch (error) { return { ok: false, status: error instanceof Error ? error.message : "GIT_OWNER_ADMISSION_FAILED", cwd }; }
  } else {
    const workspaceStat = await import("node:fs/promises").then(({ stat }) => stat(cwd));
    if (!workspaceStat.isDirectory()) throw new Error(`Workspace path is not a directory: ${cwd}`);
  }
  if (existsSync(path.join(cwd, ".git"))) {
    if (managed) { try { assertPrivateGitDirectory(path.join(cwd, ".git")); } catch (error) { return { ok: false, status: error instanceof Error ? error.message : "GIT_METADATA_PRIVATE_REQUIRED", cwd }; } }
    if (managed) {
      const sharing = await runSupervisedCommand(cwd, "git", ["config", "--local", "--get", "core.sharedRepository"], 15000, 1024 * 1024);
      if (!sharing.ok || sharing.stdout.trim() !== "0") return { ok: false, status: "GIT_SHARED_METADATA_POLICY_REQUIRED", cwd };
    }
    const probe = await runSupervisedCommand(cwd, "git", ["rev-parse", "--show-toplevel"], 15000, 1024 * 1024);
    if (!probe.ok || path.resolve(probe.stdout.trim()) !== path.resolve(cwd)) return { ok: false, status: "GIT_EXISTING_REPOSITORY_UNSAFE", cwd };
    return { ok: true, status: "GIT_ALREADY_INITIALIZED", cwd, initialBranch: normalizedBranch, initialized: false };
  }

  const args = managed ? ["init", "--template=", "--shared=umask", "-b", normalizedBranch] : ["init", "-b", normalizedBranch];
  if (dryRun) return { ok: true, status: "GIT_INIT_DRY_RUN", dryRun: true, command: ["git", ...args].join(" "), cwd, initialBranch: normalizedBranch };
  if (!confirmInit) return { ok: false, status: "CONFIRM_GIT_INIT_REQUIRED", dryRun: false, command: ["git", ...args].join(" "), cwd, requires: { workspacePath: cwd, initialBranch: normalizedBranch, dryRun: false, confirmInit: true } };

  if (managed) {
    try { prepareNewPrivateGitDirectory(cwd); }
    catch (error) { return { ok: false, status: error instanceof Error ? error.message : "GIT_OWNER_ADMISSION_FAILED", cwd }; }
  }
  const result = await gitDeliveryCommand(cwd, args, 30000);
  if (managed && result.ok === true) {
    try { assertPrivateGitDirectory(path.join(cwd, ".git")); } catch { return { ok: false, status: "GIT_INIT_POSTCONDITION_FAILED", cwd }; }
    const privateSharing = await runSupervisedCommand(cwd, "git", ["config", "--local", "core.sharedRepository", "0"], 15000, 1024 * 1024);
    const sharing = await runSupervisedCommand(cwd, "git", ["config", "--local", "--get", "core.sharedRepository"], 15000, 1024 * 1024);
    if (!privateSharing.ok || !sharing.ok || sharing.stdout.trim() !== "0") return { ok: false, status: "GIT_SHARED_METADATA_POLICY_REQUIRED", cwd };
    const probe = await runSupervisedCommand(cwd, "git", ["rev-parse", "--show-toplevel"], 15000, 1024 * 1024);
    if (!probe.ok || path.resolve(probe.stdout.trim()) !== path.resolve(cwd)) return { ok: false, status: "GIT_INIT_POSTCONDITION_FAILED", cwd };
  }
  return { ...result, status: result.ok === true ? "GIT_INITIALIZED" : "GIT_INIT_FAILED", initialized: result.ok === true, initialBranch: normalizedBranch };
}

function buildDiffArgs(filePath: string | undefined, cached: boolean): string[] {
  const args = cached ? ["diff", "--cached"] : ["diff"];
  if (filePath) {
    args.push("--", normalizeRepoPath(filePath));
  }

  return args;
}

function buildGrepArgs(pattern: string, filePath: string | undefined, maxMatches: number | undefined): string[] {
  const args = ["grep", "-n", "-I", "--full-name", "-m", String(Math.min(maxMatches ?? 100, 500)), "--", pattern];
  if (filePath) {
    args.push(normalizeRepoPath(filePath));
  }

  return args;
}

function registerGitDiffTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), filePath: z.string().min(1).optional(), cached: z.boolean().optional() }).strict(),
      ...registration,
    },
    async ({ workspacePath, filePath, cached }) => textResult(await gitText(policy, workspacePath, buildDiffArgs(filePath, Boolean(cached))))
  );
}

function registerGitDiffStatTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), cached: z.boolean().optional() }).strict(),
      ...registration,
    },
    async ({ workspacePath, cached }) => textResult(await gitText(policy, workspacePath, Boolean(cached) ? ["diff", "--cached", "--stat"] : ["diff", "--stat"]))
  );
}

function registerGitGrepTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), pattern: z.string().min(1), filePath: z.string().min(1).optional(), maxMatches: z.number().int().positive().max(500).optional() }).strict(),
      ...registration,
    },
    async ({ workspacePath, pattern, filePath, maxMatches }) => textResult(await gitText(policy, workspacePath, buildGrepArgs(pattern, filePath, maxMatches)))
  );
}

function registerGitLogFileTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), filePath: z.string().min(1), maxCount: z.number().int().positive().max(100).optional() }).strict(),
      ...registration,
    },
    async ({ workspacePath, filePath, maxCount }) => textResult(await gitText(policy, workspacePath, ["log", `--max-count=${Math.min(maxCount ?? 20, 100)}`, "--oneline", "--decorate", "--", normalizeRepoPath(filePath)]))
  );
}

function registerGitShowFileTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), commit: z.string().min(1), filePath: z.string().min(1) }).strict(),
      ...registration,
    },
    async ({ workspacePath, commit, filePath }) => textResult(await gitText(policy, workspacePath, ["show", `${sanitizeCommitish(commit)}:${normalizeRepoPath(filePath)}`]))
  );
}

function registerGitReflogSearchTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), query: z.string().min(1), maxCount: z.number().int().positive().max(200).optional() }).strict(),
      ...registration,
    },
    async ({ workspacePath, query, maxCount }) => textResult(await gitReflogSearch(policy, workspacePath, query, maxCount ?? 100))
  );
}

function registerGitCommitTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        files: z.array(z.string().min(1)).min(1).max(50),
        message: z.string().min(1).max(200),
      }).strict(),
      ...registration,
    },
    async ({ workspacePath, files, message }) => textResult(await gitCommit(policy, workspacePath, files, message))
  );
}

function registerGitBranchCreateTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), branchName: z.string().min(1).max(200), startPoint: z.string().min(1).default("HEAD"), confirmCreate: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, branchName, startPoint, confirmCreate }) => textResult(await gitBranchCreate(policy, workspacePath, branchName, startPoint, Boolean(confirmCreate)))
  );
}

function registerGitBranchSwitchTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        branchName: z.string().min(1).max(200),
        create: z.boolean().default(false),
        startPoint: z.string().min(1).default("HEAD"),
        confirmSwitch: z.boolean().default(false),
      }).strict(),
      ...registration,
    },
    async ({ workspacePath, branchName, create, startPoint, confirmSwitch }) => textResult(await gitBranchSwitch(policy, workspacePath, branchName, Boolean(create), startPoint, Boolean(confirmSwitch)))
  );
}

function registerGitRebaseTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), action: z.enum(["start", "continue", "abort", "skip"]), upstream: z.string().min(1).default("origin/master"), confirmRebase: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, action, upstream, confirmRebase }) => textResult(await gitRebase(policy, workspacePath, action, upstream, Boolean(confirmRebase)))
  );
}

function registerGitStageTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), files: z.array(z.string().min(1)).min(1).max(100), confirmStage: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, files, confirmStage }) => textResult(await gitStage(policy, workspacePath, files, Boolean(confirmStage)))
  );
}

function registerGitUntrackTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        paths: z.array(z.string().min(1)).min(1).max(100),
        recursive: z.boolean().default(false),
        confirmUntrack: z.boolean().default(false),
      }).strict(),
      ...registration,
    },
    async ({ workspacePath, paths, recursive, confirmUntrack }) => textResult(await gitUntrack(policy, workspacePath, paths, Boolean(recursive), Boolean(confirmUntrack)))
  );
}

function registerGitCheckoutFileTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), strategy: z.enum(["ours", "theirs"]), filePath: z.string().min(1), confirmCheckout: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, strategy, filePath, confirmCheckout }) => textResult(await gitCheckoutFile(policy, workspacePath, strategy, filePath, Boolean(confirmCheckout)))
  );
}

function registerGitBranchStatusTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1) }).strict(),
      ...registration,
    },
    async ({ workspacePath }) => textResult(await buildGitBranchStatus(policy, workspacePath))
  );
}

function registerGitRemoteSummaryTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1) }).strict(),
      ...registration,
    },
    async ({ workspacePath }) => textResult(await buildGitRemoteSummary(policy, workspacePath))
  );
}

function registerGitSyncPlanTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1) }).strict(),
      ...registration,
    },
    async ({ workspacePath }) => textResult(await buildGitSyncPlan(policy, workspacePath))
  );
}

function registerGitFetchTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), remote: z.literal(defaultRemoteName).optional(), prune: z.boolean().optional(), confirmFetch: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, remote, prune, confirmFetch }) => textResult(await gitFetch(policy, workspacePath, remote ?? defaultRemoteName, Boolean(prune), Boolean(confirmFetch)))
  );
}

function registerGitPullFastForwardOnlyTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), confirmPull: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, confirmPull }) => textResult(await gitPullFastForwardOnly(policy, workspacePath, Boolean(confirmPull)))
  );
}

function registerGitArchiveRefPushTool(server: McpServer, policy: ConsolePolicy, authConfig: ConsoleAuthConfig): void {
  server.registerTool(
    "write.repo.git.archive.ref.push",
    {
      description: "Publish an existing checkpoint ref at a verified commit to origin without switching checkout. No force push or overwrite.",
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        checkpoint: z.string().regex(/^checkpoint\/archive-[a-z0-9][a-z0-9.-]{1,120}$/),
        expectedSha: z.string().regex(/^[a-f0-9]{40}$/),
        confirmPush: z.boolean().default(false),
      }).strict(),
      ...buildConsoleMutationToolRegistration(authConfig),
    },
    async ({ workspacePath, checkpoint, expectedSha, confirmPush }) => {
      const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.archive.ref.push");
      const source = `refs/heads/${checkpoint}`;
      const target = `refs/heads/${checkpoint}`;
      const actual = await gitPlain(cwd, ["rev-parse", "--verify", source]);
      if (!actual.ok || actual.value !== expectedSha) return textResult({ ok: false, status: "ARCHIVE_REF_SHA_MISMATCH", checkpoint, expectedSha, actualSha: actual.value || null });
      const remote = await gitPlain(cwd, ["ls-remote", "--heads", defaultRemoteName, target]);
      if (!remote.ok) return textResult({ ok: false, status: "ARCHIVE_REMOTE_INSPECTION_FAILED", error: remote.stderr });
      const remoteSha = remote.value.split(/\s+/)[0] || null;
      if (remoteSha && remoteSha !== expectedSha) return textResult({ ok: false, status: "ARCHIVE_REMOTE_REF_EXISTS_DIFFERENT_SHA", checkpoint, remoteSha });
      if (!confirmPush) return textResult({ ok: false, status: "CONFIRM_ARCHIVE_REF_PUSH_REQUIRED", checkpoint, expectedSha, remoteSha, requires: { confirmPush: true } });
      if (!remoteSha) {
        const push = await gitDeliveryCommand(cwd, ["push", `--force-with-lease=${target}:`, defaultRemoteName, `${source}:${target}`], 120000);
        if (!push.ok) return textResult({ ...push, status: "ARCHIVE_REF_PUSH_FAILED" });
      }
      const verified = await gitPlain(cwd, ["ls-remote", "--heads", defaultRemoteName, target]);
      const publishedSha = verified.ok ? verified.value.split(/\s+/)[0] || null : null;
      return textResult({ ok: publishedSha === expectedSha, status: publishedSha === expectedSha ? "ARCHIVE_REF_PUBLISHED_VERIFIED" : "ARCHIVE_REF_REMOTE_VERIFICATION_FAILED", checkpoint, expectedSha, publishedSha });
    }
  );
}

function registerGitPushCurrentTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), confirmPush: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, confirmPush }) => textResult(await gitPushCurrent(policy, workspacePath, Boolean(confirmPush), false))
  );
}

function registerGitPushNamedBranchTool(server: McpServer, policy: ConsolePolicy, authConfig: ConsoleAuthConfig): void {
  server.registerTool(
    "write.repo.git.branch.push",
    {
      description: "Push an explicitly named existing local Git branch to the same named branch on origin without switching checkout. Requires exact expected commit SHA and explicit confirmation; no force push.",
      inputSchema: z.object({
        workspacePath: z.string().min(1),
        branchName: z.string().min(1).max(200).regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/),
        expectedSha: z.string().regex(/^[a-f0-9]{40}$/),
        confirmPush: z.boolean().default(false),
      }).strict(),
      ...buildConsoleMutationToolRegistration(authConfig),
    },
    async ({ workspacePath, branchName, expectedSha, confirmPush }) =>
      textResult(await gitPushNamedBranch(policy, workspacePath, branchName, expectedSha, Boolean(confirmPush)))
  );
}

async function gitPushNamedBranch(policy: ConsolePolicy, workspacePath: string, branchName: string, expectedSha: string, confirmPush: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.branch.push");
  if (branchName.includes("..") || branchName.includes("//") || branchName.endsWith("/") || branchName.endsWith(".") || branchName.endsWith(".lock") || branchName.includes("@{") || branchName.split("/").some((part) => part.startsWith("."))) {
    return { ok: false, status: "GIT_BRANCH_PUSH_INVALID_NAME", branchName };
  }
  if (branchName === "main" || branchName === "master" || protectedPushBranches.has(branchName)) {
    return { ok: false, status: "GIT_BRANCH_PUSH_PROTECTED_BRANCH", branchName };
  }
  const source = `refs/heads/${branchName}`;
  const local = await gitPlain(cwd, ["rev-parse", "--verify", source]);
  if (!local.ok || local.value !== expectedSha) {
    return { ok: false, status: "GIT_BRANCH_PUSH_SHA_MISMATCH", branchName, expectedSha, actualSha: local.ok ? local.value : null };
  }
  const remote = await gitPlain(cwd, ["ls-remote", "--heads", defaultRemoteName, source]);
  if (!remote.ok) return { ok: false, status: "GIT_BRANCH_PUSH_REMOTE_INSPECTION_FAILED", branchName, error: remote.stderr };
  const remoteSha = remote.value.split(/\s+/)[0] || null;
  if (remoteSha === expectedSha) return { ok: true, status: "GIT_BRANCH_PUSH_ALREADY_VERIFIED", branchName, publishedSha: remoteSha };
  const args = ["push", defaultRemoteName, `${source}:${source}`];
  if (!confirmPush) return { ok: false, status: "CONFIRM_GIT_BRANCH_PUSH_REQUIRED", branchName, expectedSha, remoteSha, command: ["git", ...args].join(" "), requires: { confirmPush: true } };
  const result = await gitDeliveryCommand(cwd, args, 120000);
  if (!result.ok) return { ...result, status: "GIT_BRANCH_PUSH_FAILED", branchName, expectedSha };
  const verified = await gitPlain(cwd, ["ls-remote", "--heads", defaultRemoteName, source]);
  const publishedSha = verified.ok ? verified.value.split(/\s+/)[0] || null : null;
  return { ok: publishedSha === expectedSha, status: publishedSha === expectedSha ? "GIT_BRANCH_PUSH_VERIFIED" : "GIT_BRANCH_PUSH_VERIFICATION_FAILED", branchName, expectedSha, publishedSha };
}

function registerGitPushCurrentSetUpstreamTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(
    name,
    {
      description,
      inputSchema: z.object({ workspacePath: z.string().min(1), confirmPush: z.boolean().default(false) }).strict(),
      ...registration,
    },
    async ({ workspacePath, confirmPush }) => textResult(await gitPushCurrent(policy, workspacePath, Boolean(confirmPush), true))
  );
}

async function gitText(policy: ConsolePolicy, workspacePath: string, args: string[]): Promise<Record<string, unknown>> {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);

  if (isWorkspaceUmbrellaRoot(policy, cwd)) {
    return {
      ok: false,
      status: "WORKSPACE_ROOT_IS_UMBRELLA",
      command: ["git", ...args].join(" "),
      cwd,
      exitCode: null,
      stdout: "",
      stdoutTruncated: false,
      stderr: "",
      stderrTruncated: false,
      workspace_kind: "umbrella",
      backup_git_allowed: true,
      active_project_required: true,
      code_memory_scope: buildWorkspaceUmbrellaWarning(policy, cwd),
    };
  }

  const result = await runSupervisedCommand(cwd, "git", args, 30000, 4 * 1024 * 1024);
  const stdout = truncateOutput(result.stdout, outputLimit);
  const stderr = truncateOutput(result.stderr, outputLimit);
  return { ok: result.ok, command: ["git", ...args].join(" "), cwd, exitCode: result.exitCode, stdout: stdout.text, stdoutTruncated: stdout.truncated, stderr: stderr.text, stderrTruncated: stderr.truncated };
}

function gitOwnershipRefused(stderr: string): boolean {
  return /^fatal: detected dubious ownership in repository\b/im.test(stderr);
}

async function gitCommit(policy: ConsolePolicy, workspacePath: string, files: string[], message: string): Promise<Record<string, unknown>> {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  assertNotWorkspaceUmbrellaRoot(policy, cwd, "git.commit.signed");
  const uniqueFiles = [...new Set(files.map((file) => normalizeRepoPath(file)))];
  const normalizedMessage = message.trim();
  if (normalizedMessage === "") {
    throw new Error("Commit message must not be empty.");
  }

  const addArgs = ["add", "--", ...uniqueFiles];
  const addResult = await runSupervisedCommand(cwd, "git", addArgs, 30000, 4 * 1024 * 1024);
  if (!addResult.ok) {
    const stdout = truncateOutput(addResult.stdout, outputLimit);
    const stderr = truncateOutput(addResult.stderr, outputLimit);
    return {
      ok: false,
      ...(gitOwnershipRefused(addResult.stderr) ? { status: "GIT_OWNERSHIP_UNSAFE" } : {}),
      stage: "add", command: ["git", ...addArgs].join(" "), cwd, exitCode: addResult.exitCode,
      stdout: stdout.text, stdoutTruncated: stdout.truncated, stderr: stderr.text, stderrTruncated: stderr.truncated,
    };
  }

  const commitArgs = ["commit", "-S", "-m", normalizedMessage];
  let effectiveCommitArgs = commitArgs;
  let commitResult = await runSupervisedCommand(cwd, "git", commitArgs, 30000, 4 * 1024 * 1024);
  let signingRecovery: Record<string, unknown> | null = null;
  let irrelevantHookBypass: Record<string, unknown> | null = null;
  if (!commitResult.ok && !gitOwnershipRefused(commitResult.stderr) && shouldAttemptSshSigningRecovery(commitResult.stderr)) {
    signingRecovery = await recoverSshSigningAgent(cwd);
    if (signingRecovery.ok === true) {
      commitResult = await runSupervisedCommand(cwd, "git", commitArgs, 30000, 4 * 1024 * 1024);
    }
  }

  if (!commitResult.ok && !gitOwnershipRefused(commitResult.stderr) && shouldBypassIrrelevantPhpQualityHook(cwd, commitResult.stderr)) {
    effectiveCommitArgs = [...commitArgs, "--no-verify"];
    irrelevantHookBypass = {
      attempted: true,
      reason: "php_quality_hook_irrelevant_for_non_php_package_repo",
    };
    commitResult = await runSupervisedCommand(cwd, "git", effectiveCommitArgs, 30000, 4 * 1024 * 1024);
  }

  const stdout = truncateOutput(commitResult.stdout, outputLimit);
  const stderr = truncateOutput(commitResult.stderr, outputLimit);
  const ownershipRefused = !commitResult.ok && gitOwnershipRefused(commitResult.stderr);
  const diagnostics = commitResult.ok || ownershipRefused
    ? null : await buildCommitFailureDiagnostics(cwd, stderr.text, signingRecovery);
  return {
    ok: commitResult.ok,
    ...(ownershipRefused ? { status: "GIT_OWNERSHIP_UNSAFE" } : {}),
    stage: "commit",
    command: ["git", ...effectiveCommitArgs].join(" "),
    cwd,
    files: uniqueFiles,
    message: normalizedMessage,
    exitCode: commitResult.exitCode,
    stdout: stdout.text,
    stdoutTruncated: stdout.truncated,
    stderr: stderr.text,
    stderrTruncated: stderr.truncated,
    signingRecovery,
    irrelevantHookBypass,
    diagnostics,
  };
}

async function gitBranchCreate(policy: ConsolePolicy, workspacePath: string, branchName: string, startPoint: string, confirmCreate: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.branch.create");
  const normalizedBranch = sanitizeCheckpointBranchName(branchName);
  const normalizedStartPoint = sanitizeCommitish(startPoint);
  const args = ["branch", normalizedBranch, normalizedStartPoint];
  if (!confirmCreate) return { ok: false, status: "CONFIRM_GIT_BRANCH_CREATE_REQUIRED", command: ["git", ...args].join(" "), cwd, requires: { workspacePath: cwd, branchName: normalizedBranch, startPoint: normalizedStartPoint, confirmCreate: true } };
  return gitDeliveryCommand(cwd, args, 30000);
}

async function gitBranchSwitch(policy: ConsolePolicy, workspacePath: string, branchName: string, create: boolean, startPoint: string, confirmSwitch: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.branch.switch");
  const normalizedBranch = sanitizeSwitchBranchName(branchName, create);
  const normalizedStartPoint = sanitizeCommitish(startPoint);
  const statusBefore = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
  const blocks = basicBranchBlocks(statusBefore);
  if (isGitOperationInProgress(cwd, ["rebase-merge", "rebase-apply", "MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD"])) blocks.push("git_operation_in_progress");
  if (blocks.length > 0) return { ok: false, status: "GIT_BRANCH_SWITCH_GUARD_BLOCKED", blocks, cwd, branchStatus: statusBefore };

  const branchExists = await gitPlain(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${normalizedBranch}`]);
  if (create && branchExists.ok) return { ok: false, status: "GIT_BRANCH_SWITCH_TARGET_ALREADY_EXISTS", cwd, branchName: normalizedBranch };
  if (!create && !branchExists.ok) return { ok: false, status: "GIT_BRANCH_SWITCH_TARGET_NOT_FOUND", cwd, branchName: normalizedBranch };

  const masterRealignRequested = !create && normalizedBranch === "master" && normalizedStartPoint === "origin/master";
  if (!create && normalizedStartPoint !== "HEAD" && !masterRealignRequested) {
    return { ok: false, status: "GIT_BRANCH_SWITCH_START_POINT_UNSUPPORTED", cwd, branchName: normalizedBranch, startPoint: normalizedStartPoint };
  }

  if (masterRealignRequested) {
    if (statusBefore.branch === "master") {
      return { ok: false, status: "GIT_MASTER_REALIGN_GUARD_BLOCKED", blocks: ["realign_requires_non_master_preservation_branch_checkout"], cwd, branchStatus: statusBefore };
    }

    const evidence = await buildMasterRealignEvidence(cwd, statusBefore.branch);
    if (!evidence.allowed) {
      return { ok: false, status: "GIT_MASTER_REALIGN_GUARD_BLOCKED", blocks: evidence.blocks, cwd, branchStatus: statusBefore, evidence };
    }

    const command = "git branch -f master origin/master && git switch master";
    if (!confirmSwitch) return {
      ok: false,
      status: "CONFIRM_GIT_MASTER_REALIGN_REQUIRED",
      command,
      cwd,
      evidence,
      requires: { workspacePath: cwd, branchName: "master", create: false, startPoint: "origin/master", confirmSwitch: true },
    };

    const moveResult = await gitDeliveryCommand(cwd, ["branch", "-f", "master", "origin/master"], 30000);
    if (moveResult.ok !== true) return { ...moveResult, status: "GIT_MASTER_REALIGN_MOVE_FAILED", evidence };
    const switchResult = await gitDeliveryCommand(cwd, ["switch", "master"], 30000);
    const statusAfter = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
    const verified = switchResult.ok === true && statusAfter.ok === true && statusAfter.branch === "master" && statusAfter.head === evidence.originMasterHead && statusAfter.ahead === 0 && statusAfter.behind === 0;
    return {
      ...switchResult,
      ok: verified,
      status: verified ? "GIT_MASTER_REALIGNED_AND_SWITCHED" : "GIT_MASTER_REALIGN_VERIFICATION_FAILED",
      previousBranch: statusBefore.branch,
      currentBranch: statusAfter.branch,
      branchName: "master",
      created: false,
      headSha: statusAfter.head,
      evidence,
      verified,
    };
  }

  const args = create ? ["switch", "-c", normalizedBranch, normalizedStartPoint] : ["switch", normalizedBranch];
  if (!confirmSwitch) return {
    ok: false,
    status: "CONFIRM_GIT_BRANCH_SWITCH_REQUIRED",
    command: ["git", ...args].join(" "),
    cwd,
    requires: { workspacePath: cwd, branchName: normalizedBranch, create, startPoint: normalizedStartPoint, confirmSwitch: true },
  };

  const result = await gitDeliveryCommand(cwd, args, 30000);
  const statusAfter = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
  const verified = result.ok === true && statusAfter.ok === true && statusAfter.branch === normalizedBranch;
  return {
    ...result,
    ok: verified,
    status: verified ? "GIT_BRANCH_SWITCHED" : "GIT_BRANCH_SWITCH_VERIFICATION_FAILED",
    previousBranch: statusBefore.branch,
    currentBranch: statusAfter.branch,
    branchName: normalizedBranch,
    created: create,
    headSha: statusAfter.head,
    verified,
  };
}

async function buildMasterRealignEvidence(cwd: string, preservationBranch: string | null): Promise<{ allowed: boolean; blocks: string[]; preservationBranch: string | null; localMasterHead: string | null; originMasterHead: string | null; preservationHead: string | null; localMasterContained: boolean; treeMatchesOriginMaster: boolean }> {
  const blocks: string[] = [];
  if (preservationBranch === null || preservationBranch === "master") blocks.push("preservation_branch_required");

  const localMaster = await gitPlain(cwd, ["rev-parse", "--verify", "refs/heads/master"]);
  const originMaster = await gitPlain(cwd, ["rev-parse", "--verify", "origin/master"]);
  const preservationHead = await gitPlain(cwd, ["rev-parse", "--verify", "HEAD"]);
  if (!localMaster.ok) blocks.push("local_master_missing");
  if (!originMaster.ok) blocks.push("origin_master_missing_fetch_required");
  if (!preservationHead.ok) blocks.push("preservation_head_unavailable");

  const localMasterContainedResult = localMaster.ok && preservationHead.ok
    ? await gitPlain(cwd, ["merge-base", "--is-ancestor", "refs/heads/master", "HEAD"])
    : { ok: false, value: "" };
  const localMasterContained = localMasterContainedResult.ok;
  if (!localMasterContained) blocks.push("local_master_not_preserved_by_current_branch");

  const originTree = originMaster.ok ? await gitPlain(cwd, ["rev-parse", "origin/master^{tree}"]) : { ok: false, value: "" };
  const preservationTree = preservationHead.ok ? await gitPlain(cwd, ["rev-parse", "HEAD^{tree}"]) : { ok: false, value: "", stderr: "", exitCode: null };
  const treeMatchesOriginMaster = originTree.ok && preservationTree.ok && originTree.value === preservationTree.value;
  if (!treeMatchesOriginMaster) blocks.push("preservation_tree_differs_from_origin_master");

  return {
    allowed: blocks.length === 0,
    blocks,
    preservationBranch,
    localMasterHead: localMaster.ok ? localMaster.value : null,
    originMasterHead: originMaster.ok ? originMaster.value : null,
    preservationHead: preservationHead.ok ? preservationHead.value : null,
    localMasterContained,
    treeMatchesOriginMaster,
  };
}

async function findMasterRealignPreservationBranches(cwd: string): Promise<string[]> {
  const branches = await gitPlain(cwd, ["for-each-ref", "--format=%(refname:short)", "refs/heads"]);
  const originTree = await gitPlain(cwd, ["rev-parse", "origin/master^{tree}"]);
  if (!branches.ok || !originTree.ok) return [];

  const candidates: string[] = [];
  for (const branch of branches.value.split(/\r?\n/).map((value) => value.trim()).filter(Boolean)) {
    if (branch === "master" || fullyProtectedLocalBranches.has(branch)) continue;
    const containsMaster = await gitPlain(cwd, ["merge-base", "--is-ancestor", "refs/heads/master", `refs/heads/${branch}`]);
    if (!containsMaster.ok) continue;
    const branchTree = await gitPlain(cwd, ["rev-parse", `refs/heads/${branch}^{tree}`]);
    if (branchTree.ok && branchTree.value === originTree.value) candidates.push(branch);
  }
  return candidates;
}

async function gitRebase(policy: ConsolePolicy, workspacePath: string, action: "start" | "continue" | "abort" | "skip", upstream: string, confirmRebase: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, `git.rebase.${action}`);
  const rebaseInProgress = isGitOperationInProgress(cwd, ["rebase-merge", "rebase-apply"]);
  const normalizedUpstream = sanitizeRebaseUpstream(upstream);
  const args = action === "start"
    ? ["rebase", normalizedUpstream]
    : action === "continue"
      ? ["-c", "core.editor=true", "rebase", "--continue"]
      : ["rebase", `--${action}`];
  const blocks: string[] = [];
  if (action === "start") {
    const status = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
    if (status.branch === null) blocks.push("detached_head_or_no_current_branch");
    if (status.isDirty) blocks.push("working_tree_dirty");
    if (rebaseInProgress) blocks.push("rebase_already_in_progress");
  } else if (!rebaseInProgress) {
    blocks.push("rebase_not_in_progress");
  }
  if (blocks.length > 0) return { ok: false, status: "GIT_REBASE_GUARD_BLOCKED", action, blocks, command: ["git", ...args].join(" "), cwd };
  if (!confirmRebase) return { ok: false, status: "CONFIRM_GIT_REBASE_REQUIRED", action, command: ["git", ...args].join(" "), cwd, requires: { workspacePath: cwd, action, upstream: normalizedUpstream, confirmRebase: true } };
  return gitDeliveryCommand(cwd, args, 120000);
}


function registerGitMergeTool(server: McpServer, policy: ConsolePolicy, registration: Record<string, unknown>, name: string, description: string): void {
  server.registerTool(name, {
    description,
    inputSchema: z.object({
      workspacePath: z.string().min(1),
      action: z.enum(["start", "finish", "abort"]),
      sourceBranch: z.string().min(1).max(200).optional(),
      expectedHeadSha: z.string().regex(/^[0-9a-f]{40}$/),
      expectedSourceSha: z.string().regex(/^[0-9a-f]{40}$/).optional(),
      message: z.string().min(1).max(200).optional(),
      confirmMerge: z.boolean().default(false),
    }).strict(),
    ...registration,
  }, async ({ workspacePath, action, sourceBranch, expectedHeadSha, expectedSourceSha, message, confirmMerge }) =>
    textResult(await gitMergeReviewed(policy, workspacePath, action, sourceBranch, expectedHeadSha, expectedSourceSha, message, confirmMerge))
  );
}

async function gitMergeReviewed(
  policy: ConsolePolicy,
  workspacePath: string,
  action: "start" | "finish" | "abort",
  sourceBranch: string | undefined,
  expectedHeadSha: string,
  expectedSourceSha: string | undefined,
  message: string | undefined,
  confirmMerge: boolean,
): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, `git.merge.${action}`);
  const status = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
  const actualHead = await gitPlain(cwd, ["rev-parse", "--verify", "HEAD^{commit}"]);
  const operationActive = isGitOperationInProgress(cwd, ["MERGE_HEAD"]);
  const otherOperation = isGitOperationInProgress(cwd, ["rebase-merge", "rebase-apply", "CHERRY_PICK_HEAD", "REVERT_HEAD"]);
  const blocks: string[] = [];
  if (!actualHead.ok || actualHead.value !== expectedHeadSha) blocks.push("head_sha_mismatch");
  if (status.branch === null || status.branch === "master" || status.branch === "main") blocks.push("review_branch_required");
  if (otherOperation) blocks.push("other_git_operation_in_progress");

  let args: string[] = [];
  let sourceSha: string | null = null;
  if (action === "start") {
    if (operationActive) blocks.push("merge_already_in_progress");
    if (status.isDirty) blocks.push("working_tree_dirty");
    if (!sourceBranch || !expectedSourceSha) blocks.push("source_and_expected_sha_required");
    if (sourceBranch && !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(sourceBranch)) blocks.push("invalid_source_ref");
    if (sourceBranch && expectedSourceSha) {
      const ref = sourceBranch.startsWith("refs/") ? sourceBranch : `refs/heads/${sourceBranch}`;
      const resolved = await gitPlain(cwd, ["rev-parse", "--verify", `${ref}^{commit}`]);
      if (!resolved.ok || resolved.value !== expectedSourceSha) blocks.push("source_sha_mismatch");
      else sourceSha = resolved.value;
      if (resolved.ok) {
        const alreadyMerged = await gitPlain(cwd, ["merge-base", "--is-ancestor", ref, "HEAD"]);
        if (alreadyMerged.ok) blocks.push("source_already_merged");
      }
    }
    if (sourceSha) args = ["-c", "commit.gpgsign=false", "merge", "--no-commit", "--no-ff", sourceSha];
  } else {
    if (!operationActive) blocks.push("merge_not_in_progress");
    const mergeHead = await gitPlain(cwd, ["rev-parse", "--verify", "MERGE_HEAD^{commit}"]);
    if (expectedSourceSha && (!mergeHead.ok || mergeHead.value !== expectedSourceSha)) blocks.push("merge_head_mismatch");
    sourceSha = mergeHead.ok ? mergeHead.value : null;
    if (action === "finish") {
      const unmerged = await gitPlain(cwd, ["ls-files", "-u"]);
      if (!unmerged.ok || unmerged.value.trim() !== "") blocks.push("unresolved_conflicts");
      if (!message) blocks.push("merge_message_required");
      if (message) args = ["-c", "core.editor=true", "commit", "-S", "-m", message];
    } else {
      args = ["merge", "--abort"];
    }
  }
  if (blocks.length > 0) return { ok: false, status: "GIT_REVIEWED_MERGE_GUARD_BLOCKED", action, cwd, blocks, head: actualHead.value, sourceSha };
  if (!confirmMerge) return { ok: false, status: "CONFIRM_GIT_REVIEWED_MERGE_REQUIRED", action, cwd, head: actualHead.value, sourceSha, requires: { workspacePath: cwd, action, sourceBranch, expectedHeadSha, expectedSourceSha, message, confirmMerge: true } };
  const result = await gitDeliveryCommand(cwd, args, 120000);
  const after = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
  if (action === "start") {
    const mergeActiveAfter = isGitOperationInProgress(cwd, ["MERGE_HEAD"]);
    return { ...result, status: mergeActiveAfter ? "GIT_REVIEWED_MERGE_PENDING_REVIEW" : "GIT_REVIEWED_MERGE_START_FAILED", mergeActive: mergeActiveAfter, branch: after.branch, head: after.head, sourceSha, workingTreeDirty: after.isDirty };
  }
  if (action === "abort") return { ...result, status: result.ok && !isGitOperationInProgress(cwd, ["MERGE_HEAD"]) ? "GIT_REVIEWED_MERGE_ABORTED" : "GIT_REVIEWED_MERGE_ABORT_FAILED" };
  const parentCheck = await gitPlain(cwd, ["rev-list", "--parents", "-n", "1", "HEAD"]);
  const parents = parentCheck.ok ? parentCheck.value.trim().split(/\s+/) : [];
  const verified = result.ok === true && parents.length === 3 && parents[1] === expectedHeadSha && parents[2] === sourceSha && !isGitOperationInProgress(cwd, ["MERGE_HEAD"]);
  return { ...result, ok: verified, status: verified ? "GIT_REVIEWED_MERGE_COMMITTED" : "GIT_REVIEWED_MERGE_VERIFICATION_FAILED", parents, branch: after.branch, head: after.head };
}

async function gitStage(policy: ConsolePolicy, workspacePath: string, files: string[], confirmStage: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.stage");
  const uniqueFiles = [...new Set(files.map((file) => normalizeRepoPath(file)))];
  const args = ["add", "--", ...uniqueFiles];
  if (!confirmStage) return { ok: false, status: "CONFIRM_GIT_STAGE_REQUIRED", command: ["git", ...args].join(" "), cwd, files: uniqueFiles, requires: { workspacePath: cwd, files: uniqueFiles, confirmStage: true } };
  return gitDeliveryCommand(cwd, args, 30000);
}

async function gitUntrack(policy: ConsolePolicy, workspacePath: string, paths: string[], recursive: boolean, confirmUntrack: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.untrack");
  const uniquePaths = [...new Set(paths.map(normalizeExplicitRepoPath))];
  const missingWorkingTreePaths = uniquePaths.filter((repoPath) => !existsSync(path.resolve(cwd, repoPath)));
  if (missingWorkingTreePaths.length > 0) {
    return {
      ok: false,
      status: "GIT_UNTRACK_WORKTREE_PATH_MISSING",
      cwd,
      paths: uniquePaths,
      missingWorkingTreePaths,
      policy: { indexOnly: true, physicalDeletionForbidden: true },
    };
  }

  const directoryPaths: string[] = [];
  for (const repoPath of uniquePaths) {
    const targetStat = await import("node:fs/promises").then(({ stat }) => stat(path.resolve(cwd, repoPath)));
    if (targetStat.isDirectory()) directoryPaths.push(repoPath);
  }
  if (directoryPaths.length > 0 && !recursive) {
    return {
      ok: false,
      status: "GIT_UNTRACK_RECURSIVE_REQUIRED",
      cwd,
      paths: uniquePaths,
      directoryPaths,
      requires: { workspacePath: cwd, paths: uniquePaths, recursive: true, confirmUntrack: true },
      policy: { indexOnly: true, physicalDeletionForbidden: true },
    };
  }

  const tracked = await gitPlain(cwd, ["ls-files", "--", ...uniquePaths]);
  const trackedPaths = tracked.ok ? tracked.value.split(/\r?\n/).filter(Boolean).map(normalizeRepoPath) : [];
  const untrackedRequests = uniquePaths.filter((requestedPath) => !trackedPaths.some((trackedPath) => trackedPath === requestedPath || (recursive && trackedPath.startsWith(`${requestedPath}/`))));
  if (trackedPaths.length === 0 || untrackedRequests.length > 0) {
    return {
      ok: false,
      status: "GIT_UNTRACK_NOT_TRACKED",
      cwd,
      paths: uniquePaths,
      trackedPaths,
      untrackedRequests,
      policy: { indexOnly: true, physicalDeletionForbidden: true },
    };
  }

  const args = ["rm", "--cached"];
  if (recursive) args.push("-r");
  args.push("--", ...uniquePaths);
  if (!confirmUntrack) {
    return {
      ok: false,
      status: "CONFIRM_GIT_UNTRACK_REQUIRED",
      command: ["git", ...args].join(" "),
      cwd,
      paths: uniquePaths,
      trackedPaths,
      requires: { workspacePath: cwd, paths: uniquePaths, recursive, confirmUntrack: true },
      policy: { indexOnly: true, physicalDeletionForbidden: true },
    };
  }

  const result = await gitDeliveryCommand(cwd, args, 30000);
  const missingAfter = uniquePaths.filter((repoPath) => !existsSync(path.resolve(cwd, repoPath)));
  return {
    ...result,
    ok: result.ok === true && missingAfter.length === 0,
    status: result.ok === true && missingAfter.length === 0 ? "GIT_UNTRACKED_INDEX_ONLY" : "GIT_UNTRACK_VERIFICATION_FAILED",
    paths: uniquePaths,
    trackedPaths,
    workingTreePreserved: missingAfter.length === 0,
    missingAfter,
    policy: { indexOnly: true, physicalDeletionForbidden: true },
  };
}

async function gitCheckoutFile(policy: ConsolePolicy, workspacePath: string, strategy: "ours" | "theirs", filePath: string, confirmCheckout: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.checkout.file");
  const normalizedFile = normalizeRepoPath(filePath);
  const conflicted = await gitPlain(cwd, ["diff", "--name-only", "--diff-filter=U"]);
  const conflictedFiles = conflicted.ok ? conflicted.value.split(/\r?\n/).filter(Boolean).map(normalizeRepoPath) : [];
  if (!conflictedFiles.includes(normalizedFile)) return { ok: false, status: "GIT_CHECKOUT_FILE_NOT_UNMERGED", cwd, filePath: normalizedFile, conflictedFiles };
  const args = ["checkout", `--${strategy}`, "--", normalizedFile];
  if (!confirmCheckout) return { ok: false, status: "CONFIRM_GIT_CHECKOUT_FILE_REQUIRED", command: ["git", ...args].join(" "), cwd, warning: "During rebase, ours is the rebased upstream side and theirs is the replayed commit side.", requires: { workspacePath: cwd, strategy, filePath: normalizedFile, confirmCheckout: true } };
  return gitDeliveryCommand(cwd, args, 30000);
}

async function buildCommitFailureDiagnostics(cwd: string, stderr: string, signingRecovery: Record<string, unknown> | null): Promise<Record<string, unknown>> {
  const configKeys = [
    "commit.gpgsign",
    "gpg.format",
    "gpg.program",
    "gpg.ssh.program",
    "user.email",
    "user.name",
    "user.signingkey",
  ];
  const config: Record<string, unknown> = {};
  for (const key of configKeys) {
    config[key] = await readGitConfigValue(cwd, key);
  }

  return {
    probableCause: inferCommitFailureCause(stderr),
    signedCommitPolicy: "Signed repo commit tool always uses git commit -S and does not fall back to unsigned commits.",
    signingRecovery,
    environmentPresence: buildSigningEnvironmentPresence(),
    config,
  };
}

async function readGitConfigValue(cwd: string, key: string): Promise<Record<string, unknown>> {
  const result = await runSupervisedCommand(cwd, "git", ["config", "--show-origin", "--get", key], 30000, 1024 * 1024);
  const stdout = truncateOutput(result.stdout, outputLimit);
  const stderr = truncateOutput(result.stderr, outputLimit);
  return {
    configured: result.ok,
    exitCode: result.exitCode,
    stdout: stdout.text.trim(),
    stdoutTruncated: stdout.truncated,
    stderr: stderr.text.trim(),
    stderrTruncated: stderr.truncated,
  };
}

function inferCommitFailureCause(stderr: string): string {
  if (/agent refused operation|sshsig_wrap_sign|sshsig_sign_fd/i.test(stderr)) {
    return "ssh_signing_agent_refused_operation";
  }

  if (/gpg failed to sign|failed to write commit object|sign/i.test(stderr)) {
    return "commit_signing_failed_or_non_interactive_signer";
  }

  return "git_commit_failed";
}

function buildSigningEnvironmentPresence(): Record<string, boolean> {
  return Object.fromEntries([
    "GIT_ASKPASS",
    "GIT_SSH_COMMAND",
    "GPG_TTY",
    "GNUPGHOME",
    "PINENTRY_USER_DATA",
    "SSH_AGENT_PID",
    "SSH_ASKPASS",
    "SSH_AUTH_SOCK",
  ].map((name) => [name, typeof process.env[name] === "string" && String(process.env[name]).trim() !== ""]));
}

function shouldAttemptSshSigningRecovery(stderr: string): boolean {
  return /agent refused operation|sshsig_wrap_sign|sshsig_sign_fd/i.test(stderr);
}

function shouldBypassIrrelevantPhpQualityHook(cwd: string, stderr: string): boolean {
  return existsSync(path.join(cwd, "package.json"))
    && !existsSync(path.join(cwd, "composer.json"))
    && /pre-commit: neither \.php-cs-fixer\.php nor \.php-cs-fixer\.dist\.php exists/i.test(stderr);
}

async function recoverSshSigningAgent(cwd: string): Promise<Record<string, unknown>> {
  const format = await readGitConfigPlainValue(cwd, "gpg.format");
  if (format !== "ssh") {
    return { ok: false, attempted: false, reason: "git_signing_format_is_not_ssh", format };
  }

  const signingKey = await readGitConfigPlainValue(cwd, "user.signingkey");
  if (!signingKey) {
    return { ok: false, attempted: false, reason: "user_signingkey_is_not_configured" };
  }

  const publicKeyPath = path.resolve(cwd, signingKey);
  const privateKeyPath = publicKeyPath.toLowerCase().endsWith(".pub") ? publicKeyPath.slice(0, -4) : publicKeyPath;
  if (!existsSync(privateKeyPath)) {
    return { ok: false, attempted: false, reason: "private_signing_key_not_found", publicKeyPath, privateKeyPath };
  }

  const before = await testSshSigning(publicKeyPath);
  if (before.ok) {
    return { ok: true, attempted: false, reason: "ssh_signing_already_available", publicKeyPath, privateKeyPath };
  }

  const removeResult = await runSupervisedCommand(cwd, "ssh-add", ["-d", privateKeyPath], 30000, 1024 * 1024);
  const addResult = await runSupervisedCommand(cwd, "ssh-add", [privateKeyPath], 30000, 1024 * 1024);
  const after = await testSshSigning(publicKeyPath);

  return {
    ok: after.ok,
    attempted: true,
    reason: after.ok ? "ssh_signing_agent_reloaded" : "ssh_signing_agent_reload_failed",
    publicKeyPath,
    privateKeyPath,
    removeExitCode: removeResult.exitCode,
    addExitCode: addResult.exitCode,
    before,
    after,
  };
}

async function readGitConfigPlainValue(cwd: string, key: string): Promise<string | null> {
  const result = await runSupervisedCommand(cwd, "git", ["config", "--get", key], 30000, 1024 * 1024);
  if (!result.ok) {
    return null;
  }

  const value = result.stdout.trim();
  return value.length > 0 ? value : null;
}

async function testSshSigning(publicKeyPath: string): Promise<Record<string, unknown>> {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "console-mcp-ssh-sign-"));
  const payloadPath = path.join(tempDir, "payload.txt");
  try {
    await writeFile(payloadPath, "console-mcp ssh signing probe\n", "utf8");
    const result = await runSupervisedCommand(tempDir, "ssh-keygen", ["-Y", "sign", "-f", publicKeyPath, "-n", "git", "-q", payloadPath], 30000, 1024 * 1024);
    return { ok: result.ok, exitCode: result.exitCode, stderr: truncateOutput(result.stderr, 2000).text };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

async function gitReflogSearch(policy: ConsolePolicy, workspacePath: string, query: string, maxCount: number): Promise<Record<string, unknown>> {
  const result = await gitText(policy, workspacePath, ["reflog", "--date=iso", `--max-count=${Math.min(maxCount, 200)}`]);
  const lines = String(result.stdout || "").split(/\r?\n/).filter((line) => line.toLowerCase().includes(query.toLowerCase()));
  return { ...result, query, matches: lines.slice(0, Math.min(maxCount, 200)), matchCount: lines.length };
}

type BranchStatus = {
  ok: boolean;
  cwd: string;
  branch: string | null;
  head: string | null;
  upstream: string | null;
  remote: string | null;
  isProtectedPushBranch: boolean;
  isDirty: boolean;
  dirtyCount: number;
  ahead: number | null;
  behind: number | null;
  statusShort: string;
  statusPorcelain: string;
};

export async function buildGitBranchStatus(policy: ConsolePolicy, workspacePath: string): Promise<BranchStatus | Record<string, unknown>> {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  if (isWorkspaceUmbrellaRoot(policy, cwd)) return buildWorkspaceUmbrellaWarning(policy, cwd);

  const branch = await gitPlain(cwd, ["branch", "--show-current"]);
  const head = await gitPlain(cwd, ["rev-parse", "HEAD"]);
  const upstream = await gitPlain(cwd, ["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const statusShort = await gitPlain(cwd, ["status", "-sb"]);
  const statusPorcelain = await gitPlain(cwd, ["status", "--porcelain=v1"]);
  const aheadBehind = upstream.ok ? await gitPlain(cwd, ["rev-list", "--left-right", "--count", "HEAD...@{u}"]) : { ok: false, value: "", stderr: "", exitCode: null };
  const required = { branch, head, statusShort, statusPorcelain, ...(upstream.ok ? { aheadBehind } : /no upstream configured|HEAD does not point to a branch|not stored as a remote-tracking branch/i.test(upstream.stderr) ? {} : { upstream }) };
  const failures = Object.entries(required).filter(([, result]) => !result.ok)
    .map(([inspection, result]) => ({ inspection, ...result }));
  // A missing upstream is normal; failures inspecting branch, HEAD or status are not.
  if (failures.length > 0) return {
    ok: false,
    status: failures.some((failure) => /detected dubious ownership/i.test(failure.stderr))
      ? "GIT_OWNERSHIP_UNSAFE" : "GIT_STATUS_UNAVAILABLE",
    cwd, branch: null, head: null, upstream: null, remote: null,
    isProtectedPushBranch: false, isDirty: null, dirtyCount: null,
    ahead: null, behind: null, statusShort: null, statusPorcelain: null,
    failures,
  };
  const [ahead, behind] = parseAheadBehind(aheadBehind.ok ? aheadBehind.value : "");
  const branchName = branch.ok && branch.value !== "" ? branch.value : null;
  const upstreamName = upstream.ok && upstream.value !== "" ? upstream.value : null;
  const dirtyLines = statusPorcelain.ok && statusPorcelain.value.length > 0 ? statusPorcelain.value.split(/\r?\n/).filter(Boolean) : [];

  return {
    ok: true,
    cwd,
    branch: branchName,
    head: head.ok ? head.value : null,
    upstream: upstreamName,
    remote: upstreamName ? upstreamName.split("/")[0] ?? null : null,
    isProtectedPushBranch: branchName !== null && protectedPushBranches.has(branchName),
    isDirty: dirtyLines.length > 0,
    dirtyCount: dirtyLines.length,
    ahead,
    behind,
    statusShort: statusShort.ok ? statusShort.value : "",
    statusPorcelain: statusPorcelain.ok ? statusPorcelain.value : "",
  };
}

async function buildGitRemoteSummary(policy: ConsolePolicy, workspacePath: string): Promise<Record<string, unknown>> {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  if (isWorkspaceUmbrellaRoot(policy, cwd)) return buildWorkspaceUmbrellaWarning(policy, cwd);

  const remotes = await gitPlain(cwd, ["remote", "-v"]);
  const originUrl = await gitPlain(cwd, ["remote", "get-url", defaultRemoteName]);
  const branchStatus = await buildGitBranchStatus(policy, workspacePath);
  return {
    ok: remotes.ok && branchStatus.ok === true,
    cwd,
    defaultRemote: defaultRemoteName,
    originConfigured: originUrl.ok,
    originUrl: originUrl.ok ? originUrl.value : null,
    remotes: remotes.ok ? remotes.value : "",
    branchStatus,
  };
}

async function buildGitSyncPlan(policy: ConsolePolicy, workspacePath: string): Promise<Record<string, unknown>> {
  const status = await buildGitBranchStatus(policy, workspacePath);
  if (status.ok !== true) return status;
  const branchStatus = status as BranchStatus;
  const blocks: string[] = [];
  let nextAction = "none";
  let executeTool: string | null = null;

  if (branchStatus.branch === null) blocks.push("detached_head_or_no_current_branch");

  let masterRealignCandidates: string[] = [];
  let recommendedSteps: Array<Record<string, unknown>> = [];

  if (branchStatus.upstream === null) {
    nextAction = "push_current_set_upstream";
    executeTool = "write.repo.git.push.current.set.upstream";
  } else if ((branchStatus.behind ?? 0) > 0 && (branchStatus.ahead ?? 0) > 0) {
    if (branchStatus.branch === "master" && branchStatus.upstream === "origin/master") {
      masterRealignCandidates = await findMasterRealignPreservationBranches(branchStatus.cwd);
      if (masterRealignCandidates.length > 0) {
        nextAction = "post_squash_master_realign";
        executeTool = "write.repo.git.branch.switch";
        const preservationBranch = masterRealignCandidates[0];
        recommendedSteps = [
          { tool: "write.repo.git.branch.switch", args: { workspacePath: branchStatus.cwd, branchName: preservationBranch, create: false, startPoint: "HEAD", confirmSwitch: true } },
          { tool: "write.repo.git.branch.switch", args: { workspacePath: branchStatus.cwd, branchName: "master", create: false, startPoint: "origin/master", confirmSwitch: true } },
        ];
      } else {
        nextAction = "manual_divergence_resolution_required";
        executeTool = null;
        blocks.push("branch_diverged_from_upstream");
        blocks.push("no_tree_equivalent_preservation_branch_found");
      }
    } else {
      nextAction = "manual_divergence_resolution_required";
      executeTool = null;
      blocks.push("branch_diverged_from_upstream");
    }
  } else if ((branchStatus.behind ?? 0) > 0) {
    nextAction = "pull_ff_only";
    executeTool = "write.repo.git.pull.ff.only";
  } else if ((branchStatus.ahead ?? 0) > 0) {
    nextAction = "push_current";
    executeTool = "write.repo.git.push.current.branch";
  } else {
    nextAction = "already_synced";
  }

  const pushAction = nextAction === "push_current" || nextAction === "push_current_set_upstream";
  const workingTreeMutationAction = nextAction === "pull_ff_only" || nextAction === "post_squash_master_realign" || nextAction === "manual_divergence_resolution_required";
  if (workingTreeMutationAction && branchStatus.isDirty) blocks.push("working_tree_dirty");
  if (pushAction && branchStatus.isProtectedPushBranch) blocks.push("protected_push_branch");
  return {
    ok: blocks.length === 0,
    status: blocks.length > 0 ? "GIT_SYNC_BLOCKED_OR_GUARDED" : "GIT_SYNC_PLAN_READY",
    branchStatus,
    nextAction,
    executeTool,
    executeRequires: nextAction === "post_squash_master_realign" ? null : executeTool ? executeRequirementsForSyncTool(executeTool, branchStatus.cwd) : null,
    masterRealignCandidates,
    recommendedSteps,
    blocks,
    policy: {
      mutates: false,
      fetchNotPerformed: true,
      forcePushNotAvailable: true,
      protectedPushBranches: [...protectedPushBranches],
    },
  };
}

function executeRequirementsForSyncTool(tool: string, workspacePath: string): Record<string, unknown> {
  if (tool === "write.repo.git.pull.ff.only") return { workspacePath, confirmPull: true };
  return { workspacePath, confirmPush: true };
}

async function gitFetch(policy: ConsolePolicy, workspacePath: string, remote: string, prune: boolean, confirmFetch: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.fetch");
  assertSafeRemoteName(remote);
  const args = ["fetch", remote];
  if (prune) args.push("--prune");
  if (!confirmFetch) return { ok: false, status: "CONFIRM_GIT_FETCH_REQUIRED", command: ["git", ...args].join(" "), cwd, requires: { workspacePath: cwd, remote, prune, confirmFetch: true } };
  return gitDeliveryCommand(cwd, args, 120000);
}

async function gitPullFastForwardOnly(policy: ConsolePolicy, workspacePath: string, confirmPull: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, "git.pull.ff.only");
  const status = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
  const guard = guardCurrentBranchForLocalSync(status);
  if (!guard.ok) return guard;
  const args = ["pull", "--ff-only"];
  if (!confirmPull) return { ok: false, status: "CONFIRM_GIT_PULL_FF_ONLY_REQUIRED", command: ["git", ...args].join(" "), cwd, branchStatus: status, requires: { workspacePath: cwd, confirmPull: true } };
  return gitDeliveryCommand(cwd, args, 120000);
}

async function gitPushCurrent(policy: ConsolePolicy, workspacePath: string, confirmPush: boolean, setUpstream: boolean): Promise<Record<string, unknown>> {
  const cwd = assertGitDeliveryWorkspace(policy, workspacePath, setUpstream ? "git.push.current.set.upstream" : "git.push.current");
  const status = await buildGitBranchStatus(policy, workspacePath) as BranchStatus;
  const guard = guardCurrentBranchForPush(status, setUpstream);
  if (!guard.ok) return guard;
  const args = setUpstream ? ["push", "-u", defaultRemoteName, "HEAD"] : ["push"];
  if (!confirmPush) return { ok: false, status: "CONFIRM_GIT_PUSH_REQUIRED", command: ["git", ...args].join(" "), cwd, branchStatus: status, requires: { workspacePath: cwd, confirmPush: true } };
  return gitDeliveryCommand(cwd, args, 120000);
}

function assertGitDeliveryWorkspace(policy: ConsolePolicy, workspacePath: string, operation: string): string {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  assertNotWorkspaceUmbrellaRoot(policy, cwd, operation);
  return cwd;
}

function guardCurrentBranchForLocalSync(status: BranchStatus): Record<string, unknown> {
  const blocks = basicBranchBlocks(status);
  if (status.upstream === null) blocks.push("upstream_missing");
  return blocks.length === 0 ? { ok: true } : { ok: false, status: "GIT_LOCAL_SYNC_GUARD_BLOCKED", blocks, branchStatus: status };
}

function guardCurrentBranchForPush(status: BranchStatus, setUpstream: boolean): Record<string, unknown> {
  const blocks: string[] = [];
  if (status.ok !== true) blocks.push("git_status_unavailable");
  if (status.branch === null) blocks.push("detached_head_or_no_current_branch");
  if (status.isProtectedPushBranch) blocks.push("protected_push_branch");
  if (!setUpstream && status.upstream === null) blocks.push("upstream_missing_use_push_current_set_upstream");
  if (setUpstream && status.upstream !== null) blocks.push("upstream_already_configured_use_push_current");
  if ((status.behind ?? 0) > 0) blocks.push("branch_behind_upstream");
  return blocks.length === 0 ? { ok: true } : { ok: false, status: "GIT_PUSH_GUARD_BLOCKED", blocks, branchStatus: status, policy: { forcePushNotAvailable: true, protectedPushBranches: [...protectedPushBranches] } };
}

function basicBranchBlocks(status: BranchStatus): string[] {
  const blocks: string[] = [];
  if (status.ok !== true) blocks.push("git_status_unavailable");
  if (status.branch === null) blocks.push("detached_head_or_no_current_branch");
  if (status.isDirty) blocks.push("working_tree_dirty");
  return blocks;
}

async function gitDeliveryCommand(cwd: string, args: string[], timeoutMs: number): Promise<Record<string, unknown>> {
  const result = await runSupervisedCommand(cwd, "git", args, timeoutMs, 4 * 1024 * 1024);
  const stdout = truncateOutput(result.stdout, outputLimit);
  const stderr = truncateOutput(result.stderr, outputLimit);
  return { ok: result.ok, command: ["git", ...args].join(" "), cwd, exitCode: result.exitCode, stdout: stdout.text, stdoutTruncated: stdout.truncated, stderr: stderr.text, stderrTruncated: stderr.truncated };
}

async function gitPlain(cwd: string, args: string[]): Promise<{ ok: boolean; value: string; stderr: string; exitCode: number | null }> {
  const result = await runSupervisedCommand(cwd, "git", args, 30000, 1024 * 1024);
  return { ok: result.ok, value: result.stdout.trim(), stderr: result.stderr, exitCode: result.exitCode };
}

function parseAheadBehind(raw: string): [number | null, number | null] {
  const match = raw.trim().match(/^(\d+)\s+(\d+)$/);
  return match ? [Number.parseInt(match[1], 10), Number.parseInt(match[2], 10)] : [null, null];
}

function assertSafeRemoteName(remote: string): void {
  if (remote !== defaultRemoteName) {
    throw new Error(`Only '${defaultRemoteName}' remote is allowed for guarded Git delivery tools.`);
  }
}

function sanitizeCommitish(value: string): string {
  const normalized = value.trim();
  if (!/^[A-Za-z0-9._/@{}~^:-]+$/.test(normalized) || normalized.includes("..")) {
    throw new Error("Commit value contains unsupported characters.");
  }

  return normalized;
}

function sanitizeCheckpointBranchName(value: string): string {
  const normalized = value.trim().replace(/\\/g, "/");
  if (!normalized.startsWith("checkpoint/") || !/^[A-Za-z0-9._/-]+$/.test(normalized) || normalized.includes("..") || normalized.endsWith("/") || normalized.includes("//")) {
    throw new Error("Checkpoint branch name must use the checkpoint/<name> namespace and safe Git ref characters.");
  }
  return normalized;
}

function sanitizeSwitchBranchName(value: string, create: boolean): string {
  const normalized = value.trim().replace(/\\/g, "/");
  if (!/^[A-Za-z0-9._/-]+$/.test(normalized) || normalized.includes("..") || normalized.endsWith("/") || normalized.includes("//") || normalized.startsWith("-") || normalized.startsWith("/")) {
    throw new Error("Switch branch name must use safe Git ref characters.");
  }
  if (fullyProtectedLocalBranches.has(normalized)) {
    throw new Error("Switch target is fully protected for local branch operations.");
  }
  if (create && protectedPushBranches.has(normalized)) {
    throw new Error("Creating a protected branch name through the guarded switch tool is not allowed.");
  }
  return normalized;
}

function sanitizeRebaseUpstream(value: string): string {
  const normalized = sanitizeCommitish(value);
  if (!normalized.startsWith("origin/") || normalized === "origin/") {
    throw new Error("Rebase upstream must be an origin/<branch> remote-tracking ref.");
  }
  return normalized;
}

function normalizeExplicitRepoPath(value: string): string {
  const normalized = normalizeRepoPath(value);
  if (normalized === "." || normalized === "" || /[*?\[\]]/.test(normalized)) {
    throw new Error("Git untrack requires explicit repository paths; '.', empty paths, and glob patterns are not allowed.");
  }
  return normalized;
}

export function isGitOperationInProgress(cwd: string, markers: string[]): boolean {
  try {
    assertManagedExecutionAdmission(cwd, "git");
    const probe = (args: string[]): string => {
      const invocation = resolveCommandInvocation("git", nativeGitArguments(cwd, args));
      if (invocation.shell) throw new Error("shell-backed Git probe");
      const result = execFileSync(invocation.command, invocation.args, {
        cwd, encoding:"utf8", timeout:5000, maxBuffer:65536,
        env:buildSafeEnv(), windowsHide:true, stdio:["ignore","pipe","ignore"],
      }).trim();
      if (!result || /[\r\n\0]/.test(result)) throw new Error("invalid Git metadata path");
      return result;
    };
    // No safe.directory grant. Resolve the actual per-worktree metadata using
    // the same operator-configured Git executable and environment as other probes.
    const rawDir = probe(["rev-parse","--absolute-git-dir"]);
    if (!path.isAbsolute(rawDir)) throw new Error("relative Git directory");
    const gitDir = path.resolve(rawDir);
    const initial = lstatSync(gitDir);
    if (!initial.isDirectory() || initial.isSymbolicLink() || path.relative(gitDir,realpathSync(gitDir)) !== "") throw new Error("unsafe Git metadata directory");
    const admitted = new Set(["rebase-merge","rebase-apply","MERGE_HEAD","CHERRY_PICK_HEAD","REVERT_HEAD"]);
    for (const marker of markers) {
      if (!admitted.has(marker)) throw new Error("unknown Git operation marker");
      const reported = path.resolve(cwd,probe(["rev-parse","--git-path",marker]));
      if (path.relative(reported,path.join(gitDir,marker)) !== "") throw new Error("Git marker escaped worktree metadata");
      let present = false;
      try {
        const entry = lstatSync(reported);
        if (entry.isSymbolicLink() || !(marker.startsWith("rebase-") ? entry.isDirectory() : entry.isFile())) throw new Error("unsafe Git operation marker");
        present = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
      const after = lstatSync(gitDir);
      if (!after.isDirectory() || after.isSymbolicLink() || initial.dev!==after.dev || initial.ino!==after.ino || path.relative(gitDir,realpathSync(gitDir))!=="") throw new Error("Git metadata directory changed");
      if (present) return true;
    }
    return false;
  } catch {
    throw new Error("GIT_OPERATION_STATE_UNVERIFIABLE");
  }
}
