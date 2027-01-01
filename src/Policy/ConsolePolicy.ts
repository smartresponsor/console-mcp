import { PRIVATE_CONSOLE_PORT, privateTunnelRequested } from "../Security/Auth/PrivateTunnel.js";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { linuxSiteConfig, assertManagedLinuxSite } from "./LinuxSiteConfig.js";

export type AllowedRootPolicy = {
  defaultRoot: string;
  repositoryRemotes?: Record<string, string>;
  platformRoots?: Partial<Record<NodeJS.Platform, string>>;
  allowedRoots: string[];
};

export type DeniedPathPolicy = {
  denyBasenames: string[];
  denyExtensions: string[];
  denyPathFragments: string[];
  allowlist: string[];
};

export type AllowedCheck = {
  command: string;
  args: string[];
  cwdMode: "workspaceRoot";
  timeoutMs: number;
  runtimeAssetSha256?: Record<string, string>;
};

export type AllowedCheckPolicy = {
  defaultTimeoutMs: number;
  checks: Record<string, AllowedCheck>;
};

export type ConsolePolicy = {
  serverName: string;
  version: string;
  transport: "streamable-http";
  endpoint: string;
  host: string;
  port: number;
  workspaceRoot: string;
  allowedRoots: string[];
  repositoryRemotes?: Readonly<Record<string, string>>;
  deniedPath: DeniedPathPolicy;
  allowedChecks: AllowedCheckPolicy;
  maxFileBytes: number;
  maxSearchResults: number;
  maxStatusLines: number;
  transcriptDir: string;
  loaded: boolean;
};

export async function loadConsolePolicy(baseDir: string): Promise<ConsolePolicy> {
  const allowedRoot = await readJson<AllowedRootPolicy>(path.join(baseDir, "policy", "allowed-root.json"));
  const deniedPath = await readJson<DeniedPathPolicy>(path.join(baseDir, "policy", "denied-path.json"));
  const allowedChecks = await readJson<AllowedCheckPolicy>(path.join(baseDir, "policy", "allowed-check.json"));

  const site = linuxSiteConfig();
  const configuredWorkspaceRoot = process.env.CONSOLE_MCP_WORKSPACE_ROOT?.trim();
  if(process.platform==="win32"&&process.env.CONSOLE_MCP_MANAGED_RUNTIME==="watchdog-session-relay"&&!configuredWorkspaceRoot)throw new Error("SITE_WORKSPACE_CONFIGURATION_REQUIRED");
  const platformRoot = allowedRoot.platformRoots?.[process.platform]?.trim();
  const configuredDefaultRoot = platformRoot || allowedRoot.defaultRoot;
  const policyDefaultRoot = path.isAbsolute(configuredDefaultRoot) ? configuredDefaultRoot : path.resolve(baseDir, "..");
  const workspaceRoot = normalizePath(site?.workspaceRoot ?? (configuredWorkspaceRoot || policyDefaultRoot));
  if (site && (configuredWorkspaceRoot && configuredWorkspaceRoot!==site.workspaceRoot)) throw new Error("SITE_WORKSPACE_MISMATCH");
  const host = process.env.CONSOLE_MCP_HOST?.trim() || "127.0.0.1";
  const port = parsePort(process.env.CONSOLE_MCP_PORT) ?? 3333;
  const maxFileBytes = parsePositiveInt(process.env.CONSOLE_MCP_MAX_FILE_BYTES) ?? 262144;
  const maxSearchResults = parsePositiveInt(process.env.CONSOLE_MCP_MAX_SEARCH_RESULTS) ?? 50;
  const maxStatusLines = parsePositiveInt(process.env.CONSOLE_MCP_MAX_STATUS_LINES) ?? 200;
  const transcriptDir = normalizePath(process.env.CONSOLE_MCP_TRANSCRIPT_DIR ?? path.join(baseDir, "var", "transcript"));
  if (site && process.env.CONSOLE_MCP_EXTRA_ALLOWED_ROOTS?.trim()) throw new Error("SITE_EXTRA_ROOTS_UNADMITTED");
  if (site && process.env.CONSOLE_MCP_MANAGED_RUNTIME && process.env.CONSOLE_MCP_MANAGED_RUNTIME !== "smoke-test") {
    if (process.env.CONSOLE_MCP_ROOT!==site.deploymentRoot || host!=="127.0.0.1" || port!==(privateTunnelRequested(process.env) ? PRIVATE_CONSOLE_PORT : 3333)) throw new Error("SITE_RUNTIME_MISMATCH");
    assertManagedLinuxSite(site,baseDir,workspaceRoot,transcriptDir);
  }
  const configuredAllowedRoots = (site ? [workspaceRoot] : [workspaceRoot, allowedRoot.defaultRoot, ...allowedRoot.allowedRoots])
    .filter((root) => root === workspaceRoot || path.isAbsolute(root));
  const allowedRoots = appendExtraAllowedRoots(configuredAllowedRoots).map(normalizePath);

  return {
    serverName: process.env.CONSOLE_MCP_SERVER_NAME?.trim() || (process.platform === "linux" ? "ubuntu-mcp" : process.platform === "win32" ? "windows-mcp" : "console-mcp"),
    version: "1.0.0",
    transport: "streamable-http",
    endpoint: "/mcp",
    host,
    port,
    workspaceRoot,
    allowedRoots,
    repositoryRemotes: allowedRoot.repositoryRemotes,
    deniedPath,
    allowedChecks,
    maxFileBytes,
    maxSearchResults,
    maxStatusLines,
    transcriptDir,
    loaded: true,
  };
}

function appendExtraAllowedRoots(allowedRoots: string[]): string[] {
  const extraRoots = parsePathList(process.env.CONSOLE_MCP_EXTRA_ALLOWED_ROOTS);
  return [...allowedRoots, ...extraRoots];
}

function parsePathList(value: string | undefined): string[] {
  if (!value) {
    return [];
  }

  return value
    .split(";")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

async function readJson<T>(filePath: string): Promise<T> {
  const text = await readFile(filePath, "utf8");
  return JSON.parse(text) as T;
}

function parsePort(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : null;
}

function parsePositiveInt(value: string | undefined): number | null {
  if (!value) {
    return null;
  }

  const parsed = Number.parseInt(value, 10);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

export function normalizePath(input: string): string {
  return path.resolve(input);
}
