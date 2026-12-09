import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const doctor = fileURLToPath(new URL("../ops/ubuntu/script/doctor.sh", import.meta.url));
const shell = `
  set -euo pipefail
  curl() {
    [[ -n "$PORT" ]] || { echo UNEXPECTED_PROBE >&2; return 96; }
    [[ "$*" == "--disable --noproxy * --fail --silent --max-time 3 http://127.0.0.1:$PORT/json/version" ]] || return 98
    return "$CURL_RESULT"
  }
  ss() {
    [[ "$*" == "-H -ltn sport = :$PORT" ]] || return 99
    printf '%s' "$LISTENERS"
    return "$SS_RESULT"
  }
  # The sourced unit must not enter the regular host doctor.
  systemctl() { exit 97; }
  source "$1"
  check_browser_cdp "$2"
`;

const v4 = "LISTEN 0 128 127.0.0.1:9223 0.0.0.0:*";
const v6 = "LISTEN 0 128 [::1]:9223 [::]:*";
const exposed = ["LISTEN 0 128 0.0.0.0:9223 0.0.0.0:*", "LISTEN 0 128 [::]:9223 [::]:*"];
const cases = [
  { listeners: v4, exit: 0, message: /bound to expected loopback addresses/ },
  { listeners: v4 + "\n" + v6, exit: 0, message: /bound to expected loopback addresses/ },
  ...exposed.map(value => ({ listeners: v4 + "\n" + value, exit: 1, message: /outside the expected loopback/ })),
  { listeners: "", exit: 1, message: /inventory unavailable or empty/ },
  { listeners: v4, ss: 1, exit: 1, message: /inventory unavailable or empty/ },
  { listeners: "bad line", exit: 1, message: /unexpected listener inventory/ },
  { listeners: v4, curl: 7, exit: 1, message: /CDP did not answer/ },
];
const nonDefault = 9317;
const configured = "CONSOLE_MCP_BROWSER_DEBUG_PORT";
cases.push(
  { config: `  ${configured} = "09317"  `, port: nonDefault, listeners: v4.replace(":9223", ":9317"),
    exit: 0, message: /bound to expected loopback addresses/ },
  { config: `${configured}=''`, listeners: v4, exit: 0, message: /bound to expected loopback addresses/ },
  { config: `${configured}=9317`, port: nonDefault, listeners: v4, exit: 1, message: /unexpected listener inventory/ },
  ...["99999", "3334", "not-a-port", "9317\n" + configured + "=9223"].map(value =>
    ({ config: `${configured}=${value}`, port: "", exit: 1, message: /port unverified/ })),
  { config: null, port: "", exit: 1, message: /port unverified/ },
);
const root = mkdtempSync(join(tmpdir(), "console-mcp-doctor-port-"));
try {
  for (const [index, test] of cases.entries()) {
    const config = join(root, `browser-${index}.env`);
    if (test.config !== null) writeFileSync(config, test.config ?? "# Use the worker default\n");
    const result = spawnSync("bash", ["-c", shell, "fixture", doctor, config], {
      encoding: "utf8", env: { ...process.env, LISTENERS: test.listeners ?? "",
        SS_RESULT: String(test.ss ?? 0), CURL_RESULT: String(test.curl ?? 0), PORT: String(test.port ?? 9223) },
    });
    assert.equal(result.status, test.exit, result.stderr);
    assert.match(result.stdout + result.stderr, test.message);
    assert.doesNotMatch(result.stdout + result.stderr, /UNEXPECTED_PROBE/);
    assert.equal(result.stdout.includes("CDP answered"), !test.curl && test.port !== "");
    if (test.exit) assert.doesNotMatch(result.stdout, /bound to expected loopback addresses/);
  }
} finally {
  rmSync(root, { recursive: true, force: true });
}
console.log(`Ubuntu doctor CDP: PASS (${cases.length} fixture cases, no host calls)`);
