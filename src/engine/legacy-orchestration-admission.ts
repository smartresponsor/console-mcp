// Process-start retirement configuration, NOT a distributed ownership grant.
// Unknown configuration denies legacy execution. Neither this receipt nor
// an environment variable proves old processes drained or authorizes Loop MCP.
const configuredOwner=process.env.CONSOLE_MCP_ORCHESTRATION_OWNER;
export function legacyOrchestrationAdmission(owner=configuredOwner) {
  const mode=owner===undefined||owner==="legacy-console-engine"?"legacy-console-engine":owner==="loop-mcp"?"loop-mcp":"invalid";
  return {schema:"legacy-orchestration-admission/v1",configured_owner:mode,legacy_execution_admitted:mode==="legacy-console-engine",
    source_only:true,drain_verified:false,dispatch_authorized:false} as const;
}
export function legacyOrchestrationHeld():boolean {return !legacyOrchestrationAdmission().legacy_execution_admitted;}
export function legacyOrchestrationDenied(){
  return {ok:false,status:"LEGACY_ORCHESTRATION_RETIRED_OR_INVALID",executed:false,mutation_attempted:false,automatic_retry_allowed:false,
    admission:legacyOrchestrationAdmission(),next_action:"use qualified Loop MCP owner only after explicit cutover"};
}
