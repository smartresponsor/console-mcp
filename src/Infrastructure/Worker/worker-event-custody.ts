import { randomBytes } from "node:crypto";
import { closeSync, constants, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeSync, type Stats } from "node:fs";
import { join } from "node:path";
import { OfflineWorkerObservations, observationSchema, type Observation } from "./worker-observation-contract.js";

/** Local journal of already normalized observations. Rename is the commit
 * point. A symlink, hard link, or group/other-writable directory is refused.
 * The trailing partial line is not part of the journal. */
export class WorkerEventCustody {
  constructor(
    private readonly directory: string,
    private readonly key: Buffer,
    private readonly scope: string,
    private readonly now: () => number = Date.now,
  ) {}

  commit(observations: readonly Observation[], crashBeforeRename = false): void {
    this.assertDirectory();
    const next = [...this.readCommitted(), ...observations.map((observation) => observationSchema.parse(observation))];
    const body = next.map((observation) => JSON.stringify(observation)).join("\n") + (next.length ? "\n" : "");
    const temporary = join(this.directory, `events.jsonl.${randomBytes(4).toString("hex")}.tmp`);
    const fd = openSync(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
    let published = false;
    try {
      writeSync(fd, body);
      fsyncSync(fd);
      if (crashBeforeRename) throw new Error("CRASH_BEFORE_COMMIT");
      this.assertReplaceable(this.journal());
      renameSync(temporary, this.journal());
      published = true;
    } finally {
      closeSync(fd);
      if (!published) {
        try { unlinkSync(temporary); } catch { /* the crash path removes its own temp */ }
      }
    }
  }

  recover(): OfflineWorkerObservations {
    const store = new OfflineWorkerObservations(this.key, this.now);
    const bound = new Set<string>();
    for (const observation of this.readCommitted()) {
      const binding = {
        bindingId: observation.bindingId,
        streamGeneration: observation.streamGeneration,
        sessionRef: observation.sessionRef,
        provider: observation.provider,
        transport: observation.transport,
      };
      const identity = JSON.stringify(binding);
      if (!bound.has(identity)) {
        store.bind(this.scope, binding);
        bound.add(identity);
      }
      store.ingest(this.scope, observation);
    }
    return store;
  }

  readCommitted(): Observation[] {
    this.assertDirectory();
    let stat: Stats;
    try {
      stat = lstatSync(this.journal());
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw error;
    }
    this.assertFile(stat);
    const fd = openSync(this.journal(), constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      return parseCommitted(readFileSync(fd));
    } finally {
      closeSync(fd);
    }
  }

  private journal(): string {
    return join(this.directory, "events.jsonl");
  }

  private assertDirectory(): void {
    if (!this.scope) throw new Error("CUSTODY_SCOPE");
    const stat = lstatSync(this.directory);
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw new Error("CUSTODY_LINK");
    this.assertOwner(stat);
  }

  private assertReplaceable(path: string): void {
    let stat: Stats;
    try {
      stat = lstatSync(path);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    this.assertFile(stat);
  }

  private assertFile(stat: Stats): void {
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) throw new Error("CUSTODY_LINK");
    this.assertOwner(stat);
  }

  private assertOwner(stat: Stats): void {
    const uid = process.getuid?.();
    if (uid === undefined || stat.uid !== uid) throw new Error("CUSTODY_OWNER");
    if ((stat.mode & 0o022) !== 0) throw new Error("CUSTODY_MODE");
  }
}

function parseCommitted(bytes: Buffer): Observation[] {
  if (bytes.length === 0) return [];
  const end = bytes[bytes.length - 1] === 10 ? bytes.length : bytes.lastIndexOf(10) + 1;
  if (end === 0) return [];
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(0, end));
  } catch {
    throw new Error("CUSTODY_CORRUPT");
  }
  const lines = text.split("\n");
  lines.pop();
  return lines.map((line) => {
    if (line.length === 0 || Buffer.byteLength(line) > 4096) throw new Error("CUSTODY_CORRUPT");
    try {
      const parsed = observationSchema.safeParse(JSON.parse(line));
      if (!parsed.success) throw new Error("CUSTODY_CORRUPT");
      return parsed.data;
    } catch (error) {
      if (error instanceof Error && error.message === "CUSTODY_CORRUPT") throw error;
      throw new Error("CUSTODY_CORRUPT");
    }
  });
}
