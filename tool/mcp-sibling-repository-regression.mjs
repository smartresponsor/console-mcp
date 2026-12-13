import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { resolveMcpSiblingRepository } from "../dist/service/mcp-sibling-repository.js";

const root = await mkdtemp(join(tmpdir(), "console-mcp-siblings-"));
try {
  const browsing = join(root, "Browsing");
  const looping = join(root, "Looping");
  const definitions = join(browsing, "mcp-server", "src");
  await mkdir(definitions, { recursive: true });
  await writeFile(join(definitions, "web-domain-tool-definitions.cjs"), "// synthetic marker\n");
  await mkdir(looping);
  for (const checkout of [join(root, "console-mcp"), join(root, ".worktrees", "test"), join(root, ".WORKTREES", "test")]) {
    assert.equal(resolveMcpSiblingRepository("browsing", checkout), join(root, "browser-mcp"));
    assert.equal(resolveMcpSiblingRepository("looping", checkout), looping);
  }
  const consoleRoot = join(root, "console-mcp");
  const standaloneBrowsing = join(root, "browser-mcp");
  const standaloneLooping = join(root, "looping-mcp");
  await mkdir(standaloneBrowsing);
  // A missing or incomplete canonical checkout must never select the old Browsing directory.
  assert.equal(resolveMcpSiblingRepository("browsing", consoleRoot), standaloneBrowsing);
  await mkdir(join(standaloneBrowsing, "mcp-server", "src"), { recursive: true });
  await writeFile(join(standaloneBrowsing, "mcp-server", "src", "web-domain-tool-definitions.cjs"), "// standalone fixture\n");
  await mkdir(standaloneLooping);
  for (const checkout of [consoleRoot, join(root, ".worktrees", "test")]) {
    assert.equal(resolveMcpSiblingRepository("browsing", checkout), standaloneBrowsing);
    assert.equal(resolveMcpSiblingRepository("looping", checkout), standaloneLooping);
  }
  await rm(standaloneBrowsing, { recursive: true });
  await rm(standaloneLooping, { recursive: true });
  assert.equal(resolveMcpSiblingRepository("browsing", consoleRoot), standaloneBrowsing);
  assert.equal(resolveMcpSiblingRepository("looping", consoleRoot), looping);
  await rm(browsing, { recursive: true });
  const nested = join(looping, "browsing");
  await mkdir(join(nested, "mcp-server", "src"), { recursive: true });
  await writeFile(join(nested, "mcp-server", "src", "web-domain-tool-definitions.cjs"), "// legacy fixture\n");
  assert.equal(resolveMcpSiblingRepository("browsing", consoleRoot), standaloneBrowsing);
  await rm(nested, { recursive: true });
  assert.equal(resolveMcpSiblingRepository("browsing", consoleRoot), standaloneBrowsing);
  console.log("MCP_SIBLING_REPOSITORY_PATHS_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
