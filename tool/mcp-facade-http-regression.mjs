import assert from "node:assert/strict";
import crypto from "node:crypto";
import http from "node:http";
import { execFileSync, spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { CallToolResultSchema } from "@modelcontextprotocol/sdk/types.js";
import { GIT_FACADE_TOOL_NAMES } from "../dist/engine/repo-facade-tools.js";
import { RELEASE_TRANSACTION_FACADE_TOOL_NAMES } from "../dist/engine/release-transaction-facade-tools.js";
import { TRANSPORT_FACADE_TOOL_NAMES } from "../dist/engine/transport-facade-tools.js";

const cases = {
  repo: { count: 71, call: "read_.git.worktree.list", args: { workspacePath: process.env.CONSOLE_MCP_TEST_REPO_WORKSPACE } },
  runtime: { count: 15, call: "read_.runtime.watchdog.status", args: { workspacePath: process.cwd() } },
  browser: { count: 51, call: "read_.browser.edge.session.status", args: {} },
  network: { count: 7, call: "read_.network.http.probe", args: { url: "http://127.0.0.1", method: "HEAD" } },
  looping: { count: 26, call: "read_.engine.worker.status", args: {} },
};
function assertSuccessfulToolCall(response, label) {
  assert.equal(response.status, 200, `${label}: unexpected HTTP status`);
  const result = response.body?.result;
  assert.ok(result && !response.body.error, `${label}: missing JSON-RPC result or RPC error`);
  // The SDK can default an omitted content field: require the actual wire array.
  assert.ok(Array.isArray(result.content) && CallToolResultSchema.safeParse(result).success,
    `${label}: malformed MCP tool result`);
  assert.notEqual(result.isError, true, `${label}: tool reported isError`);
}

function assertSameMainToolContract(enabled, disabled, message = "disabling the dedicated Repo route changed the main tool contract") {
  const descriptors = response => {
    assert.equal(response.status, 200, "expected the main endpoint to answer");
    assert.ok(Array.isArray(response.body.result?.tools), "expected a main tool list");
    return response.body.result.tools.map(toolContract).sort((left, right) => left.name.localeCompare(right.name));
  };
  assert.deepEqual(descriptors(disabled), descriptors(enabled), message);
}

const toolContract = ({ name, description, inputSchema, outputSchema }) =>
  ({ name, description, inputSchema, outputSchema });

function assertGroupedToolContracts(group, facadeTools, mainTools, repeatedTools) {
  const mainByName = new Map(mainTools.map(tool => [tool.name, toolContract(tool)]));
  for (const tool of facadeTools) {
    assert.equal(tool.inputSchema?.type, "object", `${group}: missing object input schema for ${tool.name}`);
    assert.deepEqual(toolContract(tool), mainByName.get(tool.name),
      `${group}: canonical tool contract differs for ${tool.name}`);
  }
  const ordered = tools => tools.map(toolContract).sort((a, b) => a.name.localeCompare(b.name));
  assert.deepEqual(ordered(repeatedTools), ordered(facadeTools), `${group}: repeated listing changed tool contracts`);
}

const group = process.argv[2];
if (group === "--check-grouped-contract") {
  const first = { name: "read_.fixture.first", inputSchema: { type: "object", properties: { size: { type: "string" } } } };
  const second = { name: "read_.fixture.second", inputSchema: { type: "object" }, outputSchema: { type: "object" } };
  const changedInput = { ...first, inputSchema: { type: "object", properties: { size: { type: "number" } } } };
  const changedOutput = { ...second, outputSchema: undefined };
  const canonical = [second, first];
  assertGroupedToolContracts("fixture", canonical, canonical, [first, second]);
  // These retain exactly the names and count, so an inventory-only test passes.
  for (const drift of [[changedInput, second], [first, changedOutput]]) {
    assert.throws(() => assertGroupedToolContracts("fixture", drift, canonical, drift), /canonical tool contract differs/);
    assert.throws(() => assertGroupedToolContracts("fixture", canonical, canonical, drift), /repeated listing changed/);
  }
  const malformed = [{ ...first, inputSchema: undefined }];
  assert.throws(() => assertGroupedToolContracts("fixture", malformed, malformed, malformed), /missing object input schema/);
  console.log("FACADE_GROUPED_CONTRACT_CHECK_PASS");
  process.exit(0);
}
if (group === "--check-main-contract") {
  const first = { name: "read_.fixture.one", description: "first", inputSchema: { type: "object" } };
  const second = { name: "read_.fixture.two", description: "second", inputSchema: { type: "object" } };
  const response = tools => ({ status: 200, body: { result: { tools } } });
  const enabled = response([first, second]);
  assertSameMainToolContract(enabled, response([second, first]));
  for (const drift of [[first], [first, second, { ...second, name: "read_.fixture.extra" }],
    [first, { ...second, description: "changed" }], [first, { ...second, inputSchema: { type: "array" } }]]) {
    // These have no legacy Repo names and passed the old absence-only check.
    assert.ok(drift.every(tool => !GIT_FACADE_TOOL_NAMES.includes(tool.name)));
    assert.throws(() => assertSameMainToolContract(enabled, response(drift)), /changed the main tool contract/);
  }
  console.log("FACADE_MAIN_CONTRACT_CHECK_PASS");
  process.exit(0);
}
if (group === "--check-tool-envelope") {
  for (const result of [
    { content: [] },
    { content: [], isError: false },
    { content: [{ type: "text", text: "fixture" }], structuredContent: { ok: true } },
  ]) {
    assertSuccessfulToolCall({ status: 200, body: { result } }, "fixture");
  }
  assert.throws(() => assertSuccessfulToolCall({ status: 503, body: {} }, "fixture"), /HTTP status/);
  assert.throws(() => assertSuccessfulToolCall({ status: 200, body: { error: { code: -32603 } } }, "fixture"), /RPC error/);
  assert.throws(() => assertSuccessfulToolCall({ status: 200, body: { result: { isError: true, content: [] } } }, "fixture"), /reported isError/);
  for (const result of [
    "not a tool result",
    {},
    [],
    { content: "not a content array" },
    { content: [{ type: "text", text: 42 }] },
    { content: [], structuredContent: [] },
    { content: [], isError: "false" },
  ]) {
    assert.throws(() => assertSuccessfulToolCall({ status: 200, body: { result } }, "fixture"), /malformed MCP tool result/);
  }
  console.log("FACADE_TOOL_ENVELOPE_CHECK_PASS");
  process.exit(0);
}

const schemasOnly = process.argv[3] === "--schemas-only";
assert.ok(process.argv.length === (schemasOnly ? 4 : 3), "unexpected facade regression argument");
assert.ok(!schemasOnly || group === "runtime" || group === "browser", "schemas-only supports only Browser and Runtime");
const publication = group === "publication";
const expected = cases[group];
assert.ok(publication || expected, `unknown facade regression group: ${group}`);
const admission = JSON.parse(await readFile(new URL("../policy/console-tool-admission.json", import.meta.url), "utf8"));
const admittedNames = (token) => admission.declarations
  .filter((entry) => entry.consumers.includes("chatgpt") && entry.lifecycle !== "retired" && (entry.name.split(".")[1] === token || token === "repo" && entry.name.split(".")[1] === "git"))
  .map((entry) => entry.name).sort();
const expectedNames = publication ? [] : admittedNames(group === "looping" ? "engine" : group);
if (!publication) assert.equal(expectedNames.length, expected.count, `unexpected admitted ${group} inventory`);

const temp = await mkdtemp(path.join(os.tmpdir(), `console-mcp-${group}-facade-`));
const oauthPort = await freePort();
const jwksPort = await freePort();
const bearerPort = await freePort();
const issuer = `http://127.0.0.1:${jwksPort}/`;
const audience = `http://127.0.0.1:${oauthPort}`;
const { publicKey, privateKey } = await generateKeyPair("RS256");
const jwk = await exportJWK(publicKey); jwk.kid = "facade-test"; jwk.use = "sig"; jwk.alg = "RS256";
const jwks = http.createServer((req, res) => {
  if (req.url === "/jwks") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ keys: [jwk] })); return; }
  res.writeHead(404); res.end();
});
await new Promise((resolve) => jwks.listen(jwksPort, "127.0.0.1", resolve));
const token = await new SignJWT({ scope: group === "network" ? "console:read" : "console:read console:write" })
  .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(issuer).setAudience(audience)
  .setIssuedAt().setExpirationTime("5m").sign(privateKey);

