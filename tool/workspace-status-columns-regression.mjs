import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { getWorkspaceStatus } from "../dist/tool/workspace-status.js";

const root = await mkdtemp(path.join(tmpdir(), "cmcp-status-columns-"));
const git = (...args) => execFileSync("git", ["-C", root, ...args], {
  stdio: ["ignore", "pipe", "pipe"],
});
try {
  git("init", "-b", "fixture");
  await writeFile(path.join(root, "A.txt"), "initial\n");
  git("add", "A.txt");
  git("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
    "-c", "commit.gpgsign=false", "-c", "core.hooksPath=" + path.join(root, "no-hooks"),
    "commit", "-m", "fixture");
  const policy = { workspaceRoot: path.join(root, "elsewhere"), allowedRoots: [root], maxStatusLines: 1 };
  const clean = await getWorkspaceStatus(policy, root);
  assert.equal(clean.status_line_count, 0);
  assert.deepEqual(clean.status_lines, []);
  git("config", "--local", "status.showUntrackedFiles", "no");
  await writeFile(path.join(root, "A.txt"), "edited\n");
  await writeFile(path.join(root, "B.txt"), "untracked\n");
  const result = await getWorkspaceStatus(policy, root);
  assert.equal(result.status_line_count, 2);
  assert.deepEqual(result.status_lines, [" M A.txt"]);
  assert.equal(result.status_lines_truncated, true);
  console.log("WORKSPACE_STATUS_COLUMNS_REGRESSION_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
