import { linuxSiteConfig } from "./Policy/LinuxSiteConfig.js";
import { enforceVisibleBrowserTools } from "./service/visible-browser-tools.js";
import { runtimeToolIngress } from "./service/runtime-tool-ingress.js";
import { startMaintenanceDiagnosticPublisher } from "./service/maintenance-diagnostic-publisher.js";
import { createServer } from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { loadConsolePolicy } from "./Policy/ConsolePolicy.js";
import { authorizeRequest, buildProtectedResourceMetadata, buildUnauthorizedChallenge, isOAuthProtectedResourceMetadataRequest, loadConsoleAuthConfigForMode, type ConsoleAuthConfig } from "./Security/Auth/ConsoleAuth.js";
import { buildHttpTraceRecord, isTraceEnabled, recordHttpTrace, recordMcpMethodTrace, recordMcpRequestTrace, sanitizeDiagnosticError, type McpRequestTraceRecord } from "./Infrastructure/Diagnostics/RuntimeDiagnostics.js";
import { oauthToolCallsAllowed } from "./Security/Auth/OAuthToolScope.js";
import { loadPrivateTunnel, privateTunnelRequested, privateTunnelToolNames, PRIVATE_SCOPE } from "./Security/Auth/PrivateTunnel.js";
import {loadLoopConsumer,loopAtomicToolNames} from "./Security/Auth/LoopConsumer.js";
import {loadBrowserConsumer,browserConsumerToolNames} from "./Security/Auth/BrowserConsumer.js";
import {loadPrivateNetworkConsumer,privateNetworkConsumerToolNames} from "./Security/Auth/PrivateNetworkConsumer.js";
import {loadPrivateLoopFacade,privateLoopFacadeToolNames} from "./Security/Auth/PrivateLoopFacade.js";
import { measureResponseBodyBytes } from "./Infrastructure/Diagnostics/ResponseBodyMeasurement.js";
import { buildDirectoryFingerprint } from "./Infrastructure/Build/BuildFingerprint.js";
import { getMcpRequestContext, runWithMcpRequestContext } from "./Infrastructure/Diagnostics/RequestContext.js";
import { installRuntimeProcessEventLogging, recordRuntimeProcessEventSync } from "./Infrastructure/Diagnostics/RuntimeProcessEvents.js";
import { CanonicalToolRegistry, createConsumerFilteredServer, type ConsumerName, type ConsumerToolProjection } from "./engine/canonical-tool-registry.js";
import { buildChatGptFacadeProjections, excludeLoopingFromMainChatGpt } from "./engine/mcp-facades.js";
import { buildExclusiveNetworkProjections } from "./engine/network-facade-ownership.js";
import { loadNetworkConsumerRuntime } from "./engine/network-consumer-runtime.js";
import type { ConsoleRuntimeInfo } from "./tool/health.js";
import { registerDescribeTool } from "./tool/describe.js";
import { registerHealthTool } from "./tool/health.js";
import { registerWorkspaceStatusTool } from "./tool/workspace-status.js";
import { registerCaptureContextTool } from "./tool/capture-context.js";
import { registerNetworkHttpProbe } from "./tool/network-http-probe.js";
import { registerNetworkHostTools } from "./tool/network-host-tools.js";
import { registerArchiveInspectionTools } from "./tool/archive-inspection.js";
import { registerReadFileTool } from "./tool/read-file.js";
import { registerSearchTextTool } from "./tool/search-text.js";
import { registerRunCheckTool } from "./tool/run-check.js";
import { registerWorkspaceScopeTools } from "./tool/workspace-scope.js";
import { registerOrchestrationDocsTool } from "./tool/orchestration-docs.js";
import { registerApplyPatchTool } from "./tool/apply-patch.js";
import { registerReplaceInFileTool } from "./tool/replace-in-file.js";
import { registerGitInspectionTools } from "./tool/git-inspection.js";
import { registerGitRepoPeerTools } from "./tool/git-repo-peer.js";
import { registerGitWorktreeTools } from "./tool/git-worktree.js";
import { registerJsonTransportTool } from "./tool/json-transport.js";
import { transportFacadeToolNames } from "./engine/transport-facade-tools.js";
import { GIT_FACADE_IDENTITY, gitFacadeToolNames, gitFacadeOwnerToolNames, excludeGitFacadeOwnerTools } from "./engine/repo-facade-tools.js";
import { ownerWorkspaceRoot, ownerUid } from "./Infrastructure/Process/GitOwnershipContract.js";
import { releaseTransactionFacadeToolNames, releaseExtendedFacadeToolNames, RELEASE_TRANSACTION_FACADE_TOOL_NAMES, RELEASE_LIFECYCLE_CANDIDATE_NAMES } from "./engine/release-transaction-facade-tools.js";
import { registerReleaseBrokerTools } from "./tool/release-broker.js";
import { registerTailscaleTools } from "./tool/tailscale.js";
import { registerGitHubWorkflowTools } from "./tool/github-workflow.js";
import { registerQaTools } from "./tool/qa.js";
import { registerQualityInspectionTools } from "./tool/quality-inspection.js";
import { registerLocalhostTool } from "./tool/localhost.js";
import { registerLocalCurlTool } from "./tool/local-curl.js";
import { registerBrowserSessionTool } from "./tool/browser-session.js";
import { registerWebBrowserBridgeTools } from "./tool/web-browser-bridge.js";
import { registerWindowTools } from "./tool/window.js";
import { registerWindowsWebAuthTools } from "./tool/windows-web-auth.js";
import { registerWebDomainBridgeTools } from "./tool/web-domain-bridge.js";
import { registerWebArtifactImportTool } from "./tool/web-artifact-import.js";
import { registerMobileEdgeServerTool } from "./tool/mobile-edge-server.js";
import { registerVisualGalleryServerTool } from "./tool/visual-gallery-server.js";
import { registerDevConsoleCommandTool } from "./tool/dev-console-command.js";
import { registerPowerShellScriptTool } from "./tool/powershell-script.js";
import { registerDocumentatingSiteTools } from "./tool/documentating-site.js";
import { registerLocalPhpServerTool } from "./tool/local-php-server.js";
import { registerDatabaseTools } from "./tool/database.js";
import { registerIsolatedDatabaseTools } from "./tool/database-isolation.js";
import { registerDoctrineMigrationTools } from "./tool/doctrine-migrations.js";
import { registerAskTool } from "./tool/ask.js";
import { registerJevEvaluateTool } from "./tool/jev-evaluate.js";
import { registerJevHistoryTool } from "./tool/jev-history.js";
import { registerRcTool } from "./tool/rc.js";
import { registerRuntimeMaintenanceTools } from "./tool/runtime-maintenance.js";
import { registerRuntimeCapacityTool } from "./tool/runtime-capacity.js";
import { registerChatGptArtifactGuardTools } from "./tool/chatgpt-artifact-guard.js";
import { registerChatGptMessageCaptureTool } from "./tool/chatgpt-message-capture.js";
import { registerChatGptGuardSnapshotTool } from "./tool/chatgpt-guard-snapshot.js";
import { registerChatGptChatOpenTool } from "./tool/chatgpt-chat-open.js";
import { registerChatGptEntrypointPlanTool } from "./tool/chatgpt-entrypoint-plan.js";
import { registerImplementationRunCaptureTool } from "./tool/implementation-run-capture.js";
import { registerEngineTools } from "./tool/engine.js";
import { startExternalWatchdogHost } from "./Runtime/external-watchdog-host.js";

const managedRuntimeToken = process.env.CONSOLE_MCP_MANAGED_RUNTIME?.trim();
const managedRuntimeTokens = new Set(["watchdog-session-relay", "systemd", "smoke-test"]);
if (!managedRuntimeToken || !managedRuntimeTokens.has(managedRuntimeToken)) {
  console.error("Direct console-mcp runtime launch is disabled. Use the canonical Windows watchdog/session-relay lifecycle or the Ubuntu systemd service.");
  process.exit(78);
}

const normalizedPath = process.env.PATH ?? process.env.Path ?? process.env.path;
if (normalizedPath && !process.env.PATH) {
  process.env.PATH = normalizedPath;
}
if (normalizedPath && !process.env.Path) {
  process.env.Path = normalizedPath;
}

