/** Stable machine-readable Web failures. Do not expose the broad legacy visibility status. */
export type WebRecoveryActor = "console_mcp" | "browser_supervisor" | "human" | "engineering";
export type WebFailureReason = {
  reasonCode: string;
  resolution: { actor: WebRecoveryActor; action: string };
  automatic_retry_allowed: false;
};

const REASONS: Readonly<Record<string, { code: string; actor: WebRecoveryActor; action: string }>> = Object.freeze({
  PAGE_NOT_VISIBLE: { code: "WEB_PAGE_NOT_FOREGROUND", actor: "browser_supervisor", action: "INSPECT_TARGET_FOREGROUND_STATE" },
  INPUT_DESKTOP_UNAVAILABLE: { code: "WEB_DESKTOP_INPUT_UNAVAILABLE", actor: "engineering", action: "INSPECT_DESKTOP_INPUT_READINESS" },
  SESSION_NOT_VISIBLE: { code: "WEB_NATIVE_WINDOW_NOT_VISIBLE", actor: "browser_supervisor", action: "USE_NATIVE_GUI_OR_REVIEW_CDP_CAPABILITY" },
  SESSION_UNAVAILABLE: { code: "WEB_CDP_SESSION_UNAVAILABLE", actor: "browser_supervisor", action: "RECONNECT_VERIFIED_CDP_INSTANCE" },
  DESKTOP_AGENT_SOCKET_MISSING: { code: "WEB_DESKTOP_AGENT_SOCKET_MISSING", actor: "engineering", action: "CHECK_DESKTOP_AGENT_SOCKET" },
  DESKTOP_AGENT_SOCKET_PERMISSION_DENIED: { code: "WEB_DESKTOP_AGENT_SOCKET_PERMISSION_DENIED", actor: "engineering", action: "CHECK_DESKTOP_AGENT_SOCKET_PERMISSIONS" },
  DESKTOP_AGENT_CONNECTION_REFUSED: { code: "WEB_DESKTOP_AGENT_CONNECTION_REFUSED", actor: "engineering", action: "CHECK_DESKTOP_AGENT_LISTENER" },
  DESKTOP_AGENT_IPC_TIMEOUT: { code: "WEB_DESKTOP_AGENT_IPC_TIMEOUT", actor: "engineering", action: "INSPECT_DESKTOP_AGENT_DEADLINE" },
  DESKTOP_AGENT_IPC_FAILED: { code: "WEB_DESKTOP_AGENT_IPC_FAILED", actor: "engineering", action: "INSPECT_DESKTOP_AGENT_IPC" },
  DESKTOP_AGENT_INVALID_REPLY: { code: "WEB_DESKTOP_AGENT_INVALID_REPLY", actor: "engineering", action: "CHECK_DESKTOP_AGENT_PROTOCOL" },
  DESKTOP_AGENT_PEER_MISMATCH: { code: "WEB_DESKTOP_AGENT_PEER_MISMATCH", actor: "engineering", action: "CHECK_DESKTOP_AGENT_PEER_IDENTITY" },
  DESKTOP_AGENT_CORRELATION_MISMATCH: { code: "WEB_DESKTOP_AGENT_CORRELATION_MISMATCH", actor: "engineering", action: "CHECK_DESKTOP_AGENT_CORRELATION" },
  DESKTOP_AGENT_SUBPROCESS_FAILED: { code: "WEB_DESKTOP_AGENT_SUBPROCESS_FAILED", actor: "engineering", action: "CHECK_DESKTOP_AGENT_CLIENT" },
  DESKTOP_AGENT_IDENTITY_MISMATCH: { code: "WEB_DESKTOP_AGENT_IDENTITY_MISMATCH", actor: "engineering", action: "VERIFY_DESKTOP_AGENT_TARGET_IDENTITY" },
  SESSION_STATE_UNKNOWN: { code: "WEB_GUI_SESSION_STATE_UNKNOWN", actor: "engineering", action: "INSPECT_SESSION_LOCK_EVIDENCE" },
  POST_OPERATION_VISIBILITY_UNKNOWN: { code: "WEB_POST_OPERATION_PROOF_LOST", actor: "engineering", action: "RECONCILE_MUTATION_OUTCOME" },
  WINDOW_NOT_FOUND: { code: "WEB_WINDOW_NOT_FOUND", actor: "browser_supervisor", action: "INSPECT_NATIVE_WINDOW_INVENTORY" },
  SOCKET_OWNER_UNRESOLVED: { code: "WEB_CDP_SOCKET_OWNER_UNRESOLVED", actor: "engineering", action: "INSPECT_CDP_LISTENER_PROCESS_OWNERSHIP" },
  PROCESS_SCOPE_MISMATCH: { code: "WEB_PROCESS_SCOPE_MISMATCH", actor: "engineering", action: "CORRELATE_BROWSER_PROCESS_ACROSS_SESSIONS" },
  FOREGROUND_CHANGED_DURING_PROOF: { code: "WEB_WINDOW_FOREGROUND_CHANGED", actor: "console_mcp", action: "REINSPECT_EXACT_TARGET" },
  WINDOW_NOT_VISIBLE: { code: "WEB_WINDOW_NOT_VISIBLE", actor: "browser_supervisor", action: "INSPECT_AND_ACTIVATE_EXACT_WINDOW" },
  WINDOW_NOT_VERIFIED: { code: "WEB_WINDOW_IDENTITY_UNVERIFIED", actor: "browser_supervisor", action: "VERIFY_WINDOW_PROCESS_AND_TARGET" },
  TARGET_WINDOW_MISMATCH: { code: "WEB_WINDOW_FOREGROUND_MISMATCH", actor: "browser_supervisor", action: "ACTIVATE_VERIFIED_TARGET_WINDOW" },
  SESSION_LOCKED: { code: "WEB_GUI_SESSION_LOCKED", actor: "human", action: "UNLOCK_SESSION" },
  GUI_SESSION_UNAVAILABLE: { code: "WEB_GUI_SESSION_UNAVAILABLE", actor: "engineering", action: "REPAIR_DESKTOP_SESSION" },
  VISIBILITY_UNKNOWN: { code: "WEB_VISIBILITY_PROOF_UNDETERMINED", actor: "browser_supervisor", action: "INSPECT_NATIVE_WINDOW_EVIDENCE" },
  AMBIGUOUS_VISIBLE_SESSIONS: { code: "WEB_TARGET_SELECTION_AMBIGUOUS", actor: "console_mcp", action: "BIND_EXACT_TARGET" },
  VISIBLE_DISCOVERY_CHANGED: { code: "WEB_VISIBLE_DISCOVERY_CHANGED", actor: "console_mcp", action: "REINSPECT_EXACT_TARGET" },
  VISIBLE_DISCOVERY_TIMEOUT: { code: "WEB_VISIBLE_DISCOVERY_TIMEOUT", actor: "console_mcp", action: "REINSPECT_EXACT_TARGET" },
  VISIBLE_SESSION_BUSY: { code: "WEB_SESSION_LEASE_BUSY", actor: "console_mcp", action: "WAIT_FOR_LEASE_RELEASE" },
  CROSS_PROCESS_LEASE_BUSY: { code: "WEB_SESSION_LEASE_BUSY", actor: "console_mcp", action: "WAIT_FOR_LEASE_RELEASE" },
  CROSS_PROCESS_LEASE_UNAVAILABLE: { code: "WEB_SESSION_LEASE_UNAVAILABLE", actor: "engineering", action: "INSPECT_BROWSER_LEASE_AUTHORITY" },
  CROSS_PROCESS_LEASE_RECOVERY_REQUIRED: { code: "WEB_SESSION_LEASE_RECOVERY_REQUIRED", actor: "engineering", action: "RECONCILE_PRIOR_BROWSER_OPERATION" },
  BROWSER_TARGET_STALE: { code: "WEB_BROWSER_TARGET_STALE", actor: "console_mcp", action: "REINSPECT_EXACT_TARGET" },
  TARGET_BELONGS_TO_ANOTHER_SESSION: { code: "WEB_BROWSER_PROFILE_MISMATCH", actor: "browser_supervisor", action: "VERIFY_BROWSER_PROFILE_OWNERSHIP" },
  VISIBLE_TARGET_IDENTITY_CHANGED: { code: "WEB_VISIBLE_TARGET_IDENTITY_CHANGED", actor: "console_mcp", action: "EXPLICIT_REBIND_REQUIRED" },
  VISIBLE_BINDING_CAPACITY_REACHED: { code: "WEB_VISIBLE_BINDING_CAPACITY", actor: "engineering", action: "INSPECT_BINDING_CAPACITY" },
  login_required: { code: "WEB_AUTH_LOGIN_REQUIRED", actor: "human", action: "COMPLETE_LOGIN" },
  account_selection_required: { code: "WEB_AUTH_ACCOUNT_SELECTION_REQUIRED", actor: "human", action: "SELECT_ACCOUNT" },
  mfa_required: { code: "WEB_AUTH_MFA_REQUIRED", actor: "human", action: "COMPLETE_MFA" },
  captcha_required: { code: "WEB_AUTH_CAPTCHA_REQUIRED", actor: "human", action: "COMPLETE_CHALLENGE" },
  cookie_consent_required: { code: "WEB_COOKIE_CONSENT_REQUIRED", actor: "human", action: "REVIEW_CONSENT" },
  consent_required: { code: "WEB_COOKIE_CONSENT_REQUIRED", actor: "human", action: "REVIEW_CONSENT" },
});
const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};

