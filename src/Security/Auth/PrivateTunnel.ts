import { readConsoleSystemdCredential } from "./LocalSystemdCredential.js";
import type { BearerAuthConfig } from "./ConsoleAuth.js";
import { getToolAdmissionDeclaration } from "../../engine/tool-admission.js";

export const PRIVATE_CONSOLE_PORT = 3336;
export const PRIVATE_SCOPE = { readScope: "console:read", writeScope: "console:write" } as const;
export type PrivateTunnel = { authConfig: BearerAuthConfig; scopes: readonly string[] };
const incompatible = [
  "CONSOLE_MCP_BEARER_TOKEN", "CONSOLE_MCP_BEARER_TOKEN_PREVIOUS",
  "CONSOLE_MCP_NETWORK_TUNNEL_SOCKET", "CONSOLE_MCP_LOOPING_TUNNEL_SOCKET", "CONSOLE_MCP_REPO_TUNNEL_SOCKET",
  "CONSOLE_MCP_NETWORK_CONSUMER_PORT", "CONSOLE_MCP_NETWORK_CONSUMER_CREDENTIAL_FILE", "CONSOLE_MCP_REPO_OWNER_ROUTING",
  "CONSOLE_MCP_REPO_FACADE_ENABLED", "CONSOLE_MCP_TRANSPORT_FACADE_ENABLED",
  "CONSOLE_MCP_RELEASE_TRANSACTION_FACADE_ENABLED", "CONSOLE_MCP_RELEASE_FACADE_EXTENDED",
  "CONSOLE_MCP_RELEASE_EXTENDED_MAIN_CUTOVER"
] as const;

export function privateTunnelRequested(env: NodeJS.ProcessEnv): boolean {
  const flag = env.CONSOLE_MCP_PRIVATE_TUNNEL;
  if (flag === undefined || flag === "" || flag === "0") return false;
  if (flag !== "1") throw new Error("PRIVATE_TUNNEL_MODE_INVALID");
  return true;
}

export function loadPrivateTunnel(env: NodeJS.ProcessEnv, host: string, port: number,
                                  isolatedProbe: boolean): PrivateTunnel {
  if (process.platform !== "linux" || env.CONSOLE_MCP_AUTH_MODE !== "bearer" ||
      host !== "127.0.0.1" || (port !== PRIVATE_CONSOLE_PORT && !(isolatedProbe && port >= 49152))) {
    throw new Error("PRIVATE_TUNNEL_LISTENER_INVALID");
  }
  if (env.CONSOLE_MCP_BEARER_TOKEN || env.CONSOLE_MCP_BEARER_TOKEN_PREVIOUS ||
      incompatible.some(k => Boolean(env[k]?.trim()) && env[k] !== "0")) {
    throw new Error("PRIVATE_TUNNEL_INCOMPATIBLE_PROFILE");
  }
  // Never reuse the Codex bearer or the tunnel provider API key. The local
  // credential is an independent 256-bit random value, provisioned at the site.
  if (!isolatedProbe && env.CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN) throw new Error("PRIVATE_TUNNEL_CREDENTIAL_CUSTODY");
  const token = isolatedProbe ? env.CONSOLE_MCP_PRIVATE_TUNNEL_TOKEN : readConsoleSystemdCredential(env,"console-private-token","PRIVATE_TUNNEL_CREDENTIAL_CUSTODY");
  if (!token || !/^[0-9a-f]{64}$/.test(token)) throw new Error("PRIVATE_TUNNEL_CREDENTIAL_INVALID");
  const scope = env.CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE;
  if (scope !== "read" && scope !== "read-write") throw new Error("PRIVATE_TUNNEL_SCOPE_INVALID");
  return {
    authConfig: { mode: "bearer", bearerTokens: [token] },
    scopes: scope === "read" ? [PRIVATE_SCOPE.readScope] : [PRIVATE_SCOPE.readScope, PRIVATE_SCOPE.writeScope]
  };
}

export function privateTunnelToolNames(names: ReadonlySet<string>, scopes: readonly string[]): Set<string> {
  return new Set([...names].filter(name => {
    const { risk } = getToolAdmissionDeclaration(name);
    return scopes.includes(risk === "write" ? PRIVATE_SCOPE.writeScope : PRIVATE_SCOPE.readScope);
  }));
}
