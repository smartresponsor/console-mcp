/** Run after build: node --experimental-test-module-mocks tool/git-commit-ownership-regression.mjs */
import assert from "node:assert/strict";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadConsolePolicy } from "../dist/Policy/ConsolePolicy.js";

const supervisedUrl = new URL("../dist/Infrastructure/Process/SupervisedCommand.js", import.meta.url);
const actual = await import(supervisedUrl.href);
const workspace = fileURLToPath(new URL("../", import.meta.url));
const policy = await loadConsolePolicy(workspace);
const commands = [];
let refusalStage, refusalMessage;
const stub = mock.module(supervisedUrl.href, {
  namedExports: {
    ...actual,
    async runSupervisedCommand(cwd, command, args) {
      commands.push([command, args[0]]);
      const ok = args[0] !== refusalStage;
      assert.equal(command, "git");
      assert.ok(["add", "commit"].includes(args[0]), "ownership refusal must not start diagnostics");
      return { ok, cwd, command, args, exitCode: ok ? 0 : 128, stdout: "", stderr: ok ? "" : refusalMessage };
    },
  },
});

try {
  const { registerGitInspectionTools } = await import("../dist/tool/git-inspection.js");
  const ownershipRefusal = "fatal: detected dubious ownership in repository at 'fixture'";
  for (const [stage, stderr, status, expectedCommands] of [
    ["add", ownershipRefusal, "GIT_OWNERSHIP_UNSAFE", [["git", "add"]]],
    ["commit", ownershipRefusal, "GIT_OWNERSHIP_UNSAFE", [["git", "add"], ["git", "commit"]]],
    ["add", "fatal: not a git repository", undefined, [["git", "add"]]],
  ]) {
    refusalStage = stage;
    refusalMessage = stderr;
    commands.length = 0;
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = new McpServer({ name: "git-ownership-fixture", version: "1" });
    const client = new Client({ name: "git-ownership-check", version: "1" });
    try {
      registerGitInspectionTools(server, { ...policy, workspaceRoot: fileURLToPath(new URL("../../", import.meta.url)), allowedRoots: [workspace] },
        { mode: "bearer", bearerTokens: ["fixture-only-not-a-deployed-credential"] });
      await server.connect(serverTransport);
      await client.connect(clientTransport);
      const result = await client.callTool({ name: "write.repo.git.commit.signed",
        arguments: { workspacePath: workspace, files: ["fixture.txt"], message: "fixture only" } });
      const body = JSON.parse(result.content.find(item => item.type === "text").text);
      assert.equal(body.ok, false);
      assert.equal(body.stage, stage);
      assert.equal(body.status, status);
      assert.equal(body.exitCode, 128);
      assert.deepEqual(commands, expectedCommands);
    } finally {
      await client.close();
      await server.close();
    }
  }
  console.log("GIT_COMMIT_OWNERSHIP_REFUSAL_PASS cases=3");
} finally {
  stub.restore();
}
