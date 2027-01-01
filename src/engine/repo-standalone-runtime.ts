import { requireLinuxSiteConfig } from "../Policy/LinuxSiteConfig.js";
import { readGitCredential } from "./git-private-credential.js";
import { statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { loadConsolePolicy } from "../Policy/ConsolePolicy.js";
import { ownerWorkspaceRoot, ownerUid } from "../Infrastructure/Process/GitOwnershipContract.js";
import { createRepoCanonicalRegistrar } from "./repo-canonical-registrar.js";
import { createRepoMcpHandler } from "./repo-mcp-dispatcher.js";
import { startRepoSocketListener } from "./repo-socket-listener.js";

async function main(): Promise<void> {
  if(process.platform==="linux")requireLinuxSiteConfig();
  const socketPath = process.env.NET282_SOCKET_PATH;
  const privateMode = process.env.GIT_OWNER_PRIVATE_PROFILE === "1";
  if (privateMode && (process.env.NET282_BEARER_TOKEN !== undefined || process.env.NET282_OWNER_ACCESS !== "1" || socketPath !== "/run/git-owner/mcp.sock")) throw new Error("GIT_PRIVATE_PROFILE_INVALID");
  const token = privateMode ? readGitCredential("git-owner.service") : process.env.NET282_BEARER_TOKEN;
  const root = process.env.NET282_POLICY_ROOT;
  const transcriptDir = process.env.NET282_TRANSCRIPT_DIR;
  if (!socketPath || !token || token.length < 32 || !root || !transcriptDir) {
    throw new Error("NET282 requires socket path, policy root, transcript directory, and a dedicated bearer token >=32 characters");
  }
  if (!socketPath.startsWith("/") || !resolve(socketPath).startsWith(resolve(dirname(socketPath)) + "/")) {
    throw new Error("NET282 socket path invalid");
  }
  const ownerGrant = process.env.NET282_OWNER_ACCESS;
  if (ownerGrant !== undefined && ownerGrant !== "0" && ownerGrant !== "1") throw new Error("NET282_OWNER_ACCESS must be 0 or 1");
  const ownerAccess = ownerGrant === "1";
  const policy = await loadConsolePolicy(resolve(root));
  if (ownerAccess) {
    if (process.platform !== "linux" || process.getuid?.() !== ownerUid() || process.geteuid?.() !== ownerUid() ||
        policy.workspaceRoot !== ownerWorkspaceRoot()) throw new Error("Git Facade owner access requires configured owner UID and canonical sandbox root");
    // Reuse the existing owner path and execution contracts, not a second
    // registry or a broader filesystem policy.
    process.env.CONSOLE_MCP_REPO_OWNER_ROUTING = "1";
    process.env.CONSOLE_MCP_REPO_FACADE_ENABLED = "1";
    policy.allowedRoots = [ownerWorkspaceRoot()];
  }
  const auth = { mode: "bearer" as const, bearerTokens: [token] };
  const { register, projection } = createRepoCanonicalRegistrar(policy, auth, ownerAccess);
  const parent = statSync(dirname(socketPath));
  const server = await startRepoSocketListener({
    socketPath, grouped: privateMode, expectedUid: process.getuid!(), expectedGid: parent.gid,
    handler: createRepoMcpHandler(projection, register, auth, transcriptDir, ownerAccess),
  });
  process.stderr.write("NET282_REPO_RUNTIME_READY\n");
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
main().catch(error => { process.stderr.write("NET282_REPO_RUNTIME_FAIL: " + String(error) + "\n"); process.exitCode = 1; });
