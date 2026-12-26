import { bindingSchema, observationSchema, type Observation } from "./worker-observation-contract.js";

/** Passive mapping of qualified provider tags into the M2a contract.
 * Native records cannot supply scope, cursors, transcripts, or secrets.
 * No process is spawned and no credential file is read. */
export const QUALIFIED_CLI = {
  codex: { version: "0.180.0", jsonl: true, hooks: true, eventVocabulary: "codex-0.180.0-binary-tags" },
  grok: { version: "1.0.116", commit: "d45bc0d81417", streamJson: true, hooks: false, eventVocabulary: "unverified" },
  muse: { version: "1.5.5", build: "1.5.5-R11585.1", sessionLog: true, hooks: false, eventVocabulary: "unverified" },
  chatgpt: { version: "26.1117.41037", jsonl: false, hooks: false, browserEvidence: true },
} as const;

const CODEX_EVENT = new Set([
  "task_started", "task_complete", "exec_approval_request", "stream_error", "rate_limit_reached",
  "turn_aborted", "item_started", "item_completed", "session_start", "session_end", "user_prompt_submit",
]);
const PASSIVE_HOOK = new Set(["Stop", "SessionStart", "SessionEnd", "PermissionRequest"]);
const KNOWN_HOOK = new Set([
  ...PASSIVE_HOOK, "UserPromptSubmit", "PreToolUse", "PostToolUse", "SubagentStart", "SubagentStop",
  "PreCompact", "PostCompact",
]);

export type NativeDiagnostic = "malformed_record" | "unsupported_version" | "ambiguous_target" | "oversize_record";
export type NativeResult = { observation: Observation } | { diagnostic: NativeDiagnostic };
export interface TrustedBinding {
  bindingId: string;
  streamGeneration: string;
  sessionRef: string;
  provider: "codex" | "grok" | "chatgpt" | "muse" | "unknown";
  transport: "cli" | "browser" | "unknown";
}
export interface TrustedIssue {
  eventId: string;
  sequence: number;
  observedAt: number;
  turnRef?: string;
}

const allowedKeys = (record: Record<string, unknown>, keys: readonly string[]) =>
  Object.keys(record).every((key) => keys.includes(key));

function issuedObservation(binding: TrustedBinding, issued: TrustedIssue, fields: Record<string, unknown>): NativeResult {
  const candidate = {
    version: 1,
    eventId: issued.eventId,
    sequence: issued.sequence,
    streamGeneration: binding.streamGeneration,
    bindingId: binding.bindingId,
    observedAt: issued.observedAt,
    provider: binding.provider,
    transport: binding.transport,
    sessionRef: binding.sessionRef,
    ...fields,
  };
  const parsed = observationSchema.safeParse(candidate);
  return parsed.success ? { observation: parsed.data } : { diagnostic: "malformed_record" };
}

function codexEvent(record: Record<string, unknown>): string | undefined {
  if (typeof record.type !== "string") return undefined;
  if (record.type !== "event_msg") return record.type;
  const payload = record.payload;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return undefined;
  const entries = Object.entries(payload);
  if (entries.length !== 1 || entries[0]?.[0] !== "type" || typeof entries[0][1] !== "string") return undefined;
  return entries[0][1];
}

