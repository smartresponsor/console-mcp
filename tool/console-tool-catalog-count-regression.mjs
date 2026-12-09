import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { consoleToolNames } from "../dist/tool/catalog.js";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = execFileSync(process.execPath, ["tool/validate-console-tool-catalog.mjs"], {
  cwd: root, encoding: "utf8", timeout: 30000,
});
const report = JSON.parse(output);
assert.equal(report.ok, true);
assert.equal(report.catalog_tool_count, new Set(consoleToolNames).size,
  "Catalog count must describe exported tool names, not unrelated quoted source text");
console.log(`CONSOLE_TOOL_CATALOG_COUNT_PASS count=${report.catalog_tool_count}`);
