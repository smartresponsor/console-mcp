import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { registerGitInspectionTools } from "../tool/git-inspection.js";
import { registerGitWorktreeTools } from "../tool/git-worktree.js";
import { CanonicalToolRegistry } from "./canonical-tool-registry.js";
import { repoFacadeToolNames } from "./repo-facade-tools.js";

/** The actual Git handlers, registered through the same canonical projection used by Console MCP. */
export function createRepoCanonicalRegistrar(policy: ConsolePolicy, auth: ConsoleAuthConfig) {
  const register = (server: McpServer) => {
    registerGitInspectionTools(server, policy, auth);
    registerGitWorktreeTools(server, policy, auth);
  };
  const registry = CanonicalToolRegistry.build(register);
  const admitted = registry.forConsumer("chatgpt");
  const names = repoFacadeToolNames(new Set(registry.descriptors.map(d => d.name)), admitted.toolNames);
  const projection = registry.forConsumerIncluding("chatgpt", names);
  return { register, registry, projection };
}
