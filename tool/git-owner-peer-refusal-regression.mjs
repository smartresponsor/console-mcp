// Run after build with node --experimental-test-module-mocks.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { mock } from "node:test";

if (process.platform !== "linux") process.exit(0);
const workspace = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const contractUrl = new URL("../dist/Infrastructure/Process/RepositoryMutationContract.js", import.meta.url);
const contract = await import(contractUrl.href);
const commandUrl = new URL("../dist/Infrastructure/Process/SupervisedCommand.js", import.meta.url);
const commands = await import(commandUrl.href);
const previous = process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
let refusal = "";
let commandsRun = 0;
const stub = mock.module(contractUrl.href, { namedExports: {
  ...contract, assertOwnerRepositoryMutationRoot() { throw new Error(refusal); },
} });
const spy = mock.module(commandUrl.href, { namedExports: {
  ...commands, async runSupervisedCommand() { commandsRun++; throw new Error("Unexpected Git call"); },
} });
try {
  process.env.CONSOLE_MCP_REPO_OWNER_ROUTING = "1";
  const { registerGitRepoPeerTools } = await import("../dist/tool/git-repo-peer.js");
  const handlers = new Map();
  registerGitRepoPeerTools({ registerTool(name, _schema, handler) { handlers.set(name, handler); } },
    { workspaceRoot: path.dirname(workspace), allowedRoots: [workspace] },
    { mode: "bearer", bearerTokens: ["disposable-fixture-only"] });
  const run = async (name, args) => JSON.parse((await handlers.get(name)({
    workspacePath: workspace, remote: "origin", ...args,
  })).content[0].text);
  for (const [name, args] of [
    ["write.git.fetch", { confirmFetch: true }],
    ["write.git.fast.forward", { branch: "master", confirmFastForward: true }],
  ]) {
    for (const reason of ["GIT_NAMESPACE_PROTECTION_REQUIRED", "GIT_MUTATION_DEFAULT_ACL_UNSAFE"]) {
      refusal = reason + (reason.endsWith("ACL_UNSAFE") ? ":/fixture/private" : "");
      assert.deepEqual(await run(name, args), { ok: false, status: reason, cwd: workspace, gitStarted: false });
    }
    refusal = "unexpected internal failure";
    await assert.rejects(() => run(name, args), { message: refusal });
  }
  assert.equal(commandsRun, 0);
  console.log("GIT_OWNER_PEER_REFUSAL_PASS cases=6");
} finally {
  if (previous === undefined) delete process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
  else process.env.CONSOLE_MCP_REPO_OWNER_ROUTING = previous;
  spy.restore();
  stub.restore();
}
