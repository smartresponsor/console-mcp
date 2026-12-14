import fs from "node:fs";
import {legacyOrchestrationHeld,legacyOrchestrationDenied} from "./legacy-orchestration-admission.js";
const marker = "/var/lib/console-mcp-maintenance-replay-hold";
const resume = "/var/lib/console-mcp-maintenance-replay-resume";
type ReplayPolicy = { mode: "open" | "held" } | { mode: "fresh-only"; generation: string };
const pin = /^[a-f0-9]{64}$/;
const gen = /^[a-f0-9]{32}$/;
const id = /^engine-[a-zA-Z0-9_-]+$/;
// A deny marker alone, malformed content, or a stale resume record denies.
export function maintenanceReplayHeldAt(path: string): boolean {
  try { fs.lstatSync(path); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}
function readMember(path: string, uid: number): Buffer | null {
  let fd: number;
  try { fd = fs.openSync(path, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
  try {
    const a = fs.fstatSync(fd, { bigint: true });
    if (!a.isFile() || a.uid !== BigInt(uid) || a.nlink !== 1n || (a.mode & 0o022n) !== 0n || a.size <= 0n || a.size > 4096n) throw new Error("REPLAY_MEMBER");
    const raw = Buffer.alloc(Number(a.size) + 1);
    const n = fs.readSync(fd, raw, 0, raw.length, 0);
    const b = fs.fstatSync(fd, { bigint: true }); const c = fs.lstatSync(path, { bigint: true });
    const same = (z: typeof a) => a.dev === z.dev && a.ino === z.ino && a.uid === z.uid && a.mode === z.mode && a.nlink === z.nlink && a.size === z.size && a.mtimeNs === z.mtimeNs && a.ctimeNs === z.ctimeNs;
    if (n !== Number(a.size) || !same(b) || !same(c)) throw new Error("REPLAY_DRIFT");
    return raw.subarray(0, n);
  } finally { fs.closeSync(fd); }
}
function canonical(value: Record<string, unknown>): string {
  return JSON.stringify(Object.fromEntries(Object.keys(value).sort().map(k => [k, value[k]]))) + "\n";
}
export function replayPolicyAt(holdPath: string, resumePath: string, uid = 0): ReplayPolicy {
  try {
    const a = readMember(holdPath, uid); const b = readMember(resumePath, uid);
    if (!a && !b) return { mode: "open" };
    if (!a || !b) return { mode: "held" };
    const hold = JSON.parse(a.toString("utf8")); const release = JSON.parse(b.toString("utf8"));
    if (hold === null || release === null || typeof hold !== "object" || typeof release !== "object") return { mode: "held" };
    if (typeof hold.generation !== "string" || !gen.test(hold.generation) || typeof hold.bindingSha256 !== "string" || !pin.test(hold.bindingSha256)) return { mode: "held" };
    const expectedHold = { schemaVersion: 1, generation: hold.generation, bindingSha256: hold.bindingSha256, automaticReplayAllowed: false };
    if (a.toString("utf8") !== canonical(expectedHold)) return { mode: "held" };
    if (typeof release.reconciliationSha256 !== "string" || !pin.test(release.reconciliationSha256)) return { mode: "held" };
    const expectedRelease = { schemaVersion: 1, generation: hold.generation, bindingSha256: hold.bindingSha256, reconciliationSha256: release.reconciliationSha256, freshExecutionAllowed: true, historicalReplayAllowed: false };
    if (b.toString("utf8") !== canonical(expectedRelease)) return { mode: "held" };
    // Two complete reads: never combine two generations or a disappearing file.
    if (!a.equals(readMember(holdPath, uid) ?? Buffer.alloc(0)) || !b.equals(readMember(resumePath, uid) ?? Buffer.alloc(0))) return { mode: "held" };
    return { mode: "fresh-only", generation: hold.generation };
  } catch { return { mode: "held" }; }
}
function current(): ReplayPolicy {
  return process.platform === "linux" ? replayPolicyAt(marker, resume) : { mode: "open" };
}
export function replayTaskAllowed(policy: ReplayPolicy, taskId?: string): boolean {
  if (policy.mode === "open") return true;
  if (policy.mode !== "fresh-only" || typeof taskId !== "string" || !id.test(taskId)) return false;
  return taskId.endsWith("-m" + policy.generation);
}
export function replayNewTaskSuffix(policy: ReplayPolicy): string | null {
  return policy.mode === "open" ? "" : policy.mode === "fresh-only" ? "-m" + policy.generation : null;
}
export function maintenanceReplayNewTaskSuffix(): string | null { return legacyOrchestrationHeld()?null:replayNewTaskSuffix(current()); }
export function maintenanceReplayHeld(taskId?: string): boolean { return legacyOrchestrationHeld()||!replayTaskAllowed(current(), taskId); }
export function maintenanceReplayDenied(taskId?: string): Record<string, unknown> {
  if(legacyOrchestrationHeld())return {...legacyOrchestrationDenied(),task_id:taskId??null};
  return { ok: false, status: "ENGINE_MAINTENANCE_REPLAY_HOLD", task_id: taskId ?? null,
    executed: false, automatic_retry_allowed: false, next_action: "owner reconciliation required; do not replay historical or unscoped work" };
}
