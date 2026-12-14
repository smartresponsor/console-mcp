import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { mkdtemp, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consoleToolOutputSchema, textResult } from "../dist/tool/common.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";
import { runWithMcpRequestContext } from "../dist/Infrastructure/Diagnostics/RequestContext.js";
import { enforceVisibleBrowserTools } from "../dist/service/visible-browser-tools.js";

const root = await mkdtemp(join(tmpdir(), "browser-admission-http-"));
await chmod(root, 0o700);
const savedEnv = { CONSOLE_MCP_VISIBLE_OS_LEASES: process.env.CONSOLE_MCP_VISIBLE_OS_LEASES, CONSOLE_MCP_VISIBLE_LEASE_ROOT: process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT };
process.env.CONSOLE_MCP_VISIBLE_OS_LEASES = process.platform === "linux" ? "required" : "";
process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT = root;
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
let failAfterDispatch = false;
const probes = {
  readVersion: async p => ({webSocketDebuggerUrl: `ws://127.0.0.1:${p}${evidence.browserInstance}`}),
  select: async () => admitted,
  inspect: async () => {
    inspections++;
    await beforeInspection?.();
    return failure ?? admitted;
  },
};
const text = textResult;
const verdict = result => {
  const body = JSON.parse(result.content[0].text);
  assert.deepEqual(result.structuredContent, body, "MCP text and structured verdict must agree");
  return body;
};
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
    server.registerTool("write.web.browser.bind", { inputSchema: { targetId: z.string(), browserSession: z.literal("visible") }, outputSchema: consoleToolOutputSchema },
      async () => text({ ok: true, status: "WEB_TARGET_BOUND", bound: { targetId } }));
    server.registerTool("write.web.page.click", { inputSchema: { browserSession: z.literal("visible") }, outputSchema: consoleToolOutputSchema },
      async () => { executions++; if(failAfterDispatch) failure = {...admitted,ok:false,reason:"POST_OPERATION_VISIBILITY_UNKNOWN",status:"WEB_POST_OPERATION_PROOF_LOST",visibility_verified:false,user_interaction_ready:false}; return text({ ok: true, status: "FIXTURE_HANDLED" }); });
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
    assert.equal(verdict(bound).ok, true);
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
    const denial = verdict(busy);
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
  assert.equal(verdict(await first).ok, true);
  assert.equal(executions, 1);
  const matrix = [
    ["DESKTOP_AGENT_SOCKET_MISSING","WEB_DESKTOP_AGENT_SOCKET_MISSING","AVAILABLE"],
    ["DESKTOP_AGENT_SOCKET_PERMISSION_DENIED","WEB_DESKTOP_AGENT_SOCKET_PERMISSION_DENIED","AVAILABLE"],
    ["DESKTOP_AGENT_CONNECTION_REFUSED","WEB_DESKTOP_AGENT_CONNECTION_REFUSED","AVAILABLE"],
    ["DESKTOP_AGENT_IPC_TIMEOUT","WEB_DESKTOP_AGENT_IPC_TIMEOUT","AVAILABLE"],
    ["DESKTOP_AGENT_INVALID_REPLY","WEB_DESKTOP_AGENT_INVALID_REPLY","AVAILABLE"],
    ["DESKTOP_AGENT_PEER_MISMATCH","WEB_DESKTOP_AGENT_PEER_MISMATCH","AVAILABLE"],
    ["DESKTOP_AGENT_IDENTITY_MISMATCH","WEB_DESKTOP_AGENT_IDENTITY_MISMATCH","AVAILABLE"],
    ["SESSION_UNAVAILABLE","WEB_CDP_SESSION_UNAVAILABLE","UNAVAILABLE"],
    ["BROWSER_TARGET_STALE","WEB_BROWSER_TARGET_STALE","AVAILABLE"],
    ["VISIBILITY_UNKNOWN","WEB_VISIBILITY_PROOF_UNDETERMINED","AVAILABLE"],
    ["CROSS_PROCESS_LEASE_RECOVERY_REQUIRED","WEB_SESSION_LEASE_RECOVERY_REQUIRED","AVAILABLE"],
  ];
  for(const [reason,status,cdp_observation] of matrix) {
    failure={...admitted,ok:false,reason,status,cdp_observation,cdp_ready:false,visibility_verified:false,user_interaction_ready:false};
    const refused=await click(clients[1]), denial=verdict(refused);
    assert.equal(refused.isError,true,reason);
    assert.equal(denial.status,status,reason);
    assert.equal(denial.cdp_observation,cdp_observation);
    assert.equal(denial.automatic_retry_allowed,false);
    assert.equal(denial.mutation_attempted,false);
    assert.equal(denial.visibility_verified,false);
    assert.equal(denial.evidence.verifiedAt,null);
    assert.ok(denial.resolution?.actor && denial.resolution?.action);
    assert.equal(executions,1);
  }
  failure=undefined;
  assert.equal(verdict(await click(clients[1])).ok,true);
  assert.equal(executions,2);
  failAfterDispatch=true;
  const uncertain=await click(clients[0]), final=verdict(uncertain);
  assert.equal(uncertain.isError,true);
  assert.equal(final.ok,false);
  assert.equal(final.status,"WEB_POST_OPERATION_PROOF_LOST");
  assert.equal(final.outcome_unknown,true);
  assert.equal(final.automatic_retry_allowed,false);
  assert.equal(executions,3);
  // The fixture never replays a mutation. A separate fresh operation only
  // follows explicit recovery of the simulated native proof.
  failAfterDispatch=false;failure=undefined;
  console.log("BROWSER_ADMISSION_MCP_PASS (two clients, contention, 11 typed denials, post-proof loss, structured verdict parity)");
} finally {
  await Promise.all(clients.map(client => client.close()));
  http.close();
  await once(http, "close");
  for(const [key,value] of Object.entries(savedEnv)){if(value===undefined)delete process.env[key];else process.env[key]=value;}
  await rm(root,{recursive:true,force:true});
}
