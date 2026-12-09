import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { isOwnerManagedGitPath } from "../dist/Infrastructure/Process/GitOwnershipContract.js";
import { loadConsolePolicy } from "../dist/Policy/ConsolePolicy.js";
import { REPO_FACADE_TOOL_NAMES } from "../dist/engine/repo-facade-tools.js";
import { createRepoCanonicalRegistrar } from "../dist/engine/repo-canonical-registrar.js";
import {
  CanonicalToolRegistry, createConsumerFilteredServer,
} from "../dist/engine/canonical-tool-registry.js";
import { registerGitInspectionTools } from "../dist/tool/git-inspection.js";
import { registerGitWorktreeTools } from "../dist/tool/git-worktree.js";

const gitList = "read_.repo.git.worktree.list";
const fixtureAuth = { mode: "bearer", bearerTokens: ["repo-policy-fixture-only-credential"] };
const defaults = await loadConsolePolicy(fileURLToPath(new URL("../", import.meta.url)));
// The generic fixture must not be mistaken for a managed Gold repository.
const defaultTemp = await realpath(os.tmpdir());
const fixtureTemp = process.platform === "linux" && isOwnerManagedGitPath(defaultTemp)
  ? await realpath("/tmp") : defaultTemp;
assert.equal(process.platform === "linux" && isOwnerManagedGitPath(fixtureTemp), false,
  "The disposable Git fixture requires a temporary root outside the owner-managed tree");
const directory = await realpath(await mkdtemp(path.join(fixtureTemp, "repo-policy-")));
const roots = [path.join(directory, "repo-a"), path.join(directory, "repo-b")];

// Exclude the operator's Git configuration from this disposable test.
const gitEnvironment = { GIT_CONFIG_GLOBAL: path.join(directory, "fixture-gitconfig"), GIT_CONFIG_NOSYSTEM: "1" };
const previousEnvironment = Object.fromEntries(Object.keys(gitEnvironment).map(name => [name, process.env[name]]));
Object.assign(process.env, gitEnvironment);
const worktrees = path.join(directory, ".worktrees");
const outsideAliases = [path.join(worktrees, "outside-a"), path.join(worktrees, "outside-b")];
const git = (root, ...args) => execFileSync("git", args, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

function fixtureCalls(head, source) {
  const checkpoint = "checkpoint/archive-fixture";
  return {
    "read_.repo.git.worktree.list": [{}, "GIT_WORKTREES_LISTED"],
    "write.repo.git.merge.reviewed": [{ action: "start", sourceBranch: "fixture-source", expectedHeadSha: head, expectedSourceSha: source }, "CONFIRM_GIT_REVIEWED_MERGE_REQUIRED"],
    "write.repo.git.archive.ref.push": [{ checkpoint, expectedSha: head }, "CONFIRM_ARCHIVE_REF_PUSH_REQUIRED"],
    "write.repo.git.push.current.branch": [{}, "CONFIRM_GIT_PUSH_REQUIRED"],
    "write.repo.git.branch.push": [{ branchName: "fixture-source", expectedSha: source }, "CONFIRM_GIT_BRANCH_PUSH_REQUIRED"],
    "write.repo.git.safe.directory.add": [{}, "CONFIRM_GIT_SAFE_DIRECTORY_ADD_REQUIRED"],
    "write.repo.git.worktree.create": [{ worktreePath: ".worktrees/planned", branchName: "fixture-new", startPoint: head }, "CONFIRM_GIT_WORKTREE_CREATE_REQUIRED"],
    "write.repo.git.worktree.remove": [{ worktreePath: ".worktrees/existing" }, "CONFIRM_GIT_WORKTREE_REMOVE_REQUIRED"],
  };
}

async function exercise(register, projection, fixture, denied) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new McpServer({ name: "repo-policy-fixture", version: "1.0.0" });
  const client = new Client({ name: "repo-policy-check", version: "1.0.0" });
  try {
    register(createConsumerFilteredServer(server, projection));
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const results = {};
    for (const [name, [args, expected]] of Object.entries(fixtureCalls(fixture.head, fixture.source))) {
      const call = workspacePath => client.callTool({ name, arguments: { workspacePath, ...args } });
      const admitted = await call(fixture.root);
      assert.notEqual(admitted.isError, true, name);
      const payload = JSON.parse(admitted.content.find(item => item.type === "text").text);
      assert.equal(payload.status, expected, name);
      assert.equal(payload.ok, name === gitList, name);
      if (name === gitList) assert.equal(payload.worktrees.length, 2);
      results[name] = payload;

      for (const root of denied) {
        const rejected = await call(root);
        assert.equal(rejected.isError, true, name + ": excluded workspace was not denied");
        assert.match(rejected.content.find(item => item.type === "text").text, /outside the allowed roots/i, name);
      }
    }
    return results;
  } finally {
    await client.close();
    await server.close();
  }
}