const projectRoot = path.resolve(process.cwd());
const policy = await loadConsolePolicy(projectRoot);
const externalWatchdogWorkspaceRoot = policy.workspaceRoot;
const releaseProbeRequested = process.env.CONSOLE_MCP_RELEASE_PROBE === "1";
const isolatedReleaseProbe = releaseProbeRequested && managedRuntimeToken === "smoke-test"
  && ["bearer", "oauth"].includes(process.env.CONSOLE_MCP_AUTH_MODE ?? "")
  && policy.host === "127.0.0.1" && policy.port >= 49152;
if (releaseProbeRequested && !isolatedReleaseProbe) {
  throw new Error("Release probe requires an isolated smoke-test auth profile on a high loopback port.");
}
const privateTunnel = privateTunnelRequested(process.env) ? loadPrivateTunnel(process.env, policy.host, policy.port, isolatedReleaseProbe) : null;
if (privateTunnel && !isolatedReleaseProbe && linuxSiteConfig()?.profile !== "headless") throw new Error("PRIVATE_TUNNEL_HEADLESS_SITE_REQUIRED");
const loopConsumer=loadLoopConsumer(process.env,privateTunnel,policy.port,isolatedReleaseProbe);
const browserConsumer=loadBrowserConsumer(process.env,privateTunnel,policy.port,isolatedReleaseProbe,loopConsumer,linuxSiteConfig()?.profile);
const privateNetworkConsumer=loadPrivateNetworkConsumer(process.env,privateTunnel,policy.port,isolatedReleaseProbe,loopConsumer,browserConsumer);
const privateLoopFacade=loadPrivateLoopFacade(process.env,privateTunnel,policy.port,isolatedReleaseProbe,[loopConsumer,browserConsumer,privateNetworkConsumer]);
const externalWatchdogHost = isolatedReleaseProbe || linuxSiteConfig()?.profile==="headless"
  ? { stop: async (): Promise<void> => {} }
  : await startExternalWatchdogHost(externalWatchdogWorkspaceRoot);

type RuntimeProfile = {
  name: "chatgpt-oauth" | "chatgpt-private-tunnel" | "loop-consumer" | "browser-consumer" | "private-network-consumer" | "private-loop-facade" | "codex-bearer" | "runner-bearer" | "network-tunnel" | "looping-tunnel" | "repo-tunnel";
  socketPath?: string;
  projectionOverride?: ConsumerToolProjection;
  consumer: ConsumerName;
  host: string;
  port: number;
  authConfig: ConsoleAuthConfig;
};

type RuntimeProfileCandidate = {
  name: RuntimeProfile["name"];
  consumer: ConsumerName;
  host: string;
  port: number;
  mode: ConsoleAuthConfig["mode"];
};

// Both profiles are declared unconditionally - this process is able to serve ChatGPT (oauth,
// :3333) and Codex (bearer, :3334) from a single Node process when the environment for both is
// present. Today tool/dev-console.ps1 still starts each profile with only its own environment
// (see Start-ChatgptOauth/Start-CodexBearer), so in practice exactly one profile's config loads
// and the other is skipped below rather than crashing the whole process - preserving today's
// two-independent-processes operational model while this stays forward-compatible with a future
// single-process launch that supplies both.
const explicitAuthMode = process.env.CONSOLE_MCP_AUTH_MODE?.trim().toLowerCase();
const PROFILE_CANDIDATES: RuntimeProfileCandidate[] = privateTunnel
  ? [{ name: "chatgpt-private-tunnel", consumer: "chatgpt", host: policy.host, port: policy.port, mode: "bearer" }]
  : explicitAuthMode === "oauth"
  ? [{ name: "chatgpt-oauth", consumer: "chatgpt", host: policy.host, port: policy.port, mode: "oauth" }]
  : explicitAuthMode === "bearer"
    ? [{ name: "codex-bearer", consumer: "codex", host: policy.host, port: policy.port, mode: "bearer" }]
    : [
      { name: "chatgpt-oauth", consumer: "chatgpt", host: policy.host, port: 3333, mode: "oauth" },
      { name: "codex-bearer", consumer: "codex", host: "127.0.0.1", port: 3334, mode: "bearer" },
      { name: "runner-bearer", consumer: "runner", host: "127.0.0.1", port: 3335, mode: "bearer" },
    ];

const profiles: RuntimeProfile[] = [];
for (const candidate of PROFILE_CANDIDATES) {
  try {
    const authConfig = privateTunnel?.authConfig ?? loadConsoleAuthConfigForMode(candidate.mode);
    profiles.push({ name: candidate.name, consumer: candidate.consumer, host: candidate.host, port: candidate.port, authConfig });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`console-mcp: skipping ${candidate.name} profile - ${message}`);
  }
}

if (profiles.length === 0) {
  console.error("console-mcp refuses to start: no runtime profile has a valid configuration.");
  process.exit(1);
}

