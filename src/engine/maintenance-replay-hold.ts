import fs from "node:fs";
const marker = "/var/lib/console-mcp-maintenance-replay-hold";
// Deny-only global hold. Its presence (even malformed), or inability to
// determine absence, denies execution. No tool/env override and no clear API.
// The production caller always uses the fixed path on Linux, including CLI.
export function maintenanceReplayHeldAt(path: string): boolean {
  try { fs.lstatSync(path); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== "ENOENT"; }
}
export function maintenanceReplayHeld(): boolean {
  return process.platform === "linux" && maintenanceReplayHeldAt(marker);
}
export function maintenanceReplayDenied(taskId?: string): Record<string, unknown> {
  return { ok: false, status: "ENGINE_MAINTENANCE_REPLAY_HOLD", task_id: taskId ?? null,
    executed: false, automatic_retry_allowed: false, next_action: "owner reconciliation required; do not replay unknown work" };
}
