import { statSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { loadConsolePolicy } from "../Policy/ConsolePolicy.js";
import { createRepoCanonicalRegistrar } from "./repo-canonical-registrar.js";
import { createRepoMcpHandler } from "./repo-mcp-dispatcher.js";
import { startRepoSocketListener } from "./repo-socket-listener.js";

async function main(): Promise<void> {
  const socketPath = process.env.NET282_SOCKET_PATH;
  const token = process.env.NET282_BEARER_TOKEN;
  const root = process.env.NET282_POLICY_ROOT;
  const transcriptDir = process.env.NET282_TRANSCRIPT_DIR;
  if (!socketPath || !token || token.length < 32 || !root || !transcriptDir) {
    throw new Error("NET282 requires socket path, policy root, transcript directory, and a dedicated bearer token >=32 characters");
  }
  if (!socketPath.startsWith("/") || !resolve(socketPath).startsWith(resolve(dirname(socketPath)) + "/")) {
    throw new Error("NET282 socket path invalid");
  }
  const policy = await loadConsolePolicy(resolve(root));
  const auth = { mode: "bearer" as const, bearerTokens: [token] };
  const { register, projection } = createRepoCanonicalRegistrar(policy, auth);
  const parent = statSync(dirname(socketPath));
  const server = await startRepoSocketListener({
    socketPath, expectedUid: process.getuid!(), expectedGid: parent.gid,
    handler: createRepoMcpHandler(projection, register, auth, transcriptDir),
  });
  process.stderr.write("NET282_REPO_RUNTIME_READY\n");
  const stop = () => server.close(() => process.exit(0));
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
main().catch(error => { process.stderr.write("NET282_REPO_RUNTIME_FAIL: " + String(error) + "\n"); process.exitCode = 1; });
