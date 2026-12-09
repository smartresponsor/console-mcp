import assert from "node:assert/strict";
import { collectPairs } from "./jev-shadow-history-extract.mjs";

const capture = (task_id, event_id, text) => ({
  event: "executor_answer_captured", task_id, event_id, data: { latest_assistant: { text } },
});
const decision = (task_id, event_id) => ({
  event: "engine_decision_recorded", task_id, event_id, data: { decision_status: "continue" },
});
const evidence = {};
const candidates = collectPairs([
  capture("missing-new", "first", "Continue"),
  capture("missing-new", "empty", ""),
  decision("missing-new", "unmatched"),
  capture("later-capture", "paired", "Continue"),
  decision("later-capture", "matched"),
  capture("later-capture", "unpaired", "Continue"),
], evidence);
assert.deepEqual(candidates.map(({ capture_event_id, decision_event_id }) => [capture_event_id, decision_event_id]),
  [["paired", "matched"]]);
assert.equal(evidence.decisions_without_capture, 1);
assert.deepEqual(evidence.captured_without_decision.map(({ capture_event_id }) => capture_event_id), ["unpaired"]);
console.log("JEV_HISTORY_CAPTURE_EVIDENCE_REGRESSION_PASS");
