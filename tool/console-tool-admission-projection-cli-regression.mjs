import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const fixture = await mkdtemp(path.join(os.tmpdir(), "console-admission-cli-"));
const root = path.join(fixture, "console");
const infra = path.join(fixture, "infrastructure");
const alternate = path.join(fixture, "alternate infrastructure");
const cli = path.join(root, "tool", "console-tool-admission-projection-cli.mjs");

function run(args = [], override, fail = false) {
  const env = { ...process.env };
  delete env.MCP_INFRASTRUCTURE_ROOT;
  delete env.FIXTURE_FAIL;
  if (override) env.MCP_INFRASTRUCTURE_ROOT = override;
  if (fail) env.FIXTURE_FAIL = "1";
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd: fixture, env, encoding: "utf8", timeout: 10000,
  });
  assert.ifError(result.error);
  return result;
}

try {
  await mkdir(path.dirname(cli), { recursive: true });
  await copyFile(new URL("console-tool-admission-projection-cli.mjs", import.meta.url), cli);
  for (const owner of [infra, alternate]) {
    const dir = path.join(owner, "admission");
    await mkdir(dir, { recursive: true });
    for (const file of ["console-tool-admission-projection-cli.mjs", "validate-runtime-admission-copy.mjs"]) {
      await writeFile(path.join(dir, file),
        'console.log(JSON.stringify(process.argv.slice(2))); process.exit(process.env.FIXTURE_FAIL ? 17 : 0);');
    }
  }
  for (const owner of [infra, alternate]) {
    const override = owner === infra ? undefined : owner;
    for (const mode of [[], ["--check"], ["--write"]]) {
      const result = run(mode, override);
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(JSON.parse(result.stdout), mode[0] === "--write"
        ? ["--write-runtime", root, owner] : [root, owner]);
    }
  }
  assert.equal(run(["--write"], undefined, true).status, 17);
  assert.equal(run(["--check"], undefined, true).status, 17);
  assert.equal(run(["--invalid"]).status, 2);
  assert.equal(run(["--check", "extra"]).status, 2);
  assert.notEqual(run(["--check"], path.join(fixture, "missing")).status, 0);
  assert.notEqual(run(["--write"], path.join(fixture, "missing")).status, 0);
  console.log("CONSOLE_EXTERNAL_ADMISSION_CLI_DISPATCH_PASS");
} finally {
  await rm(fixture, { recursive: true, force: true });
}
