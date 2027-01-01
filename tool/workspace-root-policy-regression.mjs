import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink } from "node:fs/promises";
import os from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { loadConsolePolicy } from "../dist/Policy/ConsolePolicy.js";
import { assertAllowedRoot, getDeniedReason, isWithinRoot } from "../dist/Policy/PathGuard.js";
import { isOwnerManagedGitPath, ownerWorkspaceRoot } from "../dist/Infrastructure/Process/GitOwnershipContract.js";

const projectRoot = fileURLToPath(new URL("..", import.meta.url));
import { linuxSiteConfig } from "../dist/Policy/LinuxSiteConfig.js";
const originalWorkspace = process.env.CONSOLE_MCP_WORKSPACE_ROOT;
const temp = await mkdtemp(path.join(os.tmpdir(), "workspace-root-policy-"));
try {
  delete process.env.CONSOLE_MCP_WORKSPACE_ROOT;
  const policy = await loadConsolePolicy(projectRoot);
  if (process.platform === "linux") {
    const site=linuxSiteConfig();
    if(site){
      assert.equal(policy.workspaceRoot,site.workspaceRoot);
      assert.deepEqual(policy.allowedRoots,[site.workspaceRoot]);
      assert.equal(ownerWorkspaceRoot(),site.workspaceRoot);
      assert.ok(isOwnerManagedGitPath(path.join(site.workspaceRoot,"mcp","console-mcp")));
      assert.ok(!isOwnerManagedGitPath(site.workspaceRoot+"-sibling"));
    } else {
      assert.throws(ownerWorkspaceRoot,/SITE_CONFIGURATION_REQUIRED/);
      assert.equal(policy.workspaceRoot,path.resolve(projectRoot,".."));
      const old=process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
      process.env.CONSOLE_MCP_REPO_OWNER_ROUTING="1";
      try{assert.throws(()=>isOwnerManagedGitPath(temp),/SITE_CONFIGURATION_REQUIRED/);}
      finally{if(old===undefined)delete process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;else process.env.CONSOLE_MCP_REPO_OWNER_ROUTING=old;}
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
