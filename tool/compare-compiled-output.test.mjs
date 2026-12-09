import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("./compare-compiled-output.mjs", import.meta.url));
const expectedDigest = "c48145e81317c9d562b9acb35ce689a3a19595d462a88ff30f9c5160a3c7c4e8";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "console-mcp-compiled-contract-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const first = join(root, "first output");
  const second = join(root, "second output");
  for (const [directory, reverse] of [[first, false], [second, true]]) {
    mkdirSync(directory);
    const entrypoint = () => writeFileSync(join(directory, "index.js"), "compiled\n");
    if (!reverse) entrypoint();
    mkdirSync(join(directory, "nested"));
    writeFileSync(join(directory, "nested", "data.bin"), Buffer.from([0, 255, 13, 10]));
    if (reverse) entrypoint();
  }
  return { root, first, second };
}

function run(...args) {
  return runFrom(undefined, ...args);
}

function runFrom(cwd, ...args) {
  const result = spawnSync(process.execPath, [script, ...args], {
    cwd,
    encoding: "utf8",
    timeout: 10_000,
  });
  assert.ifError(result.error);
  assert.equal(result.signal, null);
  return result;
}

test("identical compiled bytes have the same golden digest in either direction", (t) => {
  const { first, second } = fixture(t);
  for (const args of [[first, second], [second, first]]) {
    const result = run(...args);
    assert.equal(result.status, 0);
    assert.equal(result.stderr, "");
    assert.deepEqual(JSON.parse(result.stdout), {
      ok: true, scope: "compiled_file_bytes", files: 2, manifestSha256: expectedDigest,
    });
  }
});

test("missing, extra, and same-size changed files produce sorted reasons and exit 1", (t) => {
  const { first, second } = fixture(t);
  writeFileSync(join(first, "z.js"), "first");
  writeFileSync(join(second, "a.js"), "second");
  writeFileSync(join(second, "nested", "data.bin"), Buffer.from([0, 254, 13, 10]));
  const result = run(first, second);
  assert.equal(result.status, 1);
  assert.equal(result.stderr, "");
  assert.deepEqual(JSON.parse(result.stdout), {
    ok: false, scope: "compiled_file_bytes", differences: [
      { path: "a.js", difference: "only_second" },
      { path: "nested/data.bin", difference: "different_bytes" },
      { path: "z.js", difference: "only_first" },
    ],
  });
});

test("wrong argument count, invalid entry point and the same root produce exit 2", (t) => {
  const { first, second } = fixture(t);
  rmSync(join(second, "index.js"));
  const missing = run(first, second);
  assert.equal(missing.status, 2);
  assert.equal(missing.stdout, "");
  assert.match(missing.stderr, /^Second input has no regular index\.js; run the build first:/);
  mkdirSync(join(second, "index.js"));
  for (const [args, message] of [
    [[first], /Usage:/],
    [[first, second], /regular index\.js/],
    [[first, first + sep + "."], /two distinct/],
  ]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, message);
  }
});

test("a linked directory is not accepted as compiled output", (t) => {
  const { first, second } = fixture(t);
  symlinkSync(join(second, "nested"), join(first, "linked"), process.platform === "win32" ? "junction" : "dir");
  const result = run(first, second);
  assert.equal(result.status, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /Unsupported build entry: "linked"/);
});

test("compares complete files spanning multiple read chunks", (t) => {
  const { first, second } = fixture(t);
  const multi = Buffer.alloc(2 * 1024 * 1024 + 7, 0x53);
  writeFileSync(join(first, "payload.bin"), multi);
  writeFileSync(join(second, "payload.bin"), multi);
  const equal = run(first, second);
  assert.equal(equal.status, 0);
  assert.equal(JSON.parse(equal.stdout).files, 3);
  multi[multi.length - 1] ^= 1;
  writeFileSync(join(second, "payload.bin"), multi);
  const unequal = run(first, second);
  assert.equal(unequal.status, 1);
  assert.deepEqual(JSON.parse(unequal.stdout).differences, [
    { path: "payload.bin", difference: "different_bytes" },
  ]);
});

test("nested compiled output roots are invalid in either order", (t) => {
  const { first } = fixture(t);
  const nestedOutput = join(first, "nested build");
  mkdirSync(nestedOutput);
  writeFileSync(join(nestedOutput, "index.js"), "compiled\n");
  for (const args of [[first, nestedOutput], [nestedOutput, first]]) {
    const result = run(...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /build directories must not overlap/);
  }
});

test("empty input paths never resolve to the working directory", (t) => {
  const { first, second } = fixture(t);
  for (const args of [["", second], [second, ""]]) {
    const result = runFrom(first, ...args);
    assert.equal(result.status, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /input path must not be empty/);
  }
});
