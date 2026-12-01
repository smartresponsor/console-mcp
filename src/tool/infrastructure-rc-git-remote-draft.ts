import { z } from "zod";
import { lstatSync, realpathSync } from "node:fs";
import path from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { assertAllowedRoot } from "../Policy/PathGuard.js";
import { runSupervisedCommand } from "../Infrastructure/Process/SupervisedCommand.js";
import { assertOwnerRepositoryMutationRoot } from "../Infrastructure/Process/RepositoryMutationContract.js";
import { buildConsoleMutationToolRegistration, textResult } from "./common.js";

export const gitRemoteAddInput = z.object({
  workspacePath: z.string().min(1),
  remote: z.literal("origin").default("origin"),
  repository: z.string().regex(/^[a-z0-9][a-z0-9-]{0,38}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/),
  confirmAdd: z.boolean().default(false),
}).strict();

const active = new Set<string>();
export async function addGuardedGitRemote(policy: ConsolePolicy, input: unknown) {
  const { workspacePath, remote, repository, confirmAdd } = gitRemoteAddInput.parse(input);
  const workspaceRoot = assertAllowedRoot(policy.workspaceRoot, policy.allowedRoots);
  const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  const relative = path.relative(workspaceRoot, cwd);
  const binding = relative.split(path.sep).join("/");
  const refuse = (status: string) => ({ ok: false, status });
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes("..") ||
      !policy.repositoryRemotes || !Object.hasOwn(policy.repositoryRemotes, binding) ||
      policy.repositoryRemotes[binding] !== repository) return refuse("GIT_REMOTE_DESTINATION_NOT_AUTHORIZED");
  const requested = path.resolve(workspacePath);
  const gitDir = path.join(cwd, ".git");
  try {
    if (path.relative(requested, cwd) || lstatSync(requested).isSymbolicLink() ||
        !lstatSync(gitDir).isDirectory() || realpathSync.native(gitDir) !== gitDir) return refuse("GIT_REPOSITORY_PATH_UNSAFE");
    assertOwnerRepositoryMutationRoot(cwd);
    const config = lstatSync(path.join(gitDir, "config"));
    if (!config.isFile() || config.nlink !== 1) return refuse("GIT_REPOSITORY_PATH_UNSAFE");
  } catch {
    return refuse("GIT_REPOSITORY_PATH_UNSAFE");
  }
  if (active.has(cwd)) return refuse("GIT_REMOTE_CONFIG_BUSY");
  active.add(cwd);
  try {
    const git = (args: string[]) => runSupervisedCommand(cwd, "git", args, 10000, 4096);
    const url = `https://github.com/${repository}.git`;
    const rewritten = await git(["ls-remote", "--get-url", url]);
    if (!rewritten.ok || rewritten.stdout.trim() !== url) return refuse("GIT_REMOTE_DESTINATION_REWRITTEN");
    const pushRules = await git(["config", "--null", "--get-regexp", "^url\\..*\\.pushinsteadof$"]);
    if ((!pushRules.ok && pushRules.exitCode !== 1) || pushRules.stdout.split("\0").filter(Boolean).some(rule => {
      const separator = rule.indexOf("\n");
      return separator < 0 || url.startsWith(rule.slice(separator + 1));
    })) return refuse("GIT_REMOTE_DESTINATION_REWRITTEN");
    const configured = await git(["remote"]);
    if (!configured.ok) return refuse("REMOTE_INSPECTION_FAILED");
    async function matches() {
      const [fetch, push] = await Promise.all([
        git(["remote", "get-url", "--all", remote]),
        git(["remote", "get-url", "--push", "--all", remote]),
      ]);
      return fetch.ok && push.ok && fetch.stdout.trim() === url && push.stdout.trim() === url;
    }
    if (configured.stdout.trim().split(/\r?\n/).includes(remote)) {
      return await matches() ? { ok: true, status: "REMOTE_ALREADY_CONFIGURED", remote, repository }
        : refuse("REMOTE_ALREADY_EXISTS");
    }
    if (!confirmAdd) return refuse("CONFIRMATION_REQUIRED");
    const added = await git(["remote", "add", remote, url]);
    if (!added.ok || !await matches()) return refuse("REMOTE_ADD_FAILED");
    return { ok: true, status: "REMOTE_ADDED", remote, repository };
  } finally {
    active.delete(cwd);
  }
}

export function registerGitRemoteAddDraft(server: McpServer, policy: ConsolePolicy, authConfig: ConsoleAuthConfig): void {
  server.registerTool("write.repo.git.remote.add", {
    description: "Add a GitHub HTTPS origin explicitly authorized for this repository workspace by Console policy.",
    inputSchema: gitRemoteAddInput,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async input => textResult(await addGuardedGitRemote(policy, input)));
}
