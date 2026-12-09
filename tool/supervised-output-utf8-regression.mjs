import assert from "node:assert/strict";
import { truncateOutput } from "../dist/Infrastructure/Process/SupervisedCommand.js";

for (const [text, limit, expected, truncated] of [
  ["A🙂B", 4, "A", true],
  ["A🙂B", 5, "A🙂", true],
  ["a€z", 3, "a", true],
  ["Ж", 1, "", true],
  ["漢字", 4, "漢", true],
  ["é", 2, "é", false],
  ["abc", 1, "a", true],
  ["abc", 0, "", true],
]) {
  const result = truncateOutput(text, limit);
  assert.deepEqual(result, { text: expected, truncated }, JSON.stringify({ text, limit }));
  assert.ok(Buffer.byteLength(result.text) <= limit);
}
console.log("SUPERVISED_OUTPUT_UTF8_REGRESSION_PASS");
