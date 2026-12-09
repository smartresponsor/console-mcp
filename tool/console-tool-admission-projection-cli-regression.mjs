import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = await mkdtemp(path.join(os.tmpdir(), "console-admission-projection-cli-"));
const manifestPath = path.join(root, "policy", "console-tool-admission.json");
const overridesFrom = "policy/console-tool-admission-overrides.json";

function run(mode) {
  const result = spawnSync(process.execPath, ["tool/console-tool-admission-projection-cli.mjs", mode], {
    cwd: root, encoding: "utf8", timeout: 10000,
  });
  assert.ifError(result.error);
  return result;
}

async function writeJson(relative, value) {
  await writeFile(path.join(root, relative), JSON.stringify(value, null, 2) + "\n");
}

try {
  await mkdir(path.join(root, "tool"));
  await mkdir(path.join(root, "policy"));
  for (const file of ["console-tool-admission-projection-cli.mjs", "console-tool-admission-projection.mjs"]) {
    await copyFile(new URL(file, import.meta.url), path.join(root, "tool", file));
  }

  await writeJson("policy/console-tool-catalog-index.json", { fragments: ["policy/catalog.json"] });
  await writeJson("policy/catalog.json", { tools: [{ canonicalName: "read_.example.fixture.status" }] });
  await writeJson(overridesFrom, { overrides: {} });
  const written = run("--write");
  assert.equal(written.status, 0, written.stderr);
  const original = await readFile(manifestPath, "utf8");
  const manifest = JSON.parse(original);
  assert.equal(manifest.overridesFrom, overridesFrom);
  const unchanged = run("--check");
  assert.equal(unchanged.status, 0, unchanged.stderr);
  assert.equal(JSON.parse(unchanged.stdout).status, "CONSOLE_TOOL_ADMISSION_PROJECTION_GREEN");

  for (const [variant, broken] of [
    ["wrong", { ...manifest, overridesFrom: "policy/unrelated.json" }],
    ["missing", Object.fromEntries(Object.entries(manifest).filter(([key]) => key !== "overridesFrom"))],
  ]) {
    await writeJson("policy/console-tool-admission.json", broken);
    const before = await readFile(manifestPath, "utf8");
    const checked = run("--check");
    assert.equal(checked.status, 1, `Override source (${variant}) must drift: ${checked.stdout}${checked.stderr}`);
    const diagnostic = JSON.parse(checked.stderr);
    assert.equal(diagnostic.status, "CONSOLE_TOOL_ADMISSION_PROJECTION_DRIFT");
    assert.equal(diagnostic.overridesFromChanged, true);
    assert.equal(diagnostic.currentCount, 1);
    assert.equal(diagnostic.projectedCount, 1);
    assert.equal(await readFile(manifestPath, "utf8"), before, "--check must not rewrite the manifest");
  }
  console.log("CONSOLE_ADMISSION_OVERRIDE_PROVENANCE_REGRESSION_PASS");
} finally {
  await rm(root, { recursive: true, force: true });
}
