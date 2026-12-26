import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";

/** M2a offline contract. Only a future qualified Console adapter may supply
 * observations. No provider launch, filesystem I/O, credentials, raw output,
 * task completion, or execution authority is provided by this module. */
export const ref = z.uuid();
const sequence = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1);
const timestamp = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
export const provider = z.enum(["codex", "grok", "chatgpt", "muse", "unknown"]);
export const transport = z.enum(["cli", "browser", "unknown"]);
export const processState = z.enum(["alive", "exited", "absent", "reused", "unknown"]);
export const sessionState = z.enum(["bound", "disconnected", "auth_required", "unsupported", "unknown"]);
export const turnState = z.enum(["not_observed", "running", "waiting_input", "waiting_approval", "rate_limited", "settled", "interrupted", "failed", "unsupported", "unknown"]);
const processIdentity = z.object({
  platform: z.literal("linux"), pid: sequence, bootId: ref,
  pidNamespace: z.string().regex(/^pid:\[\d{1,20}\]$/), startTicks: z.string().regex(/^\d{1,20}$/),
}).strict();
const common = {
  version: z.literal(1), eventId: ref, sequence, streamGeneration: ref,
  bindingId: ref, observedAt: timestamp, provider, transport,
  sessionRef: ref, confidence: z.enum(["explicit", "corroborated", "unknown"]),
};
const turn = { turnRef: ref };
export const observationSchema = z.discriminatedUnion("kind", [
  z.object({...common, kind: z.literal("process.observed"), state: processState, processIdentity: processIdentity.optional()}).strict(),
  z.object({...common, kind: z.literal("session.observed"), state: sessionState}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.started")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.progress")}).strict(),
  z.object({...common, ...turn, kind: z.literal("hook.stop")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.waiting_input")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.waiting_approval")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.rate_limited")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.settled"), proof: z.enum(["structured_terminal", "browser_exact_stable"])}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.interrupted")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.failed")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.unsupported")}).strict(),
  z.object({...common, ...turn, kind: z.literal("turn.unknown")}).strict(),
  z.object({...common, kind: z.literal("diagnostic"), reasonCode: z.enum(["malformed_record", "oversize_record", "identity_changed", "ambiguous_target", "stream_error", "unsupported_version", "stale_observation", "gap", "conflict"])}).strict(),
]);
export type Observation = z.infer<typeof observationSchema>;
export const bindingSchema = z.object({
  bindingId: ref, streamGeneration: ref, sessionRef: ref, provider, transport,
}).strict();
type Binding = z.infer<typeof bindingSchema>;
export const stateSchema = z.object({
  process: processState, session: sessionState, turn: turnState,
  turnRef: ref.nullable(), lastObservedAt: timestamp.nullable(),
  processObservedAt: timestamp.nullable(), sessionObservedAt: timestamp.nullable(), turnObservedAt: timestamp.nullable(), rebindRequired: z.boolean(),
}).strict();
export type WorkerState = z.infer<typeof stateSchema>;
export const initialState = (): WorkerState => ({process: "unknown", session: "unknown", turn: "not_observed",
  turnRef: null, lastObservedAt: null, processObservedAt: null, sessionObservedAt: null, turnObservedAt: null, rebindRequired: false});
const sameBinding = (a: Binding, b: Binding) => a.bindingId === b.bindingId && a.streamGeneration === b.streamGeneration
  && a.sessionRef === b.sessionRef && a.provider === b.provider && a.transport === b.transport;
