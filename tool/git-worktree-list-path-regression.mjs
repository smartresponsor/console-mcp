import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerGitWorktreeTools } from "../dist/tool/git-worktree.js";

const root = await mkdtemp(path.join(tmpdir(), "cmcp-worktree-list-"));
const repo = path.join(root, "repo");
const sibling = path.join(root, process.platform === "win32" ? "Space fixture" : "Line\nBreak fixture");
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture",
  "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
  "-c", "core.hooksPath=" + path.join(root, "no-hooks"), ...args],
  { stdio: ["ignore", "pipe", "pipe"] });
try {
  await mkdir(repo);
  git("init", "-b", "fixture");
  git("commit", "--allow-empty", "-m", "fixture");
  git("worktree", "add", "--detach", sibling, "HEAD");
  git("worktree", "lock", "--reason", "fixture only", sibling);
  const handlers = new Map();
  registerGitWorktreeTools({ registerTool(name, _schema, handler) { handlers.set(name, handler); } },
    { workspaceRoot: path.join(root, "unrelated"), allowedRoots: [root] }, { mode: "bearer" });
  const result = JSON.parse((await handlers.get("read_.repo.git.worktree.list")({ workspacePath: repo })).content[0].text);
  assert.equal(result.status, "GIT_WORKTREES_LISTED");
  assert.equal(result.worktrees.length, 2);
  const found = result.worktrees.find(item => item.detached);
  assert.ok(found?.path, "detached worktree path missing");
  assert.equal(path.resolve(found.path), sibling);
  assert.equal(found.locked, true);
  assert.equal(found.branch, null);
  console.log("GIT_WORKTREE_LIST_PATH_REGRESSION_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
