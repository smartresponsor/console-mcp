import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { normalizeAeqhResult } from "../src/engine/aeqh-result-contract.ts";

const here = dirname(fileURLToPath(import.meta.url));
const golden = JSON.parse(readFileSync(join(here, "fixtures/aeqh-result-v1-golden.json"), "utf8"));

for (const [index, case_] of golden.entries()) {
  const actual = normalizeAeqhResult(case_.input, case_.result_ref);
  assert.deepEqual(actual, case_.expect, `golden case ${index}`);
  for (const key of Object.keys(case_.input)) {
    assert.deepEqual(actual[key], case_.input[key], `legacy key ${key} survives case ${index}`);
  }
}

const held = normalizeAeqhResult({ ok: false, status: "GIT_NAMESPACE_PROTECTION_REQUIRED" }, "GitOwnershipContract");
assert.equal(held.exit_category, "held");
assert.equal(held.exit_code, 3);
assert.equal(held.schema, "aeqh.result/v1");

const unclassified = normalizeAeqhResult({ ok: false, status: "not a stable id" }, null);
assert.equal(unclassified.stable_id, "UNCLASSIFIED");
assert.equal(unclassified.exit_category, "failed");
assert.equal(unclassified.exit_code, 1);
assert.equal(unclassified.result_ref, null);

console.log("AEQH_RESULT_CONTRACT_REGRESSION_PASS");
