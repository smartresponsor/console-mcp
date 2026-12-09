import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

test("challenger report distinguishes historical evidence from current replay", async () => {
  const reportPath = fileURLToPath(new URL("./jev-challenger-adjudication-report.mjs", import.meta.url));
  const ledger = JSON.parse(await readFile(new URL("./fixture/jev-challenger-adjudicated.json", import.meta.url)));
  const run = spawnSync(process.execPath, [reportPath], { encoding: "utf8" });
  assert.ifError(run.error);
  assert.equal(run.stderr, "");
  const report = JSON.parse(run.stdout);
  assert.equal(report.evaluation_basis, "recorded_challenger_ledger");
  assert.equal(report.current_contract_replayed, false);
  assert.equal(report.semantic_contract_version, ledger.semantic_contract_version);

  const adjudicated = ledger.cases.filter(row => row.adjudication_status === "adjudicated" && typeof row.truth_marker === "string");
  const recordedWrong = adjudicated.filter(row => !row.jev_abstained && row.jev_marker !== null && row.jev_marker !== row.truth_marker);
  assert.equal(report.adjudicated_cases, adjudicated.length);
  assert.equal(report.jev.wrong_promoted, recordedWrong.length);
  assert.deepEqual(report.rows.filter(row => row.jev_verdict === "wrong").map(row => row.name), recordedWrong.map(row => row.name));
  if (recordedWrong.length > 0) {
    assert.equal(run.status, 1);
    assert.equal(report.promotion_ready, false);
  }
});

test("blank IDs and padded aliases do not count as independent adjudications", async () => {
  const root = await mkdtemp(join(tmpdir(), "console-jev-ids-"));
  try {
    const entrypoint = join(root, "jev-challenger-adjudication-report.mjs");
    await copyFile(new URL("./jev-challenger-adjudication-report.mjs", import.meta.url), entrypoint);
    await mkdir(join(root, "fixture"));
    const cases = ["fixture-1", "fixture-1 ", "   ", "fixture-2"].map((task_id) => ({
      name: task_id, task_id, adjudication_status: "adjudicated",
      truth_marker: "continue", router_marker: "continue", jev_marker: "continue",
    }));
    await writeFile(join(root, "fixture", "jev-challenger-adjudicated.json"), JSON.stringify({ cases }));
    const run = spawnSync(process.execPath, [entrypoint], { encoding: "utf8", timeout: 5000 });
    assert.ifError(run.error);
    assert.equal(run.status, 1);
    const report = JSON.parse(run.stdout);
    assert.equal(report.status, "JEV_CHALLENGER_NON_UNIQUE_TASK_IDS");
    assert.equal(report.unique_adjudicated_tasks, 2);
    assert.equal(report.duplicate_or_missing_task_ids, 2);
    assert.equal(report.promotion_ready, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("unrecorded decisions block promotion without counting as wrong decisions", async () => {
  const root = await mkdtemp(join(tmpdir(), "console-jev-unrecorded-"));
  try {
    const entrypoint = join(root, "jev-challenger-adjudication-report.mjs");
    await copyFile(new URL("./jev-challenger-adjudication-report.mjs", import.meta.url), entrypoint);
    await mkdir(join(root, "fixture"));
    const cases = [{}, { jev_marker: false }, { jev_marker: " " },
      { jev_marker: null }, { jev_marker: "continue" }].map((fields, index) => ({
        name: "fixture-" + index, task_id: String(index), adjudication_status: "adjudicated",
        truth_marker: "continue", router_marker: "continue", ...fields,
      }));
    const ledgerPath = join(root, "fixture", "jev-challenger-adjudicated.json");
    const report = async () => {
      await writeFile(ledgerPath, JSON.stringify({ cases }));
      const run = spawnSync(process.execPath, [entrypoint], { encoding: "utf8", timeout: 5000 });
      assert.ifError(run.error);
      assert.equal(run.status, 1);
      return JSON.parse(run.stdout);
    };
    const missing = await report();
    assert.equal(missing.status, "JEV_CHALLENGER_UNRECORDED_MARKERS");
    assert.equal(missing.jev.unrecorded, 3);
    assert.equal(missing.jev.wrong_promoted, 0);
    assert.equal(missing.jev.direct, 1);
    assert.equal(missing.jev.abstained, 1);
    assert.equal(missing.promotion_ready, false);

    cases[4].jev_marker = "wrong";
    const wrong = await report();
    assert.equal(wrong.status, "JEV_CHALLENGER_WRONG_PROMOTED_MARKER");
    assert.equal(wrong.jev.wrong_promoted, 1);
    assert.equal(wrong.jev.unrecorded, 3);
    assert.equal(wrong.promotion_ready, false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