let oauth;
let bearer;
let cutover;
let disabledNetwork;
let disabledRepo;
let repoFixtureRoot;
try {
  if (group === "repo" && !expected.args.workspacePath) {
    repoFixtureRoot = await realpath(temp);
    const workspacePath = path.join(repoFixtureRoot, "child-project");
    await mkdir(workspacePath);
    execFileSync("git", ["init", "--quiet", workspacePath]);
    expected.args.workspacePath = workspacePath;
  }
  oauth = await startRuntime(oauthPort, temp, {
    CONSOLE_MCP_AUTH_MODE: "oauth", CONSOLE_MCP_PUBLIC_ORIGIN: audience,
    CONSOLE_MCP_OAUTH_ISSUER: issuer, CONSOLE_MCP_OAUTH_AUDIENCE: audience,
    CONSOLE_MCP_OAUTH_JWKS_URI: `${issuer}jwks`, CONSOLE_MCP_OAUTH_REQUIRED_SCOPE: "console:read",
    ...(group === "network" || publication ? { CONSOLE_MCP_NETWORK_FACADE_ENABLED: "1" } : {}),
    ...(publication ? { CONSOLE_MCP_TRANSPORT_FACADE_ENABLED: "1", CONSOLE_MCP_NETWORK_TUNNEL_SOCKET: "" } : {}),
    ...(group === "repo" ? { CONSOLE_MCP_REPO_FACADE_ENABLED: "1" } : {}),
    ...(group === "repo" ? { CONSOLE_MCP_TRANSPORT_FACADE_ENABLED: "1", CONSOLE_MCP_RELEASE_TRANSACTION_FACADE_ENABLED: "1" } : {}),
  });
  const metadata = await fetch(`${audience}/.well-known/oauth-protected-resource`);
  assert.equal(metadata.status, 200); assert.equal((await metadata.json()).resource, audience);
  if (publication) await verifyPublication(oauthPort, { authorization: `Bearer ${token}` });
  else await verifyFacade();
} finally {
  oauth?.kill("SIGTERM"); bearer?.kill("SIGTERM"); cutover?.kill("SIGTERM"); disabledNetwork?.kill("SIGTERM"); disabledRepo?.kill("SIGTERM"); jwks.close();
  await rm(temp, { recursive: true, force: true });
}