// Recording pass to compute the canonical tool registry once at startup: this does not depend on
// which profiles above actually loaded, and its authConfig is a throwaway value that is never
// used to serve real requests (registration calls only read authConfig.mode / fields to build
// each tool's static config, never to authorize anything).
const canonicalRegistryProbeAuth: ConsoleAuthConfig = { mode: "bearer", bearerTokens: ["canonical-registry-recording-pass"] };
const canonicalRegistry = CanonicalToolRegistry.build((sink) => registerAllTools(sink, policy, projectRoot, canonicalRegistryProbeAuth));
const consumerProjections = canonicalRegistry.forAllConsumers();
// Network façade is an endpoint projection, not a second registry or handler implementation.
const networkFacadeEnabled = process.env.CONSOLE_MCP_NETWORK_FACADE_ENABLED === "1";
const networkFacadeCutover = process.env.CONSOLE_MCP_NETWORK_FACADE_CUTOVER === "1";
const networkFacadePath = `${policy.endpoint.replace(/\/$/, "")}/network`;
if (networkFacadeCutover && !networkFacadeEnabled) {
  throw new Error("Network main-projection cutover requires the Network façade to be enabled.");
}
// Exclusion is unconditional: disabling a façade cannot leak Network tools into
// the primary ChatGPT listing. The legacy CUTOVER flag remains a deployment
// compatibility check, not a toggle that grants extra tool visibility.
const exclusiveNetwork = buildExclusiveNetworkProjections(canonicalRegistry, networkFacadeEnabled);
const networkFacadeProjection = exclusiveNetwork.facade;
consumerProjections.chatgpt = exclusiveNetwork.main;
// An independent, opt-in local transport for the OpenAI Tunnel.
// Filesystem ACLs (not an HTTP header) authenticate the local tunnel process.
const networkTunnelSocketPath = process.env.CONSOLE_MCP_NETWORK_TUNNEL_SOCKET?.trim();
const networkTunnelGidRaw = process.env.CONSOLE_MCP_NETWORK_TUNNEL_GID?.trim();
if (networkTunnelSocketPath) {
  if (!networkFacadeEnabled || !networkFacadeProjection) {
    throw new Error("Network tunnel socket requires the Network façade.");
  }
  if (explicitAuthMode === "bearer") {
    throw new Error("Network tunnel socket cannot attach to bearer-only runtime.");
  }
  if (networkTunnelSocketPath !== "/run/console-mcp-network/network.sock"
      && !(isolatedReleaseProbe && path.isAbsolute(networkTunnelSocketPath))) {
    throw new Error("Network tunnel socket path is not an approved local path.");
  }
  if (!networkTunnelGidRaw || !/^\d+$/.test(networkTunnelGidRaw)) {
    throw new Error("Network tunnel socket requires an explicit numeric group ID.");
  }
  const gid = Number(networkTunnelGidRaw);
  if (!Number.isSafeInteger(gid) || gid < 1 || !(process.getgroups?.() ?? []).includes(gid)) {
    throw new Error("Network tunnel socket group is not an effective supplementary group.");
  }
  const dir = fs.lstatSync(path.dirname(networkTunnelSocketPath));
  if (!dir.isDirectory() || dir.isSymbolicLink() || dir.uid !== process.getuid?.()
      || dir.gid !== gid || (dir.mode & 0o777) !== 0o710) {
    throw new Error("Network tunnel socket directory ownership, group or mode is unsafe.");
  }
  try {
    fs.lstatSync(networkTunnelSocketPath);
    throw new Error("Network tunnel socket already exists; refuse stale socket replacement.");
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
  }
  profiles.push({ name: "network-tunnel", consumer: "chatgpt", host: "unix", port: 0,
    socketPath: networkTunnelSocketPath, authConfig: { mode: "bearer", bearerTokens: [] } });
}
const chatGptFacadeProjections = new Map(buildChatGptFacadeProjections(canonicalRegistry, policy.endpoint));
const loopingFacadeProjection = chatGptFacadeProjections.get(`${policy.endpoint.replace(/\/$/, "")}/looping`);
if (!loopingFacadeProjection) throw new Error("Missing Looping facade projection");
consumerProjections.chatgpt = excludeLoopingFromMainChatGpt(
  canonicalRegistry, consumerProjections.chatgpt, loopingFacadeProjection,
);
if (networkFacadeProjection) {
  if (chatGptFacadeProjections.has(networkFacadePath)) {
    throw new Error("Duplicate network facade route.");
  }
  chatGptFacadeProjections.set(networkFacadePath, networkFacadeProjection);
}
// F30 opt-in Looping-only UNIX socket, independent from Network and TCP OAuth.
const loopingTunnelSocketPath = process.env.CONSOLE_MCP_LOOPING_TUNNEL_SOCKET?.trim();
if (loopingTunnelSocketPath) {
  if (explicitAuthMode === "bearer") throw new Error("Looping socket cannot attach to bearer-only runtime.");
  if (loopingTunnelSocketPath !== "/run/console-mcp-looping/looping.sock"
      && !(isolatedReleaseProbe && path.isAbsolute(loopingTunnelSocketPath))) throw new Error("Unapproved Looping socket path.");
  const group = process.env.CONSOLE_MCP_LOOPING_TUNNEL_GID?.trim();
  if (!group || !/^\d+$/.test(group)) throw new Error("Looping socket requires numeric group ID.");
  const gid = Number(group);
  if (!Number.isSafeInteger(gid) || gid < 1 || !(process.getgroups?.() ?? []).includes(gid)) throw new Error("Looping group not effective.");
  const dir = fs.lstatSync(path.dirname(loopingTunnelSocketPath));
  if (!dir.isDirectory() || dir.isSymbolicLink() || dir.uid !== process.getuid?.()
      || dir.gid !== gid || (dir.mode & 0o777) !== 0o710) throw new Error("Unsafe Looping socket directory.");
  try { fs.lstatSync(loopingTunnelSocketPath); throw new Error("Looping socket already exists."); }
  catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  if (!chatGptFacadeProjections.has(`${policy.endpoint.replace(/\/$/, "")}/looping`)) throw new Error("Missing Looping projection.");
  profiles.push({ name: "looping-tunnel", consumer: "chatgpt", host: "unix", port: 0,
    socketPath: loopingTunnelSocketPath, authConfig: { mode: "bearer", bearerTokens: [] } });
}
// Console-owned Repo facade transport. The socket ACL authenticates the local
// tunnel process; the listener exposes only the canonical /mcp/repo projection.
const repoTunnelSocketPath = process.env.CONSOLE_MCP_REPO_TUNNEL_SOCKET?.trim();
const repoTunnelGidRaw = process.env.CONSOLE_MCP_REPO_TUNNEL_GID?.trim();
if (repoTunnelSocketPath) {
  if (explicitAuthMode === "bearer") throw new Error("Repo tunnel socket cannot attach to bearer-only runtime.");
  if (repoTunnelSocketPath !== "/run/console-mcp-repo/repo.sock"
      && !(isolatedReleaseProbe && path.isAbsolute(repoTunnelSocketPath))) throw new Error("Unapproved Repo socket path.");
  if (!repoTunnelGidRaw || !/^\d+$/.test(repoTunnelGidRaw)) throw new Error("Repo tunnel socket requires numeric group ID.");
  const gid = Number(repoTunnelGidRaw);
  if (!Number.isSafeInteger(gid) || gid < 1 || !(process.getgroups?.() ?? []).includes(gid)) {
    throw new Error("Repo tunnel socket group is not effective.");
  }
  const dir = fs.lstatSync(path.dirname(repoTunnelSocketPath));
  if (!dir.isDirectory() || dir.isSymbolicLink() || dir.uid !== process.getuid?.()
      || dir.gid !== gid || (dir.mode & 0o777) !== 0o710) throw new Error("Unsafe Repo socket directory.");
  try { fs.lstatSync(repoTunnelSocketPath); throw new Error("Repo tunnel socket already exists."); }
  catch (error) { if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error; }
  profiles.push({ name: "repo-tunnel", consumer: "chatgpt", host: "unix", port: 0,
    socketPath: repoTunnelSocketPath, authConfig: { mode: "bearer", bearerTokens: [] } });
}
// Disabled unless explicitly enabled in a reviewed deployment. The transport facade
// uses the existing OAuth profile, canonical handler, admission and request audit.
const transportFacadeEnabled = process.env.CONSOLE_MCP_TRANSPORT_FACADE_ENABLED === "1";
const transportFacadePath = "/transport/mcp";
const repoFacadeEnabled = process.env.CONSOLE_MCP_REPO_FACADE_ENABLED === "1";
const repoFacadePath = "/repo/mcp";
const repoOwnerRouting = process.platform === "linux" && process.env.CONSOLE_MCP_REPO_OWNER_ROUTING === "1";
if (repoOwnerRouting && repoFacadeEnabled && profiles.some(profile => profile.socketPath)) throw new Error("Owner OAuth runtime cannot expose trusted tunnel sockets.");
if (repoOwnerRouting && repoFacadeEnabled && (process.getuid?.() !== ownerUid() || process.geteuid?.() !== ownerUid() || policy.workspaceRoot !== ownerWorkspaceRoot())) throw new Error("Repo owner facade requires configured owner UID and canonical sandbox root.");
const releaseFacadeEnabled = process.env.CONSOLE_MCP_RELEASE_TRANSACTION_FACADE_ENABLED === "1";
// Separate gates: publishing an extended candidate never hides a tool from main.
// The cutover gate may be enabled only after independent live facade publication proof.
const releaseExtendedEnabled = process.env.CONSOLE_MCP_RELEASE_FACADE_EXTENDED === "1";
const releaseExtendedCutover = process.env.CONSOLE_MCP_RELEASE_EXTENDED_MAIN_CUTOVER === "1";
if (releaseExtendedCutover && (!releaseExtendedEnabled || !releaseFacadeEnabled)) {
  throw new Error("Release extended main cutover requires an enabled extended Release facade");
}
const releaseFacadePath = "/release/mcp";
const transportFacadeProjection: ConsumerToolProjection = {
  ...consumerProjections.chatgpt,
  toolNames: transportFacadeToolNames(
    new Set(canonicalRegistry.descriptors.map((descriptor) => descriptor.name)),
    consumerProjections.chatgpt.toolNames,
  ),
  toolCount: 1,
};

const releaseFacadeToolNames = (releaseExtendedEnabled
  ? releaseExtendedFacadeToolNames
  : releaseTransactionFacadeToolNames)(
    new Set(canonicalRegistry.descriptors.map((descriptor) => descriptor.name)),
    canonicalRegistry.forConsumer("chatgpt").toolNames,
  );
const releaseFacadeProjection: ConsumerToolProjection = {
  ...consumerProjections.chatgpt,
  toolNames: releaseFacadeToolNames,
  toolCount: releaseFacadeToolNames.size,
};
// Legacy eight remain exclusive even when the optional facade is disabled.
const repoOwnedNames = gitFacadeToolNames(
  new Set(canonicalRegistry.descriptors.map((descriptor) => descriptor.name)),
  canonicalRegistry.forConsumer("chatgpt").toolNames,
);
const repoExcluded = new Set([...canonicalRegistry.forConsumer("chatgpt").toolNames]
  .filter((name) => !consumerProjections.chatgpt.toolNames.has(name)));
for (const name of repoOwnedNames) repoExcluded.add(name);
consumerProjections.chatgpt = canonicalRegistry.forConsumerExcluding("chatgpt", repoExcluded);
const repoFacadeNames = repoFacadeEnabled
  ? (repoOwnerRouting ? gitFacadeOwnerToolNames(
      new Set(canonicalRegistry.descriptors.map((descriptor) => descriptor.name)),
      canonicalRegistry.forConsumer("chatgpt").toolNames) : repoOwnedNames)
  : new Set<string>();
