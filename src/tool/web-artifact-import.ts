import { linuxSiteConfig } from "../Policy/LinuxSiteConfig.js";
import { realpathSync } from "node:fs";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { buildConsoleMutationToolRegistration, textResult } from "./common.js";
import { importPdfArtifact } from "../service/web-artifact-import.js";
import { artifactImportShape, parseArtifactRequest, transferPdfArtifact } from "../service/web-artifact-transfer.js";
import { getMcpRequestContext } from "../Infrastructure/Diagnostics/RequestContext.js";

import { consoleWebArtifactImportToolName } from "../service/browser-web-contract.js";
export const webArtifactImportToolName = consoleWebArtifactImportToolName;

export function registerWebArtifactImportTool(server: McpServer, authConfig: ConsoleAuthConfig): void {
  server.registerTool(webArtifactImportToolName, {
    description: "Import an explicitly approved SHA256 PDF. Small files use filename/encoded/hash as before. Larger files use operation begin/append/status/commit/abort with a stable UUID transferId, whole hash, size and ordered SHA256 chunks. Never uploads or submits a form.",
    inputSchema: z.object({
      ...artifactImportShape,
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
      const request=parseArtifactRequest(input);
      if(request.operation && request.operation!=="single"){
        const context=getMcpRequestContext();
        if(!context?.workflowAuthenticated||!context.browserBindingScope)return textResult({ok:false,status:"WEB_ARTIFACT_TRANSFER_AUTH_REQUIRED",automatic_retry_allowed:false});
        return textResult(await transferPdfArtifact(request,root,context.browserBindingScope));
      }
      const imported = await importPdfArtifact({ encoded:request.encoded!,filename:request.filename!,expectedSha256:request.expectedSha256, uploadRoot: root });
      return textResult({ ok: true, status: "WEB_ARTIFACT_IMPORTED", ...imported, mutation_attempted:true, automatic_retry_allowed:false });
    } catch (error) {
      const message = error instanceof Error ? error.message : "WEB_ARTIFACT_IMPORT_FAILED";
      return textResult({ ok: false, status: message.startsWith("WEB_ARTIFACT_") ? message : "WEB_ARTIFACT_IMPORT_FAILED", automatic_retry_allowed:false });
    }
  });
}
