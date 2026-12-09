import assert from "node:assert/strict";
import { mock } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

const local = "a".repeat(40);
const remote = "b".repeat(40);
const root = await mkdtemp(path.join(tmpdir(), "cmcp-git-compare-"));
let count;
let status = { ok: true, stdout: "" };
const revisions = [];
mock.module(new URL("../dist/Infrastructure/Process/SupervisedCommand.js", import.meta.url).href, { namedExports: {
  truncateOutput: () => { throw Error("Unexpected mutation command"); },
  runSupervisedCommand: async (_cwd, command, args) => {
    assert.equal(command, "git");
    if (args[0] === "remote") return { ok: true, stdout: "fixture-remote" };
    if (args[0] === "status") return status;
    if (args[0] === "rev-parse") return { ok: true, stdout: args.at(-1) === "HEAD" ? local : remote };
    if (args[0] === "rev-list") { revisions.push(args.at(-1)); return count; }
    if (args[0] === "merge-base") return { ok: false, stdout: "" };
    throw new Error("Unexpected Git observation");
  },
} });
try {
  const handlers = new Map();
  const { registerGitRepoPeerTools } = await import("../dist/tool/git-repo-peer.js");
  registerGitRepoPeerTools({ registerTool(name, _schema, handler) { handlers.set(name, handler); } },
    { workspaceRoot: path.join(root, "unrelated"), allowedRoots: [root] }, { mode: "bearer" });
  const inspect = async () => JSON.parse((await handlers.get("read_.git.repo.compare")({
    workspacePath: root, remote: "origin", branch: "master",
  })).content[0].text);
  for (count of [{ ok: false, stdout: "0 3" }, { ok: true, stdout: "unparsed" }, { ok: true, stdout: "0 0" }]) {
    const result = await inspect();
    assert.equal(result.ok, false);
    assert.equal(result.status, "GIT_REPO_COMPARE_EVIDENCE_UNAVAILABLE");
    assert.equal(result.relation, null);
    assert.equal(result.ahead, null);
    assert.equal(result.behind, null);
  }
  for (const [stdout, relation] of [["0 3", "remote_ahead"], ["2 0", "local_ahead"], ["2 3", "diverged"]]) {
    count = { ok: true, stdout };
    const result = await inspect();
    assert.equal(result.ok, true);
    assert.equal(result.relation, relation);
    assert.equal(result.localHead, local);
    assert.equal(result.remoteHead, remote);
  }
  count = { ok: true, stdout: "0 3" };
  for (const [observation, clean] of [
    [{ ok: true, stdout: "" }, true],
    [{ ok: true, stdout: "?? fixture" }, false],
    [{ ok: false, stdout: "" }, null],
    [{ ok: false, stdout: "?? incomplete" }, null],
  ]) {
    status = observation;
    const result = await inspect();
    assert.equal(result.relation, "remote_ahead");
    assert.equal(result.clean, clean);
  }
  assert.deepEqual(revisions, Array(10).fill(local + "..." + remote));
  console.log("GIT_REPO_COMPARE_EVIDENCE_REGRESSION_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