const repoFacadeProjection = canonicalRegistry.forConsumerIncluding("chatgpt", repoFacadeNames);
// External Git publication is exclusive even when the owner listener is disabled.
// Keep the protected legacy socket projection for internal transport compatibility.
const legacyRepoSocketProjection = chatGptFacadeProjections.get(`${policy.endpoint.replace(/\/$/, "")}/repo`);
consumerProjections.chatgpt = excludeGitFacadeOwnerTools(canonicalRegistry, consumerProjections.chatgpt);
for (const [route, projection] of chatGptFacadeProjections) {
  chatGptFacadeProjections.set(route, excludeGitFacadeOwnerTools(canonicalRegistry, projection));
}
if (repoOwnerRouting) {
  for (const consumer of ["chatgpt", "codex", "runner"] as const) {
    consumerProjections[consumer] = excludeGitFacadeOwnerTools(canonicalRegistry, consumerProjections[consumer]);
  }
  for (const [route, projection] of chatGptFacadeProjections) {
    chatGptFacadeProjections.set(route, excludeGitFacadeOwnerTools(canonicalRegistry, projection));
  }
}

// Independently connected Transaction and Transport MCPs own these six commands.
// Preserve existing facade projections/handlers. Main /mcp never publishes them,
// even when optional in-process facade routes are not enabled.
const transactionOwnedNames = releaseTransactionFacadeToolNames(
  new Set(canonicalRegistry.descriptors.map((descriptor) => descriptor.name)),
  canonicalRegistry.forConsumer("chatgpt").toolNames,
);
const transportOwnedNames = transportFacadeToolNames(
  new Set(canonicalRegistry.descriptors.map((descriptor) => descriptor.name)),
  canonicalRegistry.forConsumer("chatgpt").toolNames,
);
const exclusiveMain = new Set([...canonicalRegistry.forConsumer("chatgpt").toolNames]
  .filter((name) => !consumerProjections.chatgpt.toolNames.has(name)));
for (const name of [...transactionOwnedNames, ...transportOwnedNames]) {
  if (exclusiveMain.has(name)) throw new Error(`Duplicate facade ownership: ${name}`);
  exclusiveMain.add(name);
}
// Do not suppress candidate tools until Release facade publication is independently
// verified and a separate cutover is explicitly configured.
if (releaseExtendedCutover) {
  for (const name of RELEASE_LIFECYCLE_CANDIDATE_NAMES) {
    if (!releaseFacadeProjection.toolNames.has(name) || exclusiveMain.has(name)) {
      throw new Error(`Release extension cannot own main exclusion: ${name}`);
    }
    exclusiveMain.add(name);
  }
}
consumerProjections.chatgpt = canonicalRegistry.forConsumerExcluding("chatgpt", exclusiveMain);
if (privateTunnel) {
  consumerProjections.chatgpt = canonicalRegistry.forConsumerIncluding("chatgpt",
    privateTunnelToolNames(consumerProjections.chatgpt.toolNames, privateTunnel.scopes));
  if (consumerProjections.chatgpt.toolCount > 256) throw new Error("PRIVATE_TUNNEL_CATALOG_LIMIT");
}

if (loopConsumer) {
  const projection=canonicalRegistry.forConsumerIncluding("runner",loopAtomicToolNames());
  profiles.push({name:"loop-consumer",consumer:"runner",host:"127.0.0.1",port:loopConsumer.port,
    authConfig:loopConsumer.authConfig,projectionOverride:projection});
}

if(browserConsumer){
  const projection=canonicalRegistry.forConsumerIncluding("runner",browserConsumerToolNames(browserConsumer.fixtureTest,browserConsumer.mode));
  profiles.push({name:"browser-consumer",consumer:"runner",host:"127.0.0.1",port:browserConsumer.port,
    authConfig:browserConsumer.authConfig,projectionOverride:projection});
}
if(privateNetworkConsumer){
  const projection=canonicalRegistry.forConsumerIncluding("runner",privateNetworkConsumerToolNames());
  profiles.push({name:"private-network-consumer",consumer:"runner",host:"127.0.0.1",port:privateNetworkConsumer.port,
    authConfig:privateNetworkConsumer.authConfig,projectionOverride:projection});
}
if(privateLoopFacade){
  const projection=canonicalRegistry.forConsumerIncluding("runner",privateLoopFacadeToolNames());
  profiles.push({name:"private-loop-facade",consumer:"runner",host:"127.0.0.1",port:privateLoopFacade.port,
    authConfig:privateLoopFacade.authConfig,projectionOverride:projection});
}
const buildFingerprint = buildDirectoryFingerprint(path.dirname(fileURLToPath(import.meta.url)));

const runtimeInfo: ConsoleRuntimeInfo = {
  buildFingerprint,
  canonicalRegistryFingerprint: canonicalRegistry.fingerprint,
  consumers: {
    chatgpt: { toolCount: consumerProjections.chatgpt.toolCount, schemaFingerprint: consumerProjections.chatgpt.schemaFingerprint },
    codex: { toolCount: consumerProjections.codex.toolCount, schemaFingerprint: consumerProjections.codex.schemaFingerprint },
    runner: { toolCount: consumerProjections.runner.toolCount, schemaFingerprint: consumerProjections.runner.schemaFingerprint },
  },
};

installRuntimeProcessEventLogging({
  projectRoot,
  buildFingerprint,
  canonicalRegistryFingerprint: canonicalRegistry.fingerprint,
  managedRuntimeToken: managedRuntimeToken || null,
  explicitAuthMode: explicitAuthMode || null,
  endpoint: policy.endpoint,
  profiles: profiles.map((profile) => ({
    name: profile.name,
    consumer: profile.consumer,
    host: profile.host,
    port: profile.port,
    authMode: profile.authConfig.mode,
  })),
});

