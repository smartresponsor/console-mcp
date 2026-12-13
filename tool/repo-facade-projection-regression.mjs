import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { loadConsolePolicy } from "../dist/Policy/ConsolePolicy.js";
import { CanonicalToolRegistry, createConsumerFilteredServer } from "../dist/engine/canonical-tool-registry.js";
import { createRepoCanonicalRegistrar } from "../dist/engine/repo-canonical-registrar.js";
import { registerGitInspectionTools } from "../dist/tool/git-inspection.js";
import { registerGitWorktreeTools } from "../dist/tool/git-worktree.js";
import { registerGitRepoPeerTools } from "../dist/tool/git-repo-peer.js";
import { registerWorkspaceStatusTool } from "../dist/tool/workspace-status.js";
import { registerWorkspaceScopeTools } from "../dist/tool/workspace-scope.js";
import { registerReplaceInFileTool } from "../dist/tool/replace-in-file.js";
import { registerApplyPatchTool } from "../dist/tool/apply-patch.js";
import { registerDocumentatingSiteTools } from "../dist/tool/documentating-site.js";
import {
  GIT_FACADE_IDENTITY, GIT_FACADE_TOOL_NAMES, GIT_FACADE_OWNER_TOOL_NAMES,
  gitFacadeToolNames, gitFacadeOwnerToolNames, excludeGitFacadeOwnerTools,
} from "../dist/engine/repo-facade-tools.js";

assert.deepEqual(GIT_FACADE_IDENTITY, {name: "git-facade", title: "Git Facade"});
const unrelated = "read_.system.console.describe";
const reviewOnly = [
  "write.repo.documentating.site.build",
  "write.repo.documentating.site.publish",
];
assert.equal(GIT_FACADE_TOOL_NAMES.length, 8);
assert.equal(new Set(GIT_FACADE_TOOL_NAMES).size, 8);
assert.equal(GIT_FACADE_OWNER_TOOL_NAMES.length, 39);
assert.equal(new Set(GIT_FACADE_OWNER_TOOL_NAMES).size, 39);

const canonical = new Set([...GIT_FACADE_OWNER_TOOL_NAMES, unrelated]);
const admitted = new Set(canonical);
const legacy = gitFacadeToolNames(canonical, admitted);
const owner = gitFacadeOwnerToolNames(canonical, admitted);
const review = gitFacadeOwnerToolNames(canonical, admitted, true);

assert.equal(legacy.size, 8);
assert.equal(owner.size, 37);
assert.equal(review.size, 39);
assert.deepEqual([...legacy], [...GIT_FACADE_TOOL_NAMES]);
assert.deepEqual([...review], [...GIT_FACADE_OWNER_TOOL_NAMES]);
assert.deepEqual([...review].filter(name => !owner.has(name)).sort(), reviewOnly);
for (const name of legacy) assert.ok(owner.has(name), name);
for (const names of [legacy, owner, review]) assert.equal(names.has(unrelated), false);

