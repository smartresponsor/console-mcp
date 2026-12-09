import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { registerGitRepoPeerTools } from "../dist/tool/git-repo-peer.js";

const root = await mkdtemp(path.join(tmpdir(), "cmcp-peer-untracked-"));
const repo = path.join(root, "repo");
const git = (...args) => execFileSync("git", ["-C", repo, "-c", "user.name=Fixture",
  "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false",
  "-c", "core.hooksPath=" + path.join(root, "no-hooks"), ...args], { encoding: "utf8" });
try {
  await mkdir(repo);
  git("init", "-b", "master");
  git("commit", "--allow-empty", "-m", "fixture");
  git("remote", "add", "origin", path.join(root, "not-contacted"));
  git("update-ref", "refs/remotes/origin/master", "HEAD");
  git("config", "--local", "status.showUntrackedFiles", "no");
  await writeFile(path.join(repo, "local-only.txt"), "Untracked fixture.");
  assert.equal(git("status", "--porcelain=v1"), "");
  const handlers = new Map();
  registerGitRepoPeerTools({ registerTool(name, _schema, handler) { handlers.set(name, handler); } },
    { workspaceRoot: path.join(root, "unrelated"), allowedRoots: [root] }, { mode: "bearer" });
  const call = async (name, extra = {}) => JSON.parse((await handlers.get(name)({
    workspacePath: repo, ...extra,
  })).content[0].text);
  const inventory = await call("read_.git.repo.inspect");
  assert.equal(inventory.ok, true);
  assert.equal(inventory.clean, false);
  assert.equal(inventory.dirtyCount, 1);
  const comparison = await call("read_.git.repo.compare", { remote: "origin", branch: "master" });
  assert.equal(comparison.relation, "equal");
  assert.equal(comparison.clean, false);
  console.log("GIT_PEER_UNTRACKED_REGRESSION_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