async function verifyPublication(port, headers) {
  async function list(route, auth) {
    return mcp(port, route, { method: "tools/list", id: 1 }, auth);
  }
  function toolNames(response, route) {
    assert.equal(response.status, 200, route);
    assert.ok(Array.isArray(response.body.result?.tools), `no tool list at ${route}`);
    return response.body.result.tools.map(({ name }) => name).sort();
  }
  const main = toolNames(await list("/mcp", headers), "/mcp");
  // The canonical integration intentionally did not restore these four routes.
  // Check that the missing historical endpoints don't mean deleted main tools.
  for (const [token, count] of [["database", 17], ["window", 6], ["archive", 2], ["file", 1]]) {
    const declared = admittedNames(token);
    assert.equal(declared.length, count, `review ${token} admission inventory`);
    assert.deepEqual(main.filter((name) => name.split(".")[1] === token), declared, token);
    const legacyPath = `/mcp/${token}`;
    assert.equal((await list(legacyPath, headers)).status, 404, legacyPath);
    console.log(`PUBLICATION_PASS ${token} main=${count} dedicated=absent`);
  }
  for (const [token, route, count, obsolete] of [
    ["network", "/mcp/network", 7, "/network/mcp"],
    ["transport", "/transport/mcp", 1, "/mcp/transport"],
  ]) {
    const declared = admittedNames(token);
    assert.equal(declared.length, count, `review ${token} admission inventory`);
    assert.equal((await list(route)).status, 401, route);
    assert.deepEqual(toolNames(await list(route, headers), route), declared);
    assert.ok(declared.every((name) => !main.includes(name)), `duplicate ${token} publication`);
    assert.equal((await list(obsolete, headers)).status, 404, obsolete);
    console.log(`PUBLICATION_PASS ${token} main=0 dedicated=${count}`);
  }
}