const profiles = [
  [legacy, gitFacadeToolNames],
  [owner, gitFacadeOwnerToolNames],
  [review, (registered, allowed) => gitFacadeOwnerToolNames(registered, allowed, true)],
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
assert.deepEqual(gitFacadeOwnerToolNames(baseWithoutReview, baseWithoutReview), owner);
assert.deepEqual(gitFacadeToolNames(baseWithoutReview, baseWithoutReview), legacy);

// Model the published policy using the real projection engine, without
// importing Console's listener or executing any real tool handlers.
const admissionManifest = JSON.parse(readFileSync(
  new URL("../policy/console-tool-admission.json", import.meta.url), "utf8",
));
const declarations = admissionManifest.declarations;
assert.equal(declarations.filter(({ name }) => name === "write.git.fetch").length, 1);
assert.equal(declarations.filter(({ name }) => name === "write.git.push.current.branch").length, 1);
assert.ok(declarations.every(({ name }) => !/^(read_|write)\.(repo\.git|git\.repo)\./.test(name) && name !== "write.git.push.current"));
const manifestRegistry = CanonicalToolRegistry.build(sink => {
  for (const { name } of declarations) sink.registerTool(name, {});
});
const registeredNames = new Set(manifestRegistry.descriptors.map(tool => tool.name));
const admittedChatGpt = manifestRegistry.forConsumer("chatgpt").toolNames;
const expectedOwnerUniverse = new Set(GIT_FACADE_OWNER_TOOL_NAMES);
assert.deepEqual(gitFacadeToolNames(registeredNames, admittedChatGpt), legacy);
assert.deepEqual(gitFacadeOwnerToolNames(registeredNames, admittedChatGpt), owner);
assert.deepEqual(gitFacadeOwnerToolNames(registeredNames, admittedChatGpt, true), review);

const namesFromPolicy = (consumer) => declarations
  .filter(entry => entry.lifecycle !== "retired" && entry.consumers.includes(consumer))
  .map(entry => entry.name);
const grouped = manifestRegistry.forConsumerIncluding("chatgpt", new Set([...manifestRegistry.forSecondToken("chatgpt", "repo").toolNames, ...manifestRegistry.forSecondToken("chatgpt", "git").toolNames]));
const expectedGrouped = namesFromPolicy("chatgpt").filter(name => /^(?:read_|write)\.(?:repo|git)\./.test(name)).sort();
assert.equal(grouped.toolCount, 71);
assert.deepEqual([...grouped.toolNames].sort(), expectedGrouped);
assert.ok([...expectedOwnerUniverse].every(name => grouped.toolNames.has(name)));

const isolatedGroup = excludeGitFacadeOwnerTools(manifestRegistry, grouped);
assert.equal(isolatedGroup.toolCount, 32);
assert.deepEqual([...isolatedGroup.toolNames].sort(), expectedGrouped.filter(name => !expectedOwnerUniverse.has(name)));
assert.ok(reviewOnly.every(name => grouped.toolNames.has(name) && !isolatedGroup.toolNames.has(name)),
  "owner routing must exclude review-only tools without publishing them on the owner route");
for (const consumer of ["chatgpt", "codex", "runner"]) {
  const ordinary = manifestRegistry.forConsumer(consumer);
  const isolated = excludeGitFacadeOwnerTools(manifestRegistry, ordinary);
  const expected = namesFromPolicy(consumer).sort();
  assert.deepEqual([...isolated.toolNames].sort(), expected.filter(name => !expectedOwnerUniverse.has(name)));
  assert.deepEqual([...manifestRegistry.forConsumer(consumer).toolNames].sort(), expected,
    "exclusion must not mutate canonical admission");
}
console.log("REPO_POLICY_MATRIX_PASS legacy=8 owner=37 review=39 grouped=71 groupedAfterOwnerExclusion=32");
assert.ok(owner.has("write.git.push.current.set.upstream"));
assert.equal(legacy.has("write.git.push.current.set.upstream"), false);
assert.ok(legacy.has("write.git.push.current.branch"));
console.log("ENG16_M5_ROUTE_PROJECTION_DELTA_PASS");

/* Compare real SDK tools/list schemas without binding a socket or executing a tool. */
const consoleEntry = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
assert.match(consoleEntry, /registerGitInspectionTools\(mcpServer, policySnapshot, authConfig\);/);
assert.match(consoleEntry, /registerGitWorktreeTools\(mcpServer, policySnapshot, authConfig\);/);
const policy = await loadConsolePolicy(fileURLToPath(new URL("../", import.meta.url)));
const auth = { mode: "bearer", bearerTokens: ["fixture-only-not-a-deployed-credential"] };
const registerConsoleGit = (sink) => {
  registerGitInspectionTools(sink, policy, auth);
  registerGitWorktreeTools(sink, policy, auth);
};
const consoleGitRegistry = CanonicalToolRegistry.build(registerConsoleGit);
const expectedProjection = consoleGitRegistry.forConsumerIncluding("chatgpt", legacy);
const facade = createRepoCanonicalRegistrar(policy, auth);
assert.equal(facade.projection.schemaFingerprint, expectedProjection.schemaFingerprint);
assert.deepEqual([...facade.projection.toolNames].sort(), [...legacy].sort());
for (const name of legacy) {
  const lookup = (r) => r.descriptors.find((tool) => tool.name === name);
  const expected = lookup(consoleGitRegistry);
  assert.ok(expected?.consumers.chatgpt, name);
  assert.deepEqual(lookup(facade.registry), expected, `schema or admission drift: ${name}`);
}

async function listFixtureTools(register, projection) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = new McpServer({ name: "repo-schema-parity-fixture", version: "0.1.0" });
  const client = new Client({ name: "repo-schema-parity-check", version: "0.1.0" });
  try {
    register(createConsumerFilteredServer(server, projection));
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const { tools } = await client.listTools();
    return tools.sort((a, b) => a.name.localeCompare(b.name));
  } finally {
    await client.close();
    await server.close();
  }
}
const expectedTools = await listFixtureTools(registerConsoleGit, expectedProjection);
const facadeTools = await listFixtureTools(facade.register, facade.projection);
assert.equal(expectedTools.length, 8);
assert.ok(expectedTools.every(({ inputSchema }) => inputSchema?.type === "object"));
assert.deepEqual(facadeTools, expectedTools, "Repo Facade tools/list schema drift");
const fingerprint = createHash("sha256").update(JSON.stringify(expectedTools)).digest("hex").slice(0, 16);
console.log(`REPO_SDK_SCHEMA_PARITY_PASS count=${expectedTools.length} fingerprint=${fingerprint}`);