const terminal = new Set(["settled", "failed", "interrupted", "unsupported"]);
function invalidate(state: WorkerState): WorkerState {
  return {...state, process: "unknown", session: "unknown", turn: "unknown", rebindRequired: true};
}
export function reduceObservation(state: WorkerState, event: Observation): WorkerState {
  const next = {...state, lastObservedAt: event.observedAt};
  if (state.rebindRequired || (state.lastObservedAt !== null && event.observedAt < state.lastObservedAt)) return invalidate(state);
  if (event.kind === "diagnostic") return invalidate(next);
  if (event.kind === "process.observed") return {...next, processObservedAt: event.observedAt, process: event.confidence === "unknown" ||
    (!event.processIdentity && event.state !== "unknown") ? "unknown" : event.state};
  if (event.kind === "session.observed") {
    const session = event.confidence === "unknown" ? "unknown" : event.state === "bound" &&
      (event.provider === "unknown" || event.transport === "unknown") ? "unsupported" : event.state;
    // A previously bound session becoming disconnected/unproved cannot regain
    // its turn identity without a newly qualified binding/generation.
    return {...next, session, sessionObservedAt: event.observedAt,
      ...(state.session === "bound" && session !== "bound" ? {rebindRequired: true} : {}),
      ...(session !== "bound" && !terminal.has(state.turn) && state.turnRef ? {turn: "unknown" as const} : {})};
  }
  if (event.kind === "turn.started") {
    if (event.confidence === "unknown" || state.session !== "bound" || event.turnRef === state.turnRef ||
        (state.turnRef && !terminal.has(state.turn) && state.turn !== "rate_limited")) return invalidate(next);
    return {...next, turnRef: event.turnRef, turn: "running", turnObservedAt: event.observedAt};
  }
  if (state.turnRef !== event.turnRef || state.session !== "bound" || terminal.has(state.turn)) return invalidate(next);
  if (event.kind === "hook.stop") return next; // A notification, not fresh turn evidence.
  const turnNext = {...next, turnObservedAt: event.observedAt};
  if (event.confidence === "unknown") return {...turnNext, turn: "unknown"};
  switch (event.kind) {
    case "turn.progress": return {...turnNext, turn: "running"};
    case "turn.waiting_input": return {...turnNext, turn: "waiting_input"};
    case "turn.waiting_approval": return {...turnNext, turn: "waiting_approval"};
    case "turn.rate_limited": return {...turnNext, turn: "rate_limited"};
    case "turn.settled": return event.provider !== "unknown" && ((event.transport === "cli" && event.confidence === "explicit" && event.proof === "structured_terminal") ||
      (event.transport === "browser" && event.confidence === "corroborated" && event.proof === "browser_exact_stable"))
      ? {...turnNext, turn: "settled"} : invalidate(next);
    case "turn.interrupted": return {...turnNext, turn: "interrupted"};
    case "turn.failed": return {...turnNext, turn: "failed"};
    case "turn.unsupported": return {...turnNext, turn: "unsupported"};
    case "turn.unknown": return {...turnNext, turn: "unknown"};
  }
}
export const MAX_FRAME_BYTES = 4096;
/** Strictly typed normalized metadata JSONL, not raw CLI transcripts.
 * Incomplete final line is not committed. Oversize frames are discarded until
 * newline. Never return parser diagnostics containing caller content. */
export function metadataFrames() {
  let pending = Buffer.alloc(0), discard = false;
  return {
    push(chunk: Buffer): Array<{observation: Observation} | {diagnostic: "malformed_record" | "oversize_record"}> {
      const results: Array<{observation: Observation} | {diagnostic: "malformed_record" | "oversize_record"}> = [];
      if (chunk.length > 64 * 1024) { pending = Buffer.alloc(0); discard = true; return [{diagnostic: "oversize_record"}]; }
      let start = 0;
      while (start < chunk.length) {
        const newline = chunk.indexOf(10, start);
        const end = newline < 0 ? chunk.length : newline;
        if (!discard && pending.length + end - start > MAX_FRAME_BYTES) {
          discard = true; pending = Buffer.alloc(0);
        } else if (!discard) pending = Buffer.concat([pending, chunk.subarray(start, end)]);
        if (newline < 0) break;
        if (discard) results.push({diagnostic: "oversize_record"});
        else {
          let parsed: ReturnType<typeof observationSchema.safeParse> | undefined;
          try { parsed = observationSchema.safeParse(JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(pending))); } catch {}
          results.push(parsed?.success ? {observation: parsed.data} : {diagnostic: "malformed_record"});
        }
        pending = Buffer.alloc(0); discard = false; start = end + 1;
      }
      return results;
    },
    finish(): "partial" | "empty" { return pending.length || discard ? "partial" : "empty"; },
  };
}
const eventSchema = z.object({observation: observationSchema, evidenceRef: ref}).strict();
const snapshotSchema = bindingSchema.extend({state: stateSchema, firstAvailableSequence: sequence,
  latestSequence: timestamp}).strict();
const denied = z.object({ok: z.literal(false), status: z.literal("WORKER_OBSERVATION_UNAVAILABLE")}).strict();
const ok = {ok: z.literal(true)};
export const listOutput = z.object({result: z.union([denied, z.object({...ok, sessions: z.array(snapshotSchema).max(128)}).strict()])}).strict();
export const statusOutput = z.object({result: z.union([denied, z.object({...ok, session: snapshotSchema}).strict()])}).strict();
export const eventOutput = z.object({result: z.union([denied, z.object({...ok, session: snapshotSchema, events: z.array(eventSchema).max(64),
  continuity: z.enum(["continuous","gap","reset"]), nextCursor: z.string().max(512)}).strict()])}).strict();