async function witness(root, bare) {
  return [git(root, "show-ref"), git(root, "status", "--porcelain=v1"),
    git(root, "worktree", "list", "--porcelain"), git(bare, "show-ref"),
    await readFile(path.join(root, ".git", "config"))];
}

try {
  const origins = roots.map(root => root + ".git");
  await mkdir(worktrees);
  for (const [index, root] of roots.entries()) {
    const bare = origins[index];
    await mkdir(bare);
    git(bare, "init", "--quiet", "--bare");
    await mkdir(root);
    git(root, "init", "--quiet", "--initial-branch=fixture-base");
    const emptyCommit = subject => git(root, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
      "-c", "commit.gpgsign=false", "commit", "--quiet", "--allow-empty", "-m", subject);
    emptyCommit("base");
    git(root, "remote", "add", "origin", bare);
    git(root, "push", "--quiet", "--set-upstream", "origin", "fixture-base");
    git(root, "branch", "checkpoint/archive-fixture");
    git(root, "switch", "--quiet", "-c", "fixture-source");
    emptyCommit("source");
    git(root, "switch", "--quiet", "fixture-base");
  }
  // An alias under an admitted worktree directory must not grant access to an excluded root.
  for (const [index, alias] of outsideAliases.entries()) await symlink(roots[1-index], alias, "junction");

  assert.deepEqual(Object.keys(fixtureCalls("", "")).sort(), [...REPO_FACADE_TOOL_NAMES].sort());
  for (const [index, allowed] of roots.entries()) {
    const bare = origins[index];
    git(allowed, "worktree", "add", "--quiet", "-b", "fixture-existing", path.join(worktrees, "existing"));
    const before = await witness(allowed, bare);
    const fixture = { root: allowed, head: git(allowed, "rev-parse", "HEAD"), source: git(allowed, "rev-parse", "fixture-source") };
    const policy = { ...defaults, workspaceRoot: directory, allowedRoots: [allowed, worktrees] };
    const registerConsole = server => {
      registerGitInspectionTools(server, policy, fixtureAuth);
      registerGitWorktreeTools(server, policy, fixtureAuth);
    };
    const consoleProjection = CanonicalToolRegistry.build(registerConsole)
      .forConsumerIncluding("chatgpt", new Set(REPO_FACADE_TOOL_NAMES));
    const facade = createRepoCanonicalRegistrar(policy, fixtureAuth);
    const denied = [roots[1-index], outsideAliases[index]];
    const consoleResults = await exercise(registerConsole, consoleProjection, fixture, denied);
    const facadeResults = await exercise(facade.register, facade.projection, fixture, denied);
    assert.deepEqual(facadeResults, consoleResults, "canonical and facade result drift");
    assert.deepEqual(await witness(allowed, bare), before, "unconfirmed calls changed Git state");
    git(allowed, "worktree", "remove", path.join(worktrees, "existing"));
  }
  console.log("REPO_FACADE_POLICY_PARITY_PASS profiles=2 fixtureRoots=2 tools=8");
} finally {
  for (const [name, value] of Object.entries(previousEnvironment)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(directory, { recursive: true, force: true });
}
