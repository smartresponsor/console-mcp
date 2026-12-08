import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadConsolePolicy } from "../dist/Policy/ConsolePolicy.js";
import { assertAllowedRoot, getDeniedReason, isWithinRoot } from "../dist/Policy/PathGuard.js";
import { isOwnerManagedGitPath, SMARTRESPONSE_ROOT } from "../dist/Infrastructure/Process/GitOwnershipContract.js";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
const originalWorkspace = process.env.CONSOLE_MCP_WORKSPACE_ROOT;
const temp = await mkdtemp(path.join(os.tmpdir(), "workspace-root-policy-"));
try {
  delete process.env.CONSOLE_MCP_WORKSPACE_ROOT;
  const policy = await loadConsolePolicy(projectRoot);
  if (process.platform === "linux") {
    const readJson = async (url) => JSON.parse(await readFile(new URL(url, import.meta.url), "utf8"));
    const ownerSite = await readJson("../dist/Policy/git-owner-site.json");
    assert.deepEqual(ownerSite, await readJson("../src/Policy/git-owner-site.json"));
    assert.equal(SMARTRESPONSE_ROOT, ownerSite.workspaceRoot);
    assert.equal(policy.workspaceRoot, SMARTRESPONSE_ROOT);
    assert.ok(policy.allowedRoots.includes(SMARTRESPONSE_ROOT));
    assert.ok(isOwnerManagedGitPath(path.join(SMARTRESPONSE_ROOT, "mcp", "console-mcp")));
    assert.ok(!isOwnerManagedGitPath(SMARTRESPONSE_ROOT + "-sibling"));
    const switches = ["CONSOLE_MCP_REPO_OWNER_ROUTING", "CONSOLE_MCP_REPO_FACADE_ENABLED"];
    const prior = switches.map(key => process.env[key]);
    try {
      switches.forEach(key => { process.env[key] = "1"; });
      assert.throws(() => assertAllowedRoot(SMARTRESPONSE_ROOT + "-sibling", ["/"]), /GIT_OWNER_PATH_UNSAFE/);
    } finally {
      switches.forEach((key, i) => {
        if (prior[i] === undefined) delete process.env[key];
        else process.env[key] = prior[i];
      });
    }
  }

  const workspace = path.join(temp, "smartresponse");
  const deepRepo = path.join(workspace, "mcp", "looping", "browsing");
  const sibling = path.join(workspace, "mcp", "console-mcp");
  const outside = path.join(temp, "outside");
  await Promise.all([mkdir(deepRepo, { recursive: true }), mkdir(sibling, { recursive: true }), mkdir(outside)]);
  const root = await realpath(workspace);

  assert.equal(assertAllowedRoot(deepRepo, [root]), await realpath(deepRepo));
  assert.equal(assertAllowedRoot(sibling, [root]), await realpath(sibling));
  assert.equal(assertAllowedRoot(path.join(deepRepo, "missing", "artifact"), [root]), path.join(await realpath(deepRepo), "missing", "artifact"));
  assert.throws(() => assertAllowedRoot(path.join(workspace, "..", "outside"), [root]), /outside the allowed roots/);
  assert.throws(() => assertAllowedRoot(`${workspace}-backup`, [root]), /outside the allowed roots/);
  assert.throws(() => assertAllowedRoot("bad\0path", [root]), /malformed/);

  const escape = path.join(workspace, "escape");
  await symlink(outside, escape, "dir");
  assert.throws(() => assertAllowedRoot(path.join(escape, "future"), [root]), /outside the allowed roots/);

  assert.equal(isWithinRoot("D:\\SmartResponse\\MCP\\Repo", "d:\\smartresponse"), true);
  assert.equal(isWithinRoot("D:\\SmartResponse-Backup\\Repo", "D:\\SmartResponse"), false);
  if (process.platform !== "win32") {
    assert.equal(isWithinRoot("/tmp/SmartResponse/repo", "/tmp/smartresponse"), false);
  }
  // An allowlisted POSIX .env must remain readable; a sibling must remain denied.
  const allowlisted = path.join(workspace, "fixtures");
  await mkdir(allowlisted);
  const deniedPolicy = {
    allowlist: [allowlisted],
    denyBasenames: [".env"],
    denyExtensions: [],
    denyPathFragments: [],
  };
  assert.equal(getDeniedReason(path.join(allowlisted, ".env"), deniedPolicy), null);
  assert.match(getDeniedReason(path.join(sibling, ".env"), deniedPolicy), /denied basename/);
  assert.equal(getDeniedReason(path.join(allowlisted + "-other", ".env"), deniedPolicy), "denied basename .env");
  assert.equal(isWithinRoot("D:\\SmartResponse\\fixtures\\.env", "d:\\smartresponse\\fixtures"), true);
  console.log("workspace root canonicalization regression: PASS");
} finally {
  if (originalWorkspace === undefined) delete process.env.CONSOLE_MCP_WORKSPACE_ROOT;
  else process.env.CONSOLE_MCP_WORKSPACE_ROOT = originalWorkspace;
  await rm(temp, { recursive: true, force: true });
}
