import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { OfflineWorkerObservations } from "../Infrastructure/Worker/worker-observation-contract.js";
import { registerWorkerObservationDraft } from "./worker-observation-registration-draft.js";

/** Shadow registration gate for worker observation (step A).
 *
 * Default off: unless the deployment explicitly sets
 * CONSOLE_MCP_WORKER_OBSERVATION_SHADOW=1, nothing is registered, so the
 * four read tools cannot leak into any consumer projection. This module is
 * deliberately not imported by index, admission, catalog or facade routing;
 * wiring it into a serving profile is a later, separately qualified step.
 * Enabling without an observation store and a trusted server-side scope
 * resolver fails closed instead of registering unscoped tools. The scope
 * resolver must come from server-side authentication, never request
 * arguments. Shadow registration grants no execution, dispatch or task
 * completion authority. */
export const WORKER_OBSERVATION_SHADOW_ENV = "CONSOLE_MCP_WORKER_OBSERVATION_SHADOW";

export function workerObservationShadowEnabled(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return env[WORKER_OBSERVATION_SHADOW_ENV] === "1";
}

export interface WorkerObservationShadowOptions {
  enabled: boolean;
  observations?: OfflineWorkerObservations;
  authenticatedScope?: () => string | undefined;
}

/** Returns true only when the shadow tools were registered. */
export function registerWorkerObservationShadow(
  server: McpServer,
  options: WorkerObservationShadowOptions,
): boolean {
  if (!options.enabled) return false;
  if (!options.observations || !options.authenticatedScope) {
    throw new Error("WORKER_OBSERVATION_SHADOW_UNQUALIFIED");
  }
  registerWorkerObservationDraft(server, options.observations, options.authenticatedScope);
  return true;
}