export const evidenceOutput = z.object({result: z.union([denied, z.object({...ok, event: eventSchema}).strict(),
  z.object({ok: z.literal(false), status: z.literal("WORKER_EVIDENCE_EXPIRED")}).strict()])}).strict();
export const sessionInput = z.object({bindingId: ref}).strict();
export const listInput = z.object({}).strict();
export const eventInput = sessionInput.extend({cursor: z.string().min(1).max(512).optional(), limit: z.number().int().min(1).max(64).default(32)}).strict();
export const evidenceInput = sessionInput.extend({evidenceRef: ref}).strict();
type Stored = z.infer<typeof eventSchema>;
type Stream = {scope: string; binding: Binding; state: WorkerState; events: Stored[]; latest: number; broken: boolean; generationHistory: Set<string>; eventIds: Map<string, {sequence: number; digest: string}>};
const unavailable = () => ({ok: false as const, status: "WORKER_OBSERVATION_UNAVAILABLE" as const});
const MAX_STREAMS = 128, MAX_EVENTS = 256, MAX_GENERATION_EVENTS = 4096, MAX_PAGE_BYTES = 64 * 1024;
const RETENTION_MS = 24 * 60 * 60 * 1000, EVIDENCE_MS = 60 * 60 * 1000, CURSOR_MS = 60 * 60 * 1000;
function freshness(state: WorkerState, now: number): WorkerState {
  const stale = (at: number | null) => at !== null && now - at > EVIDENCE_MS;
  const sessionExpired = stale(state.sessionObservedAt), turnExpired = stale(state.turnObservedAt);
  return {...state,
    process: stale(state.processObservedAt) ? "unknown" : state.process,
    session: sessionExpired ? "unknown" : state.session,
    turn: turnExpired || (sessionExpired && state.turnRef !== null) ? "unknown" : state.turn,
    rebindRequired: state.rebindRequired || sessionExpired || turnExpired,
  };
}
/** In-memory offline fixture source; not connected to production or a durable
 * journal. New lifetime requires a fresh generation and signing key. */