function createProfileServer(profile: RuntimeProfile) {
  const { host, port, authConfig, consumer } = profile;
  const privateScope=profile.name==="chatgpt-private-tunnel"?privateTunnel?.scopes:undefined;
  const internalLoop=profile.name==="loop-consumer";
  const internalBrowser=profile.name==="browser-consumer";
  const internalPrivateNetwork=profile.name==="private-network-consumer";
  const loopFacade=profile.name==="private-loop-facade";
  const trustedNetworkSocket = profile.name === "network-tunnel" && Boolean(profile.socketPath);
  const trustedLoopingSocket = profile.name === "looping-tunnel" && Boolean(profile.socketPath);
  const trustedRepoSocket = profile.name === "repo-tunnel" && Boolean(profile.socketPath);
  const policySnapshot = { ...policy, host, port, ...(repoOwnerRouting && repoFacadeEnabled ? { allowedRoots: [ownerWorkspaceRoot()] } : {}) };

  const server = createServer(async (req, res) => {
    if (profile.socketPath && runtimeToolIngress.rejectClosedUnixRequest(res)) return;
    const requestStartedAt = Date.now();
    const requestUrl = req.url ? new URL(req.url, `http://${req.headers.host ?? `${host}:${port}`}`) : null;
    const tracePath = requestUrl?.pathname ?? "";
    const mcpTrace = createMcpRequestTrace(profile, req, tracePath);
    res.setHeader("X-Console-MCP-Correlation-Id", mcpTrace.correlation_id);
    const shouldTraceMcpPost = req.method === "POST" && (((trustedNetworkSocket && tracePath === networkFacadePath)
      || (trustedRepoSocket && tracePath === `${policy.endpoint.replace(/\/$/, "")}/repo`)) || tracePath === policy.endpoint ||
      (authConfig.mode === "oauth" && (chatGptFacadeProjections.has(tracePath) ||
        (transportFacadeEnabled && tracePath === transportFacadePath) ||
        (releaseFacadeEnabled && tracePath === releaseFacadePath) ||
        (repoFacadeEnabled && tracePath === repoFacadePath))));
    const responseByteMeasurement=shouldTraceMcpPost&&isTraceEnabled()&&process.env.CONSOLE_MCP_RESPONSE_BYTES_TRACE==="1" ? measureResponseBodyBytes(res):null;
    let traceWritten = false;
    let mcpTraceScheduled = false;
    const finalizeTrace = () => {
      if (traceWritten || !isTraceEnabled()) {
        return;
      }

      traceWritten = true;
      void recordHttpTrace(
        policy.transcriptDir,
        buildHttpTraceRecord(
          req,
          tracePath,
          authConfig.mode,
          res.statusCode,
          Date.now() - requestStartedAt,
        ),
      );
    };
    const finalizeMcpTrace = () => {
      if (!shouldTraceMcpPost || mcpTraceScheduled) {
        return;
      }

      mcpTraceScheduled = true;
      setTimeout(() => {
        mcpTrace.http_status = res.statusCode || null;
        mcpTrace.response_completed_at = new Date().toISOString();
        mcpTrace.elapsed_ms = Date.now() - requestStartedAt;
        if(responseByteMeasurement)mcpTrace.response_body_attempted_bytes=responseByteMeasurement.attemptedBytes;
        mcpTrace.timings.trace_finalize_delay_ms = mcpTrace.elapsed_ms - (mcpTrace.timings.transport_ms ?? 0);
        void recordMcpRequestTrace(policy.transcriptDir, mcpTrace);
      }, 10);
    };

    res.once("finish", () => {
      mcpTrace.response_finish_fired = true;
      finalizeTrace();
      finalizeMcpTrace();
    });
    res.once("close", () => {
      mcpTrace.response_close_fired = true;
      if (!mcpTrace.response_finish_fired && !mcpTrace.transport_handle_completed) {
        mcpTrace.client_close_before_completion = true;
      }
      if (!mcpTrace.response_finish_fired) {
        mcpTrace.response_aborted = true;
      }
      finalizeTrace();
      finalizeMcpTrace();
    });

    if (!req.url) {
      res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Missing request URL.");
      return;
    }

    const url = requestUrl;
    if (!url) {
      return;
    }

    // Scope the Unix listener to the exact network route before dispatch.
    // Never expose /mcp, metadata, or other capabilities on this socket.
    if ((trustedNetworkSocket && (url.pathname !== networkFacadePath || req.method !== "POST")) ||
        (trustedLoopingSocket && (url.pathname !== `${policy.endpoint.replace(/\/$/, "")}/looping` || req.method !== "POST")) ||
        (trustedRepoSocket && (url.pathname !== `${policy.endpoint.replace(/\/$/, "")}/repo` || req.method !== "POST"))) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found.");
      return;
    }
    if ((privateScope || internalLoop || internalBrowser || internalPrivateNetwork || loopFacade) && (req.url !== policy.endpoint || req.method !== "POST")) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found.");
      return;
    }
    const transportFacadeRequest = transportFacadeEnabled && authConfig.mode === "oauth" && url.pathname === transportFacadePath;
    const releaseFacadeRequest = releaseFacadeEnabled && authConfig.mode === "oauth" && url.pathname === releaseFacadePath;
    const repoFacadeRequest = repoFacadeEnabled && authConfig.mode === "oauth" && url.pathname === repoFacadePath;
    const networkFacadeRequest = networkFacadeEnabled && consumer === "chatgpt" && (authConfig.mode === "oauth" || trustedNetworkSocket) && url.pathname === networkFacadePath;
    const chatGptFacadeRequest = consumer === "chatgpt" && (authConfig.mode === "oauth" || trustedNetworkSocket || trustedLoopingSocket || trustedRepoSocket) && chatGptFacadeProjections.has(url.pathname);
    // Mutation façades require write scope; read-only Network façade retains the main read scope.
    const requestAuthConfig: ConsoleAuthConfig = (transportFacadeRequest || releaseFacadeRequest || repoFacadeRequest || (chatGptFacadeRequest && !networkFacadeRequest)) && authConfig.mode === "oauth"
      ? { ...authConfig, requiredScope: authConfig.writeScope }
      : authConfig;

    const metadataResponse = handleProtectedResourceMetadataRequest(req, res, url, authConfig);
    if (metadataResponse.handled) {
      return;
    }

    const authorizationServerMetadataResponse = handleAuthorizationServerMetadataRequest(req, res, url, authConfig);
    if (authorizationServerMetadataResponse.handled) {
      return;
    }

    const authStarted = Date.now();
    // The UNIX socket's protected parent and socket mode authorize the local
    // client. A TCP caller can never trigger this branch.
    const decision = (trustedNetworkSocket || trustedLoopingSocket || trustedRepoSocket)
      ? { authorized: true as const }
      : await authorizeRequest(req, requestAuthConfig, policy.transcriptDir);
    mcpTrace.timings.auth_ms = Date.now() - authStarted;
    mcpTrace.auth_success = decision.authorized;
    mcpTrace.auth_failure_class = decision.authorized ? null : decision.failureClass;
    if (!decision.authorized) {
      const headers: Record<string, string> = {
        "Content-Type": "text/plain; charset=utf-8",
      };
      if (authConfig.mode === "oauth") {
        headers["WWW-Authenticate"] = buildUnauthorizedChallenge(requestAuthConfig);
      }
      res.writeHead(401, headers);
      res.end("Unauthorized.");
      return;
    }

    if (repoOwnerRouting && repoFacadeEnabled && !repoFacadeRequest) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Not found."); return;
    }
    const facadeProjection = chatGptFacadeRequest ? (trustedRepoSocket && !repoOwnerRouting ? legacyRepoSocketProjection : chatGptFacadeProjections.get(url.pathname)) : undefined;
    if (url.pathname !== policy.endpoint && !facadeProjection && !transportFacadeRequest && !releaseFacadeRequest && !repoFacadeRequest) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found.");
      return;
    }

    if (req.method !== "POST") {
      res.writeHead(405, {
        "Content-Type": "application/json; charset=utf-8",
        Allow: "POST",
      });
      res.end(JSON.stringify({
        jsonrpc: "2.0",
        error: {
          code: -32000,
          message: "Method not allowed.",
        },
        id: null,
      }));
      return;
    }

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });
    let mcpServer: McpServer | null = null;
    let cleanedUp = false;
    const cleanup = () => {
      if (cleanedUp) {
        return;
      }

      cleanedUp = true;
      void transport.close();
      void mcpServer?.close();
    };

    res.once("finish", cleanup);
    res.once("close", cleanup);

    const methodObservations: McpMethodObservation[] = [];
    try {
      const bodyStarted = Date.now();
      const body = await readJsonBody(req, internalBrowser ? 8*1024*1024+4096 : undefined);
      mcpTrace.timings.body_read_ms = Date.now() - bodyStarted;
      const selectedProjection=profile.projectionOverride ?? facadeProjection ?? (transportFacadeRequest ? transportFacadeProjection :
          releaseFacadeRequest ? releaseFacadeProjection : repoFacadeRequest ? repoFacadeProjection : consumerProjections[consumer]);
      const routeScopes=(internalLoop||loopFacade)?[PRIVATE_SCOPE.readScope,PRIVATE_SCOPE.writeScope]:internalBrowser?[PRIVATE_SCOPE.readScope,...((browserConsumer?.fixtureTest||browserConsumer?.mode!=="read")?[PRIVATE_SCOPE.writeScope]:[])]:internalPrivateNetwork?[PRIVATE_SCOPE.readScope]:privateScope;
      if (routeScopes && !oauthToolCallsAllowed(body, routeScopes, PRIVATE_SCOPE, consumer, selectedProjection.toolNames)) {
        mcpTrace.auth_failure_class = loopFacade?"loop_facade_tool_admission":internalLoop?"loop_consumer_tool_admission":internalBrowser?"browser_consumer_tool_admission":internalPrivateNetwork?"private_network_consumer_tool_admission":"private_tunnel_tool_scope_validation";
        res.writeHead(403, {"Content-Type":"application/json; charset=utf-8"});
        res.end(JSON.stringify({jsonrpc:"2.0",error:{code:-32003,message:"Insufficient local profile scope or tool admission."},id:firstJsonRpcRequest(body).id}));
        return;
      }
      // Protected UNIX socket profiles have their own local authority; TCP
      // OAuth requests must satisfy both route admission and exact tool scope.
      if(authConfig.mode==="oauth"&&!trustedNetworkSocket&&!trustedLoopingSocket&&!trustedRepoSocket &&
          !oauthToolCallsAllowed(body,"scopes" in decision ? decision.scopes ?? [] : [],authConfig,consumer,selectedProjection.toolNames)){
        mcpTrace.auth_failure_class="oauth_tool_scope_validation";
        res.writeHead(403,{"Content-Type":"application/json; charset=utf-8",
          "WWW-Authenticate":`Bearer error="insufficient_scope", scope="${authConfig.writeScope}"`});
        res.end(JSON.stringify({jsonrpc:"2.0",error:{code:-32003,message:"Insufficient OAuth scope or tool admission."},id:firstJsonRpcRequest(body).id}));
        return;
      }
      const firstRequest = firstJsonRpcRequest(body);
      mcpTrace.jsonrpc_id = firstRequest.id;
      mcpTrace.jsonrpc_method = firstRequest.method;
      methodObservations.push(...extractMcpMethodObservations(body));
      const serverSetupStarted = Date.now();
      const registrationStarted = Date.now();
      mcpServer = buildServer(policySnapshot, projectRoot, authConfig, consumer,selectedProjection,
        loopFacade?{name:"loop-facade",title:"Loop Facade"}:internalLoop?{name:"console-loop-consumer",title:"Console atomic Loop consumer"}:internalBrowser?{name:"console-browser-consumer",title:"Console atomic Browser consumer"}:internalPrivateNetwork?{name:"console-network-private-consumer",title:"Console atomic private Network consumer"}:repoFacadeRequest || (chatGptFacadeRequest && url.pathname === `${policy.endpoint.replace(/\/$/, "")}/repo`) ? GIT_FACADE_IDENTITY : undefined,!internalPrivateNetwork);
      mcpTrace.timings.tool_registration_ms = Date.now() - registrationStarted;
      await mcpServer.connect(transport);
      mcpTrace.timings.server_setup_ms = Date.now() - serverSetupStarted;
      // Recreated stateless MCP servers share identity pins only within this authenticated token/profile.
      // Token rotation intentionally requires a new explicit binding; raw credentials are never retained.
      const browserBindingScope = `${profile.name}:${crypto.createHash("sha256").update((req.headers.authorization ?? "").replace(/^Bearer\s+/i, "").trim()).digest("hex")}`;
      await runWithMcpRequestContext(mcpTrace.correlation_id, async () => {
        recordMethodTraceStart(profile, methodObservations, mcpTrace.correlation_id);
        recordToolsListAudit(body, consumer, req,
          selectedProjection,policy.transcriptDir);
        mcpTrace.mcp_dispatch_reached = true;
        const transportStarted = Date.now();
        await transport.handleRequest(req, res, body);
        mcpTrace.timings.transport_ms = Date.now() - transportStarted;
        mcpTrace.transport_handle_completed = true;
        applyRepositoryExecutionSummary(mcpTrace);
        recordMethodTraceEnd(profile, methodObservations, mcpTrace.correlation_id, "transport_completed", res.statusCode, Date.now() - requestStartedAt, null);
      }, browserBindingScope, (authConfig.mode === "bearer" || authConfig.mode === "oauth") &&
        !trustedNetworkSocket && !trustedLoopingSocket && !trustedRepoSocket);
    } catch (error) {
      const sanitized = sanitizeDiagnosticError(error);
      mcpTrace.exception_class = sanitized.className;
      mcpTrace.exception_message = sanitized.message;
      applyRepositoryExecutionSummary(mcpTrace);
      if (mcpTrace.mcp_dispatch_reached) {
        mcpTrace.transport_handle_threw = true;
      }
      recordMethodTraceEnd(profile, methodObservations, mcpTrace.correlation_id, mcpTrace.mcp_dispatch_reached ? "transport_threw" : "pre_dispatch_exception", res.statusCode || null, Date.now() - requestStartedAt, sanitized);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json; charset=utf-8" });
        res.end(JSON.stringify({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: sanitized.message,
            data: {
              correlation_id: mcpTrace.correlation_id,
              failure_phase: mcpTrace.mcp_dispatch_reached ? "transport" : "pre_dispatch",
            },
          },
          id: null,
        }));
      }
    } finally {
      cleanup();
    }
  });

  server.on("error", (error: NodeJS.ErrnoException) => {
    recordRuntimeProcessEventSync("server_error", {
      profile: profile.name,
      host,
      port,
      code: error.code ?? null,
      message: error.message,
    });
    console.error(error.code === "EADDRINUSE"
      ? `console-mcp failed to start ${profile.name}: ${host}:${port} is already in use.`
      : `console-mcp failed to start ${profile.name} on ${host}:${port}: ${error.message}`);
    closeServersAndExit(1, "server_error");
  });

  return server;
}

