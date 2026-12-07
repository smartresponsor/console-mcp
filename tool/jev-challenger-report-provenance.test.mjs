import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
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