const boundaryTypes: Readonly<Record<string,string>> = Object.freeze({
  captcha:"WEB_CAPTCHA_ACTION_REQUIRED",login_required:"WEB_AUTH_ACTION_REQUIRED",
  two_factor:"WEB_MFA_ACTION_REQUIRED",consent_required:"WEB_COOKIE_ACTION_REQUIRED",
});
export function isHumanBoundaryStatus(status: unknown): boolean {
  return typeof status==="string" && (status==="WEB_HUMAN_ACTION_REQUIRED" || Object.values(boundaryTypes).includes(status));
}
export function verifiedHumanBoundary(value: unknown, expectedTargetId?: string): string | null {
  const result=record(value), evidence=record(result.evidence);
  if(!isHumanBoundaryStatus(result.status)||result.ok!==false)return null;
  const b=record(evidence.boundary);
  const id=evidence.targetId;
  if(typeof id!=="string"||! /^[a-fA-F0-9]{32}$/.test(id)||b.targetId!==id
      ||(result.targetId!==undefined&&result.targetId!==id)||(expectedTargetId!==undefined&&id!==expectedTargetId))return null;
  const type=b.type;
  if(typeof type!=="string"||!Object.hasOwn(boundaryTypes,type)
      ||(result.status!=="WEB_HUMAN_ACTION_REQUIRED"&&result.status!==boundaryTypes[type]))return null;
  if(b.source!=="playwright-visible-dom"||typeof b.targetUrl!=="string"||b.targetUrl.length>8192
      ||(result.targetUrl!==undefined&&result.targetUrl!==b.targetUrl))return null;
  try{const u=new URL(b.targetUrl);if(!["https:","http:"].includes(u.protocol)||u.username||u.password)return null;}catch{return null;}
  if(typeof b.observedAt!=="string")return null;
  const age=Date.now()-Date.parse(b.observedAt);
  if(!Number.isFinite(age)||age<0||age>120000)return null;
  if(type==="captcha"&&b.visibleChallengeWidget!==true&&b.interactiveChallengeWidget!==true)return null;
  return type==="two_factor"?"mfa_required":type==="captcha"?"captcha_required":type;
}
/** Never infer auth/MFA from URL alone or upgrade missing evidence to a human-action claim. */
export function resolveWebFailureReason(value: unknown): WebFailureReason {
  const result = record(value);
  const evidence = record(result.evidence);
  const boundary = Object.keys(record(result.boundary)).length ? record(result.boundary) : record(evidence.boundary);
  const diagnostic = record(evidence.x11Diagnostic);
  const windowsDiagnostic = record(evidence.windowsDiagnostic);
  const legacyReason = typeof result.reason === "string" ? result.reason : "";
  const status = typeof result.status === "string" ? result.status : "";
  let reason = legacyReason;
  if (isHumanBoundaryStatus(status)) {
    const verified=verifiedHumanBoundary(result);
    if(!verified)return {reasonCode:"WEB_CAUSE_UNDETERMINED",resolution:{actor:"engineering",action:"COLLECT_EVIDENCE_AND_REINSPECT"},automatic_retry_allowed:false};
    reason=verified;
  }
  if ((status === "WEB_VISIBLE_SESSION_REQUIRED" || status === "WEB_VISIBILITY_PROOF_UNDETERMINED" || status === "WEB_WINDOW_IDENTITY_UNVERIFIED")
      && (legacyReason === "VISIBILITY_UNKNOWN" || legacyReason === "WINDOW_NOT_VERIFIED")) {
    // Typed diagnostics refine a denial only, never grant admission or retry.
    if(evidence.os==="win32" || (!evidence.os && !Object.keys(diagnostic).length)){
      if(windowsDiagnostic.stage==="window-hidden"||windowsDiagnostic.stage==="window-minimized")reason="WINDOW_NOT_VISIBLE";
      else if(windowsDiagnostic.stage==="window-not-foreground")reason="TARGET_WINDOW_MISMATCH";
      else if(windowsDiagnostic.stage==="foreground-changed"||windowsDiagnostic.stage==="native-identity-changed")reason="FOREGROUND_CHANGED_DURING_PROOF";
      else if(windowsDiagnostic.stage==="window-owner-unavailable")reason="WINDOW_NOT_VERIFIED";
      else if(windowsDiagnostic.stage==="window-ambiguous")reason="AMBIGUOUS_VISIBLE_SESSIONS";
    }else if(evidence.os==="linux" || !evidence.os){
      if(diagnostic.stage==="window_mismatch")reason="TARGET_WINDOW_MISMATCH";
      else if(diagnostic.stage==="window_not_visible")reason="WINDOW_NOT_VISIBLE";
      else if(diagnostic.stage==="window_not_found")reason="WINDOW_NOT_FOUND";
      else if(diagnostic.stage==="process_scope_mismatch")reason="PROCESS_SCOPE_MISMATCH";
      else if(diagnostic.stage==="socket_owner_unresolved")reason="SOCKET_OWNER_UNRESOLVED";
    }
  }
  const known = Object.hasOwn(REASONS, reason) ? REASONS[reason] : undefined;
  if (known) return { reasonCode: known.code,
    resolution: { actor: known.actor, action: known.action },
    automatic_retry_allowed: false };
  // Status-only failures are valid when the transport omits its optional reason.
  // Resolve only known granular codes; never promote an unknown status to human action.
  if (!reason && status.startsWith("WEB_")) {
    const byCode = Object.values(REASONS).find(entry => entry.code === status);
    if (byCode) return {
      reasonCode: byCode.code,
      resolution: { actor: byCode.actor, action: byCode.action },
      automatic_retry_allowed: false,
    };
  }
  if (status === "WEB_RATE_LIMITED") return {
    reasonCode: "WEB_RATE_LIMITED", resolution: { actor: "console_mcp", action: "WAIT_FOR_RATE_WINDOW_AND_REINSPECT" }, automatic_retry_allowed: false };
  if (status === "WEB_OPERATION_SIZE_LIMIT") return {
    reasonCode: "WEB_OPERATION_SIZE_LIMIT", resolution: { actor: "console_mcp", action: "SPLIT_OVERSIZED_FIELD_SET" }, automatic_retry_allowed: false };
  if (status === "WEB_MFA_ACTION_REQUIRED") return {
    reasonCode: "WEB_AUTH_MFA_REQUIRED", resolution: { actor: "human", action: "COMPLETE_MFA" }, automatic_retry_allowed: false };
  if (status === "WEB_CAPTCHA_ACTION_REQUIRED") return {
    reasonCode: "WEB_AUTH_CAPTCHA_REQUIRED", resolution: { actor: "human", action: "COMPLETE_CHALLENGE" }, automatic_retry_allowed: false };
  return { reasonCode: "WEB_CAUSE_UNDETERMINED",
    resolution: { actor: "engineering", action: "COLLECT_EVIDENCE_AND_REINSPECT" },
    automatic_retry_allowed: false };
}
