import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, symlinkSync, linkSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
const root = mkdtempSync(join("/tmp", "safe-replace-"));
const digest = x => createHash("sha256").update(x).digest("hex");
const dir = join(root, "workspace");
const run = (file, before, updated, overrides = {}) => {
  const r = spawnSync("python3", ["-B", "ops/ubuntu/deployment/safe-replace.py"], {
    input: JSON.stringify({ workspace: dir, path: file, before_sha256: before, updated }),
    env: { ...process.env, CONSOLE_MCP_UNSAFE_REPLACE_TEST_ONLY: "1",
      CONSOLE_MCP_MANAGED_RUNTIME: "", CONSOLE_MCP_DEPLOYMENT_ADMISSION: "", ...overrides },
    encoding: "utf8"
  });
  return { status: r.status, result: JSON.parse(r.stdout) };
};
try {
  mkdirSync(dir);
  const blocked = spawnSync("python3", ["-B", "ops/ubuntu/deployment/safe-replace.py"], {
    input: JSON.stringify({ workspace: dir, path: join(dir, "missing"), before_sha256: digest("x"), updated: "y" }),
    env: { ...process.env, CONSOLE_MCP_UNSAFE_REPLACE_TEST_ONLY: "" }, encoding: "utf8"
  });
  assert.notEqual(blocked.status, 0, "production helper invocation must fail closed");
  assert.match(blocked.stdout, /disabled until filesystem confinement/);
  const target = join(dir, "file.txt"); writeFileSync(target, "alpha");

  for (const managed of [
    {CONSOLE_MCP_MANAGED_RUNTIME: "systemd"},
    {CONSOLE_MCP_MANAGED_RUNTIME: "smoke-test"},
    {CONSOLE_MCP_DEPLOYMENT_ADMISSION: "required"},
  ]) {
    const denied = run(target, digest("alpha"), "must not write", managed);
    assert.notEqual(denied.status, 0);
    assert.match(denied.result.error, /forbidden in managed runtime/);
    assert.equal(readFileSync(target, "utf8"), "alpha");
  }
  const first = run(target, digest("alpha"), "Привіт 🌍");
  assert.equal(first.status, 0, JSON.stringify(first));
  assert.equal(readFileSync(target, "utf8"), "Привіт 🌍");
  assert.notEqual(run(target, digest("alpha"), "overwrite").status, 0);
  assert.equal(readFileSync(target, "utf8"), "Привіт 🌍");
  const link = join(root, "link"); symlinkSync(dir, link);
  assert.notEqual(run(join(link, "file.txt"), digest("Привіт 🌍"), "bad").status, 0);
  assert.equal(readFileSync(target, "utf8"), "Привіт 🌍");
  const outside = join(root, "outside.txt"); writeFileSync(outside, "protected");
  assert.notEqual(run(outside, digest("protected"), "bad").status, 0);
  assert.equal(readFileSync(outside, "utf8"), "protected");
  assert.notEqual(run(join(dir, "bad\\u0000name"), digest("protected"), "bad").status, 0);
  const hardlink = join(dir, "hardlink.txt"); linkSync(target, hardlink);
  assert.notEqual(run(target, digest("Привіт 🌍"), "bad").status, 0);
  assert.equal(readFileSync(target, "utf8"), "Привіт 🌍");
  console.log("Safe replace regression: PASS (atomic UTF-8, content mismatch, symlink parent, hardlink)");
} finally { rmSync(root, { recursive: true, force: true }); }
