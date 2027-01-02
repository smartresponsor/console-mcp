import { linuxSiteConfig } from "../Policy/LinuxSiteConfig.js";
import { realpathSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { buildConsoleMutationToolRegistration, textResult } from "./common.js";
import { importPdfArtifact } from "../service/web-artifact-import.js";

import { consoleWebArtifactImportToolName } from "../service/browser-web-contract.js";
export const webArtifactImportToolName = consoleWebArtifactImportToolName;

export function registerWebArtifactImportTool(server: McpServer, authConfig: ConsoleAuthConfig): void {
  server.registerTool(webArtifactImportToolName, {
    description: "Import an explicitly approved, SHA256-verified PDF into the dedicated browser upload root, returning a relative artifactRef. Never submits a form.",
    inputSchema: z.object({
      approved: z.literal(true),
      approvalText: z.literal("IMPORT"),
      filename: z.string().min(1).max(132),
      encoded: z.string().min(1).max(8 * 1024 * 1024),
      expectedSha256: z.string().regex(/^[a-fA-F0-9]{64}$/),
      ...(process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE==="node-router"?{nodeId:z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional()}:{}),
    }).strict(),
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async input => {
    if ("nodeId" in input && input.nodeId!==undefined) return textResult({ok:false,status:"REMOTE_NATIVE_ARTIFACT_ROUTE_REQUIRED",mutation_attempted:false,automatic_retry_allowed:false});
    // Never accept a caller-specified upload root, URL, or local file path.
    const root = process.env.BROWSER_MCP_UPLOAD_ROOT?.trim();
    const admitted = linuxSiteConfig()?.uploadRoot;
    if (!root || !admitted || root!==admitted) {
      return textResult({ ok: false, status: "WEB_ARTIFACT_IMPORT_NOT_CONFIGURED" });
    }
    try {
      if (realpathSync(root)!==root) throw new Error("WEB_ARTIFACT_UPLOAD_ROOT_UNSAFE");
      const imported = await importPdfArtifact({ ...input, uploadRoot: root });
      return textResult({ ok: true, status: "WEB_ARTIFACT_IMPORTED", ...imported, mutation_attempted:true, automatic_retry_allowed:false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "WEB_ARTIFACT_IMPORT_FAILED";
      return textResult({ ok: false, status: message.startsWith("WEB_ARTIFACT_") ? message : "WEB_ARTIFACT_IMPORT_FAILED" });
    }
  });
}