// Internal Network consumer is opt-in, loopback only and counted by the same
// ingress fence as canonical profiles. It is never an OpenAI tunnel.
const networkConsumerRuntime = loadNetworkConsumerRuntime(process.env,
  !privateTunnel && networkFacadeEnabled && (isolatedReleaseProbe || (managedRuntimeToken === "systemd" && explicitAuthMode !== "bearer")),
  [...profiles.flatMap(profile => profile.authConfig.mode === "bearer" ? profile.authConfig.bearerTokens : []),
    process.env.CONSOLE_MCP_BEARER_TOKEN?.trim(), process.env.CONSOLE_MCP_BEARER_TOKEN_PREVIOUS?.trim()].filter((value): value is string => Boolean(value)),
  policy.transcriptDir, runtimeToolIngress);
if (networkConsumerRuntime && profiles.some(profile => !profile.socketPath && profile.port === networkConsumerRuntime.port)) {
  throw new Error("Network consumer port conflicts with canonical profile.");
}
const servers = profiles.map(createProfileServer);

for (const [index, server] of servers.entries()) {
  const profile = profiles[index];
  const socketPath = profile.socketPath;
  if (socketPath) {
    server.listen(socketPath, () => {
      const gid = Number(profile.name === "looping-tunnel"
        ? process.env.CONSOLE_MCP_LOOPING_TUNNEL_GID
        : profile.name === "repo-tunnel"
          ? process.env.CONSOLE_MCP_REPO_TUNNEL_GID
          : process.env.CONSOLE_MCP_NETWORK_TUNNEL_GID);
      fs.chownSync(socketPath, process.getuid!(), gid);
      fs.chmodSync(socketPath, 0o660);
      console.log(`console-mcp ${profile.name} listening on protected Unix socket`);
    });
    continue;
  }
  server.listen(profile.port, profile.host, () => {
    recordRuntimeProcessEventSync("profile_listening", {
      profile: profile.name,
      consumer: profile.consumer,
      host: profile.host,
      port: profile.port,
      endpoint: policy.endpoint,
    });
    console.log(`console-mcp ${profile.name} listening on http://${profile.host}:${profile.port}${policy.endpoint}`);
  });
}

if (networkConsumerRuntime) {
  const { server, port } = networkConsumerRuntime;
  servers.push(server);
  server.on("error", () => closeServersAndExit(1, "network_consumer_server_error"));
  server.listen(port, "127.0.0.1", () => {
    recordRuntimeProcessEventSync("network_consumer_listening", { host: "127.0.0.1", port, toolCount: networkConsumerRuntime.projection.toolCount });
    console.log("console-mcp internal Network consumer listening on protected loopback");
  });
}

let shuttingDown = false;

function closeServersAndExit(exitCode: number, reason: string) {
  if (shuttingDown) {
    return;
  }

  shuttingDown = true;
  recordRuntimeProcessEventSync("shutdown_requested", { exitCode, reason });
  void externalWatchdogHost.stop();
  let pending = servers.length;

  for (const server of servers) {
    server.close(() => {
      pending -= 1;
      if (pending === 0) {
        recordRuntimeProcessEventSync("shutdown_complete", { exitCode, reason });
        process.exit(exitCode);
      }
    });
  }
}

// Outbound status only: no new inbound route and no ingress exemption.
if (process.platform === "linux" && managedRuntimeToken === "systemd") {
  startMaintenanceDiagnosticPublisher("console", () => {
    const s = runtimeToolIngress.snapshot();
    return { protocol: s.protocol, state: s.state, generation: s.generation,
      activeCount: s.activeHandlers, drained: s.drained };
  });
}

process.on("SIGINT", () => closeServersAndExit(0, "SIGINT"));
process.on("SIGTERM", () => closeServersAndExit(0, "SIGTERM"));

type JsonRpcRequestSnapshot = {
  id: string | number | null;
  method: string | null;
};

type McpMethodObservation = {
  method: "tools/list" | "tools/call";
  jsonrpcId: string | number | null;
  toolName: string | null;
  startedAt: number;
  repositoryScope: {
    workspace_path: string | null;
    component_name: string | null;
    scope_id: string | null;
  } | null;
};

