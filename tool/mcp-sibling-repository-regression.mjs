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
    assert.equal(resolveMcpSiblingRepository("browsing", checkout), browsing);
    assert.equal(resolveMcpSiblingRepository("looping", checkout), looping);
  }
  console.log("MCP_SIBLING_REPOSITORY_PATHS_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
