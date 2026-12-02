import { z } from "zod";
import { lstatSync, realpathSync, openSync, closeSync, fstatSync, readFileSync, constants } from "node:fs";
import { createHash } from "node:crypto";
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

// A stable local config witness is not a filesystem transaction. Native Git
// remains the config writer and owns config.lock; never remove another lock.
function configWitness(cwd: string, gitDir: string): string {
  if (realpathSync.native(cwd) !== cwd || realpathSync.native(gitDir) !== gitDir) throw new Error("GIT_REPOSITORY_PATH_UNSAFE");
  const file = path.join(gitDir, "config");
  const stamp = (s: import("node:fs").Stats) => [s.dev,s.ino,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(":");
  const dir = lstatSync(gitDir), root = lstatSync(cwd), first = lstatSync(file);
  if (!dir.isDirectory() || !root.isDirectory() || !first.isFile() || first.nlink !== 1 || first.size > 1024*1024) throw new Error("GIT_REPOSITORY_PATH_UNSAFE");
  const fd = openSync(file, constants.O_RDONLY | (process.platform === "linux" ? constants.O_NOFOLLOW | constants.O_NONBLOCK : 0));
  try {
    if (stamp(fstatSync(fd)) !== stamp(first)) throw new Error("GIT_REMOTE_CONFIG_CHANGED");
    const bytes=readFileSync(fd);
    if (bytes.length!==first.size || stamp(fstatSync(fd))!==stamp(first) || stamp(lstatSync(file))!==stamp(first)
        || stamp(lstatSync(gitDir))!==stamp(dir) || stamp(lstatSync(cwd))!==stamp(root)) throw new Error("GIT_REMOTE_CONFIG_CHANGED");
    return [stamp(root),stamp(dir),stamp(first),createHash("sha256").update(bytes).digest("hex")].join("/");
  } finally { closeSync(fd); }
}
function configBusy(gitDir: string): boolean {
  try { lstatSync(path.join(gitDir,"config.lock")); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

export async function addGuardedGitRemote(policy: ConsolePolicy, input: unknown) {
  const { workspacePath, remote, repository, confirmAdd } = gitRemoteAddInput.parse(input);
  const refuse = (status: string) => ({ ok: false, status });
  let cwd: string, workspaceRoot: string;
  try {
    workspaceRoot = assertAllowedRoot(policy.workspaceRoot, policy.allowedRoots);
    cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
  } catch { return refuse("GIT_REPOSITORY_PATH_UNSAFE"); }
  const relative = path.relative(workspaceRoot, cwd);
  const binding = relative.split(path.sep).join("/");
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes("..") ||
      !policy.repositoryRemotes || !Object.hasOwn(policy.repositoryRemotes, binding) ||
      policy.repositoryRemotes[binding] !== repository) return refuse("GIT_REMOTE_DESTINATION_NOT_AUTHORIZED");
  const requested = path.resolve(workspacePath);
  const gitDir = path.join(cwd, ".git");
  let before: string;
  try {
    if (path.relative(requested, cwd) || lstatSync(requested).isSymbolicLink() ||
        !lstatSync(gitDir).isDirectory() || realpathSync.native(gitDir) !== gitDir) return refuse("GIT_REPOSITORY_PATH_UNSAFE");
    assertOwnerRepositoryMutationRoot(cwd);
    if (configBusy(gitDir)) return refuse("GIT_REMOTE_CONFIG_BUSY");
    before=configWitness(cwd,gitDir);
  } catch { return refuse("GIT_REPOSITORY_PATH_UNSAFE"); }
  if (active.has(cwd)) return refuse("GIT_REMOTE_CONFIG_BUSY");
  active.add(cwd);
  let attempted=false;
  const uncertain=()=>({ok:false,status:"GIT_REMOTE_CONFIG_REVIEW_REQUIRED",mutationAttempted:true,automaticRetryAllowed:false});
  try {
    const git = (args: string[]) => runSupervisedCommand(cwd, "git", args, 10000, 16384);
    const url = `https://github.com/${repository}.git`;
    const fetchSpec="+refs/heads/*:refs/remotes/origin/*";
    async function rawOrigin(local: boolean): Promise<string[] | null> {
      const result=await git(["config",...(local?["--local","--no-includes"]:["--includes"]),"--null","--get-regexp","^remote[.]origin[.]"]);
      if (!result.ok) return result.exitCode===1 && !result.stdout && !result.stderr ? [] : null;
      if (!result.stdout.endsWith("\0")) return null;
      return result.stdout.slice(0,-1).split("\0").sort();
    }
    async function rawExact(): Promise<"missing"|"exact"|"conflict"> {
      const local=await rawOrigin(true), effective=await rawOrigin(false);
      if (!local || !effective || JSON.stringify(local)!==JSON.stringify(effective)) return "conflict";
      if (!local.length) return "missing";
      const expected=[`remote.origin.url\n${url}`,`remote.origin.fetch\n${fetchSpec}`].sort();
      const explicitPush=[...expected,`remote.origin.pushurl\n${url}`].sort();
      return JSON.stringify(local)===JSON.stringify(expected) || JSON.stringify(local)===JSON.stringify(explicitPush) ? "exact":"conflict";
    }
    async function rewritesSafe() {
      const rewritten = await git(["ls-remote", "--get-url", url]);
      if (!rewritten.ok || rewritten.stdout.trim() !== url) return false;
      const pushRules = await git(["config", "--null", "--get-regexp", "^url[.].*[.]pushinsteadof$"]);
      return !((!pushRules.ok && pushRules.exitCode !== 1) || pushRules.stdout.split("\0").filter(Boolean).some(rule => {
        const separator = rule.indexOf("\n");
        return separator < 0 || url.startsWith(rule.slice(separator + 1));
      }));
    }
    async function matches() {
      const [fetch, push] = await Promise.all([
        git(["remote", "get-url", "--all", remote]),
        git(["remote", "get-url", "--push", "--all", remote]),
      ]);
      return fetch.ok && push.ok && fetch.stdout.trim() === url && push.stdout.trim() === url;
    }
    if (!await rewritesSafe()) return refuse("GIT_REMOTE_DESTINATION_REWRITTEN");
    const existing=await rawExact();
    if (existing==="conflict") return refuse("REMOTE_ALREADY_EXISTS");
    if (existing==="exact") {
      const identical=await matches();
      if (configBusy(gitDir) || configWitness(cwd,gitDir)!==before) return refuse("GIT_REMOTE_CONFIG_CHANGED");
      return identical ? {ok:true,status:"REMOTE_ALREADY_CONFIGURED",remote,repository} : refuse("REMOTE_ALREADY_EXISTS");
    }
    if (!confirmAdd) return refuse("CONFIRMATION_REQUIRED");
    if (configBusy(gitDir)) return refuse("GIT_REMOTE_CONFIG_BUSY");
    if (configWitness(cwd,gitDir)!==before) return refuse("GIT_REMOTE_CONFIG_CHANGED");
    attempted=true;
    const added = await git(["remote", "add", remote, url]);
    // Git can fail after a partial config update; never auto-retry or undo
    // potentially concurrent owner edits. Report uncertainty for review.
    if (!added.ok) return uncertain();
    const after=configWitness(cwd,gitDir);
    if (configBusy(gitDir) || await rawExact()!=="exact" || !await rewritesSafe() || !await matches()
        || configBusy(gitDir) || configWitness(cwd,gitDir)!==after) return uncertain();
    return { ok: true, status: "REMOTE_ADDED", remote, repository };
  } catch { return attempted ? uncertain() : refuse("GIT_REMOTE_CONFIG_CHANGED"); }
  finally { active.delete(cwd); }
}

export function registerGitRemoteAddDraft(server: McpServer, policy: ConsolePolicy, authConfig: ConsoleAuthConfig): void {
  server.registerTool("write.repo.git.remote.add", {
    description: "Add a GitHub HTTPS origin explicitly authorized for this repository workspace by Console policy.",
    inputSchema: gitRemoteAddInput,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async input => textResult(await addGuardedGitRemote(policy, input)));
}