function createMcpRequestTrace(profile: RuntimeProfile, req: IncomingMessage, tracePath: string): McpRequestTraceRecord {
  return {
    timestamp: new Date().toISOString(),
    correlation_id: `mcp-${crypto.randomUUID()}`,
    pid: process.pid,
    profile: profile.name,
    consumer: profile.consumer,
    http_method: req.method ?? "UNKNOWN",
    path: tracePath,
    user_agent: normalizeHeader(req.headers["user-agent"]),
    client: buildSafeClientMetadata(req),
    auth_mode: profile.authConfig.mode,
    auth_success: null,
    auth_failure_class: null,
    jsonrpc_id: null,
    jsonrpc_method: null,
    http_status: null,
    response_completed_at: null,
    elapsed_ms: null,
    mcp_dispatch_reached: false,
    transport_handle_completed: false,
    transport_handle_threw: false,
    response_finish_fired: false,
    response_close_fired: false,
    client_close_before_completion: false,
    response_aborted: false,
    exception_class: null,
    exception_message: null,
    timings: {
      auth_ms: null,
      body_read_ms: null,
      server_setup_ms: null,
      tool_registration_ms: null,
      transport_ms: null,
      trace_finalize_delay_ms: null,
    },
    repository_execution_count: 0,
    repository_execution_ms: 0,
    repository_execution_dispatch_ms: 0,
    repository_execution_cwds: [],
  };
}

function buildSafeClientMetadata(req: IncomingMessage): Record<string, unknown> {
  return {
    remote_address: req.socket.remoteAddress ?? null,
    remote_port: req.socket.remotePort ?? null,
    local_address: req.socket.localAddress ?? null,
    local_port: req.socket.localPort ?? null,
    host: normalizeHeader(req.headers.host),
    origin: normalizeHeader(req.headers.origin),
    referer_origin: extractOrigin(normalizeHeader(req.headers.referer)),
    content_type: normalizeHeader(req.headers["content-type"]),
    content_length: normalizeHeader(req.headers["content-length"]),
    x_forwarded_for_present: typeof req.headers["x-forwarded-for"] === "string" || Array.isArray(req.headers["x-forwarded-for"]),
    cf_connecting_ip_present: typeof req.headers["cf-connecting-ip"] === "string" || Array.isArray(req.headers["cf-connecting-ip"]),
  };
}

function firstJsonRpcRequest(body: unknown): JsonRpcRequestSnapshot {
  const requests = Array.isArray(body) ? body : [body];
  for (const request of requests) {
    if (!isJsonRpcRequestCandidate(request)) {
      continue;
    }

    return {
      id: normalizeJsonRpcId(request.id),
      method: typeof request.method === "string" ? request.method : null,
    };
  }

  return { id: null, method: null };
}

function extractMcpMethodObservations(body: unknown): McpMethodObservation[] {
  const requests = Array.isArray(body) ? body : [body];
  const now = Date.now();
  return requests.flatMap((request): McpMethodObservation[] => {
    if (!isJsonRpcRequestCandidate(request) || request.method !== "tools/list" && request.method !== "tools/call") {
      return [];
    }

    return [{
      method: request.method,
      jsonrpcId: normalizeJsonRpcId(request.id),
      toolName: request.method === "tools/call" ? extractSafeToolName(request.params) : null,
      startedAt: now,
      repositoryScope: request.method === "tools/call" ? extractRepositoryScope(request.params) : null,
    }];
  });
}

function recordMethodTraceStart(profile: RuntimeProfile, observations: McpMethodObservation[], correlationId: string): void {
  for (const observation of observations) {
    void recordMcpMethodTrace(policy.transcriptDir, {
      timestamp: new Date(observation.startedAt).toISOString(),
      correlation_id: correlationId,
      pid: process.pid,
      profile: profile.name,
      consumer: profile.consumer,
      event: "method_start",
      method: observation.method,
      jsonrpc_id: observation.jsonrpcId,
      tool_name: observation.toolName,
      result_classification: null,
      http_status: null,
      elapsed_ms: null,
      exception_class: null,
      exception_message: null,
      repository_scope: observation.repositoryScope,
    });
  }
}

function recordMethodTraceEnd(
  profile: RuntimeProfile,
  observations: McpMethodObservation[],
  correlationId: string,
  resultClassification: string,
  httpStatus: number | null,
  requestElapsedMs: number,
  error: { className: string; message: string } | null,
): void {
  const timestamp = new Date().toISOString();
  const executionSummary = getRepositoryExecutionSummary();
  for (const observation of observations) {
    void recordMcpMethodTrace(policy.transcriptDir, {
      timestamp,
      correlation_id: correlationId,
      pid: process.pid,
      profile: profile.name,
      consumer: profile.consumer,
      event: "method_end",
      method: observation.method,
      jsonrpc_id: observation.jsonrpcId,
      tool_name: observation.toolName,
      result_classification: resultClassification,
      http_status: httpStatus,
      elapsed_ms: requestElapsedMs,
      exception_class: error?.className ?? null,
      exception_message: error?.message ?? null,
      repository_scope: observation.repositoryScope,
      ...executionSummary,
    });
  }
}

function applyRepositoryExecutionSummary(mcpTrace: McpRequestTraceRecord): void {
  const executions = getMcpRequestContext()?.repositoryExecutions ?? [];
  mcpTrace.repository_execution_count = executions.length;
  mcpTrace.repository_execution_ms = executions.reduce((total, item) => total + item.elapsedMs, 0);
  mcpTrace.repository_execution_dispatch_ms = executions.reduce((total, item) => total + item.dispatchMs, 0);
  mcpTrace.repository_execution_cwds = Array.from(new Set(executions.map((item) => item.cwd))).slice(0, 10);
}

function getRepositoryExecutionSummary(): {
  repository_execution_count: number;
  repository_execution_ms: number;
  repository_execution_dispatch_ms: number;
} {
  const executions = getMcpRequestContext()?.repositoryExecutions ?? [];
  return {
    repository_execution_count: executions.length,
    repository_execution_ms: executions.reduce((total, item) => total + item.elapsedMs, 0),
    repository_execution_dispatch_ms: executions.reduce((total, item) => total + item.dispatchMs, 0),
  };
}

function isJsonRpcRequestCandidate(value: unknown): value is { id?: unknown; method?: unknown; params?: unknown } {
  return typeof value === "object" && value !== null;
}

function normalizeJsonRpcId(value: unknown): string | number | null {
  return typeof value === "string" || typeof value === "number" ? value : null;
}

function extractSafeToolName(params: unknown): string | null {
  if (typeof params !== "object" || params === null || !("name" in params)) {
    return null;
  }

  const name = (params as { name?: unknown }).name;
  return typeof name === "string" ? name : null;
}

function extractRepositoryScope(params: unknown): McpMethodObservation["repositoryScope"] {
  if (typeof params !== "object" || params === null || !("arguments" in params)) {
    return null;
  }

  const args = (params as { arguments?: unknown }).arguments;
  if (typeof args !== "object" || args === null) {
    return null;
  }

  const workspacePath = "workspacePath" in args && typeof (args as { workspacePath?: unknown }).workspacePath === "string"
    ? (args as { workspacePath: string }).workspacePath
    : null;
  const componentName = "componentName" in args && typeof (args as { componentName?: unknown }).componentName === "string"
    ? (args as { componentName: string }).componentName
    : null;
  if (!workspacePath && !componentName) {
    return null;
  }

  return {
    workspace_path: workspacePath,
    component_name: componentName,
    scope_id: componentName ? componentName.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, "-") : null,
  };
}

function normalizeHeader(value: string | string[] | undefined): string | null {
  const header = Array.isArray(value) ? value[0] : value;
  return header || null;
}