function fromCodex(binding: TrustedBinding, record: Record<string, unknown>, issued: TrustedIssue): NativeResult {
  if (binding.provider !== "codex" || binding.transport !== "cli") return { diagnostic: "unsupported_version" };
  const hook = record.type === "hook_started" || record.type === "hook_completed";
  const eventMessage = record.type === "event_msg";
  if (hook && !allowedKeys(record, ["type", "event_name"])) return { diagnostic: "malformed_record" };
  if (eventMessage && !allowedKeys(record, ["type", "payload"])) return { diagnostic: "malformed_record" };
  if (!hook && !eventMessage && !allowedKeys(record, ["type"])) return { diagnostic: "malformed_record" };
  if (hook) {
    if (typeof record.event_name !== "string" || !KNOWN_HOOK.has(record.event_name)) return { diagnostic: "unsupported_version" };
    if (!PASSIVE_HOOK.has(record.event_name)) return { diagnostic: "unsupported_version" };
    if (record.event_name === "SessionStart") return issuedObservation(binding, issued, { kind: "session.observed", state: "bound", confidence: "explicit" });
    if (record.event_name === "SessionEnd") return issuedObservation(binding, issued, { kind: "session.observed", state: "disconnected", confidence: "explicit" });
    if (!issued.turnRef) return { diagnostic: "malformed_record" };
    if (record.event_name === "Stop") return issuedObservation(binding, issued, { kind: "hook.stop", turnRef: issued.turnRef, confidence: "explicit" });
    return issuedObservation(binding, issued, { kind: "turn.waiting_approval", turnRef: issued.turnRef, confidence: "explicit" });
  }
  const name = codexEvent(record);
  if (!name || !CODEX_EVENT.has(name)) return { diagnostic: "unsupported_version" };
  if (name === "session_start") return issuedObservation(binding, issued, { kind: "session.observed", state: "bound", confidence: "explicit" });
  if (name === "session_end") return issuedObservation(binding, issued, { kind: "session.observed", state: "disconnected", confidence: "explicit" });
  if (name === "stream_error") return issuedObservation(binding, issued, { kind: "diagnostic", reasonCode: "stream_error", confidence: "explicit" });
  if (!issued.turnRef) return { diagnostic: "malformed_record" };
  const turn = { turnRef: issued.turnRef, confidence: "explicit" as const };
  switch (name) {
    case "task_started":
    case "user_prompt_submit":
      return issuedObservation(binding, issued, { kind: "turn.started", ...turn });
    case "task_complete":
      return issuedObservation(binding, issued, { kind: "turn.settled", proof: "structured_terminal", ...turn });
    case "exec_approval_request":
      return issuedObservation(binding, issued, { kind: "turn.waiting_approval", ...turn });
    case "rate_limit_reached":
      return issuedObservation(binding, issued, { kind: "turn.rate_limited", ...turn });
    case "turn_aborted":
      return issuedObservation(binding, issued, { kind: "turn.interrupted", ...turn });
    case "item_started":
    case "item_completed":
      return issuedObservation(binding, issued, { kind: "turn.progress", ...turn });
    default:
      return { diagnostic: "unsupported_version" };
  }
}

function fromBrowser(binding: TrustedBinding, record: Record<string, unknown>, issued: TrustedIssue): NativeResult {
  if (binding.provider !== "chatgpt" || binding.transport !== "browser") return { diagnostic: "unsupported_version" };
  if (!allowedKeys(record, ["type", "port"]) || record.type !== "browser_exact_stable" || !issued.turnRef) return { diagnostic: "malformed_record" };
  if (record.port === 9223) return { diagnostic: "ambiguous_target" };
  if (record.port !== 9224) return { diagnostic: "unsupported_version" };
  return issuedObservation(binding, issued, {
    kind: "turn.settled", turnRef: issued.turnRef, confidence: "corroborated", proof: "browser_exact_stable",
  });
}

export function adaptNativeRecord(binding: TrustedBinding, record: unknown, issued: TrustedIssue): NativeResult {
  const trusted = bindingSchema.safeParse(binding);
  let encoded = "";
  try { encoded = JSON.stringify(record ?? null); } catch { return { diagnostic: "malformed_record" }; }
  if (!trusted.success) return { diagnostic: "malformed_record" };
  if (Buffer.byteLength(encoded) > 4096) return { diagnostic: "oversize_record" };
  if (record === null || typeof record !== "object" || Array.isArray(record)) return { diagnostic: "malformed_record" };
  const native = record as Record<string, unknown>;
  if (binding.transport === "browser") return fromBrowser(binding, native, issued);
  if (binding.provider === "codex") return fromCodex(binding, native, issued);
  if (binding.provider === "grok" || binding.provider === "muse" || binding.provider === "chatgpt") {
    return { diagnostic: allowedKeys(native, ["type"]) ? "unsupported_version" : "malformed_record" };
  }
  return { diagnostic: "unsupported_version" };
}

/** Complete JSONL lines only. A trailing partial line stays uncommitted. */
export function adaptJsonlBytes(
  binding: TrustedBinding,
  bytes: Buffer,
  issued: { eventIds: readonly string[]; sequenceStart: number; observedAt: number; turnRef?: string },
): { results: NativeResult[]; pending: "partial" | "empty" } {
  const newline = bytes.lastIndexOf(10);
  const pending = newline === bytes.length - 1 ? "empty" : "partial";
  if (newline < 0) return { results: [], pending: bytes.length ? "partial" : "empty" };
  const lines = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, newline)).split("\n");
  const results: NativeResult[] = [];
  let sequence = issued.sequenceStart;
  let idIndex = 0;
  for (const line of lines) {
    if (Buffer.byteLength(line) > 4096) {
      results.push({ diagnostic: "oversize_record" });
      continue;
    }
    let parsed: unknown;
    try { parsed = JSON.parse(line); } catch { results.push({ diagnostic: "malformed_record" }); continue; }
    const eventId = issued.eventIds[idIndex++];
    if (!eventId) return { results: [...results, { diagnostic: "malformed_record" }], pending };
    sequence += 1;
    results.push(adaptNativeRecord(binding, parsed, {
      eventId, sequence, observedAt: issued.observedAt, turnRef: issued.turnRef,
    }));
  }
  return { results, pending };
}
