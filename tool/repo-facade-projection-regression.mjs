import assert from "node:assert/strict";
import {
  REPO_FACADE_TOOL_NAMES, OWNER_REPO_FACADE_TOOL_NAMES,
  repoFacadeToolNames, ownerRepoFacadeToolNames, excludeOwnerRepositoryTools,
} from "../dist/engine/repo-facade-tools.js";

const unrelated = "read_.system.console.describe";
const reviewOnly = [
  "write.repo.documentating.site.build",
  "write.repo.documentating.site.publish",
];
assert.equal(REPO_FACADE_TOOL_NAMES.length, 8);
assert.equal(new Set(REPO_FACADE_TOOL_NAMES).size, 8);
assert.equal(OWNER_REPO_FACADE_TOOL_NAMES.length, 41);
assert.equal(new Set(OWNER_REPO_FACADE_TOOL_NAMES).size, 41);

const canonical = new Set([...OWNER_REPO_FACADE_TOOL_NAMES, unrelated]);
const admitted = new Set(canonical);
const legacy = repoFacadeToolNames(canonical, admitted);
const owner = ownerRepoFacadeToolNames(canonical, admitted);
const review = ownerRepoFacadeToolNames(canonical, admitted, true);

assert.equal(legacy.size, 8);
assert.equal(owner.size, 39);
assert.equal(review.size, 41);
assert.deepEqual([...legacy], [...REPO_FACADE_TOOL_NAMES]);
assert.deepEqual([...review], [...OWNER_REPO_FACADE_TOOL_NAMES]);
assert.deepEqual([...review].filter(name => !owner.has(name)).sort(), reviewOnly);
for (const name of legacy) assert.ok(owner.has(name), name);
for (const names of [legacy, owner, review]) assert.equal(names.has(unrelated), false);

const profiles = [
  [legacy, repoFacadeToolNames],
  [owner, ownerRepoFacadeToolNames],
  [review, (registered, allowed) => ownerRepoFacadeToolNames(registered, allowed, true)],
];
const without = (names, missing) => new Set([...names].filter(name => name !== missing));
for (const [names, project] of profiles) {
  for (const missing of names) {
    assert.throws(() => project(without(canonical, missing), admitted),
      error => /unregistered or unadmitted/.test(error.message) && error.message.includes(missing));
    assert.throws(() => project(canonical, without(admitted, missing)),
      error => /unregistered or unadmitted/.test(error.message) && error.message.includes(missing));
  }
}
const baseWithoutReview = new Set([...canonical].filter(name => !reviewOnly.includes(name)));
assert.deepEqual(ownerRepoFacadeToolNames(baseWithoutReview, baseWithoutReview), owner);
assert.deepEqual(repoFacadeToolNames(baseWithoutReview, baseWithoutReview), legacy);

const registry = { forConsumerIncluding(consumer, names) {
  return { consumer, toolNames: names, toolCount: names.size };
} };
for (const consumer of ["chatgpt", "codex", "runner"]) {
  const projection = excludeOwnerRepositoryTools(registry, { consumer, toolNames: canonical });
  assert.deepEqual([...projection.toolNames], [unrelated]);
}
assert.ok(owner.has("write.repo.git.push.current.set.upstream"));
assert.equal(legacy.has("write.repo.git.push.current.set.upstream"), false);
assert.ok(legacy.has("write.repo.git.push.current.branch"));
console.log("ENG16_M5_ROUTE_PROJECTION_DELTA_PASS");
