import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(os.tmpdir(), "admission-diff-report-"));
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: "0" });
const git = (...args) => {
  const result = spawnSync("git", [
    "-c", "user.name=Catalog Test", "-c", "user.email=catalog-test@example.invalid",
    "-c", "commit.gpgsign=false", ...args,
  ], { cwd: root, env, encoding: "utf8", timeout: 10000 });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
};
const run = () => {
  const result = spawnSync(process.execPath, ["tool/validate-capability-admission-diff.mjs"], {
    cwd: root, env, encoding: "utf8", timeout: 10000,
  });
  assert.ifError(result.error);
  return result;
};
const setUpstream = branch => git("branch", "--set-upstream-to=" + branch);
try {
  git("init", "-b", "fixture");
  for (const dir of ["tool", "src/tool", "policy"]) await mkdir(path.join(root, dir), { recursive: true });
  await copyFile(new URL("validate-capability-admission-diff.mjs", import.meta.url),
    path.join(root, "tool", "validate-capability-admission-diff.mjs"));
  await writeFile(path.join(root, "fixture.txt"), "initial baseline\n");
  git("add", "fixture.txt");
  git("commit", "-m", "fixture without catalog");
  const emptyBase = git("rev-parse", "HEAD");
  git("branch", "empty-baseline");
  await writeFile(path.join(root, "src", "tool", "catalog.ts"), 'export const names = ["read_.fixture.example"];\n');
  await writeFile(path.join(root, "policy", "console-tool-admission.json"), '{"declarations":[]}\n');
  git("add", "src/tool/catalog.ts", "policy/console-tool-admission.json");
  git("commit", "-m", "fixture with catalog");
  git("branch", "shared-baseline");
  git("branch", "unrelated-baseline", git("commit-tree", git("rev-parse", "HEAD^{tree}"), "-m", "unrelated root"));

  const noUpstream = run();
  assert.equal(noUpstream.status, 0, noUpstream.stderr);
  assert.deepEqual(JSON.parse(noUpstream.stdout), { ok: true, status: "ADMISSION_DIFF_SKIPPED_NO_UPSTREAM" });
  assert.equal(noUpstream.stderr, "", "an expected skip must not print raw Git errors");

  setUpstream("shared-baseline");
  const normal = run();
  assert.equal(normal.status, 0, normal.stderr);
  assert.equal(normal.stderr, "");
  assert.equal(JSON.parse(normal.stdout).status, "ADMISSION_DIFF_GREEN");

  for (const [upstream, expectedMergeBase] of [["empty-baseline", emptyBase], ["unrelated-baseline", null]]) {
    setUpstream(upstream);
    const result = run();
    assert.equal(result.status, 1, result.stderr);
    assert.equal(result.stdout, "");
    assert.deepEqual(JSON.parse(result.stderr), {
      ok: false, status: "ADMISSION_DIFF_BASELINE_UNAVAILABLE",
      merge_base: expectedMergeBase, upstream,
    }, "baseline failure must be one structured diagnostic");
  }
  console.log("CONSOLE_ADMISSION_DIFF_REPORTING_REGRESSION_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
