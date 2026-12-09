import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";

if (process.platform !== "linux") throw new Error("Run the systemd diagnostic fixture on Linux.");

const root = mkdtempSync(join(tmpdir(), "console-unit-observation-"));
const cli = fileURLToPath(new URL("../dist/cli/ubuntu-dev-console-cli.js", import.meta.url));
try {
  const preload = join(root, "mock-browser.mjs");
  const browserModule = new URL("../dist/service/linux-browser-session.js", import.meta.url).href;
  writeFileSync(preload, `
    import { mock } from "node:test";
    mock.module(${JSON.stringify(browserModule)}, { namedExports: {
      inspectLinuxBrowserSession: async () => ({
        listeners: { open_count: 2 }, health: { ok_count: 1 },
      }),
    } });
  `);
  writeFileSync(join(root, "systemctl"), `#!/bin/sh
[ "$1" = is-active ] || exit 97
if [ "$2" != "$TEST_UNIT" ]; then printf 'active\\n'; exit 0; fi
if [ "$TEST_STATE" = signal ]; then kill -TERM $$; fi
printf '%s\\n' "$TEST_STATE"
exit "$TEST_EXIT"
`, { mode: 0o755 });

  const mcp = "console-mcp.service";
  const watchdog = "console-mcp-watchdog.timer";
  for (const [unit, output, systemdExit, expectedState, isReady] of [
    [mcp, "active", 0, "active", true],
    [mcp, "inactive", 3, "inactive", false],
    [mcp, "failed", 3, "failed", false],
    [mcp, "activating", 3, "activating", false],
    [mcp, "reloading", 0, "reloading", false],
    [mcp, "", 1, "unknown", false],
    [mcp, "diagnostic sentinel must stay private", 1, "unknown", false],
    [mcp, "active", 1, "unknown", false],
    [mcp, "signal", 1, "unknown", false],
    [watchdog, "failed", 3, "failed", true],
  ]) {
    const result = spawnSync(process.execPath, ["--experimental-test-module-mocks", "--import", preload, cli, "doctor-json"], {
      encoding: "utf8", timeout: 10000, env: { ...process.env, PATH: root + delimiter + process.env.PATH,
        TEST_UNIT: unit, TEST_STATE: output, TEST_EXIT: String(systemdExit) },
    });
    assert.equal(result.status, isReady ? 0 : 1, result.stderr + result.stdout);
    assert.doesNotMatch(result.stdout, /diagnostic sentinel/);
    const json = JSON.parse(result.stdout);
    assert.equal(json.status, isReady ? "READY" : "NOT_READY");
    assert.equal(json.units[unit], expectedState === "active", output);
    assert.equal(json.unit_states[unit], expectedState, output);
    assert.equal(json.browser_restarted, false);
  }
  console.log("Ubuntu status unit evidence: PASS (10 isolated cases, no systemd or browser calls)");
} finally {
  rmSync(root, { recursive: true, force: true });
}
