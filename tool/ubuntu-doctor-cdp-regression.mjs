import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const doctor = fileURLToPath(new URL("../ops/ubuntu/script/doctor.sh", import.meta.url));
const shell = `
  set -euo pipefail
  curl() {
    [[ "$*" == '--disable --noproxy * --fail --silent --max-time 3 http://127.0.0.1:9223/json/version' ]] || return 98
    return "$CURL_RESULT"
  }
  ss() {
    [[ "$*" == '-H -ltn sport = :9223' ]] || return 99
    printf '%s' "$LISTENERS"
    return "$SS_RESULT"
  }
  # The sourced unit must not enter the regular host doctor.
  systemctl() { exit 97; }
  source "$1"
  check_browser_cdp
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
for (const test of cases) {
  const result = spawnSync("bash", ["-c", shell, "fixture", doctor], {
    encoding: "utf8", env: { ...process.env, LISTENERS: test.listeners,
      SS_RESULT: String(test.ss ?? 0), CURL_RESULT: String(test.curl ?? 0) },
  });
  assert.equal(result.status, test.exit, result.stderr);
  assert.match(result.stdout + result.stderr, test.message);
  assert.equal(result.stdout.includes("CDP answered"), !test.curl);
  if (test.exit) assert.doesNotMatch(result.stdout, /bound to expected loopback addresses/);
}
console.log("Ubuntu doctor CDP: PASS (8 fixture cases, no host calls)");
