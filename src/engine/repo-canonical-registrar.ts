import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { registerGitInspectionTools } from "../tool/git-inspection.js";
import { registerGitWorktreeTools } from "../tool/git-worktree.js";
import { CanonicalToolRegistry } from "./canonical-tool-registry.js";
import { gitFacadeToolNames, gitFacadeOwnerToolNames } from "./repo-facade-tools.js";
import { registerGitRepoPeerTools } from "../tool/git-repo-peer.js";
import { registerWorkspaceStatusTool } from "../tool/workspace-status.js";
import { registerWorkspaceScopeTools } from "../tool/workspace-scope.js";
import { registerApplyPatchTool } from "../tool/apply-patch.js";
import { registerReplaceInFileTool } from "../tool/replace-in-file.js";

/** The actual Git handlers, registered through the same canonical projection used by Console MCP. */
export function createRepoCanonicalRegistrar(policy: ConsolePolicy, auth: ConsoleAuthConfig, ownerAccess = false) {
  const register = (server: McpServer) => {
    registerGitInspectionTools(server, policy, auth);
    registerGitWorktreeTools(server, policy, auth);
    if (ownerAccess) {
      registerGitRepoPeerTools(server, policy, auth);
      registerWorkspaceStatusTool(server, policy, auth);
      registerWorkspaceScopeTools(server, policy, auth);
      registerApplyPatchTool(server, policy, auth);
      registerReplaceInFileTool(server, policy, auth);
    }
  };
  const registry = CanonicalToolRegistry.build(register);
  const admitted = registry.forConsumer("chatgpt");
  const names = (ownerAccess ? gitFacadeOwnerToolNames : gitFacadeToolNames)(new Set(registry.descriptors.map(d => d.name)), admitted.toolNames);
  const projection = registry.forConsumerIncluding("chatgpt", names);
  return { register, registry, projection };
}
