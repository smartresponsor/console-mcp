import { createServer } from "node:http";
import { REPO_FACADE_TOOL_NAMES, OWNER_REPO_FACADE_TOOL_NAMES } from "../dist/engine/repo-facade-tools.js";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { generateKeyPair, exportJWK, SignJWT } from "jose";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const node = process.execPath;

const issuerKeys = await generateKeyPair("RS256");
const publicJwk = await exportJWK(issuerKeys.publicKey);
publicJwk.kid = "console-mcp-smoke";
publicJwk.use = "sig";
publicJwk.alg = "RS256";

const issuerPort = await getFreePort();
const consolePort = await getFreePort();
const issuerOrigin = `http://127.0.0.1:${issuerPort}/`;
const issuerOriginNoSlash = issuerOrigin.slice(0, -1);
const consoleOrigin = `http://127.0.0.1:${consolePort}`;
const jwksPath = "/.well-known/jwks.json";
const jwksUri = new URL(jwksPath, issuerOrigin).toString();
const scope = "console:write";
const transcriptDir = await mkdtemp(path.join(tmpdir(), "console-mcp-facade-smoke-"));
const httpTracePath = path.join(transcriptDir, "http-trace.ndjson");
const oauthDebugPath = path.join(transcriptDir, "oauth-debug.ndjson");

await rm(httpTracePath, { force: true });
await rm(oauthDebugPath, { force: true });

const issuerServer = createServer(async (req, res) => {
  if (!req.url) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Missing request URL.");
    return;
  }

  const url = new URL(req.url, issuerOrigin);
  if (url.pathname === "/.well-known/oauth-authorization-server" || url.pathname === "/.well-known/openid-configuration") {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({
      issuer: issuerOrigin,
      jwks_uri: jwksUri,
      token_endpoint: `${issuerOriginNoSlash}/token`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
    }));
    return;
  }

  if (url.pathname === jwksPath) {
    res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ keys: [publicJwk] }));
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found.");
});

await listen(issuerServer, issuerPort);

const serverEnv = {
  ...process.env,
  CONSOLE_MCP_AUTH_MODE: "oauth",
  CONSOLE_MCP_SERVER_NAME: "oauth-smoke-mcp",
  CONSOLE_MCP_PUBLIC_ORIGIN: consoleOrigin,
  CONSOLE_MCP_OAUTH_ISSUER: issuerOrigin,
  CONSOLE_MCP_OAUTH_AUDIENCE: consoleOrigin,
  CONSOLE_MCP_OAUTH_REQUIRED_SCOPE: "console:read",
  CONSOLE_MCP_OAUTH_WRITE_SCOPE: scope,
  CONSOLE_MCP_TRANSPORT_FACADE_ENABLED: "1",
  CONSOLE_MCP_REPO_FACADE_ENABLED: "1",
  CONSOLE_MCP_RELEASE_TRANSACTION_FACADE_ENABLED: "1",
  CONSOLE_MCP_REPO_OWNER_ROUTING: "0",
  CONSOLE_MCP_OAUTH_JWKS_URI: jwksUri,
  CONSOLE_MCP_TRACE: "1",
  CONSOLE_MCP_OAUTH_DEBUG: "1",
  CONSOLE_MCP_TRANSCRIPT_DIR: transcriptDir,
  CONSOLE_MCP_WORKSPACE_ROOT: transcriptDir,
  CONSOLE_MCP_HOST: "127.0.0.1",
  CONSOLE_MCP_PORT: String(consolePort),
  CONSOLE_MCP_MANAGED_RUNTIME: "smoke-test",
  CONSOLE_MCP_RELEASE_PROBE: "1",
  CONSOLE_MCP_BEARER_TOKEN: "",
};

const server = spawn(node, ["dist/index.js"], {
  cwd: rootDir,
  env: serverEnv,
  stdio: ["ignore", "pipe", "pipe"],
  windowsHide: true,
});

const logs = [];
server.stdout.on("data", (chunk) => logs.push(String(chunk)));
server.stderr.on("data", (chunk) => logs.push(String(chunk)));

