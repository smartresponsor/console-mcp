import { randomUUID } from "node:crypto";
import { closeSync, constants, lstatSync, openSync, readSync } from "node:fs";
import {
  OfflineWorkerObservations, type Observation,
} from "./worker-observation-contract.js";
import {
  adaptNativeRecord, type NativeDiagnostic, type TrustedBinding,
} from "./worker-passive-adapters.js";
import type { WorkerEventCustody } from "./worker-event-custody.js";

/** Passive subscription: tails already-produced provider JSONL records into
 * normalized observations. It spawns no process, reads no credential file,
 * and retains no raw record: diagnostics are counted, never stored, and a
 * diagnostic line does not consume an observation sequence. Binding and
 * turn identity are trusted caller input, never taken from the records.
 * A partial trailing line stays pending until its newline arrives. */
export const MAX_PENDING_BYTES = 64 * 1024;

export interface SubscriptionResult {
  accepted: number;
  diagnostics: Partial<Record<NativeDiagnostic, number>>;
  pendingBytes: number;
  broken: boolean;
}

export interface WorkerPassiveSubscriptionOptions {
  scope: string;
  binding: TrustedBinding;
  store: OfflineWorkerObservations;
  custody?: WorkerEventCustody;
  now?: () => number;
  nextEventId?: () => string;
}

const FORBIDDEN_PATH = /(auth|credential|secret|token|password)/i;

export class WorkerPassiveSubscription {
  private readonly scope: string;
  private readonly binding: TrustedBinding;
  private readonly store: OfflineWorkerObservations;
  private readonly custody?: WorkerEventCustody;
  private readonly now: () => number;
  private readonly nextEventId: () => string;
  private pending = Buffer.alloc(0);
  private sequence = 0;
  private turnRef: string | undefined;
  private broken = false;
  private fileOffset = 0;
  private fileIdentity: string | undefined;

  constructor(options: WorkerPassiveSubscriptionOptions) {
    if (!options.scope) throw new Error("WORKER_SUBSCRIPTION_SCOPE");
    this.scope = options.scope;
    this.binding = options.binding;
    this.store = options.store;
    this.custody = options.custody;
    this.now = options.now ?? Date.now;
    this.nextEventId = options.nextEventId ?? randomUUID;
    this.store.bind(this.scope, this.binding);
  }

  /** Trusted turn correlation for subsequent records; null clears it. */
  setTurn(turnRef: string | null): void {
    this.turnRef = turnRef ?? undefined;
  }

  ingestBytes(bytes: Buffer): SubscriptionResult {
    const diagnostics: Partial<Record<NativeDiagnostic, number>> = {};
    let accepted = 0;
    if (this.broken) return { accepted, diagnostics, pendingBytes: this.pending.length, broken: true };
    const combined = Buffer.concat([this.pending, bytes]);
    const newline = combined.lastIndexOf(10);
    const complete = newline < 0 ? Buffer.alloc(0) : combined.subarray(0, newline);
    this.pending = newline < 0 ? combined : combined.subarray(newline + 1);
    if (this.pending.length > MAX_PENDING_BYTES) {
      this.pending = Buffer.alloc(0);
      this.broken = true;
      diagnostics.oversize_record = 1;
      return { accepted, diagnostics, pendingBytes: 0, broken: true };
    }
    if (complete.length === 0) return { accepted, diagnostics, pendingBytes: this.pending.length, broken: false };
    const observations: Observation[] = [];
    for (const line of complete.toString("utf8").split("\n")) {
      if (line.length === 0) continue;
      let record: unknown;
      try { record = JSON.parse(line); } catch {
        diagnostics.malformed_record = (diagnostics.malformed_record ?? 0) + 1;
        continue;
      }
      const result = adaptNativeRecord(this.binding, record, {
        eventId: this.nextEventId(),
        sequence: this.sequence + 1,
        observedAt: this.now(),
        turnRef: this.turnRef,
      });
      if ("diagnostic" in result) {
        diagnostics[result.diagnostic] = (diagnostics[result.diagnostic] ?? 0) + 1;
        continue;
      }
      if (this.store.ingest(this.scope, result.observation) !== "accepted") {
        this.broken = true;
        break;
      }
      this.sequence += 1;
      accepted += 1;
      observations.push(result.observation);
    }
    if (observations.length > 0) this.custody?.commit(observations);
    return { accepted, diagnostics, pendingBytes: this.pending.length, broken: this.broken };
  }

  /** Read bytes appended since the last poll. Truncation or replacement of
   * the file breaks the subscription instead of silently rewinding, so a
   * rotated stream requires an explicit rebind by the caller. */
  pollFile(path: string): SubscriptionResult {
    if (FORBIDDEN_PATH.test(path)) throw new Error("WORKER_SUBSCRIPTION_PATH");
    const stat = lstatSync(path);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1 || (stat.mode & 0o022) !== 0) {
      throw new Error("WORKER_SUBSCRIPTION_LINK");
    }
    const identity = `${stat.dev}:${stat.ino}`;
    if (this.fileIdentity !== undefined && (identity !== this.fileIdentity || stat.size < this.fileOffset)) {
      this.broken = true;
      return { accepted: 0, diagnostics: {}, pendingBytes: this.pending.length, broken: true };
    }
    this.fileIdentity = identity;
    if (stat.size === this.fileOffset) {
      return { accepted: 0, diagnostics: {}, pendingBytes: this.pending.length, broken: this.broken };
    }
    const length = stat.size - this.fileOffset;
    const buffer = Buffer.alloc(length);
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const read = readSync(fd, buffer, 0, length, this.fileOffset);
      this.fileOffset += read;
      return this.ingestBytes(buffer.subarray(0, read));
    } finally {
      closeSync(fd);
    }
  }
}
