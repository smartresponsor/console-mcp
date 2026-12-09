import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const groups = new Set(["database", "window", "archive", "file", "network", "transport"]);
const canonicalName = /^(?:read_|write)\.[a-z0-9_]+(?:\.[a-z0-9_]+)+$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const inScope = name => groups.has(name.split(".")[1]);

function compareSnapshot(observation, references) {
  assert.ok(observation && typeof observation === "object" && !Array.isArray(observation), "Expected a JSON object");
  const { observedAt } = observation;
  assert.ok(typeof observedAt === "string" && timestamp.test(observedAt), "observedAt must be an exact UTC timestamp");
  const parsedAt = new Date(observedAt);
  const normalizedAt = observedAt.includes(".") ? observedAt : observedAt.replace("Z", ".000Z");
  assert.ok(Number.isFinite(parsedAt.getTime()) && parsedAt.toISOString() === normalizedAt, "Invalid observedAt timestamp");

  const observedNameSets = new Map();
  const rows = Object.entries(references).map(([catalog, reference]) => {
    const observed = observation[catalog];
    const expected = new Set(reference);
    if (observed === null) {
      observedNameSets.set(catalog, null);
      return { catalog, status: "not_observed", expected: expected.size };
    }
    assert.ok(Array.isArray(observed) && observed.length > 0, `${catalog}: supply a nonempty catalog or explicit null`);
    assert.ok(observed.every(name => typeof name === "string" && canonicalName.test(name)),
      `${catalog}: invalid canonical name in observation`);
    assert.equal(new Set(observed).size, observed.length, `${catalog}: duplicate canonical names`);
    observedNameSets.set(catalog, [...observed].sort());
    const scoped = new Set(catalog === "windows" ? observed.filter(inScope) : observed);
    return { catalog, status: "observed", expected: expected.size, observedInScope: scoped.size,
      matched: [...expected].filter(name => scoped.has(name)).length,
      notAdvertised: [...expected].filter(name => !scoped.has(name)).sort(),
      referenceUnmatched: [...scoped].filter(name => !expected.has(name)).sort() };
  });
  const referenceNameSets = Object.keys(references).sort()
    .map(catalog => [catalog, [...new Set(references[catalog])].sort()]);
  const referenceNameSetsSha256 = createHash("sha256")
    .update(JSON.stringify(referenceNameSets), "utf8").digest("hex");
  const observedNameSetsSha256 = createHash("sha256")
    .update(JSON.stringify(Object.keys(references).sort().map(catalog => [catalog, observedNameSets.get(catalog)])), "utf8")
    .digest("hex");
  return { observedAt, referenceNameSetsSha256, observedNameSetsSha256, rows };
}

