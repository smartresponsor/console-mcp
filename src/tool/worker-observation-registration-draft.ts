import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { textResult } from "./common.js";
import {
  OfflineWorkerObservations, listInput, listOutput, sessionInput, statusOutput,
  eventInput, eventOutput, evidenceInput, evidenceOutput,
} from "../Infrastructure/Worker/worker-observation-contract.js";

/** Staged only: not imported into index, admission, catalog or facade routing.
 * The injected scope resolver must be trusted server-side authentication, not
 * request arguments. Live adapters/transport projection require M2b/M3 gates. */
export const WORKER_OBSERVATION_TOOL_NAMES = [
  "read_.worker.session.list",
  "read_.worker.session.status",
  "read_.worker.event.read",
  "read_.worker.evidence.get",
] as const;
export function registerWorkerObservationDraft(
  server: McpServer, observations: OfflineWorkerObservations, authenticatedScope: () => string | undefined,
): void {
  const scope = () => { try { return authenticatedScope() ?? ""; } catch { return ""; } };
  const annotations = {readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false};
  server.registerTool(WORKER_OBSERVATION_TOOL_NAMES[0], {
    description: "List scoped passive worker session observations; no execution or task decisions.",
    inputSchema: listInput, outputSchema: listOutput, annotations,
  }, async () => textResult({result: observations.list(scope())}));
  server.registerTool(WORKER_OBSERVATION_TOOL_NAMES[1], {
    description: "Inspect one scoped worker session's independent lifecycle dimensions.",
    inputSchema: sessionInput, outputSchema: statusOutput, annotations,
  }, async ({bindingId}) => textResult({result: observations.status(scope(),bindingId)}));
  server.registerTool(WORKER_OBSERVATION_TOOL_NAMES[2], {
    description: "Read bounded typed metadata events with authenticated generation-scoped cursor continuity.",
    inputSchema: eventInput, outputSchema: eventOutput, annotations,
  }, async input => textResult({result: observations.read(scope(),input)}));
  server.registerTool(WORKER_OBSERVATION_TOOL_NAMES[3], {
    description: "Read one scoped, expiring typed evidence summary, not a transcript or file.",
    inputSchema: evidenceInput, outputSchema: evidenceOutput, annotations,
  }, async ({bindingId,evidenceRef}) => textResult({result: observations.evidence(scope(),bindingId,evidenceRef)}));
}