try {
  await waitForMetadata(`${consoleOrigin}/.well-known/oauth-protected-resource`);

  const metadataResponse = await fetch(`${consoleOrigin}/.well-known/oauth-protected-resource`);
  const metadata = await metadataResponse.json();
  assert(metadataResponse.status === 200, "metadata status");
  assert(!metadataResponse.headers.has("WWW-Authenticate"), "metadata is public");
  assert(metadata.resource === consoleOrigin, "metadata resource");
  assert(Array.isArray(metadata.authorization_servers) && metadata.authorization_servers.includes(issuerOrigin), "metadata authorization_servers");
  assert(Array.isArray(metadata.scopes_supported) && metadata.scopes_supported.includes(scope), "metadata scopes_supported");
  assert(Array.isArray(metadata.bearer_methods_supported) && metadata.bearer_methods_supported.includes("header"), "metadata bearer_methods_supported");

  const unauthorizedResponse = await fetch(`${consoleOrigin}/transport/mcp`);
  const unauthorizedChallenge = unauthorizedResponse.headers.get("WWW-Authenticate") ?? "";
  assert(unauthorizedResponse.status === 401, "unauthorized status");
  assert(unauthorizedChallenge.includes(`resource_metadata="${consoleOrigin}/.well-known/oauth-protected-resource"`), "unauthorized challenge resource_metadata");
  assert(unauthorizedChallenge.includes(`scope="${scope}"`), "unauthorized challenge scope");

  const token = await new SignJWT({ scope: `console:read ${scope}` })
    .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid })
    .setIssuer(issuerOrigin)
    .setAudience(consoleOrigin)
    .setIssuedAt()
    .setNotBefore("0s")
    .setExpirationTime("5m")
    .sign(issuerKeys.privateKey);

  const transport = new StreamableHTTPClientTransport(new URL(`${consoleOrigin}/transport/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });

  const client = new Client({ name: "console-mcp-oauth-smoke", version: "1.0.0" });
  await client.connect(transport);

  const tools = await client.listTools();

  assert(isAdmissionDenied(new Error('Streamable HTTP error: Error POSTing to endpoint: {"jsonrpc":"2.0","error":{"code":-32003,"message":"Insufficient OAuth scope or tool admission."},"id":2}')), "typed admission denial recognized");
  assert(!isAdmissionDenied(new Error('Streamable HTTP error: Error POSTing to endpoint: {"jsonrpc":"2.0","error":{"code":-32603,"message":"Insufficient OAuth scope or tool admission."},"id":2}')), "unrelated internal error is not admission denial");
  assert(!isAdmissionDenied(new Error("connection reset")), "network failure is not admission denial");
  const forbidden = await client.callTool({ name: "read_.system.console.describe", arguments: {} }).then(
    (result) => ({ denied: result.isError === true || /not found|unknown tool|not registered/i.test(JSON.stringify(result)), response: JSON.stringify(result).slice(0,1000) }),
    (error) => ({ denied: isAdmissionDenied(error), error: String(error).slice(0,600) }),
  );
  assert(forbidden.denied, `non-transport tool denied: ${JSON.stringify(forbidden)}`);

  await transport.close();
  await client.close?.();

  assert(tools.tools.length === 1, "exactly one transport tool");
  assert(tools.tools[0].name === "write.transport.json.artifact", "only canonical transport tool");
  const transportTool = tools.tools[0];
  assert(Array.isArray(transportTool?._meta?.securitySchemes), "security metadata present");
  assert(transportTool?._meta?.securitySchemes?.[0]?.type === "oauth2", "security scheme type");
  assert(transportTool?._meta?.securitySchemes?.[0]?.scopes?.includes(scope), "write scope metadata");

  // The original MCP route must retain its full canonical projection.
  const canonicalTransport = new StreamableHTTPClientTransport(new URL(`${consoleOrigin}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const canonicalClient = new Client({ name: "canonical-route-regression", version: "1.0.0" });
  await canonicalClient.connect(canonicalTransport);
  const canonicalTools = await canonicalClient.listTools();
  assert(canonicalTools.tools.some((tool) => tool.name === "read_.system.console.describe"), "canonical route retains describe");
  assert(canonicalTools.tools.length > 1, "canonical route retains full projection");
  const mainNames = new Set(canonicalTools.tools.map((tool) => tool.name));
  const releaseExpected = [
    "read_.release.transaction.status",
    "write.release.transaction.prepare",
    "write.release.transaction.validate",
    "write.release.transaction.activate",
    "write.release.transaction.rollback",
  ].sort();
  const excludedFacadeNames = [
    "write.transport.json.artifact",
    ...REPO_FACADE_TOOL_NAMES,
    ...releaseExpected,
  ];
  for (const name of excludedFacadeNames) {
    assert(!mainNames.has(name), `facade-owned tool leaked to main ChatGPT: ${name}`);
  }
  const releaseTransport = new StreamableHTTPClientTransport(new URL(`${consoleOrigin}/release/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const releaseClient = new Client({ name: "release-facade-regression", version: "1.0.0" });
  await releaseClient.connect(releaseTransport);
  const releaseTools = await releaseClient.listTools();
  assert(JSON.stringify(releaseTools.tools.map((tool) => tool.name).sort()) === JSON.stringify(releaseExpected), "release facade exact five tools");
  const forbiddenRelease = await releaseClient.callTool({ name: "read_.system.console.describe", arguments: {} }).then(
    (result) => result.isError === true || /not found|unknown tool|not registered/i.test(JSON.stringify(result)),
    (error) => isAdmissionDenied(error),
  );
  assert(forbiddenRelease, "release facade denies unrelated tools/call");
  await releaseTransport.close();
  await releaseClient.close?.();
  await canonicalTransport.close();
  await canonicalClient.close?.();

  const readToken = await new SignJWT({ scope: "console:read" })
    .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid })
    .setIssuer(issuerOrigin).setAudience(consoleOrigin).setIssuedAt().setExpirationTime("5m")
    .sign(issuerKeys.privateKey);
  const readResponse = await fetch(`${consoleOrigin}/transport/mcp`, {
    method: "POST", headers: { Authorization: `Bearer ${readToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
  });
  assert(readResponse.status === 401, "read-scoped token denied");
  assert((readResponse.headers.get("WWW-Authenticate") ?? "").includes('scope="console:write"'), "write scope challenge");

  // Repo facade is an explicit owner-side Git capability projection.
  const repoTransport = new StreamableHTTPClientTransport(new URL(`${consoleOrigin}/repo/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  const repoClient = new Client({ name: "repo-facade-regression", version: "1.0.0" });
  await repoClient.connect(repoTransport);
  const repoTools = await repoClient.listTools();
  const expectedRepoTools = [...REPO_FACADE_TOOL_NAMES].sort();
  assert(JSON.stringify(repoTools.tools.map((tool) => tool.name).sort()) === JSON.stringify(expectedRepoTools), "exact repo facade tool projection");
  assert(repoTools.tools.filter((tool) => tool.name.startsWith("write.")).every((tool) => tool._meta?.securitySchemes?.[0]?.scopes?.includes(scope)), "repo mutation tools advertise write scope");
  assert(repoTools.tools.find((tool) => tool.name === "read_.repo.git.worktree.list")?._meta?.securitySchemes?.[0]?.scopes?.includes("console:read"), "canonical read tool metadata retained; facade endpoint separately enforces write scope");
  const forbiddenRepo = await repoClient.callTool({ name: "read_.system.console.describe", arguments: {} }).then(
    (result) => result.isError === true || /not found|unknown tool|not registered/i.test(JSON.stringify(result)),
    (error) => isAdmissionDenied(error),
  );
  assert(forbiddenRepo, "non-repo tool denied");
  await repoTransport.close();
  await repoClient.close?.();

  const repoReadResponse = await fetch(`${consoleOrigin}/repo/mcp`, {
    method: "POST", headers: { Authorization: `Bearer ${readToken}`, "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
  });
  assert(repoReadResponse.status === 401, "repo read-scoped token denied");
  assert((repoReadResponse.headers.get("WWW-Authenticate") ?? "").includes('scope="console:write"'), "repo write scope challenge");

  const httpTrace = await readNdjson(httpTracePath);
  const oauthDebug = await readNdjson(oauthDebugPath);
  assert(httpTrace.length >= 3, "http trace entries written");
  assert(oauthDebug.length >= 1, "oauth debug entries written");
  assert(httpTrace.every((entry) => typeof entry.path === "string" && typeof entry.status_code === "number"), "http trace schema");
  assert(oauthDebug.every((entry) => entry.result === "success" || entry.result === "failure"), "oauth debug result schema");
  assert(oauthDebug.every((entry) => !Object.values(entry).some((value) => typeof value === "string" && value.includes("eyJ"))), "oauth debug redaction");

  // Disabled-by-default regression: an isolated second OAuth process must not publish /repo/mcp.
  const disabledPort = await getFreePort();
  const disabledOrigin = `http://127.0.0.1:${disabledPort}`;
  const disabledServer = spawn(node, ["dist/index.js"], {
    cwd: rootDir,
    env: {
      ...serverEnv,
      CONSOLE_MCP_TRANSPORT_FACADE_ENABLED: "0",
      CONSOLE_MCP_REPO_FACADE_ENABLED: "0",
      CONSOLE_MCP_RELEASE_TRANSACTION_FACADE_ENABLED: "0",
      CONSOLE_MCP_REPO_OWNER_ROUTING: process.platform === "linux" ? "1" : "0",
      CONSOLE_MCP_PORT: String(disabledPort),
      CONSOLE_MCP_PUBLIC_ORIGIN: disabledOrigin,
      CONSOLE_MCP_OAUTH_AUDIENCE: disabledOrigin,
      CONSOLE_MCP_TRACE: "0",
      CONSOLE_MCP_OAUTH_DEBUG: "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  const disabledLogs = [];
  disabledServer.stdout.on("data", (chunk) => disabledLogs.push(String(chunk)));
  disabledServer.stderr.on("data", (chunk) => disabledLogs.push(String(chunk)));
  try {
    let ready = false;
    for (let i = 0; i < 80; i += 1) {
      if (disabledServer.exitCode !== null || disabledServer.signalCode !== null) break;
      try {
        const response = await fetch(`${disabledOrigin}/.well-known/oauth-protected-resource`);
        if (response.status === 200) { ready = true; break; }
      } catch {}
      await delay(250);
    }
    assert(ready, `disabled facade server ready: ${disabledLogs.join("")}`);
    const disabledToken = await new SignJWT({ scope: "console:read console:write" })
      .setProtectedHeader({ alg: "RS256", kid: publicJwk.kid })
      .setIssuer(issuerOrigin).setAudience(disabledOrigin).setIssuedAt().setExpirationTime("5m")
      .sign(issuerKeys.privateKey);
    const disabledHeaders = { Authorization: `Bearer ${disabledToken}`, "Content-Type": "application/json" };
    const disabledTransportResponse = await fetch(`${disabledOrigin}/transport/mcp`, {
      method: "POST", headers: disabledHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
    });
    assert(disabledTransportResponse.status === 404, "disabled transport facade route returns 404");
    const disabledFacadeResponse = await fetch(`${disabledOrigin}/repo/mcp`, {
      method: "POST", headers: disabledHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "tools/list", params: {} }),
    });
    assert(disabledFacadeResponse.status === 404, "disabled repo facade route returns 404");
    const disabledReleaseResponse = await fetch(`${disabledOrigin}/release/mcp`, {
      method: "POST", headers: disabledHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 6, method: "tools/list", params: {} }),
    });
    assert(disabledReleaseResponse.status === 404, "disabled release facade route returns 404");
    const disabledCanonicalResponse = await fetch(`${disabledOrigin}/mcp`, {
      method: "POST", headers: { ...disabledHeaders, Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 5, method: "tools/list", params: {} }),
    });
    assert(disabledCanonicalResponse.status === 200, "disabled facades leave canonical route operational");
    const disabledMainTransport = new StreamableHTTPClientTransport(new URL(disabledOrigin + "/mcp"), { requestInit: { headers: { Authorization: "Bearer " + disabledToken } } });
    const disabledMainClient = new Client({name:"disabled-facade-ownership",version:"1.0.0"});
    try {
      await disabledMainClient.connect(disabledMainTransport);
      const names = new Set((await disabledMainClient.listTools()).tools.map(t => t.name));
      assert(names.has("read_.system.console.describe"), "main describe retained");
      for (const name of excludedFacadeNames) assert(!names.has(name), "disabled facade-owned tool leaked: " + name);
    } finally { await disabledMainTransport.close(); await disabledMainClient.close?.(); }
    if (process.platform === "linux") {
      for (const route of ["/mcp", "/mcp/repo"]) {
        const t = new StreamableHTTPClientTransport(new URL(disabledOrigin + route), { requestInit: { headers: { Authorization: `Bearer ${disabledToken}` } } });
        const c = new Client({name:"owner-routing-negative",version:"1.0.0"});
        try {
          await c.connect(t);
          const listed = await c.listTools();
          assert(!listed.tools.some(tool => OWNER_REPO_FACADE_TOOL_NAMES.includes(tool.name)), "owner capabilities absent from " + route);
          const denied = await c.callTool({name:"write.repo.workspace.create",arguments:{repositoryName:"must-not-run",initializeGit:true}}).then(r=>r.isError === true || /not found|unknown tool|not registered/i.test(JSON.stringify(r)),e=>isAdmissionDenied(e));
          assert(denied,"owner capability call denied on " + route);
        } finally { await t.close(); await c.close?.(); }
      }
      console.log("ENG16_EXCLUSIVE_OWNER_PROJECTION_HTTP_PASS");
    }
  } finally {
    if (!disabledServer.killed) disabledServer.kill("SIGTERM");
    if (disabledServer.exitCode === null && disabledServer.signalCode === null) {
      await once(disabledServer, "exit").catch(() => undefined);
    }
  }

  console.log(JSON.stringify({
    ok: true,
    metadata_status: metadataResponse.status,
    unauthorized_status: unauthorizedResponse.status,
    oauth_challenge: unauthorizedChallenge,
    authenticated_tools: tools.tools.map((tool) => tool.name).sort(),
  }, null, 2));
} finally {
  await closeServer(issuerServer);
  if (!server.killed) {
    server.kill("SIGTERM");
  }
  if (server.exitCode === null && server.signalCode === null) {
    await once(server, "exit").catch(() => undefined);
  }
  await rm(transcriptDir, { recursive: true, force: true });
}

function isAdmissionDenied(error) {
  const text = String(error);
  const prefix = "Error POSTing to endpoint: ";
  const start = text.indexOf(prefix);
  if (start < 0) return /not found|unknown tool|not registered/i.test(text);
  try {
    const body = JSON.parse(text.slice(start + prefix.length));
    return body.jsonrpc === "2.0" && body.error?.code === -32003
      && body.error?.message === "Insufficient OAuth scope or tool admission."
      && (typeof body.id === "number" || typeof body.id === "string")
      && !("result" in body);
  } catch {
    return false;
  }
}

function assert(condition, label) {
  if (!condition) {
    throw new Error(`OAuth smoke assertion failed: ${label}`);
  }
}

function readTextResult(result) {
  const content = result.content ?? [];
  return content.map((item) => item.type === "text" ? item.text : "").join("\n");
}

async function readNdjson(filePath) {
  const text = await readFile(filePath, "utf8");
  return text.trim().split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line));
}

async function waitForMetadata(url) {
  for (let i = 0; i < 80; i += 1) {
    if (server.exitCode !== null || server.signalCode !== null) {
      throw new Error(`OAuth smoke server exited (code=${server.exitCode}, signal=${server.signalCode}).\n${logs.join("")}`);
    }
    try {
      const response = await fetch(url);
      if (response.status === 200) {
        return;
      }
    } catch {
      // retry
    }

    await delay(250);
  }

  throw new Error(`console-mcp metadata endpoint did not become ready in time.\n${logs.join("")}`);
}

async function getFreePort() {
  for (let attempt = 0; attempt < 40; attempt++) {
    const server = createServer();
    const port = 49152 + Math.floor(Math.random() * 16384);
    try { await listen(server, port); }
    catch (error) { if (error?.code === "EADDRINUSE") continue; throw error; }
    await closeServer(server);
    return port;
  }
  throw new Error("Unable to allocate an isolated high loopback port.");
}

function listen(server, port) {
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