function selfTest() {
  const references = { repo: ["read_.repo.git.worktree.list"], looping: ["read_.engine.task.list"],
    windows: ["read_.network.host.routes", "read_.window.inventory"] };
  const valid = { observedAt: "2026-12-09T02:26:49Z", repo: null, looping: ["read_.engine.task.list"],
    windows: ["read_.window.inventory", "read_.web.page.capture"] };
  const [repo, looping, windows] = compareSnapshot(valid, references).rows;
  assert.deepEqual(repo, { catalog: "repo", status: "not_observed", expected: 1 });
  assert.equal(looping.matched, 1);
  assert.equal(windows.observedInScope, 1);
  assert.deepEqual(windows.notAdvertised, ["read_.network.host.routes"]);
  assert.deepEqual(windows.referenceUnmatched, []);
  for (const observedAt of [2026, "2026", "2026-12-09T02:26:49", "2026-02-30T00:00:00Z"]) {
    assert.throws(() => compareSnapshot({ ...valid, observedAt }, references), /observedAt/);
  }
  for (const empty of [[], undefined]) {
    assert.throws(() => compareSnapshot({ ...valid, windows: empty }, references), /nonempty catalog or explicit null/);
  }
  for (const malformed of ["read__network_host_routes", " read_.network.host.routes", "read_.network", 42]) {
    assert.throws(() => compareSnapshot({ ...valid, windows: [malformed] }, references), /invalid canonical name/);
  }
  assert.throws(() => compareSnapshot({ ...valid, windows: [...valid.windows, valid.windows[0]] }, references), /duplicate/);
  const unknown = { ...valid, repo: null, looping: null, windows: null };
  const unchanged = compareSnapshot(unknown, references);
  const renamed = compareSnapshot(unknown, {
    ...references, windows: ["read_.network.host.neighbors", "read_.window.inventory"],
  });
  assert.deepEqual(unchanged.rows, renamed.rows, "both snapshots have the same counts and unobserved rows");
  assert.notEqual(unchanged.referenceNameSetsSha256, renamed.referenceNameSetsSha256,
    "equal-size reference sets with different names must be distinguishable");
  assert.match(unchanged.referenceNameSetsSha256, /^[0-9a-f]{64}$/);
  const reordered = compareSnapshot(unknown, {
    windows: [...references.windows].reverse(), looping: references.looping, repo: references.repo,
  });
  assert.equal(unchanged.referenceNameSetsSha256, reordered.referenceNameSetsSha256,
    "ordering is not a reference name-set change");
  assert.notEqual(unchanged.referenceNameSetsSha256, compareSnapshot(unknown, {
    ...references, repo: references.looping, looping: references.repo,
  }).referenceNameSetsSha256, "catalog names must bind each set to its own scope");
  const validReport = compareSnapshot(valid, references);
  assert.match(validReport.observedNameSetsSha256, /^[0-9a-f]{64}$/);
  const differenceOutsideScope = compareSnapshot({
    ...valid, windows: ["read_.window.inventory", "read_.web.page.inspect"],
  }, references);
  assert.deepEqual(differenceOutsideScope.rows, validReport.rows);
  assert.notEqual(differenceOutsideScope.observedNameSetsSha256, validReport.observedNameSetsSha256);
  assert.equal(compareSnapshot({ ...valid, windows: [...valid.windows].reverse() }, references)
    .observedNameSetsSha256, validReport.observedNameSetsSha256);
  assert.notEqual(compareSnapshot({ ...valid, windows: null }, references)
    .observedNameSetsSha256, validReport.observedNameSetsSha256);
  console.log("CAPABILITY_SNAPSHOT_REPORT_REGRESSION_PASS");
}

try {
  const [input, ...extra] = process.argv.slice(2);
  assert.ok(input && extra.length === 0, "Usage: node tool/compare-capability-snapshot.mjs <snapshot.json|--self-test>");
  if (input === "--self-test") {
    selfTest();
  } else {
    let observation;
    // Windows PowerShell may prefix otherwise valid UTF-8 exports with a BOM.
    try { observation = JSON.parse(readFileSync(input, "utf8").replace(/^\uFEFF/u, "")); }
    catch { throw new Error("Snapshot must be a readable JSON file"); }
    const { REPO_FACADE_TOOL_NAMES } = await import("../dist/engine/repo-facade-tools.js");
    const { LOOPING_OWNED_TOOL_NAMES } = await import("../dist/engine/mcp-facades.js");
    const admission = JSON.parse(readFileSync(new URL("../policy/console-tool-admission.json", import.meta.url), "utf8"));
    const windows = admission.declarations.filter(entry =>
      entry.lifecycle !== "retired" && entry.consumers.includes("chatgpt") && inScope(entry.name))
      .map(entry => entry.name);
    console.log(JSON.stringify(compareSnapshot(observation, {
      repo: REPO_FACADE_TOOL_NAMES, looping: LOOPING_OWNED_TOOL_NAMES, windows,
    }), null, 2));
  }
} catch (error) {
  console.error(JSON.stringify({ ok: false, status: "CAPABILITY_SNAPSHOT_REPORT_FAILED", reason: error.message }));
  process.exitCode = 1;
}
