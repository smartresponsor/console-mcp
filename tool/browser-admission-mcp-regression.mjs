import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { runWithMcpRequestContext } from "../dist/Infrastructure/Diagnostics/RequestContext.js";
import { enforceVisibleBrowserTools } from "../dist/service/visible-browser-tools.js";

const port = process.platform === "win32" ? 9223 : 9224;
const targetId = "a".repeat(32);
const evidence = {
  host: "fixture", os: process.platform, runtimeOwner: "console-mcp", userId: 1000, interactiveUser: "fixture",
  guiSessionId: "1", browserPid: 123, processStartedAt: "1", profile: "/fixture", display: ":0",
  endpoint: `http://127.0.0.1:${port}`, browserInstance: "/devtools/browser/fixture", targetId,
  windowId: "0x1", cdpWindowId: 1, verifiedAt: new Date().toISOString(),
};
const admitted = {
  ok: true, status: "VISIBLE_TARGET_BOUND", reason: "VERIFIED", evidence,
  states: ["CDP_CONNECTED", "VISIBLE_TARGET_BOUND", "USER_INTERACTION_READY"],
  visibility_verified: true, user_interaction_ready: true, page_authentication_observation: "NOT_CHECKED",
};
let inspections = 0;
let executions = 0;
let beforeInspection;
let failure;
const probes = {
  select: async () => admitted,
  inspect: async () => {
    inspections++;
    await beforeInspection?.();
    return failure ?? admitted;
  },
};
const text = body => ({ content: [{ type: "text", text: JSON.stringify(body) }] });
const scopes = new Map([["Bearer fixture-first", "fixture-first"], ["Bearer fixture-second", "fixture-second"]]);

const http = createServer((req, res) => {
  const scope = scopes.get(req.headers.authorization);
  if (!scope) {
    res.writeHead(401).end();
    return;
  }
  void runWithMcpRequestContext(randomUUID(), async () => {
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    const server = enforceVisibleBrowserTools(new McpServer({ name: "browser-admission-fixture", version: "1" }), probes);
    server.registerTool("write.web.browser.bind", { inputSchema: { targetId: z.string(), browserSession: z.literal("visible") } },
      async () => text({ ok: true, status: "WEB_TARGET_BOUND" }));
    server.registerTool("write.web.page.click", { inputSchema: { browserSession: z.literal("visible") } },
      async () => { executions++; return text({ ok: true, status: "FIXTURE_HANDLED" }); });
    res.once("close", () => { void server.close(); });
    await server.connect(transport);
    await transport.handleRequest(req, res);
  }, scope).catch(() => { if (!res.headersSent) res.writeHead(500); res.end(); });
});
http.listen(0, "127.0.0.1");
await once(http, "listening");
const clients = [];
try {
  for (const authorization of scopes.keys()) {
    const client = new Client({ name: "fixture", version: "1" });
    clients.push(client);
    const endpoint = new URL(`http://127.0.0.1:${http.address().port}/mcp`);
    await client.connect(new StreamableHTTPClientTransport(endpoint, { requestInit: { headers: { authorization } } }));
    const bound = await client.callTool({ name: "write.web.browser.bind", arguments: { targetId, browserSession: "visible" } });
    assert.equal(JSON.parse(bound.content[0].text).ok, true);
  }
  const click = client => client.callTool({ name: "write.web.page.click", arguments: { browserSession: "visible" } });
  let reachedInspection;
  let releaseInspection;
  const entered = new Promise(resolve => { reachedInspection = resolve; });
  const hold = new Promise(resolve => { releaseInspection = resolve; });
  beforeInspection = async () => { reachedInspection(); await hold; };
  const first = click(clients[0]);
  await entered;
  const inspected = inspections;
  try {
    const busy = await click(clients[1]);
    const denial = JSON.parse(busy.content[0].text);
    assert.equal(busy.isError, true);
    assert.equal(denial.status, "WEB_SESSION_LEASE_BUSY");
    assert.equal(denial.automatic_retry_allowed, false);
    assert.equal(denial.mutation_attempted, false);
    assert.equal(inspections, inspected);
    assert.equal(executions, 0);
  } finally {
    beforeInspection = undefined;
    releaseInspection();
  }
  assert.equal(JSON.parse((await first).content[0].text).ok, true);
  assert.equal(executions, 1);
  failure = { ...admitted, ok: false, reason: "DESKTOP_AGENT_SOCKET_PERMISSION_DENIED",
    status: "WEB_DESKTOP_AGENT_SOCKET_PERMISSION_DENIED", cdp_observation: "AVAILABLE",
    cdp_ready: false, visibility_verified: false, user_interaction_ready: false };
  const refused = await click(clients[1]);
  const denial = JSON.parse(refused.content[0].text);
  assert.equal(refused.isError, true);
  assert.equal(denial.status, failure.status);
  assert.equal(denial.cdp_observation, "AVAILABLE");
  assert.equal(denial.automatic_retry_allowed, false);
  assert.equal(executions, 1);
  failure = undefined;
  assert.equal(JSON.parse((await click(clients[1])).content[0].text).ok, true);
  assert.equal(executions, 2);
  console.log("BROWSER_ADMISSION_MCP_PASS (two authenticated scopes, contention, typed IPC denial, release, no replay)");
} finally {
  await Promise.all(clients.map(client => client.close()));
  http.close();
  await once(http, "close");
}
