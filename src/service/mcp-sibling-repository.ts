import { existsSync, readdirSync } from "node:fs";
import { basename, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** Resolve repository identity independently of cwd and filesystem casing. */
export function resolveMcpSiblingRepository(name: "browsing" | "looping", repositoryRoot = fileURLToPath(new URL("../../", import.meta.url))): string {
  const checkoutParent = resolve(repositoryRoot, "..");
  // Git worktrees live in mcp/.worktrees; resolve siblings from the MCP root.
  const parent = basename(checkoutParent).toLowerCase() === ".worktrees" ? resolve(checkoutParent, "..") : checkoutParent;
  const preferred = resolve(parent, name);
  const find = (directory: string, identity: string): string | undefined => {
    try {
      const entry = readdirSync(directory, { withFileTypes: true }).find((item) =>
        (item.isDirectory() || item.isSymbolicLink()) && item.name.toLowerCase() === identity);
      return entry ? resolve(directory, entry.name) : undefined;
    } catch { return undefined; }
  };
  const hasDefinitions = (directory: string) => name !== "browsing"
    || existsSync(resolve(directory, "mcp-server", "src", "web-domain-tool-definitions.cjs"));
  // Browser MCP is a canonical consumer, not a nested Browsing repository.
  // Missing definitions must fail at the caller; never substitute a legacy checkout.
  if (name === "browsing") return resolve(parent, "browser-mcp");
  const standalone = resolve(parent, `${name}-mcp`);
  const namedStandalone = find(parent, `${name}-mcp`);
  if (existsSync(standalone) && hasDefinitions(standalone)) return standalone;
  if (namedStandalone && hasDefinitions(namedStandalone)) return namedStandalone;
  const sibling = find(parent, name);
  if (sibling && hasDefinitions(sibling)) return sibling;
  if (existsSync(preferred) && hasDefinitions(preferred)) return preferred;
  return preferred;
}
