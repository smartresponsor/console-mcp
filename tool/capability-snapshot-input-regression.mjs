import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const cli = fileURLToPath(new URL("./compare-capability-snapshot.mjs", import.meta.url));
const utf8Bom = Buffer.from([0xef, 0xbb, 0xbf]);
const snapshot = Buffer.from(JSON.stringify({
  observedAt: "2026-01-09T08:07:06Z", repo: null, looping: null, windows: null,
}), "utf8");

test("capability comparison accepts Windows UTF-8 BOM without changing parity evidence", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "cmcp-capability-input-"));
  async function report(name, bytes) {
    const file = path.join(root, name);
    await writeFile(file, bytes);
    return spawnSync(process.execPath, [cli, file], { encoding: "utf8", timeout: 15_000 });
  }
  try {
    const plain = await report("plain.json", snapshot);
    assert.equal(plain.status, 0, plain.stderr);
    const bom = await report("windows-export.json", Buffer.concat([utf8Bom, snapshot]));
    assert.equal(bom.status, 0, bom.stderr);
    assert.deepEqual(JSON.parse(bom.stdout), JSON.parse(plain.stdout));

    const malformed = await report("malformed.json", Buffer.concat([utf8Bom, Buffer.from("{")]));
    assert.equal(malformed.status, 1);
    assert.equal(JSON.parse(malformed.stderr).status, "CAPABILITY_SNAPSHOT_REPORT_FAILED");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
