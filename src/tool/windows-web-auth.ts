import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { buildConsoleMutationToolRegistration, textResult } from "./common.js";
import { previewWindowsWebAuth, loginWindowsWebAuth } from "../service/windows-web-auth.js";
const schema=z.object({
  browserSession:z.literal("visible"),
  credentialRef:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  expectedOrigin:z.string().max(255),
  expectedTargetId:z.string().regex(/^[A-Fa-f0-9]{32}$/),
  keepDefaultPassword:z.boolean().optional(),
}).strict();
export function registerWindowsWebAuthTools(server:McpServer,authConfig:ConsoleAuthConfig):void {
  server.registerTool("write.web.auth.login.preview",{
    description:"Prepare one approved Windows iDRAC8 login using an enrolled local DPAPI credential reference. Set keepDefaultPassword=true only on explicit owner authorization to keep the temporary password; no login is attempted. Never include username/password.",
    inputSchema:schema,...buildConsoleMutationToolRegistration(authConfig),
  },async ({credentialRef,expectedOrigin,expectedTargetId,keepDefaultPassword})=>textResult(await previewWindowsWebAuth({credentialRef,expectedOrigin,expectedTargetId,keepDefaultPassword})));
  server.registerTool("write.web.auth.login",{
    description:"Perform one approved exact-target Windows iDRAC8 login with a preview receipt and a local DPAPI credential reference. keepDefaultPassword may continue a verified warning only when bound to the preview receipt; never supply passwords or retry uncertain authentication.",
    inputSchema:schema.extend({approvalReceiptId:z.string().uuid(),approved:z.literal(true)}).strict(),...buildConsoleMutationToolRegistration(authConfig),
  },async ({credentialRef,expectedOrigin,expectedTargetId,keepDefaultPassword,approvalReceiptId,approved})=>textResult(await loginWindowsWebAuth({credentialRef,expectedOrigin,expectedTargetId,keepDefaultPassword},approvalReceiptId,approved)));
}