async function verifyFacade() {
  const unauthorized = await mcp(oauthPort, `/mcp/${group}`, { method: "tools/list", id: 1 });
  assert.equal(unauthorized.status, 401); assert.match(unauthorized.headers.get("www-authenticate") ?? "", /resource_metadata=/);
  const headers = { authorization: `Bearer ${token}` };
  const initialized = await mcp(oauthPort, `/mcp/${group}`, { method: "initialize", id: 2, params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "facade-regression", version: "1" } } }, headers);
  assert.equal(initialized.status, 200); assert.ok(initialized.body.result?.protocolVersion);
  if (group === "looping") {
    assert.equal(initialized.body.result.serverInfo.name, "loop-facade");
    assert.equal(initialized.body.result.serverInfo.title, "Loop Facade");
  }
  if (group === "runtime") assert.equal(initialized.headers.get("mcp-session-id"), null);
  const listed = await mcp(oauthPort, `/mcp/${group}`, { method: "tools/list", id: 3 }, headers);
  assert.equal(listed.status, 200);
  const tools = listed.body.result.tools;
  assert.deepEqual(tools.map((tool) => tool.name).sort(), expectedNames);
  if (group === "browser") assert.ok(tools.some((tool) => tool.name === "write.browser.tab.close"), "browser facade must expose canonical target-only close");
  const fingerprint = crypto.createHash("sha256").update(JSON.stringify(tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema })).sort((a, b) => a.name.localeCompare(b.name)))).digest("hex").slice(0, 16);
  assert.match(fingerprint, /^[0-9a-f]{16}$/);
  const called = schemasOnly ? null
    : await mcp(oauthPort, `/mcp/${group}`, { method: "tools/call", id: 4, params: { name: expected.call, arguments: expected.args } }, headers);
  if (called) assertSuccessfulToolCall(called, expected.call);
  const baseline = await mcp(oauthPort, "/mcp", { method: "tools/list", id: 5 }, headers);
  assert.equal(baseline.status, 200); assert.ok(baseline.body.result.tools.length > tools.length);
  if (group === "runtime" && called) {
    const text = called.body.result.content?.find(item => item.type === "text")?.text;
    assert.ok(text, "watchdog status did not return a text envelope");
    const status = JSON.parse(text);
    assert.equal(status.command, "watchdog-status");
    assert.equal(status.status, "DEV_CONSOLE_COMMAND_COMPLETED");
    assert.equal(status.exitCode, 0);
    assert.equal(status.stderr, "");
    // An isolated checkout has no watchdog history. Require that exact state,
    // not a generic handler error or a claim that a watchdog is healthy.
    assert.equal(status.parsed_json?.status, "NEVER_RUN");
  }
  if (group === "runtime" || group === "browser") {
    // This explicit fixture mode never claims tools/call acceptance.
    const route = `/mcp/${group}`;
    const repeated = await mcp(oauthPort, route, { method: "tools/list", id: 130 }, headers);
    assert.equal(repeated.status, 200);
    assertGroupedToolContracts(group, tools, baseline.body.result.tools, repeated.body.result.tools);
    const denied = await mcp(oauthPort, route, { method: "tools/list", id: 131 });
    assert.equal(denied.status, 401, "a subsequent request must carry its own authorization");
  }
  // NET282 ownership is independent of the optional in-process Repo endpoint.
  // All eight tools remain admitted in canonical registry but never callable via main /mcp.
  const mainNames = new Set(baseline.body.result.tools.map((tool) => tool.name));
  for (const name of GIT_FACADE_TOOL_NAMES) {
    assert.equal(mainNames.has(name), false, "Repo tool leaked into primary tools/list: " + name);
    const denied = await mcp(oauthPort, "/mcp", {
      method: "tools/call", id: 100 + GIT_FACADE_TOOL_NAMES.indexOf(name),
      params: { name, arguments: {} },
    }, headers);
    assertNotAdmitted(denied, "Repo tool must not execute on primary /mcp: " + name);
  }
  if (group === "repo") {
    const repoOwn = await mcp(oauthPort, "/repo/mcp", { method: "tools/list", id: 120 }, headers);
    assert.equal(repoOwn.status, 200, JSON.stringify(repoOwn.body));
    assert.deepEqual(repoOwn.body.result.tools.map((tool) => tool.name).sort(), [...GIT_FACADE_TOOL_NAMES].sort());
    // A grouped Repo tool may come from either exclusive publication.
    const repoNames = new Set(expectedNames);
    const repoFromPrimary = baseline.body.result.tools.filter(({ name }) => repoNames.has(name));
    assertSameMainToolContract({
      status: 200,
      body: { result: { tools: [...repoFromPrimary, ...repoOwn.body.result.tools] } },
    }, listed, "grouped Repo differs from the primary/dedicated catalog union");
    const healthy = await mcp(oauthPort, "/repo/mcp", { method: "tools/call", id: 121,
      params: { name: "read_.git.worktree.list", arguments: expected.args },
    }, headers);
    assertSuccessfulToolCall(healthy, "dedicated Repo worktree list");

    const disabledPort = await freePort();
    const disabledAudience = `http://127.0.0.1:${disabledPort}`;
    const disabledToken = await new SignJWT({ scope: "console:read console:write" })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(issuer).setAudience(disabledAudience)
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    disabledRepo = await startRuntime(disabledPort, temp, {
      CONSOLE_MCP_AUTH_MODE: "oauth", CONSOLE_MCP_PUBLIC_ORIGIN: disabledAudience,
      CONSOLE_MCP_OAUTH_ISSUER: issuer, CONSOLE_MCP_OAUTH_AUDIENCE: disabledAudience,
      CONSOLE_MCP_OAUTH_JWKS_URI: `${issuer}jwks`, CONSOLE_MCP_OAUTH_REQUIRED_SCOPE: "console:read",
      CONSOLE_MCP_REPO_FACADE_ENABLED: "0", CONSOLE_MCP_REPO_OWNER_ROUTING: "0",
      CONSOLE_MCP_REPO_TUNNEL_SOCKET: "",
    });
    const disabledHeaders = { authorization: `Bearer ${disabledToken}` };
    const dedicatedOff = await mcp(disabledPort, "/repo/mcp", { method: "tools/list", id: 122 }, disabledHeaders);
    assert.equal(dedicatedOff.status, 404, "disabled dedicated Repo route must be unavailable");
    const mainOff = await mcp(disabledPort, "/mcp", { method: "tools/list", id: 123 }, disabledHeaders);
    assert.equal(mainOff.status, 200);
    assertSameMainToolContract(baseline, mainOff);
    const mainOffNames = new Set(mainOff.body.result.tools.map(({ name }) => name));
    for (const name of GIT_FACADE_TOOL_NAMES) {
      assert.ok(!mainOffNames.has(name), `dedicated Repo disable must not expose ${name} on main`);
    }
    const groupedOff = await mcp(disabledPort, "/mcp/repo", { method: "tools/list", id: 124 }, disabledHeaders);
    assert.equal(groupedOff.status, 200);
    assert.deepEqual(groupedOff.body.result.tools, listed.body.result.tools,
      "ordinary grouped Repo inventory should not depend on the dedicated route");
    const read = await mcp(disabledPort, "/mcp/repo", { method: "tools/call", id: 125,
      params: { name: expected.call, arguments: expected.args },
    }, disabledHeaders);
    assertSuccessfulToolCall(read, "grouped Repo worktree list");
    console.log(`REPO_DEDICATED_DISABLED_PASS legacy=${GIT_FACADE_TOOL_NAMES.length} main=${mainOffNames.size}`);
  }
  // Connected Transaction and Transport facades must exclusively own their six
  // capabilities, even when their optional in-process routes are switched off.
  for (const name of [...RELEASE_TRANSACTION_FACADE_TOOL_NAMES, ...TRANSPORT_FACADE_TOOL_NAMES]) {
    assert.equal(mainNames.has(name), false, "Transaction/Transport tool leaked into main list: " + name);
    const rejected = await mcp(oauthPort, "/mcp", {
      method: "tools/call", id: 200 + [...RELEASE_TRANSACTION_FACADE_TOOL_NAMES, ...TRANSPORT_FACADE_TOOL_NAMES].indexOf(name),
      params: { name, arguments: {} },
    }, headers);
    assertNotAdmitted(rejected, "Main Console must not execute delegated tool: " + name);
  }
  if (group === "repo") {
    for (const [route, expectedDelegated] of [
      ["/release/mcp", RELEASE_TRANSACTION_FACADE_TOOL_NAMES],
      ["/transport/mcp", TRANSPORT_FACADE_TOOL_NAMES],
    ]) {
      const delegated = await mcp(oauthPort, route, { method: "tools/list", id: 230 }, headers);
      assert.equal(delegated.status, 200, JSON.stringify(delegated.body));
      assert.deepEqual(delegated.body.result.tools.map((tool) => tool.name).sort(), [...expectedDelegated].sort());
    }
  }
  if (group === "looping") {
    assert.ok(expectedNames.every((name) => !baseline.body.result.tools.some((tool) => tool.name === name)), "Looping tool leaked into primary ChatGPT tools/list");
    const rejected = await mcp(oauthPort, "/mcp", { method: "tools/call", id: 6, params: { name: expected.call, arguments: expected.args } }, headers);
    assert.ok(rejected.body.error || rejected.body.result?.isError, "Primary ChatGPT tools/call must fail closed for Looping");
    assert.ok(tools.every((x) => !/^(?:read_|write)\.(?:browser|repo|runtime)\./.test(x.name)), "Looping duplicates foreign facade tool");
  }
  if (group === "network") {
    assert.ok(expectedNames.every((name) => !baseline.body.result.tools.some((tool) => tool.name === name)), "No Network tool may leak into main ChatGPT when legacy cutover is OFF");
    const cutoverPort = await freePort();
    const cutoverAudience = `http://127.0.0.1:${cutoverPort}`;
    const cutoverToken = await new SignJWT({ scope: "console:read" })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(issuer).setAudience(cutoverAudience)
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    cutover = await startRuntime(cutoverPort, temp, {
      CONSOLE_MCP_AUTH_MODE: "oauth", CONSOLE_MCP_PUBLIC_ORIGIN: cutoverAudience,
      CONSOLE_MCP_OAUTH_ISSUER: issuer, CONSOLE_MCP_OAUTH_AUDIENCE: cutoverAudience,
      CONSOLE_MCP_OAUTH_JWKS_URI: `${issuer}jwks`, CONSOLE_MCP_OAUTH_REQUIRED_SCOPE: "console:read",
      CONSOLE_MCP_NETWORK_FACADE_ENABLED: "1", CONSOLE_MCP_NETWORK_FACADE_CUTOVER: "1",
    });
    const cutoverHeaders = { authorization: `Bearer ${cutoverToken}` };
    const cutoverMain = await mcp(cutoverPort, "/mcp", { method: "tools/list", id: 10 }, cutoverHeaders);
    const cutoverNetwork = await mcp(cutoverPort, "/mcp/network", { method: "tools/list", id: 11 }, cutoverHeaders);
    assert.equal(cutoverMain.status, 200);
    assert.equal(cutoverNetwork.status, 200);
    assert.ok(expectedNames.every((name) => !cutoverMain.body.result.tools.some((tool) => tool.name === name)), "Main ChatGPT must not expose any Network tool");
    assert.deepEqual(cutoverNetwork.body.result.tools.map((tool) => tool.name).sort(), expectedNames, "cutover must preserve façade inventory");
    const host = await mcp(cutoverPort, "/mcp/network", { method: "tools/call", id: 13, params: { name: "read_.network.host.interfaces", arguments: {} } }, cutoverHeaders);
    const serial = await mcp(cutoverPort, "/mcp/network", { method: "tools/call", id: 14, params: { name: "read_.network.serial.inventory", arguments: {} } }, cutoverHeaders);
    assert.equal(host.status, 200); assert.equal(serial.status, 200);
    assert.equal(host.body.result?.isError, undefined, JSON.stringify(host.body));
    assert.equal(serial.body.result?.isError, undefined, JSON.stringify(serial.body));
    assert.ok(host.body.result?.structuredContent?.interfaces || host.body.result?.content, "host inventory must return data");
    assert.ok(serial.body.result?.structuredContent?.ports || serial.body.result?.content, "serial inventory must return data");
    const sshCapability = await mcp(cutoverPort, "/mcp/network", {
      method: "tools/call", id: 25, params: { name: "read_.network.ssh.capability", arguments: {} },
    }, cutoverHeaders);
    assert.equal(sshCapability.status, 200);
    assert.ok(sshCapability.body.result && !sshCapability.body.error);
    assert.equal(sshCapability.body.result.isError, undefined);
    // Deliberately invalid input must be rejected BEFORE a Python worker or
    // TCP transport can be invoked, even on a provisioned lab runner.
    const sshRejected = await mcp(cutoverPort, "/mcp/network", {
      method: "tools/call", id: 26,
      params: { name: "read_.network.ssh.inspect",
        arguments: { targetId: "../../unapproved", observation: "reload" } },
    }, cutoverHeaders);
    assert.equal(sshRejected.status, 200);
    assert.ok(sshRejected.body.error || sshRejected.body.result?.isError,
      "invalid SSH target/operation must not pass schema validation");
    for (const name of ["read_.network.host.routes", "read_.network.host.neighbors"]) {
      const passive = await mcp(cutoverPort, "/mcp/network", {
        method: "tools/call", id: 24, params: { name, arguments: {} },
      }, cutoverHeaders);
      assert.equal(passive.status, 200);
      assert.ok(passive.body.result && !passive.body.result.isError,
        "passive network tool execution failed: " + name + JSON.stringify(passive.body));
    }
    assert.equal(cutoverMain.body.result.tools.length, baseline.body.result.tools.length, "Network exclusion must be independent of legacy cutover flag");
    const deniedMain = await mcp(cutoverPort, "/mcp", { method: "tools/call", id: 12, params: { name: expected.call, arguments: expected.args } }, cutoverHeaders);
    assertNotAdmitted(deniedMain, "hidden tool call must not execute on main endpoint");
    // A disabled Network façade must never cause its tools to reappear on /mcp.
    const disabledPort = await freePort();
    const disabledAudience = `http://127.0.0.1:${disabledPort}`;
    const disabledToken = await new SignJWT({ scope: "console:read" })
      .setProtectedHeader({ alg: "RS256", kid: jwk.kid }).setIssuer(issuer).setAudience(disabledAudience)
      .setIssuedAt().setExpirationTime("5m").sign(privateKey);
    disabledNetwork = await startRuntime(disabledPort, temp, {
      CONSOLE_MCP_AUTH_MODE: "oauth", CONSOLE_MCP_PUBLIC_ORIGIN: disabledAudience,
      CONSOLE_MCP_OAUTH_ISSUER: issuer, CONSOLE_MCP_OAUTH_AUDIENCE: disabledAudience,
      CONSOLE_MCP_OAUTH_JWKS_URI: `${issuer}jwks`, CONSOLE_MCP_OAUTH_REQUIRED_SCOPE: "console:read",
      CONSOLE_MCP_NETWORK_FACADE_ENABLED: "0", CONSOLE_MCP_NETWORK_FACADE_CUTOVER: "0",
      CONSOLE_MCP_NETWORK_TUNNEL_SOCKET: "",
    });
    const disabledHeaders = { authorization: `Bearer ${disabledToken}` };
    const disabledMain = await mcp(disabledPort, "/mcp", { method: "tools/list", id: 15 }, disabledHeaders);
    assert.equal(disabledMain.status, 200);
    assert.ok(expectedNames.every((name) => !disabledMain.body.result.tools.some((tool) => tool.name === name)),
      "disabled Network facade leaked names into main ChatGPT");
    const disabledRoute = await mcp(disabledPort, "/mcp/network", { method: "tools/list", id: 16 }, disabledHeaders);
    assert.equal(disabledRoute.status, 404, "disabled Network facade must not serve its route");
    for (const name of expectedNames) {
      const args = name === expected.call ? expected.args : {};
      const mainCall = await mcp(cutoverPort, "/mcp", { method: "tools/call", id: 17, params: { name, arguments: args } }, cutoverHeaders);
      assertNotAdmitted(mainCall, `main ChatGPT unexpectedly executed ${name}`);
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 50));
  const auditFiles = await readdir(temp, { recursive: true });
  assert.ok(auditFiles.length > 0, "facade requests must retain canonical audit output");

  bearer = await startRuntime(bearerPort, temp, { CONSOLE_MCP_AUTH_MODE: "bearer", CONSOLE_MCP_BEARER_TOKEN: "facade-bearer" });
  const crossConsumer = await mcp(bearerPort, `/mcp/${group}`, { method: "tools/list", id: 6 }, { authorization: "Bearer facade-bearer" });
  assert.equal(crossConsumer.status, 404);
  console.log(JSON.stringify({ ok: true, group, toolCount: tools.length, invocationVerified: !schemasOnly, schemaFingerprint: fingerprint, oauth: true, unauthorized: true, crossConsumerDenied: true, legacyMcpPreserved: true }));
}

