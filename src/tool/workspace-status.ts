import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { inspectReadOnlyMerge } from "./git-merge-review.js";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { runSupervisedCommand } from "../Infrastructure/Process/SupervisedCommand.js";
import { observeOwnerGitEvidence } from "../Infrastructure/Process/OwnerGitEvidence.js";
import { assertAllowedRoot } from "../Policy/PathGuard.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import { buildWorkspaceUmbrellaWarning, isWorkspaceUmbrellaRoot } from "../Application/CodeMemory/CodeMemoryScope.js";

import { buildConsoleToolRegistration, textResult } from "./common.js";

export function registerWorkspaceStatusTool(server: McpServer, policy: ConsolePolicy, authConfig: ConsoleAuthConfig): void {
  server.registerTool(
    "read_.repo.workspace.status",
    {
      description: "Read approved Git status, owner evidence, or an isolated built-in merge preview of an exact local commit. Preview does not scan the worktree or authorize merge.",
      inputSchema: z.object({ workspacePath: z.string().min(1), evidenceNonce: z.string().regex(/^[0-9a-f]{64}$/).optional(), mergeWithSha: z.string().regex(/^[0-9a-f]{40}$/i).optional() }).strict(),
      ...buildConsoleToolRegistration(authConfig),
    },
    async ({ workspacePath, evidenceNonce, mergeWithSha }) => {
      if(evidenceNonce&&mergeWithSha)return textResult({ok:false,status:"GIT_OBSERVATION_MODE_CONFLICT",executionAuthorized:false});
      if (evidenceNonce) {
        try { return textResult(observeOwnerGitEvidence(policy,assertAllowedRoot(workspacePath,policy.allowedRoots),evidenceNonce)); }
        catch { return textResult({ok:false,status:"OWNER_GIT_OBSERVATION_UNAVAILABLE",executionAuthorized:false}); }
      }
      return textResult(await getWorkspaceStatus(policy, workspacePath, mergeWithSha));
    }
  );
}

export async function getWorkspaceStatus(policy: ConsolePolicy, workspacePath: string, mergeWithSha?:string): Promise<Record<string, unknown>> {
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);

  if (isWorkspaceUmbrellaRoot(policy, cwd)) {
    return {
      ok: false,
      status: "WORKSPACE_ROOT_IS_UMBRELLA",
      workspace_path: cwd,
      workspace_kind: "umbrella",
      git_top_level: null,
      branch: null,
      status_line_count: 0,
      status_lines: [],
      status_lines_truncated: false,
      backup_git_allowed: true,
      active_project_required: true,
      code_memory_scope: buildWorkspaceUmbrellaWarning(policy, cwd),
    };
  }

  if(mergeWithSha){
    try{
      const review=await inspectReadOnlyMerge(policy,cwd,mergeWithSha);
      return {ok:true,workspace_path:cwd,branch:review.branch,status_scan_performed:false,merge_review:review};
    }catch(error){
      const message=error instanceof Error?error.message:"";
      return {ok:false,workspace_path:cwd,status: /^(?:MERGE_REVIEW_[A-Z_]+|GIT_OWNERSHIP_UNSAFE)$/.test(message)?message:"MERGE_REVIEW_FAILED",status_scan_performed:false,executionAuthorized:false};
    }
  }
  const results = await Promise.all([
    runSupervisedCommand(cwd, "git", ["status", "--short", "--untracked-files=normal"], 15000, 1024 * 1024),
    runSupervisedCommand(cwd, "git", ["branch", "--show-current"], 15000, 1024 * 1024),
    runSupervisedCommand(cwd, "git", ["rev-parse", "--show-toplevel"], 15000, 1024 * 1024),
  ]);
  const failures = results.filter(r => !r.ok);
  if (failures.length) return { ok: false, workspace_path: cwd,
    status: failures.some(r => /dubious ownership/i.test(r.stderr)) ? "GIT_OWNERSHIP_UNSAFE" : "GIT_STATUS_UNAVAILABLE",
    git_top_level: null, branch: null, status_line_count: null, status_lines: null,
    failures: failures.map(r => ({ args: r.args, exitCode: r.exitCode, stderr: r.stderr })) };
  const [status, branch, topLevel] = results.map(r => r.stdout);

  // Keep both Git porcelain columns, including the leading blank on unstaged changes.
  const statusText = status.replace(/(?:\r?\n)+$/, "");
  const allStatusLines = statusText ? statusText.split(/\r?\n/) : [];
  const statusLines = allStatusLines.slice(0, policy.maxStatusLines);

  return {
    workspace_path: cwd,
    git_top_level: topLevel.trim() || null,
    branch: branch.trim() || null,
    status_line_count: allStatusLines.length,
    status_lines: statusLines,
    status_lines_truncated: statusLines.length < allStatusLines.length,
  };
}
