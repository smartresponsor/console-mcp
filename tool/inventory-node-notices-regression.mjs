import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./inventory-node-notices.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "console-node-notices-"));
const base = { name: "fixture-package", version: "1.0.0" };
const location = join(root, "node_modules", base.name);
const relative = "node_modules/" + base.name;
function runWith(record) {
  writeFileSync(join(location, "package.json"), JSON.stringify(record));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages: { [relative]: record } }));
  const result = spawnSync(process.execPath, [script, "."], { cwd: root, encoding: "utf8", timeout: 5000 });
  assert.ifError(result.error);
  assert.equal(result.stderr, "");
  return { status: result.status, report: JSON.parse(result.stdout) };
}
try {
  mkdirSync(location, { recursive: true });
  writeFileSync(join(location, "LICENSE"), "Synthetic license filename fixture; contents not assessed.\n");
  for (const record of [base, { ...base, license: " " }]) {
    const missing = runWith(record);
    assert.equal(missing.status, 1);
    assert.deepEqual(missing.report.missingLicenseMetadata, [base]);
    assert.deepEqual(missing.report.missingLicenseFiles, []);
  }
  const present = runWith({ ...base, license: "MIT" });
  assert.equal(present.status, 0);
  assert.deepEqual(present.report.missingLicenseMetadata, []);
  console.log("NODE_NOTICE_METADATA_REGRESSION_PASS");
} finally {
  rmSync(root, { recursive: true, force: true });
}
