import { ownerUid } from "../Infrastructure/Process/GitOwnershipContract.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { authorizeRequest, type ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { createConsumerFilteredServer, type ConsumerToolProjection } from "./canonical-tool-registry.js";
import { GIT_FACADE_IDENTITY, GIT_FACADE_TOOL_NAMES, GIT_FACADE_OWNER_TOOL_NAMES } from "./repo-facade-tools.js";

/** Inject the existing canonical registrar, never duplicate Git handlers. */
export function createRepoMcpHandler(projection: ConsumerToolProjection, register: (server: McpServer) => void, auth: ConsoleAuthConfig, transcriptDir: string, ownerAccess = false) {
  if (!auth || !transcriptDir || (auth.mode === "bearer" && !auth.bearerTokens.some(token => token.length >= 16))) throw new Error("Repo MCP requires explicit valid authentication configuration");
  // The expanded grant is explicit, never inferred from the connector name
  // or from the existence of an eight-tool bearer credential.
  if (ownerAccess && (process.platform !== "linux" || process.getuid?.() !== ownerUid() || process.geteuid?.() !== ownerUid() ||
      auth.mode !== "bearer" || auth.bearerTokens.length !== 1 || auth.bearerTokens[0].length < 32)) {
    throw new Error("Git Facade owner access requires the dedicated bearer and configured owner UID");
  }
  const expected = ownerAccess
    ? GIT_FACADE_OWNER_TOOL_NAMES.filter(name => !name.startsWith("write.repo.documentating.site."))
    : GIT_FACADE_TOOL_NAMES;
  if (projection.consumer !== "chatgpt" || projection.toolNames.size !== expected.length ||
      projection.toolCount !== expected.length || expected.some(name => !projection.toolNames.has(name))) {
    throw new Error("Git Facade projection does not match the authorized tool set");
  }
  return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const decision = await authorizeRequest(req, auth, transcriptDir);
    if (!decision.authorized) {
      res.writeHead(decision.statusCode, { "Content-Type": "application/json", "WWW-Authenticate": decision.challenge });
      res.end(JSON.stringify({ error: "Unauthorized" }));
      return;
    }
    const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
    const server = new McpServer({ ...GIT_FACADE_IDENTITY, version: "0.1.0" });
    let closed = false;
    const cleanup = () => {
      if (closed) return;
      closed = true;
      void transport.close();
      void server.close();
    };
    res.once("close", cleanup);
    try {
      const chunks: Buffer[] = [];
      let totalBytes = 0;
      for await (const chunk of req) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        totalBytes += bytes.byteLength;
        if (totalBytes > 1048576) throw new Error("Repo MCP request too large");
        chunks.push(bytes);
      }
      const raw = Buffer.concat(chunks).toString("utf8");
      const body: unknown = JSON.parse(raw);
      register(createConsumerFilteredServer(server, projection));
      await server.connect(transport);
      await transport.handleRequest(req, res, body);
    } catch {
      if (!res.headersSent) {
        res.writeHead(400, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", error: { code: -32600, message: "Invalid request" }, id: null }));
      } else if (!res.writableEnded) res.end();
    } finally {
      if (res.writableEnded) cleanup();
    }
  };
}