export class OfflineWorkerObservations {
  private readonly streams = new Map<string, Stream>();
  private readonly key: Buffer;
  constructor(key: Buffer, private readonly now: () => number = Date.now) {
    if (key.length !== 32) throw Error("WORKER_CURSOR_KEY_INVALID");
    this.key = Buffer.from(key);
  }
  bind(scope: string, input: unknown): void {
    const binding = bindingSchema.parse(input);
    const existing = this.streams.get(binding.bindingId);
    if (!scope || (existing && (scope !== existing.scope || existing.generationHistory.has(binding.streamGeneration))) ||
        (!existing && this.streams.size >= MAX_STREAMS) || (existing && existing.generationHistory.size >= 256))
      throw Error("WORKER_BINDING_UNAVAILABLE");
    this.streams.set(binding.bindingId, {scope, binding, state: initialState(), events: [], latest: 0,
      broken: false, eventIds: new Map(), generationHistory: new Set([...(existing?.generationHistory ?? []), binding.streamGeneration])});
  }
  ingest(scope: string, input: unknown): "accepted" | "duplicate" | "rejected" {
    const parsed = observationSchema.safeParse(input);
    if (!parsed.success) return "rejected";
    const event = parsed.data, stream = this.lookup(scope, event.bindingId);
    if (!stream || !sameBinding(stream.binding, event)) return "rejected";
    const digest = createHash("sha256").update(JSON.stringify(event)).digest("hex");
    const old = stream.eventIds.get(event.eventId);
    if (old?.sequence === event.sequence && old.digest === digest) return "duplicate";
    stream.state = freshness(stream.state,this.now());
    if (stream.broken || stream.state.rebindRequired) { stream.broken = true; return "rejected"; }
    if (old || stream.eventIds.size >= MAX_GENERATION_EVENTS ||
        event.sequence !== stream.latest + 1 || event.observedAt > this.now() || this.now()-event.observedAt > EVIDENCE_MS ||
        (stream.state.lastObservedAt !== null && (event.observedAt < stream.state.lastObservedAt ||
          this.now()-stream.state.lastObservedAt > EVIDENCE_MS))) {
      stream.broken = true; stream.state = invalidate(stream.state); return "rejected";
    }
    stream.state = reduceObservation(stream.state, event);
    stream.latest = event.sequence;
    stream.eventIds.set(event.eventId,{sequence:event.sequence,digest});
    stream.events.push({observation: event, evidenceRef: randomUUID()});
    stream.events = this.retained(stream).slice(-MAX_EVENTS);
    if (stream.state.rebindRequired) stream.broken = true;
    return "accepted";
  }
  private lookup(scope: string, bindingId: string): Stream | undefined {
    const s = this.streams.get(bindingId);
    return scope && s?.scope === scope ? s : undefined;
  }
  private retained(s: Stream): Stored[] { return s.events.filter(e => this.now() - e.observation.observedAt <= RETENTION_MS); }
  private snapshot(s: Stream) {
    const state = freshness(s.state,this.now());
    return {...s.binding, state: {...state}, firstAvailableSequence: this.retained(s)[0]?.observation.sequence ?? s.latest + 1, latestSequence: s.latest};
  }
  list(scope: string) {
    if (!scope) return unavailable();
    return {ok: true as const, sessions: [...this.streams.values()].filter(s => s.scope === scope).map(s => this.snapshot(s))};
  }
  status(scope: string, bindingId: string) {
    const s = this.lookup(scope, bindingId); return s ? {ok: true as const, session: this.snapshot(s)} : unavailable();
  }
  private mac(scope: string, data: string) { return createHmac("sha256", this.key).update(JSON.stringify([scope,data])).digest(); }
  private cursor(s: Stream, after: number) {
    const payload = Buffer.from(JSON.stringify([s.binding.bindingId,s.binding.streamGeneration,after,this.now()+CURSOR_MS])).toString("base64url");
    return payload + "." + this.mac(s.scope,payload).toString("base64url");
  }
  private decode(scope: string, cursor: string) {
    try {
      if (!/^[A-Za-z0-9_-]{1,400}\.[A-Za-z0-9_-]{43}$/.test(cursor)) return null;
      const [body,signature] = cursor.split("."), bytes = Buffer.from(signature,"base64url");
      if (bytes.toString("base64url") !== signature || bytes.length !== 32 || !timingSafeEqual(bytes,this.mac(scope,body))) return null;
      const parsed = z.tuple([ref,ref,timestamp,timestamp]).safeParse(JSON.parse(Buffer.from(body,"base64url").toString("utf8")));
      return parsed.success ? parsed.data : null;
    } catch {return null;}
  }
  read(scope: string, input: z.infer<typeof eventInput>) {
    const s = this.lookup(scope,input.bindingId);
    if (!s) return unavailable();
    const session = this.snapshot(s), first = session.firstAvailableSequence, retained = this.retained(s);
    let after = 0, continuity: "continuous" | "gap" | "reset" = "continuous";
    if (input.cursor) {
      const cursor = this.decode(scope,input.cursor);
      if (!cursor || cursor[0] !== input.bindingId) return unavailable();
      if (cursor[1] !== s.binding.streamGeneration || cursor[3] < this.now()) continuity = "reset";
      else after = cursor[2];
    }
    if (after > s.latest) return unavailable();
    if (after < first - 1) { if (continuity !== "reset") continuity = "gap"; after = first - 1; }
    if ((s.broken || session.state.rebindRequired) && continuity !== "reset") continuity = "gap";
    const events: Stored[] = [];
    let bytes = 0;
    for (const e of retained) {
      if (e.observation.sequence <= after) continue;
      const size = Buffer.byteLength(JSON.stringify(e));
      if (events.length >= input.limit || bytes + size > MAX_PAGE_BYTES) break;
      events.push(e); bytes += size;
    }
    return {ok: true as const, session, events: structuredClone(events), continuity, nextCursor: this.cursor(s,events.at(-1)?.observation.sequence ?? after)};
  }
  evidence(scope: string, bindingId: string, evidenceRef: string) {
    const s = this.lookup(scope,bindingId), event = s?.events.find(e => e.evidenceRef === evidenceRef);
    if (!event) return unavailable();
    return this.now()-event.observation.observedAt > EVIDENCE_MS
      ? {ok:false as const,status:"WORKER_EVIDENCE_EXPIRED" as const} : {ok:true as const,event: structuredClone(event)};
  }
}
