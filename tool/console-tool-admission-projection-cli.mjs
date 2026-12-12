import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const [mode = "--check", ...extra] = process.argv.slice(2);
if (!["--check", "--write"].includes(mode) || extra.length) {
  console.error("usage: node tool/console-tool-admission-projection-cli.mjs [--check|--write]");
  process.exit(2);
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const infrastructureRoot = path.resolve(process.env.MCP_INFRASTRUCTURE_ROOT || path.join(root, "..", "infrastructure"));
const writing = mode === "--write";
const entrypoint = path.join(infrastructureRoot, "admission",
  writing ? "console-tool-admission-projection-cli.mjs" : "validate-runtime-admission-copy.mjs");
const args = writing ? ["--write-runtime", root, infrastructureRoot] : [root, infrastructureRoot];
const result = spawnSync(process.execPath, [entrypoint, ...args], { stdio: "inherit" });
if (result.error) console.error(result.error.message);
process.exitCode = result.status ?? 1;
