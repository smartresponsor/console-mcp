import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { loadConsolePolicy } from "../dist/Policy/ConsolePolicy.js";
import { createRepoCanonicalRegistrar } from "../dist/engine/repo-canonical-registrar.js";
import {
  CanonicalToolRegistry, createConsumerFilteredServer,
} from "../dist/engine/canonical-tool-registry.js";
import { registerGitInspectionTools } from "../dist/tool/git-inspection.js";
import { registerGitWorktreeTools } from "../dist/tool/git-worktree.js";

const gitList = "read_.repo.git.worktree.list";
const fixtureAuth = { mode: "bearer", bearerTokens: ["repo-policy-fixture-only-credential"] };
const defaults = await loadConsolePolicy(fileURLToPath(new URL("../", import.meta.url)));
const directory = await realpath(await mkdtemp(path.join(os.tmpdir(), "repo-policy-")));
const roots = [path.join(directory, "repo-a"), path.join(directory, "repo-b")];

async function exercise(register, projection, allowed, denied) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new McpServer({ name: "repo-policy-fixture", version: "1.0.0" });
  const client = new Client({ name: "repo-policy-check", version: "1.0.0" });
  try {
    register(createConsumerFilteredServer(server, projection));
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const call = workspacePath => client.callTool({ name: gitList, arguments: { workspacePath } });
    const admitted = await call(allowed);
    assert.notEqual(admitted.isError, true);
    const payload = JSON.parse(admitted.content.find(item => item.type === "text").text);
    assert.equal(payload.ok, true);
    assert.equal(payload.status, "GIT_WORKTREES_LISTED");
    assert.equal(payload.worktrees.length, 1);

    const rejected = await call(denied);
    assert.equal(rejected.isError, true, "excluded workspace was not denied");
    assert.match(rejected.content.find(item => item.type === "text").text, /outside the allowed roots/i);
  } finally {
    await client.close();
    await server.close();
  }
}

try {
  for (const root of roots) {
    await mkdir(root);
    execFileSync("git", ["init", "--quiet"], { cwd: root, stdio: "pipe" });
  }

  for (const [allowed, denied] of [roots, [...roots].reverse()]) {
    const policy = { ...defaults, workspaceRoot: directory, allowedRoots: [allowed] };
    const registerConsole = server => {
      registerGitInspectionTools(server, policy, fixtureAuth);
      registerGitWorktreeTools(server, policy, fixtureAuth);
    };
    const consoleProjection =
      CanonicalToolRegistry.build(registerConsole).forConsumerIncluding("chatgpt", new Set([gitList]));
    const facade = createRepoCanonicalRegistrar(policy, fixtureAuth);
    await exercise(registerConsole, consoleProjection, allowed, denied);
    await exercise(facade.register, facade.projection, allowed, denied);
  }
  console.log("REPO_FACADE_POLICY_PARITY_PASS profiles=2 fixtureRoots=2");
} finally {
  await rm(directory, { recursive: true, force: true });
}
