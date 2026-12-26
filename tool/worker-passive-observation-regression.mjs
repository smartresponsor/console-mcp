import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdirSync, appendFileSync, linkSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { QUALIFIED_CLI, adaptJsonlBytes, adaptNativeRecord } from "../dist/Infrastructure/Worker/worker-passive-adapters.js";
import { WorkerEventCustody } from "../dist/Infrastructure/Worker/worker-event-custody.js";

const qualification = JSON.parse(readFileSync(new URL("./worker-cli-feature-qualification.json", import.meta.url), "utf8"));
assert.equal(qualification.liveActivation, false);
assert.equal(qualification.credentialAccess, false);
assert.equal(qualification.providers.codex.version, QUALIFIED_CLI.codex.version);
assert.equal(qualification.providers.codex.jsonl, true);
assert.equal(qualification.providers.codex.hooks, true);
assert.equal(qualification.providers.grok.version, "1.0.116");
assert.equal(qualification.providers.grok.hooks, false);
assert.equal(qualification.providers.grok.eventVocabulary, "unverified");
assert.equal(qualification.providers.muse.version, "1.5.5");
assert.equal(qualification.providers.muse.hooks, false);
assert.equal(qualification.providers.chatgpt.jsonl, false);
assert.deepEqual(qualification.providers.chatgpt.browserEvidencePorts, [9224]);

const binding = {
  bindingId: randomUUID(), streamGeneration: randomUUID(), sessionRef: randomUUID(), provider: "codex", transport: "cli",
};
const turnRef = randomUUID();
const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const lines = [
  JSON.stringify({ type: "event_msg", payload: { type: "session_start" } }),
  JSON.stringify({ type: "event_msg", payload: { type: "task_started" } }),
  JSON.stringify({ type: "hook_started", event_name: "Stop" }),
  JSON.stringify({ type: "event_msg", payload: { type: "exec_approval_request" } }),
  JSON.stringify({ type: "event_msg", payload: { type: "rate_limit_reached" } }),
  JSON.stringify({ type: "event_msg", payload: { type: "task_complete" } }),
];
const adapted = adaptJsonlBytes(binding, Buffer.from(lines.join("\n") + "\n{\"type\":\"task_started\""), {
  eventIds: ids, sequenceStart: 0, observedAt: 1_800_000_000_000, turnRef,
});
assert.equal(adapted.pending, "partial");
assert.equal(adapted.results.length, 6);
assert.equal(adapted.results[0].observation.kind, "session.observed");
assert.equal(adapted.results[1].observation.kind, "turn.started");
assert.equal(adapted.results[2].observation.kind, "hook.stop");
assert.equal(adapted.results[3].observation.kind, "turn.waiting_approval");
assert.equal(adapted.results[4].observation.kind, "turn.rate_limited");
assert.equal(adapted.results[5].observation.kind, "turn.settled");
assert.equal(adapted.results[5].observation.proof, "structured_terminal");
assert.equal(JSON.stringify(adapted).includes("task_started\""), false);

const canary = "CANARY-SECRET-VALUE";
const leaked = adaptNativeRecord(binding, { type: "task_complete", text: canary, token: canary }, {
  eventId: randomUUID(), sequence: 1, observedAt: 1_800_000_000_000, turnRef,
});
assert.equal(leaked.diagnostic, "malformed_record");
assert.equal(JSON.stringify(leaked).includes(canary), false);
assert.equal(adaptNativeRecord(
  { ...binding, provider: "grok" }, { type: "task_started" },
  { eventId: randomUUID(), sequence: 1, observedAt: 1_800_000_000_000, turnRef },
).diagnostic, "unsupported_version");
assert.equal(adaptNativeRecord(
  { ...binding, provider: "muse" }, { type: "task_complete", prompt: canary },
  { eventId: randomUUID(), sequence: 1, observedAt: 1_800_000_000_000, turnRef },
).diagnostic, "malformed_record");
const browser = {
  bindingId: randomUUID(), streamGeneration: randomUUID(), sessionRef: randomUUID(), provider: "chatgpt", transport: "browser",
};
assert.equal(adaptNativeRecord(browser, { type: "browser_exact_stable", port: 9223 }, {
  eventId: randomUUID(), sequence: 1, observedAt: 1_800_000_000_000, turnRef,
}).diagnostic, "ambiguous_target");
const stable = adaptNativeRecord(browser, { type: "browser_exact_stable", port: 9224 }, {
  eventId: randomUUID(), sequence: 1, observedAt: 1_800_000_000_000, turnRef,
});
assert.equal(stable.observation.proof, "browser_exact_stable");
assert.equal(stable.observation.confidence, "corroborated");

