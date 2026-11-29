import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(path.join(root, "src/tool/powershell-script.ts"), "utf8");
assert.match(source,/process\.platform !== "win32"/);
assert.doesNotMatch(source,/process\.kill\(-state\.pid/);
assert.doesNotMatch(source,/"taskkill"|"tasklist"/);
assert.match(source,/child\.kill\("SIGTERM"\)/);
assert.match(source,/if\(!localChild\(state\)\)return/);
assert.match(source,/PowerShell executable must resolve to a native \.exe/);

const output = execFileSync("pwsh", ["-NoProfile", "-NonInteractive", "-Command", "'PW_SH_OK'"], { encoding: "utf8", timeout: 10000 });
assert.match(output, /PW_SH_OK/, "PowerShell Core must work on both CI platforms");

console.log("powershell-script platform preflight: PASS");
