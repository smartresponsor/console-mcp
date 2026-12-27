import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { getMcpRequestContext } from '../Infrastructure/Diagnostics/RequestContext.js';
import type { OfflineWorkerObservations } from '../Infrastructure/Worker/worker-observation-contract.js';
import { registerWorkerObservationShadow } from './worker-observation-shadow.js';

/** Dedicated shadow projection. The caller must establish the existing authenticated
 * request context before dispatch. Never register general Console tools here. */
export function createWorkerShadowProfile(enabled: boolean, observations: OfflineWorkerObservations): McpServer | null {
  if (!enabled) return null;
  const server = new McpServer({name: 'worker-facade-shadow', version: '1.0.0'});
  registerWorkerObservationShadow(server, {enabled, observations, authenticatedScope: () => {
    const context = getMcpRequestContext();
    return context?.workflowAuthenticated === true ? context.browserBindingScope : undefined;
  }});
  return server;
}