const root = join(tmpdir(), `worker-custody-${randomUUID()}`);
mkdirSync(root, { mode: 0o700 });
const key = randomBytes(32);
let now = 1_800_000_000_000;
const custody = new WorkerEventCustody(root, key, "owner-A", () => now);
const observations = adapted.results.map((result) => result.observation);
custody.commit(observations);
assert.throws(() => custody.commit([], true), /CRASH_BEFORE_COMMIT/);
assert.equal(custody.readCommitted().length, observations.length);
appendFileSync(join(root, "events.jsonl"), "{\"version\":1");
assert.equal(custody.readCommitted().length, observations.length, "partial tail is not recovered");
const recovered = custody.recover();
const status = recovered.status("owner-A", binding.bindingId);
assert.equal(status.ok, true);
assert.equal(status.session.state.turn, "settled");
assert.equal(status.session.state.session, "bound");
const page = recovered.read("owner-A", { bindingId: binding.bindingId, limit: 10 });
assert.equal(page.events.length, observations.length);
const restarted = new WorkerEventCustody(root, key, "owner-A", () => now).recover();
const continued = restarted.read("owner-A", { bindingId: binding.bindingId, cursor: page.nextCursor, limit: 10 });
assert.equal(continued.ok, true);
assert.equal(continued.continuity, "continuous");
const rotated = new WorkerEventCustody(root, randomBytes(32), "owner-A", () => now).recover();
assert.equal(rotated.read("owner-A", { bindingId: binding.bindingId, cursor: page.nextCursor, limit: 10 }).ok, false);
assert.equal(rotated.list("owner-A").sessions.length, 1);

const linked = join(root, "events-link.jsonl");
linkSync(join(root, "events.jsonl"), linked);
assert.throws(() => custody.readCommitted(), /CUSTODY_LINK/);
rmSync(linked);
const openMode = join(tmpdir(), `worker-custody-open-${randomUUID()}`);
const previousUmask = process.umask(0);
mkdirSync(openMode, { mode: 0o707 });
process.umask(previousUmask);
assert.throws(() => new WorkerEventCustody(openMode, key, "owner-A", () => now).readCommitted(), /CUSTODY_MODE/);
const real = join(tmpdir(), `worker-custody-real-${randomUUID()}`);
mkdirSync(real, { mode: 0o700 });
const alias = join(tmpdir(), `worker-custody-alias-${randomUUID()}`);
symlinkSync(real, alias);
assert.throws(() => new WorkerEventCustody(alias, key, "owner-A", () => now).readCommitted(), /CUSTODY_LINK/);

const index = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
const policy = readFileSync(new URL("../policy/console-tool-admission.json", import.meta.url), "utf8");
const facades = readFileSync(new URL("../src/engine/mcp-facades.ts", import.meta.url), "utf8");
for (const marker of ["worker-passive-adapters", "worker-event-custody", "registerWorkerObservationDraft"]) {
  assert.equal(index.includes(marker), false, marker);
  assert.equal(facades.includes(marker), false, marker);
}
assert.equal(policy.includes("read_.worker.session.list"), false);
console.log("WORKER_PASSIVE_OBSERVATION_M2B_PASS");
