// Run after build with node --experimental-test-module-mocks.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "node:test";

if (process.platform !== "linux") {
  console.log("GIT_OWNER_MUTATION_PARITY_SKIP_NON_LINUX");
  process.exit(0);
}
const contractUrl = new URL("../dist/Infrastructure/Process/RepositoryMutationContract.js", import.meta.url);
const contract = await import(contractUrl.href);
const work = fileURLToPath(new URL("../", import.meta.url));
const previous = process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
const status = "GIT_NAMESPACE_PROTECTION_REQUIRED";
let calls = 0;
const stub = mock.module(contractUrl.href, { namedExports: {
  ...contract,
  assertOwnerRepositoryMutationRoot(cwd) {
    assert.equal(cwd, work.replace(/\/$/, ""));
    calls += 1;
    throw new Error(status);
  },
} });
try {
  process.env.CONSOLE_MCP_REPO_OWNER_ROUTING = "1";
  const { registerGitInspectionTools } = await import("../dist/tool/git-inspection.js");
  const { registerGitRepoPeerTools } = await import("../dist/tool/git-repo-peer.js");
  const handlers = new Map();
  const sink = { registerTool(name, _schema, handler) { handlers.set(name, handler); } };
  const policy = { workspaceRoot: path.dirname(work.replace(/\/$/, "")), allowedRoots: [work] };
  const auth = { mode: "bearer", bearerTokens: ["disposable-fixture-only"] };
  registerGitInspectionTools(sink, policy, auth);
  registerGitRepoPeerTools(sink, policy, auth);
  for (const [name, args] of [
    ["write.git.fetch", { remote: "origin", confirmFetch: false }],
    ["write.git.branch.push", { branchName: "fixture", expectedSha: "a".repeat(40), confirmPush: false }],
    ["write.git.push.current.branch", { confirmPush: false }],
    ["write.git.push.current.set.upstream", { confirmPush: false }],
    ["write.git.commit.signed", { files: ["fixture.txt"], message: "fixture" }],
  ]) {
    const before = calls;
    await assert.rejects(() => handlers.get(name)({ workspacePath: work, ...args }), { message: status });
    assert.equal(calls, before + 1, name + " must check the owner contract before Git runs");
  }
  console.log("GIT_OWNER_MUTATION_PARITY_PASS cases=5");
} finally {
  if (previous === undefined) delete process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
  else process.env.CONSOLE_MCP_REPO_OWNER_ROUTING = previous;
  stub.restore();
}
