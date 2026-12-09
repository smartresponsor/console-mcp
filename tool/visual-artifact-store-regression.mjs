import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { createVisualArtifactRun } from "../dist/Infrastructure/Artifacts/VisualArtifactStore.js";

test("visual artifact runs preserve both manifests at the same capture instant", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "console-visual-run-"));
  const policy = { transcriptDir: root };
  const metadata = {
    producer: "localhost-inspect",
    platform: "web",
    cohort: "existing-user",
    taskId: "same-task",
    capturedAt: new Date("2026-01-09T08:07:06.123Z"),
  };
  const readJson = async (file) => JSON.parse(await readFile(file, "utf8"));
  try {
    const first = await createVisualArtifactRun(policy, null, { ...metadata, scenario: "first" });
    const second = await createVisualArtifactRun(policy, null, { ...metadata, scenario: "second" });

    assert.notEqual(first.runId, second.runId);
    assert.notEqual(first.runDir, second.runDir);
    assert.equal((await readJson(first.manifestPath)).scenario, "first");
    assert.equal((await readJson(second.manifestPath)).scenario, "second");
    assert.deepEqual(await readJson(second.todayManifestPath), {
      date: "2026-01-09", run_id: second.runId, target: "../2026-01-09/" + second.runId,
    });

    const requested = await createVisualArtifactRun(policy, null, { ...metadata, runId: "explicit-run" });
    assert.equal(requested.runId, "explicit-run");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("visual manifests serialize error counts as nonnegative integers", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "console-visual-count-"));
  const policy = { transcriptDir: root };
  try {
    for (const counters of [{ consoleErrors: NaN }, { failedRequests: Infinity }, { consoleErrors: -Infinity }]) {
      await assert.rejects(createVisualArtifactRun(policy, null, {
        producer: "localhost-inspect",
        platform: "web",
        ...counters,
      }), /counters must be finite/);
      assert.deepEqual(await readdir(root), []);
    }
    for (const [counters, expected] of [
      [{ consoleErrors: 3.9, failedRequests: -2.5 }, [3, 0]],
      [{ failedRequests: 2.1 }, [0, 2]],
      [{}, [0, 0]],
    ]) {
      const run = await createVisualArtifactRun(policy, null, {
        producer: "localhost-inspect",
        platform: "web",
        ...counters,
      });
      const manifest = JSON.parse(await readFile(run.manifestPath, "utf8"));
      assert.deepEqual([manifest.console_errors, manifest.failed_requests], expected);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
