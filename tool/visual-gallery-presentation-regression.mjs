import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { renderDirectory } from "./visual-gallery-server.mjs";

test("gallery separates ordinary screenshot names from explicit status markers", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "visual-gallery-labels-"));
  try {
    for (const [run, file] of [
      ["normal-run", "shared-screen.png"],
      ["failed-run", "checkout-failed.png"],
      ["attention-run", "page-attention.png"],
    ]) {
      const folder = path.join(root, run);
      await mkdir(folder);
      await writeFile(path.join(folder, "manifest.json"), '{"status":"GREEN"}');
      await writeFile(path.join(folder, file), "");
    }

    for (const [run, contents] of [
      ["malformed-evidence", "{"],
      ["non-object-evidence", "[]"],
      ["invalid-counter-evidence", '{"status":"GREEN","console_errors":-4}'],
      ["positive-evidence", '{"status":"FAILED"}'],
    ]) {
      const folder = path.join(root, run);
      await mkdir(path.join(folder, "second"), { recursive: true });
      await writeFile(path.join(folder, "manifest.json"), '{"status":"GREEN"}');
      await writeFile(path.join(folder, "second", "manifest.json"), contents);
    }
    const html = await renderDirectory("/", root);
    assert.match(html, /class="folder status-not_verified" href="\/malformed-evidence\/"/);
    assert.match(html, /class="folder status-not_verified" href="\/non-object-evidence\/"/);
    assert.match(html, /class="folder status-not_verified" href="\/invalid-counter-evidence\/"/);
    assert.match(html, /class="folder status-attention attention" href="\/positive-evidence\/"/);
    assert.match(html, /class="folder status-green" href="\/normal-run\/"/);
    assert.match(html, /class="folder status-attention attention" href="\/failed-run\/"/);
    assert.match(html, /class="folder status-attention attention" href="\/attention-run\/"/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("gallery Back links preserve the encoded parent path", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "visual-gallery-back-"));
  const parentName = "démo 50%";
  const parent = path.join(root, parentName);
  const child = path.join(parent, "run");
  const parentUrl = "/" + encodeURIComponent(parentName) + "/";
  try {
    await mkdir(child, { recursive: true });
    const nested = await renderDirectory(parentUrl + "run/", child);
    assert.ok(nested.includes('<a href="' + parentUrl + '">← Back</a>'));

    const firstLevel = await renderDirectory(parentUrl, parent);
    assert.ok(firstLevel.includes('<a href="/">← Back</a>'));
    assert.ok(firstLevel.includes('href="' + parentUrl + 'run/"'));

    const galleryRoot = await renderDirectory("/", root);
    assert.doesNotMatch(galleryRoot, /← Back/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