function extractOrigin(value: string | null): string | null {
  if (!value) {
    return null;
  }

  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

function buildServer(policySnapshot: typeof policy, baseDir: string, authConfig: ConsoleAuthConfig, consumer: ConsumerName, projectionOverride?: ConsumerToolProjection, identity?: { name: string; title: string }, legacyNetworkHttpTargetsAllowed=true): McpServer {
  const mcpServer = new McpServer({
    name: identity?.name ?? policySnapshot.serverName,
    ...(identity ? { title: identity.title } : {}),
    version: policySnapshot.version,
  });

  const filteredServer = createConsumerFilteredServer(runtimeToolIngress.wrap(mcpServer), projectionOverride ?? consumerProjections[consumer]);
  registerAllTools(filteredServer, policySnapshot, baseDir, authConfig, runtimeInfo,legacyNetworkHttpTargetsAllowed);

  return mcpServer;
}

function registerAllTools(mcpServer: McpServer, policySnapshot: typeof policy, baseDir: string, authConfig: ConsoleAuthConfig, healthRuntimeInfo?: ConsoleRuntimeInfo, legacyNetworkHttpTargetsAllowed=true): void {
  mcpServer = enforceVisibleBrowserTools(mcpServer);
  registerDescribeTool(mcpServer, policySnapshot, authConfig);
  registerHealthTool(mcpServer, policySnapshot, authConfig, healthRuntimeInfo);
  registerWorkspaceStatusTool(mcpServer, policySnapshot, authConfig);
  registerCaptureContextTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerReadFileTool(mcpServer, policySnapshot, authConfig);
  registerArchiveInspectionTools(mcpServer, policySnapshot, authConfig);
  registerNetworkHttpProbe(mcpServer, authConfig,legacyNetworkHttpTargetsAllowed);
  registerNetworkHostTools(mcpServer, authConfig);
  registerSearchTextTool(mcpServer, policySnapshot, authConfig);
  registerRunCheckTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerWorkspaceScopeTools(mcpServer, policySnapshot, authConfig);
  registerOrchestrationDocsTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerApplyPatchTool(mcpServer, policySnapshot, authConfig);
  registerReplaceInFileTool(mcpServer, policySnapshot, authConfig);
  registerGitInspectionTools(mcpServer, policySnapshot, authConfig);
  registerGitRepoPeerTools(mcpServer, policySnapshot, authConfig);
  registerGitWorktreeTools(mcpServer, policySnapshot, authConfig);
  registerJsonTransportTool(mcpServer, authConfig);
  registerReleaseBrokerTools(mcpServer, authConfig);
  registerTailscaleTools(mcpServer, authConfig);
  registerGitHubWorkflowTools(mcpServer, policySnapshot, baseDir, authConfig);
  registerQaTools(mcpServer, policySnapshot, authConfig);
  registerQualityInspectionTools(mcpServer, policySnapshot, baseDir, authConfig);
  registerLocalhostTool(mcpServer, policySnapshot, authConfig);
  registerLocalCurlTool(mcpServer, policySnapshot, authConfig);
  registerBrowserSessionTool(mcpServer, authConfig);
  registerWebBrowserBridgeTools(mcpServer, authConfig);
  registerWindowTools(mcpServer, authConfig);
  registerWebDomainBridgeTools(mcpServer, authConfig);
  registerWindowsWebAuthTools(mcpServer, authConfig);
  registerWebArtifactImportTool(mcpServer, authConfig);
  registerMobileEdgeServerTool(mcpServer, policySnapshot, authConfig);
  registerVisualGalleryServerTool(mcpServer, policySnapshot, authConfig);
  registerDevConsoleCommandTool(mcpServer, policySnapshot, authConfig);
  registerPowerShellScriptTool(mcpServer, policySnapshot, authConfig);
  registerDocumentatingSiteTools(mcpServer, policySnapshot, authConfig);
  registerLocalPhpServerTool(mcpServer, policySnapshot, authConfig);
  registerDatabaseTools(mcpServer, policySnapshot, authConfig);
  registerIsolatedDatabaseTools(mcpServer, policySnapshot, authConfig);
  registerDoctrineMigrationTools(mcpServer, policySnapshot, authConfig);
  registerAskTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerJevEvaluateTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerJevHistoryTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerRcTool(mcpServer, policySnapshot, authConfig);
  registerRuntimeMaintenanceTools(mcpServer, policySnapshot, authConfig);
  registerRuntimeCapacityTool(mcpServer, baseDir, authConfig);
  registerChatGptArtifactGuardTools(mcpServer, authConfig);
  registerChatGptMessageCaptureTool(mcpServer, authConfig);
  registerChatGptGuardSnapshotTool(mcpServer, authConfig);
  registerChatGptChatOpenTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerChatGptEntrypointPlanTool(mcpServer, policySnapshot, authConfig);
  registerImplementationRunCaptureTool(mcpServer, policySnapshot, baseDir, authConfig);
  registerEngineTools(mcpServer, policySnapshot, baseDir, authConfig);
}

let toolsListAuditSequence = 0;

function recordToolsListAudit(body: unknown, consumer: ConsumerName, req: IncomingMessage, projection: ConsumerToolProjection, transcriptDir: string): void {
  const requests = (Array.isArray(body) ? body : [body])
    .filter((item): item is { method?: unknown; id?: unknown } => typeof item === "object" && item !== null);
  const timestamp = new Date().toISOString();
  const userAgent = typeof req.headers["user-agent"] === "string" ? req.headers["user-agent"] : null;
  const auditDir = path.join(transcriptDir, "schema-audit");
  fs.mkdirSync(auditDir, { recursive: true });

  for (const request of requests) {
    const method = typeof request.method === "string" ? request.method : null;
    if (!method) {
      continue;
    }
    const methodRecord = {
      timestamp,
      consumer,
      method,
      request_id: typeof request.id === "string" || typeof request.id === "number" ? request.id : null,
      user_agent: userAgent,
    };
    fs.appendFileSync(path.join(auditDir, "mcp-methods.ndjson"), `${JSON.stringify(methodRecord)}\n`, "utf8");

    if (method !== "tools/list") {
      continue;
    }
    const toolNames = [...projection.toolNames].sort();
    const record = {
      ...methodRecord,
      observed_at_unix_ms: Date.now(),
      sequence: ++toolsListAuditSequence,
      tool_count: toolNames.length,
      schema_fingerprint: projection.schemaFingerprint,
      has_adopt_go: toolNames.includes("write.browser.chatgpt.chat.adopt_go"),
      has_engine_chat_adopt: toolNames.includes("write.engine.chat.adopt"),
      tool_names: toolNames,
    };
    fs.writeFileSync(path.join(auditDir, `last-tools-list-${consumer}.json`), `${JSON.stringify(record, null, 2)}\n`, "utf8");
  }
}

async function readJsonBody(req: IncomingMessage, limit?:number): Promise<unknown> {
  const chunks: Buffer[] = [];let size=0;
  for await (const chunk of req) {
    const b=Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);size+=b.length;
    if(limit!==undefined&&size>limit)throw Error("BROWSER_CONSUMER_BODY_LIMIT");
    chunks.push(b);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) {
    return undefined;
  }

  return JSON.parse(raw);
}

function handleAuthorizationServerMetadataRequest(req: IncomingMessage, res: import("node:http").ServerResponse, url: URL, authConfig: ConsoleAuthConfig): { handled: true } | { handled: false } { if (authConfig.mode !== "oauth" || url.pathname !== "/.well-known/oauth-authorization-server") { return { handled: false }; } if (req.method !== "GET") { res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET" }); res.end("Method Not Allowed."); return { handled: true }; } const issuer = authConfig.issuer.endsWith("/") ? authConfig.issuer : authConfig.issuer + "/"; const metadata = { issuer, authorization_endpoint: new URL("/authorize", issuer).toString(), token_endpoint: new URL("/oauth/token", issuer).toString(), jwks_uri: authConfig.jwksUri ?? new URL("/.well-known/jwks.json", issuer).toString(), registration_endpoint: new URL("/oidc/register", issuer).toString(), scopes_supported: Array.from(new Set(["openid", "email", authConfig.readScope, authConfig.writeScope])), response_types_supported: ["code"], response_modes_supported: ["query"], grant_types_supported: ["authorization_code", "refresh_token"], token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"], code_challenge_methods_supported: ["S256"] }; res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-cache" }); res.end(JSON.stringify(metadata) + "\n"); return { handled: true }; }

function handleProtectedResourceMetadataRequest(
  req: IncomingMessage,
  res: import("node:http").ServerResponse,
  url: URL,
  authConfig: ConsoleAuthConfig,
): { handled: true } | { handled: false } {
  if (!isOAuthProtectedResourceMetadataRequest(url, authConfig)) {
    return { handled: false };
  }

  if (req.method !== "GET") {
    res.writeHead(405, {
      "Content-Type": "application/json; charset=utf-8",
      Allow: "GET",
    });
    res.end(JSON.stringify({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method not allowed.",
      },
      id: null,
    }));
    return { handled: true };
  }

  const metadata = buildProtectedResourceMetadata(authConfig);
  if (!metadata) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found.");
    return { handled: true };
  }

  res.writeHead(200, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify(metadata));
  return { handled: true };
}