// Exercise actual registrar inputs for the owner and review profiles, not
// declaration-only placeholders. Tool handlers are never called.
const ownerRegistrars = [
  registerWorkspaceStatusTool, registerWorkspaceScopeTools, registerApplyPatchTool,
  registerReplaceInFileTool, registerGitInspectionTools, registerGitRepoPeerTools,
  registerGitWorktreeTools,
];
for (const registrar of [...ownerRegistrars, registerDocumentatingSiteTools]) {
  assert.ok(consoleEntry.includes(`${registrar.name}(mcpServer, policySnapshot, authConfig);`),
    `owner schema fixture registrar is no longer wired by Console: ${registrar.name}`);
}
const registerOwnerTools = (sink) => {
  for (const registrar of ownerRegistrars) registrar(sink, policy, auth);
};
const registerOwnerAndReviewTools = (sink) => {
  registerOwnerTools(sink);
  registerDocumentatingSiteTools(sink, policy, auth);
};
const canonicalRepoRegistry = CanonicalToolRegistry.build(registerOwnerAndReviewTools);
const ownerOnlyRegistry = CanonicalToolRegistry.build(registerOwnerTools);
function projectRepo(registry, reviewEnabled) {
  const registered = new Set(registry.descriptors.map(({ name }) => name));
  const admitted = registry.forConsumer("chatgpt").toolNames;
  return registry.forConsumerIncluding("chatgpt", gitFacadeOwnerToolNames(registered, admitted, reviewEnabled));
}
const actualOwnerProjection = projectRepo(canonicalRepoRegistry, false);
const actualReviewProjection = projectRepo(canonicalRepoRegistry, true);
const ownerTools = await listFixtureTools(registerOwnerAndReviewTools, actualOwnerProjection);
const reviewTools = await listFixtureTools(registerOwnerAndReviewTools, actualReviewProjection);
const only = (tools, names) => tools.filter(({ name }) => names.has(name));
assert.ok(reviewTools.every(({ inputSchema }) => inputSchema?.type === "object"));
assert.deepEqual(only(ownerTools, legacy), facadeTools, "owner and standalone Repo must share legacy wire schemas");
assert.deepEqual(only(reviewTools, owner), ownerTools, "review must not change owner wire schemas");
assert.deepEqual(reviewTools.filter(({ name }) => !owner.has(name)).map(({ name }) => name), reviewOnly);
assert.equal(projectRepo(ownerOnlyRegistry, false).schemaFingerprint, actualOwnerProjection.schemaFingerprint);
assert.throws(() => projectRepo(ownerOnlyRegistry, true),
  error => reviewOnly.every(name => error.message.includes(name)),
  "the review projection must reject missing real site registrations; owner remains valid");
const standaloneOwner = createRepoCanonicalRegistrar(policy, auth, true);
assert.equal(standaloneOwner.projection.schemaFingerprint, actualOwnerProjection.schemaFingerprint);
assert.deepEqual(await listFixtureTools(standaloneOwner.register, standaloneOwner.projection), ownerTools,
  "standalone owner projection must match canonical owner SDK schemas");
console.log(`REPO_OWNER_REVIEW_SDK_SCHEMA_PARITY_PASS owner=${ownerTools.length} review=${reviewTools.length}`);
