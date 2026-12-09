import assert from "node:assert/strict";
import { mkdtemp, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { readLatestBuildCommand } from "../dist/Infrastructure/Transcript/TranscriptReader.js";

test("capture context finds the newest usable build transcript despite malformed newer entries", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "cmcp-transcript-build-"));
  async function add(name, content, seconds) {
    const file = path.join(dir, name + ".json");
    await writeFile(file, content, "utf8");
    const time = 1760000000 + seconds;
    await utimes(file, time, time);
  }
  try {
    await add("older", '{"command":"composer","args":["validate"]}', 0);
    await add("newest-valid", '{"command":"npm","args":["run","build"]}', 10);
    await add("bad-args", '{"command":"npm","args":"test"}', 20);
    await add("null", "null", 30);
    await add("partial", '{"command":', 40);
    assert.equal(await readLatestBuildCommand(dir), "npm run build");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
