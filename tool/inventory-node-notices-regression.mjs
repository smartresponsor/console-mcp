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
function runWith(record, extra = {}, locked = record) {
  writeFileSync(join(location, "package.json"), JSON.stringify(record));
  writeFileSync(join(root, "package-lock.json"), JSON.stringify({ packages: { [relative]: locked, ...extra } }));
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
  writeFileSync(join(location, "NOTICE.txt"), "Synthetic notice fixture; contents not assessed.");
  writeFileSync(join(location, "NOTICE"), "Synthetic notice filename fixture.");
  mkdirSync(join(location, "NOTICE.md"));
  const notices = runWith({ ...base, license: "MIT" });
  assert.equal(notices.status, 0);
  assert.deepEqual(notices.report.standaloneNotices, [
    { ...base, path: relative, files: ["NOTICE", "NOTICE.txt"] },
  ]);
  rmSync(join(location, "LICENSE"));
  const noticeOnly = runWith({ ...base, license: "MIT" });
  assert.equal(noticeOnly.status, 1, "A NOTICE must not substitute for a license file");
  assert.deepEqual(noticeOnly.report.missingLicenseFiles, [base]);
  assert.deepEqual(noticeOnly.report.standaloneNotices, notices.report.standaloneNotices);
  writeFileSync(join(location, "LICENSE"), "Synthetic license filename fixture.");
  const required = "node_modules/fixture-required";
  const optional = "node_modules/fixture-optional";
  const partial = runWith({ ...base, license: "MIT" }, {
    [required]: { version: "2.0.0", license: "ISC" },
    [optional]: { version: "3.0.0", optional: true },
  });
  assert.equal(partial.status, 1);
  assert.equal(partial.report.installed, 1);
  assert.deepEqual(partial.report.missingRequiredPackages, [{ path: required, version: "2.0.0" }]);
  assert.deepEqual(partial.report.licenseCounts, { MIT: 1 });
  const optionalOnly = runWith({ ...base, license: "MIT" }, { [optional]: { optional: true } });
  assert.equal(optionalOnly.status, 0);
  assert.deepEqual(optionalOnly.report.missingRequiredPackages, []);
  const wrongName = runWith({ ...base, name: "wrong-package", license: "MIT" }, {}, {
    version: base.version, license: "MIT",
  });
  assert.equal(wrongName.status, 1);
  assert.deepEqual(wrongName.report.metadataMismatches, [
    { name: "wrong-package", version: base.version, expectedName: base.name },
  ]);
  const alias = { ...base, name: "@fixture/real-package", license: "MIT" };
  assert.equal(runWith(alias, {}, alias).status, 0, "A lockfile alias can pin a different package name");
  const scopedPath = "node_modules/@fixture/scoped";
  const scoped = join(root, ...scopedPath.split("/"));
  mkdirSync(scoped, { recursive: true });
  writeFileSync(join(scoped, "package.json"), JSON.stringify({ name: "@fixture/scoped", version: "1.0.0", license: "MIT" }));
  writeFileSync(join(scoped, "LICENSE"), "Synthetic license filename fixture.");
  assert.equal(runWith({ ...base, license: "MIT" }, { [scopedPath]: { version: "1.0.0", license: "MIT" } }).status, 0);
  const malformedPath = "node_modules/fixture-malformed";
  const malformed = join(root, ...malformedPath.split("/"));
  mkdirSync(malformed, { recursive: true });
  for (const contents of ["{", "null", "[]", "123"]) {
    writeFileSync(join(malformed, "package.json"), contents);
    const diagnostic = runWith({ ...base, license: "MIT" }, {
      [malformedPath]: { version: "4.0.0", license: "MIT", optional: true },
    });
    assert.equal(diagnostic.status, 1);
    assert.deepEqual(diagnostic.report.invalidPackageMetadata, [{ path: malformedPath, version: "4.0.0" }]);
    assert.deepEqual(diagnostic.report.licenseCounts, { MIT: 1 });
  }
  console.log("NODE_NOTICE_METADATA_REGRESSION_PASS");
} finally {
  rmSync(root, { recursive: true, force: true });
}