function assertNotAdmitted(response, message) {
  if (response.status === 403) {
    assert.equal(response.body.error?.code, -32003, message);
    assert.match(response.headers.get("www-authenticate") ?? "", /insufficient_scope/, message);
    return;
  }
  assert.equal(response.status, 200, message);
  assert.ok(response.body.error || response.body.result?.isError, message);
}

async function freePort() {
  for (let attempt = 0; attempt < 100; attempt++) {
    const server = http.createServer();
    // The release-probe runtime requires a high loopback port. Linux
    // ephemeral allocation may return a lower port; Windows reserves some.
    const candidate = attempt < 5 ? 0 : crypto.randomInt(49152, 65536);
    try {
      await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(candidate, "127.0.0.1", resolve);
      });
    } catch (error) {
      if (error.code === "EADDRINUSE" || error.code === "EACCES") continue;
      throw error;
    }
    const { port } = server.address();
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    if (port >= 49152) return port;
  }
  throw new Error("No high loopback port available for the runtime fixture");
}
async function startRuntime(port, transcript, extra) {
  const child = spawn(process.execPath, ["dist/index.js"], { cwd: process.cwd(), env: { ...process.env, CONSOLE_MCP_MANAGED_RUNTIME: "smoke-test", CONSOLE_MCP_RELEASE_PROBE: "1", CONSOLE_MCP_HOST: "127.0.0.1", CONSOLE_MCP_PORT: String(port), CONSOLE_MCP_TRANSCRIPT_DIR: transcript, ...(repoFixtureRoot ? { CONSOLE_MCP_WORKSPACE_ROOT: repoFixtureRoot } : {}), ...extra }, stdio: ["ignore", "pipe", "pipe"] });
  let output = ""; child.stdout.on("data", (chunk) => { output += chunk; }); child.stderr.on("data", (chunk) => { output += chunk; });
  const deadline = Date.now() + 15000; while (!output.includes("listening on")) { if (child.exitCode !== null) throw new Error(`runtime exited: ${output}`); if (Date.now() > deadline) throw new Error(`runtime start timeout: ${output}`); await new Promise((resolve) => setTimeout(resolve, 50)); }
  return child;
}
async function mcp(port, route, request, headers = {}) {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers }, body: JSON.stringify({ jsonrpc: "2.0", ...request }) });
  const text = await response.text(); const data = text.split("\n").find((line) => line.startsWith("data: "))?.slice(6) ?? text;
  let body = {};
  if (data) { try { body = JSON.parse(data); } catch { body = { text: data }; } }
  return { status: response.status, headers: response.headers, body };
}
