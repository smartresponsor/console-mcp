import { maintenanceReplayHeld, maintenanceReplayDenied } from "./maintenance-replay-hold.js";
import { withDirectBrowserOperationLease } from "../service/direct-browser-operation-lease.js";
import { isEngineEphemeralCleanupSafe } from "./engine-core.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import crypto from "node:crypto";
import { captureOwnerBaseline, requiresOwnerBaseline, baselineProvenanceMatches } from "./preservation-baseline.js";
import path from "node:path";
import { request as httpRequest } from "node:http";
import { mkdir, open, readFile, readdir, rm } from "node:fs/promises";
import { runSupervisedCommand } from "../Infrastructure/Process/SupervisedCommand.js";
import { executeNamedCheck } from "../tool/run-check.js";
import { readRuntimeCapacity, runtimeCapacityAllowsNewWork } from "../service/runtime-capacity.js";
import { applyBrowserSessionTitlePrefix, detectChatGptRateLimit, dismissChatGptRateLimit, draftBrowserSessionInput, openChatGptChat, readChatGptConversationLifecycle, submitBrowserSession } from "../tool/chatgpt-chat-open.js";
import { assertChatGptNormalChatExperience, attachPromptFile, closeChatGptConversationTarget, dismissChatGptStorageQuotaDialog, draftInputWithSettleRetry, enforceChatGptReasoning, ensureChatGptChatExperience, inspectComposerOwnership, inventoryChatGptTargets, resetPersistedComposerDraft, waitForComposerReady, type ChatGptReasoningEnforcement } from "../service/browser-session-executor.js";
import { runChatGptAnswerSettle, runChatGptMessageCapture } from "../tool/chatgpt-message-capture.js";
import { buildActionMarkerDecisionAdvisory, buildActionMarkerReplyBackText, classifyActionMarkerFromText, isContinuingActionMarker, isHumanDecisionActionMarker, isTerminalActionMarker, normalizeActionMarker } from "./action-marker-router.js";
import { bindEngineChatSession, buildEnginePhasePrompt, captureGitWorktreeFingerprint, clearEngineRateLimitCooldown, getEngineTaskStatus, recordEngineAnswerCapture, recordEngineBrowserTargetClosure, recordEngineChatMaterialization, recordEngineChatTitlePrefix, recordEngineComposerPreflight, recordEngineCycleCheckpoint, recordEngineExecutionOutcome, recordEngineGatewayDecision, recordEnginePromptDraft, recordEnginePromptSubmit, recordEngineRateLimitCooldown, recordEngineReplyBackDispatch, recordEngineReplyBackDraft, resetEngineCycleRoundState, resetEngineTaskForPreSubmitReconfiguration, resolveEngineIterationMandate, type EnginePaths } from "./engine-core.js";
import { runEngineCycleStep, type EngineCycleContext, type EngineCycleExecutor, type EngineCycleStage } from "./engine-cycle.js";
import { evaluateJevShadow } from "./jev-shadow-evaluator.js";

export type EngineBrowserCycleExecutorOptions = {
  policy: ConsolePolicy;
  baseDir: string;
  ports: number[];
  url: string;
  activate: boolean;
  allowOverwrite: boolean;
  recoverComposer?: boolean;
  maxMessages: number;
  timeoutMs: number;
  readinessProfile: "quick_probe" | "rc_gate" | "long_run";
  maxWaitMs?: number;
  observationBudgetMs?: number;
  pollMs?: number;
  gatewayModel?: string;
  gatewayMaxOutputTokens: number;
  gatewayTemperature: number;
  gatewayTimeoutMs: number;
  gatewayRaw: boolean;
  jevShadow?: boolean;
  gatewayConsoleEndpoint?: string;
  initialReasoningModel?: "gpt-5.5";
  continuationReasoningModel?: "gpt-5.5";
  initialReasoningEffort?: "medium" | "high";
  continuationReasoningEffort?: "medium" | "high";
  reasoningEnforcement?: ChatGptReasoningEnforcement;
};

const ENGINE_CHAT_URL_BLOCKLIST = ["#settings", "/settings", "/connectors", "connector=", "temporary-chat=true"];

export function createEngineBrowserCycleExecutor(options: EngineBrowserCycleExecutorOptions): EngineCycleExecutor {
  return {
    async executeStage(stage: EngineCycleStage, context: EngineCycleContext): Promise<Record<string, unknown>> {
      if (maintenanceReplayHeld(context.taskId)) return maintenanceReplayDenied(context.taskId);
      const cooldown = inspectEngineRateLimitCooldown(context.task);
      if (cooldown.active && stage !== "answer_capture" && stage !== "gateway_decision" && stage !== "complete") {
        return { ok: false, stage, status: "ENGINE_CYCLE_STAGE_NOT_READY", rate_limit_cooldown: cooldown, next_action: "wait for durable rate-limit cooldown; then resume the same task" };
      }
      const execute = async () => {
      switch (stage) {
        case "chat_bind": return await executeChatBindStage(options, context);
        case "composer_preflight": return await executeComposerPreflightStage(options, context);
        case "prompt_draft": return await executePromptDraftStage(options, context);
        case "prompt_submit": return await executePromptSubmitStage(options, context);
        case "answer_capture": return await executeAnswerCaptureStage(options, context);
        case "title_prefix": return await executeTitlePrefixStage(options, context);
        case "gateway_decision": return await executeGatewayDecisionStage(options, context);
        case "reply_draft": return await executeReplyDraftStage(options, context);
        case "reply_submit": return await executeReplySubmitStage(options, context);
        case "complete": return { ok: true, stage, status: "ENGINE_CYCLE_COMPLETE", task_id: context.taskId, next_action: "no missing stage" };
      }
      };
      if (stage === "gateway_decision" || stage === "complete") return execute();
      try { return await withDirectBrowserOperationLease(options.ports, execute); }
      catch (error) {
        if (!(error instanceof Error) || !/^(DIRECT_BROWSER_LEASE_|CROSS_PROCESS_LEASE_)/.test(error.message)) throw error;
        return { ok: false, stage, status: error.message, automatic_retry_allowed: false };
      }
    },
  };
}

export type EngineCycleRoundOptions = {
  taskId: string;
  maxRounds: number;
  maxStepsPerRound: number;
  stopOnBlocked: boolean;
  stopOnNotReady: boolean;
};

type EngineCycleLease = {
  ok: true;
  leaseId: string;
  lockPath: string;
  taskId: string;
  pid: number;
  acquiredAt: string;
} | {
  ok: false;
  status: "ENGINE_CYCLE_LEASE_ACTIVE" | "ENGINE_CYCLE_LEASE_ACQUIRE_FAILED";
  lockPath: string;
  taskId: string;
  existing?: Record<string, unknown> | null;
  error?: string;
};

type AcquiredEngineCycleLease = Extract<EngineCycleLease, { ok: true }>;

export async function acquireEngineCycleLease(paths: EnginePaths, taskId: string, allowDeadOwnerRecovery = true): Promise<EngineCycleLease> {
  await mkdir(paths.lockDir, { recursive: true });
  const lockPath = path.join(paths.lockDir, `${taskId}.cycle.lock`);
  const leaseId = `cycle-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
  const acquiredAt = new Date().toISOString();
  try {
    const handle = await open(lockPath, "wx");
    try {
      await handle.writeFile(`${JSON.stringify({ lease_id: leaseId, task_id: taskId, pid: process.pid, acquired_at: acquiredAt })}\n`, "utf8");
    } finally {
      await handle.close();
    }
    return { ok: true, leaseId, lockPath, taskId, pid: process.pid, acquiredAt };
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
    if (code !== "EEXIST") {
      return { ok: false, status: "ENGINE_CYCLE_LEASE_ACQUIRE_FAILED", lockPath, taskId, error: error instanceof Error ? error.message : String(error) };
    }
    const existing = await readEngineCycleLease(lockPath);
    const ownerPid = typeof existing?.pid === "number" ? existing.pid : null;
    if (allowDeadOwnerRecovery && ownerPid !== null && !isProcessAlive(ownerPid)) {
      await rm(lockPath, { force: true });
      return await acquireEngineCycleLease(paths, taskId, false);
    }
    return { ok: false, status: "ENGINE_CYCLE_LEASE_ACTIVE", lockPath, taskId, existing };
  }
}

export async function releaseEngineCycleLease(lease: EngineCycleLease): Promise<void> {
  if (lease.ok !== true) return;
  const existing = await readEngineCycleLease(lease.lockPath);
  if (existing?.lease_id !== lease.leaseId) return;
  await rm(lease.lockPath, { force: true });
}

async function readEngineCycleLease(lockPath: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
    return code === "EPERM";
  }
}


export type EngineRuntimeSlotLease = {
  ok: true;
  leaseId: string;
  slot: number;
  lockPath: string;
  taskId: string;
  pid: number;
  acquiredAt: string;
  limit: number;
} | {
  ok: false;
  status: "ENGINE_RUNTIME_CAPACITY_EXHAUSTED";
  taskId: string;
  limit: number;
  occupied: number;
};

export function resolveEngineChatExecutionSlotLimit(): number {
  const parsed = Number.parseInt(process.env.CONSOLE_MCP_CHAT_EXECUTION_SLOTS ?? "3", 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 32 ? parsed : 3;
}

export async function acquireEngineRuntimeSlot(paths: EnginePaths, taskId: string, limit = resolveEngineChatExecutionSlotLimit()): Promise<EngineRuntimeSlotLease> {
  const slotDir = path.join(paths.lockDir, "runtime-capacity-chat");
  await mkdir(slotDir, { recursive: true });
  const boundedLimit = Math.max(1, Math.min(Math.floor(limit), 32));
  let occupied = 0;
  for (let slot = 0; slot < boundedLimit; slot += 1) {
    const lockPath = path.join(slotDir, `slot-${slot}.lock`);
    const leaseId = `runtime-slot-${Date.now()}-${crypto.randomBytes(6).toString("hex")}`;
    const acquiredAt = new Date().toISOString();
    try {
      const handle = await open(lockPath, "wx");
      try {
        await handle.writeFile(`${JSON.stringify({ lease_id: leaseId, slot, task_id: taskId, pid: process.pid, acquired_at: acquiredAt, limit: boundedLimit })}\n`, "utf8");
      } finally {
        await handle.close();
      }
      return { ok: true, leaseId, slot, lockPath, taskId, pid: process.pid, acquiredAt, limit: boundedLimit };
    } catch (error) {
      const code = typeof error === "object" && error !== null && "code" in error ? String((error as { code?: unknown }).code ?? "") : "";
      if (code !== "EEXIST") throw error;
      const existing = await readEngineRuntimeSlotLease(lockPath);
      const ownerPid = typeof existing?.pid === "number" ? existing.pid : null;
      if (ownerPid !== null && !isProcessAlive(ownerPid)) {
        await rm(lockPath, { force: true });
        slot -= 1;
        continue;
      }
      occupied += 1;
    }
  }
  return { ok: false, status: "ENGINE_RUNTIME_CAPACITY_EXHAUSTED", taskId, limit: boundedLimit, occupied };
}

export async function releaseEngineRuntimeSlot(lease: EngineRuntimeSlotLease): Promise<void> {
  if (lease.ok !== true) return;
  const existing = await readEngineRuntimeSlotLease(lease.lockPath);
  if (existing?.lease_id !== lease.leaseId) return;
  await rm(lease.lockPath, { force: true });
}

async function readEngineRuntimeSlotLease(lockPath: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed = JSON.parse(await readFile(lockPath, "utf8")) as unknown;
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

// Shared by write.engine.cycle.rounds.run and the automatic post-authorization dispatch from
// the "go" cmcp flow, so orphan-detection (ENGINE_CYCLE_ANSWER_ORPHANED) and stage blocking stay
// in effect on both the manual and automatic paths.
export async function runEngineCycleRounds(paths: EnginePaths, executorOptions: EngineBrowserCycleExecutorOptions, roundOptions: EngineCycleRoundOptions): Promise<Record<string, unknown>> {
  if (maintenanceReplayHeld(roundOptions.taskId)) return { ...maintenanceReplayDenied(roundOptions.taskId), round_count: 0 };
  const managementSnapshot = await getEngineTaskStatus(paths, roundOptions.taskId);
  const managedTask = managementSnapshot.task && typeof managementSnapshot.task === "object" ? managementSnapshot.task as Record<string, unknown> : {};
  if (["paused", "stopped", "cancelled"].includes(String(managedTask.management_state ?? "")) || ["cancelled", "paused"].includes(String(managedTask.status ?? ""))) {
    return { ok: false, status: "ENGINE_MANAGEMENT_HOLD", task_id: roundOptions.taskId, round_count: 0, next_action: "explicit operator resume required" };
  }
  const capacity = readRuntimeCapacity(executorOptions.baseDir);
  if (!runtimeCapacityAllowsNewWork(capacity)) {
    const reasons = Array.isArray(capacity.reasons) ? capacity.reasons.filter((item): item is string => typeof item === "string") : [];
    const decision = typeof capacity.decision === "string" ? capacity.decision : "WAIT";
    const reason = reasons[0] ?? `RUNTIME_CAPACITY_${decision}`;
    const outcome = await recordEngineExecutionOutcome(paths, roundOptions.taskId, {
      status: "waiting_runtime",
      stage: "runtime_capacity",
      reason,
      nextAction: "retry the same bounded engine cycle after runtime capacity recovers; do not open a new ChatGPT target",
      receipt: { capacity },
    });
    return {
      ok: false,
      status: "ENGINE_CYCLE_WAITING_RUNTIME_CAPACITY",
      task_id: roundOptions.taskId,
      max_rounds: roundOptions.maxRounds,
      round_count: 0,
      stop_reason: "runtime_capacity",
      capacity,
      outcome,
      starts_daemon: false,
    };
  }

  const runtimeSlot = await acquireEngineRuntimeSlot(paths, roundOptions.taskId);
  if (runtimeSlot.ok !== true) {
    const outcome = await recordEngineExecutionOutcome(paths, roundOptions.taskId, {
      status: "waiting_runtime",
      stage: "runtime_slot",
      reason: "CHATGPT_EXECUTION_SLOTS_EXHAUSTED",
      nextAction: "retry the same bounded engine cycle when a global ChatGPT execution slot becomes available; do not open a new ChatGPT target",
      receipt: { runtime_slot: runtimeSlot, capacity },
    });
    return {
      ok: false,
      status: "ENGINE_CYCLE_WAITING_RUNTIME_SLOT",
      task_id: roundOptions.taskId,
      max_rounds: roundOptions.maxRounds,
      round_count: 0,
      stop_reason: "runtime_slot",
      capacity,
      runtime_slot: runtimeSlot,
      outcome,
      starts_daemon: false,
    };
  }

  const lease = await acquireEngineCycleLease(paths, roundOptions.taskId);
  if (lease.ok !== true) {
    await releaseEngineRuntimeSlot(runtimeSlot);
    return {
      ok: false,
      status: "ENGINE_CYCLE_ALREADY_RUNNING",
      task_id: roundOptions.taskId,
      max_rounds: roundOptions.maxRounds,
      round_count: 0,
      stop_reason: "cycle_lease_active",
      lease,
      runtime_slot: { slot: runtimeSlot.slot, limit: runtimeSlot.limit },
      starts_daemon: false,
    };
  }
  try {
    return await runEngineCycleRoundsWithLease(paths, executorOptions, roundOptions, lease);
  } finally {
    await releaseEngineCycleLease(lease);
    await releaseEngineRuntimeSlot(runtimeSlot);
  }
}

async function runEngineCycleRoundsWithLease(paths: EnginePaths, executorOptions: EngineBrowserCycleExecutorOptions, roundOptions: EngineCycleRoundOptions, lease: AcquiredEngineCycleLease): Promise<Record<string, unknown>> {
  const executor = createEngineBrowserCycleExecutor(executorOptions);
  const { taskId, maxRounds, maxStepsPerRound, stopOnBlocked, stopOnNotReady } = roundOptions;
  const rounds: Record<string, unknown>[] = [];
  let stopReason = "max_rounds";
  const initialStatus = await getEngineTaskStatus(paths, taskId);
  const initialTask = typeof initialStatus.task === "object" && initialStatus.task !== null ? initialStatus.task as Record<string, unknown> : {};
  let previousProgressFingerprint: string | null = stringField(initialTask, "cycle_progress_fingerprint");
  let repeatedProgressFingerprintCount = numberField(initialTask, "cycle_progress_repeat_count") ?? 0;
  let runtimeCapacityStop: Record<string, unknown> | null = null;
  for (let roundIndex = 0; roundIndex < maxRounds; roundIndex += 1) {
    const timeline: Record<string, unknown>[] = [];
    let roundStopReason = "max_steps";
    for (let stepIndex = 0; stepIndex < maxStepsPerRound; stepIndex += 1) {
      const result = await runEngineCycleStep(paths, { taskId, mode: "execute" }, executor);
      timeline.push({ stepIndex, stage: result.stage ?? "unknown", ok: result.ok === true, status: result.status ?? null, next_action: result.next_action ?? null, receipt: summarizeEngineCycleStageReceipt(result) });
      const rateLimitRecovery = extractRateLimitRecovery(result);
      if (rateLimitRecovery.detected && rateLimitRecovery.dismissed) {
        const waitMs = Math.min(rateLimitRecovery.remainingMs ?? rateLimitRecovery.retryAfterMs ?? 90000, 120000);
        timeline.push({
          stepIndex,
          stage: "rate_limit_recovery",
          ok: true,
          status: "ENGINE_RATE_LIMIT_DISMISSED_WAITING_TO_RESUME",
          next_action: "resume the same task after cooldown",
          receipt: { ...rateLimitRecovery, wait_ms: waitMs },
        });
        if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs));
        continue;
      }
      if (result.status === "ENGINE_CYCLE_HUMAN_DECISION_REQUIRED") { roundStopReason = "human_decision_required"; break; }
      if (result.status === "ENGINE_CYCLE_COMPLETION_CANDIDATE") { roundStopReason = "completion_candidate"; break; }
      if (result.status === "ENGINE_CYCLE_ITERATION_BUDGET_EXHAUSTED") { roundStopReason = "max_rounds"; break; }
      if (result.stage === "gateway_decision" && result.status === "ACTION_MARKER_DECISION_RECORDED") {
        const decisionSnapshot = await getEngineTaskStatus(paths, taskId);
        const decisionTask = typeof decisionSnapshot.task === "object" && decisionSnapshot.task !== null ? decisionSnapshot.task as Record<string, unknown> : {};
        const currentDecisionMarker = normalizeActionMarker(decisionTask.decision_status);
        if (currentDecisionMarker !== null && isContinuingActionMarker(currentDecisionMarker)) {
          const currentFingerprint = buildRoundProgressFingerprint(decisionTask);
          const preReplyStop = resolveEnginePreReplyStopReason({
            currentFingerprint,
            previousFingerprint: previousProgressFingerprint,
            previousRepeatCount: repeatedProgressFingerprintCount,
            autoIterationCount: numberField(decisionTask, "auto_iteration_count") ?? Math.max(1, (numberField(decisionTask, "cycle_round_index") ?? 0) + 1),
            maxAutoIterations: numberField(decisionTask, "max_auto_iterations") ?? maxRounds,
          });
          if (preReplyStop !== null) { roundStopReason = preReplyStop; break; }
        }
      }
      if (result.stage === "complete") { roundStopReason = "complete"; break; }
      if (result.status === "ENGINE_CYCLE_ANSWER_ORPHANED") { roundStopReason = "answer_orphaned"; break; }
      if (stopOnBlocked && result.ok !== true && result.status === "ENGINE_CYCLE_STAGE_BLOCKED") { roundStopReason = "blocked"; break; }
      if (stopOnNotReady && result.ok !== true && result.status === "ENGINE_CYCLE_STAGE_NOT_READY") { roundStopReason = "not_ready"; break; }
      if (result.ok !== true) { roundStopReason = "error"; break; }
    }
    const status = await getEngineTaskStatus(paths, taskId);
    const task = typeof status.task === "object" && status.task !== null ? status.task as Record<string, unknown> : {};
    const decisionStatus = typeof task.decision_status === "string" ? task.decision_status : null;
    const decisionMarker = normalizeActionMarker(decisionStatus);
    const decisionDiagnostics = buildDecisionDiagnostics(task);
    const progressFingerprint = decisionMarker === null ? null : buildRoundProgressFingerprint(task);
    if (progressFingerprint !== null) {
      repeatedProgressFingerprintCount = progressFingerprint === previousProgressFingerprint ? repeatedProgressFingerprintCount + 1 : 1;
      previousProgressFingerprint = progressFingerprint;
    }
    const checkpoint = await recordEngineCycleCheckpoint(paths, taskId, {
      progressFingerprint: progressFingerprint ?? previousProgressFingerprint,
      repeatCount: repeatedProgressFingerprintCount,
      roundIndex: numberField(task, "cycle_round_index") ?? roundIndex,
      stopReason: roundStopReason,
    });
    rounds.push({ round_index: roundIndex, timeline, round_stop_reason: roundStopReason, decision_status: decisionStatus, action_marker: decisionMarker, decision_diagnostics: decisionDiagnostics, progress_fingerprint: progressFingerprint, repeated_progress_fingerprint_count: repeatedProgressFingerprintCount, checkpoint });

    if (roundStopReason === "human_decision_required" || isHumanDecisionActionMarker(decisionMarker)) {
      stopReason = "human_decision_required";
      break;
    }
    if (roundStopReason === "completion_candidate" || isTerminalActionMarker(decisionMarker)) {
      const completion = await verifyEngineCompletionCandidate(executorOptions.policy, executorOptions.baseDir, task);
      rounds[rounds.length - 1] = { ...rounds[rounds.length - 1], completion_verification: completion };
      if (completion.ok !== true) {
        stopReason = "completion_verification_failed";
        break;
      }
      stopReason = "decision_done_verified:" + decisionMarker;
      break;
    }
    if (roundStopReason !== "complete") { stopReason = roundStopReason; break; }
    if (repeatedProgressFingerprintCount >= 3) {
      stopReason = "stalled_no_semantic_progress";
      break;
    }
    if (!isContinuingActionMarker(decisionMarker)) {
      stopReason = "decision_recheck_required:" + (decisionStatus ?? "unknown");
      break;
    }
    if (roundIndex + 1 >= maxRounds) { stopReason = "max_rounds"; break; }
    const nextRoundCapacity = readRuntimeCapacity(executorOptions.baseDir);
    if (!runtimeCapacityAllowsNewWork(nextRoundCapacity)) {
      runtimeCapacityStop = nextRoundCapacity;
      stopReason = "runtime_capacity";
      rounds[rounds.length - 1] = { ...rounds[rounds.length - 1], capacity_recheck: nextRoundCapacity };
      break;
    }
    const reset = await resetEngineCycleRoundState(paths, taskId);
    if (reset.ok !== true) { stopReason = "reset_failed"; break; }
  }
  const ok = isEngineCycleRunVerifiedComplete(stopReason);
  const lastRound = rounds[rounds.length - 1] ?? {};
  const lastTimeline = Array.isArray(lastRound.timeline) ? lastRound.timeline as Record<string, unknown>[] : [];
  const lastStep = lastTimeline[lastTimeline.length - 1] ?? {};
  const stageReceipt = typeof lastStep.receipt === "object" && lastStep.receipt !== null ? lastStep.receipt as Record<string, unknown> : {};
  const receipt = buildEngineOutcomeReceipt(ok, lastRound, stageReceipt, runtimeCapacityStop);
  const outcomeStatus = ok ? "completed" : (stopReason === "not_ready" || stopReason === "runtime_capacity" ? "waiting_runtime" : (stopReason === "error" || stopReason === "reset_failed" ? "failed" : "blocked"));
  const outcomeReason = stopReason === "runtime_capacity"
    ? (Array.isArray(runtimeCapacityStop?.reasons) && typeof runtimeCapacityStop.reasons[0] === "string" ? runtimeCapacityStop.reasons[0] : "RUNTIME_CAPACITY_WAIT")
    : (typeof receipt.inner_status === "string" ? receipt.inner_status : stopReason);
  const outcomeStage = stopReason === "runtime_capacity" ? "runtime_capacity" : (typeof lastStep.stage === "string" ? lastStep.stage : null);
  const outcome = await recordEngineExecutionOutcome(paths, taskId, { status: outcomeStatus, stage: outcomeStage, reason: outcomeReason, nextAction: buildEngineCycleOutcomeNextAction(ok, stopReason, receipt), receipt });
  let browserTargetCleanup: Record<string, unknown> | null = null;
  const completedStatus = await getEngineTaskStatus(paths, taskId);
  const completedTask = typeof completedStatus.task === "object" && completedStatus.task !== null ? completedStatus.task as Record<string, unknown> : {};
  const ephemeralYieldReady = isEngineEphemeralCleanupSafe(completedTask);
  if (ephemeralYieldReady) {
    browserTargetCleanup = await closeEngineBrowserTargetAtSafeCheckpoint(executorOptions, { paths, taskId }, "ephemeral_invocation_yield");
  } else if (ok && completedTask.ready_to_delete === true) {
    browserTargetCleanup = await closeEngineBrowserTargetAtSafeCheckpoint(executorOptions, { paths, taskId }, "verified_completion_ready_to_delete");
  }
  return { ok, status: "ENGINE_CYCLE_RUN_N_COMPLETE", task_id: taskId, max_rounds: maxRounds, round_count: rounds.length, stop_reason: stopReason, rounds, outcome, browser_target_cleanup: browserTargetCleanup, execution_lease: { lease_id: lease.leaseId, acquired_at: lease.acquiredAt, pid: lease.pid }, starts_daemon: false };
}

export function buildEngineOutcomeReceipt(ok: boolean, lastRound: Record<string, unknown>, stageReceipt: Record<string, unknown>, runtimeCapacityStop: unknown): Record<string, unknown> {
  if (runtimeCapacityStop) return { capacity: runtimeCapacityStop };
  const { completion_verification: _untrusted, ...receipt } = stageReceipt;
  const verification = lastRound.completion_verification;
  if (ok && typeof verification === "object" && verification !== null && !Array.isArray(verification)) {
    const facts = verification as Record<string, unknown>;
    if (facts.ok === true && facts.status === "ENGINE_COMPLETION_FACTS_AND_GATES_VERIFIED") {
      return { ...receipt, completion_verification: facts };
    }
  }
  return receipt;
}

export function isEngineCycleRunVerifiedComplete(stopReason: string): boolean {
  return stopReason.startsWith("decision_done_verified:");
}

export function shouldSuppressEarlyEngineCompletion(task: Record<string, unknown>, decisionStatus: unknown): boolean {
  if (!isTerminalActionMarker(decisionStatus)) return false;
  // Assessments may finish in one answer; completion still verifies repository preservation.
  if (task.mutation_policy === "read_only") return false;
  const projectedIteration = (numberField(task, "auto_iteration_count") ?? 0) + 1;
  const minimumCompletionIteration = 5;
  return projectedIteration < minimumCompletionIteration;
}

export function resolveEnginePreReplyStopReason(input: { currentFingerprint: string; previousFingerprint: string | null; previousRepeatCount: number; autoIterationCount: number; maxAutoIterations: number }): "stalled_no_semantic_progress" | "max_rounds" | null {
  const projectedRepeatCount = input.currentFingerprint === input.previousFingerprint ? input.previousRepeatCount + 1 : 1;
  if (projectedRepeatCount >= 3) return "stalled_no_semantic_progress";
  if (input.autoIterationCount >= input.maxAutoIterations) return "max_rounds";
  return null;
}

function buildEngineCycleOutcomeNextAction(ok: boolean, stopReason: string, receipt: Record<string, unknown>): string {
  if (ok) return "execution complete";
  if (stopReason === "max_rounds") return "continuation limit reached; return the current checkpoint to the user or explicitly authorize another bounded run";
  if (stopReason.startsWith("decision_recheck_required:")) return "inspect the unresolved decision state; do not treat the task as complete";
  if (stopReason === "human_decision_required") return "return the unresolved decision packet to the user; do not continue autonomously";
  if (stopReason === "stalled_no_semantic_progress") return "inspect repeated decision state before authorizing another autonomous round";
  if (stopReason === "completion_verification_failed") return "reconcile claimed completion with factual repository state before retrying";
  if (stopReason === "not_ready") return "retry bounded cycle after runtime becomes ready";
  if (stopReason === "runtime_capacity") return "resume the same task from its checkpoint after runtime capacity recovers; do not start another ChatGPT target";
  const innerStatus = typeof receipt.inner_status === "string" ? receipt.inner_status : null;
  if (innerStatus?.startsWith("CHATGPT_REASONING_")) return "inspect ChatGPT reasoning selector state before retrying cmcp go";
  return "inspect blocked stage and recovery receipt";
}

function buildRoundProgressFingerprint(task: Record<string, unknown>): string {
  const payload = JSON.stringify({
    decision: task.decision_status ?? null,
    next_action: task.decision_next_action ?? null,
    summary: task.decision_summary ?? null,
    matched: Array.isArray(task.decision_matched) ? task.decision_matched : [],
  });
  return crypto.createHash("sha256").update(payload).digest("hex");
}

export function requiresEngineCompletionBaselineMatch(task: Record<string, unknown>): boolean {
  return task.mutation_policy === "read_only";
}

export async function verifyEngineCompletionCandidate(policy: ConsolePolicy, baseDir: string, task: Record<string, unknown>): Promise<Record<string, unknown>> {
  const workspacePath = stringField(task, "workspace_path");
  const baselineFingerprint = stringField(task, "initial_worktree_fingerprint");
  if (!workspacePath) return { ok: false, status: "ENGINE_COMPLETION_WORKSPACE_MISSING" };
  if (!baselineFingerprint) return { ok: false, status: "ENGINE_COMPLETION_BASELINE_FINGERPRINT_MISSING" };
  if (!baselineProvenanceMatches(workspacePath, baselineFingerprint)) return { ok: false, status: "ENGINE_COMPLETION_BASELINE_PROVENANCE_MISMATCH" };
  try {
    const owner = requiresOwnerBaseline(workspacePath)
      ? await captureOwnerBaseline(workspacePath) : null;
    const [worktree, headResult, diffCheck] = owner ? [
      { fingerprint: owner.worktreeFingerprint, statusHash: owner.statusHash, untrackedCount: owner.untrackedCount },
      { ok: true, stdout: owner.head },
      { ok: owner.diffCheckOk, stdout: "", stderr: "", exitCode: owner.diffCheckOk ? 0 : 1 },
    ] : await Promise.all([
      captureGitWorktreeFingerprint(workspacePath),
      runSupervisedCommand(workspacePath, "git", ["rev-parse", "HEAD"], 30000, 1024 * 1024),
      runSupervisedCommand(workspacePath, "git", ["diff", "--check"], 30000, 4 * 1024 * 1024),
    ]);
    if (!worktree.fingerprint) {
      return { ok: false, status: "ENGINE_COMPLETION_WORKTREE_FINGERPRINT_UNVERIFIED", untracked_count: worktree.untrackedCount };
    }
    const mutationPolicy = task.mutation_policy === "read_only" ? "read_only" : "write_allowed";
    const workspaceStateMatchesBaseline = worktree.fingerprint === baselineFingerprint;
    if (requiresEngineCompletionBaselineMatch(task) && !workspaceStateMatchesBaseline) {
      return { ok: false, status: "ENGINE_COMPLETION_WORKTREE_DRIFT", mutation_policy: mutationPolicy, baseline_worktree_fingerprint: baselineFingerprint, current_worktree_fingerprint: worktree.fingerprint, current_status_hash: worktree.statusHash, untracked_count: worktree.untrackedCount };
    }
    const head = headResult.ok === true ? headResult.stdout.trim() : "";
    if (!/^[a-f0-9]{40}$/i.test(head)) return { ok: false, status: "ENGINE_COMPLETION_HEAD_UNVERIFIED" };
    const initialHead = typeof task.initial_head === "string" ? task.initial_head.trim() : "";
    if (task.git_commit_policy === "forbidden" && /^[a-f0-9]{40}$/i.test(initialHead) && head !== initialHead) {
      return { ok: false, status: "ENGINE_COMPLETION_FORBIDDEN_GIT_COMMIT", initial_head: initialHead, current_head: head, git_commit_policy: "forbidden" };
    }
    if (diffCheck.ok !== true || diffCheck.stdout.trim().length > 0 || diffCheck.stderr.trim().length > 0) {
      return { ok: false, status: "ENGINE_COMPLETION_GIT_DIFF_CHECK_FAILED", exit_code: diffCheck.exitCode, stdout: diffCheck.stdout.slice(0, 8000), stderr: diffCheck.stderr.slice(0, 8000) };
    }

    const applicability = await discoverBehavioralVerificationApplicability(workspacePath, task);
    const runtimeVerification = await verifyReuseFirstRuntime(workspacePath, applicability);
    if (applicability.required === true && runtimeVerification.required === true && runtimeVerification.ok !== true) {
      return {
        ok: false,
        status: "ENGINE_COMPLETION_RUNTIME_NOT_READY",
        applicability,
        runtime_verification: runtimeVerification,
        reason: "applicable UI verification requires the existing managed runtime to be healthy; completion verifier never restarts it automatically",
      };
    }
    if (applicability.required === true && applicability.discovered_runners.length === 0) {
      return {
        ok: false,
        status: "ENGINE_COMPLETION_BEHAVIORAL_RUNNER_MISSING",
        applicability,
        reason: "user-observable changes were detected but no repository-local behavioral runner was discoverable",
      };
    }
    const behavioralEvidence = applicability.required === true
      ? await discoverBehavioralVisualEvidence(workspacePath, task, applicability)
      : { ok: true, status: "ENGINE_COMPLETION_BEHAVIORAL_NOT_APPLICABLE" };
    if (applicability.required === true && behavioralEvidence.ok !== true) {
      return {
        ok: false,
        status: "ENGINE_COMPLETION_BEHAVIORAL_EVIDENCE_REQUIRED",
        applicability,
        behavioral_evidence: behavioralEvidence,
        reason: "user-observable changes require a fresh central visual-artifact run produced during this engine task",
      };
    }

    const gateNames = await discoverCompletionGateNames(workspacePath);
    const gateResults: Record<string, unknown>[] = [];
    for (const checkName of gateNames) {
      const startedAt = Date.now();
      try {
        const result = await executeNamedCheck(policy, baseDir, workspacePath, checkName);
        gateResults.push({ ...result, duration_wrapper_ms: Date.now() - startedAt });
      } catch (error) {
        gateResults.push({ ok: false, check_name: checkName, error: error instanceof Error ? error.message : String(error), duration_wrapper_ms: Date.now() - startedAt });
      }
    }
    const failedGates = gateResults.filter((result) => result.ok !== true);
    if (failedGates.length > 0) {
      return { ok: false, status: "ENGINE_COMPLETION_DETERMINISTIC_GATE_FAILED", gate_names: gateNames, failed_gate_names: failedGates.map((result) => String(result.check_name ?? "unknown")), gate_results: gateResults };
    }
    return {
      ok: true,
      status: "ENGINE_COMPLETION_FACTS_AND_GATES_VERIFIED",
      mutation_policy: mutationPolicy,
      workspace_state_matches_baseline: workspaceStateMatchesBaseline,
      workspace_changes_allowed: mutationPolicy === "write_allowed",
      baseline_worktree_fingerprint: baselineFingerprint,
      current_worktree_fingerprint: worktree.fingerprint,
      initial_head: task.initial_head ?? null,
      current_head: head,
      git_diff_check: "PASS",
      gate_names: gateNames,
      gate_results: gateResults,
      applicability,
      runtime_verification: runtimeVerification,
      behavioral_evidence: behavioralEvidence,
      behavioral_verification: applicability.required ? "VERIFIED" : "NOT_APPLICABLE",
      visual_artifacts: applicability.required ? "VERIFIED" : "NOT_APPLICABLE",
    };
  } catch (error) {
    return { ok: false, status: "ENGINE_COMPLETION_VERIFICATION_EXCEPTION", error: error instanceof Error ? error.message : String(error) };
  }
}

type RuntimeVerification = {
  ok: boolean;
  required: boolean;
  status: string;
  policy: "reuse_existing_first";
  probes: Record<string, unknown>[];
};

async function verifyReuseFirstRuntime(workspacePath: string, applicability: BehavioralApplicability): Promise<RuntimeVerification> {
  if (!applicability.required || applicability.expected_platforms.length === 0) {
    return { ok: true, required: false, status: "ENGINE_RUNTIME_NOT_APPLICABLE", policy: "reuse_existing_first", probes: [] };
  }

  const probes: Record<string, unknown>[] = [];
  let required = false;

  if (applicability.expected_platforms.includes("web") && await readableFile(path.join(workspacePath, "public", "index.php"))) {
    required = true;
    const stateDir = path.join(workspacePath, ".console-mcp");
    let stateFiles: string[] = [];
    try {
      stateFiles = (await readdir(stateDir)).filter((name) => /^local-php-server-\d+\.json$/i.test(name)).sort();
    } catch {}
    if (stateFiles.length === 0) {
      probes.push({ ok: false, runtime: "symfony_php", status: "MANAGED_RUNTIME_STATE_MISSING", state_dir: stateDir });
    } else {
      for (const stateFile of stateFiles) {
        const statePath = path.join(stateDir, stateFile);
        try {
          const state = JSON.parse(await readFile(statePath, "utf8")) as Record<string, unknown>;
          const host = typeof state.host === "string" ? state.host : "127.0.0.1";
          const port = typeof state.port === "number" ? state.port : null;
          const healthPath = typeof state.healthPath === "string" ? state.healthPath : "/";
          if (port === null) {
            probes.push({ ok: false, runtime: "symfony_php", status: "MANAGED_RUNTIME_STATE_INVALID", state_path: statePath });
            continue;
          }
          const probe = await probeEngineRuntimeUrl(`http://${host}:${port}${healthPath}`, 3000);
          probes.push({ ...probe, runtime: "symfony_php", state_path: statePath, port, host, health_path: healthPath });
        } catch (error) {
          probes.push({ ok: false, runtime: "symfony_php", status: "MANAGED_RUNTIME_STATE_INVALID", state_path: statePath, error: error instanceof Error ? error.message : String(error) });
        }
      }
    }
  }

  if ((applicability.expected_platforms.includes("android") || applicability.expected_platforms.includes("ios"))
      && await readableFile(path.join(workspacePath, "mobile-edge", "package.json"))) {
    required = true;
    const statePath = path.join(workspacePath, "mobile-edge", ".console-mcp", "mobile-edge-server.json");
    try {
      const state = JSON.parse(await readFile(statePath, "utf8")) as Record<string, unknown>;
      const healthUrl = typeof state.healthUrl === "string"
        ? state.healthUrl
        : typeof state.port === "number" ? `http://127.0.0.1:${state.port}/health` : null;
      if (!healthUrl) {
        probes.push({ ok: false, runtime: "mobile_edge", status: "MANAGED_RUNTIME_STATE_INVALID", state_path: statePath });
      } else {
        const probe = await probeEngineRuntimeUrl(healthUrl, 3000);
        probes.push({ ...probe, runtime: "mobile_edge", state_path: statePath, health_url: healthUrl });
      }
    } catch (error) {
      probes.push({ ok: false, runtime: "mobile_edge", status: "MANAGED_RUNTIME_STATE_MISSING", state_path: statePath, error: error instanceof Error ? error.message : String(error) });
    }
  }

  if (!required) {
    return { ok: true, required: false, status: "ENGINE_RUNTIME_MANAGED_PROBE_NOT_DECLARED", policy: "reuse_existing_first", probes };
  }
  const ok = probes.length > 0 && probes.every((probe) => probe.ok === true);
  return {
    ok,
    required: true,
    status: ok ? "ENGINE_RUNTIME_REUSE_VERIFIED" : "ENGINE_RUNTIME_REUSE_NOT_READY",
    policy: "reuse_existing_first",
    probes,
  };
}

function probeEngineRuntimeUrl(url: string, timeoutMs: number): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    const req = httpRequest(url, { method: "GET", timeout: timeoutMs, headers: { Accept: "application/json,text/html,text/plain,*/*;q=0.5", "User-Agent": "console-mcp-engine-runtime-probe/1.0" } }, (res) => {
      const statusCode = res.statusCode ?? null;
      res.resume();
      res.on("end", () => resolve({
        ok: statusCode !== null && statusCode >= 200 && statusCode < 500,
        status: statusCode !== null && statusCode >= 200 && statusCode < 500 ? "RUNTIME_HTTP_REACHABLE" : "RUNTIME_HTTP_UNHEALTHY",
        url,
        status_code: statusCode,
      }));
    });
    req.on("timeout", () => req.destroy(new Error(`Runtime probe timed out after ${timeoutMs} ms.`)));
    req.on("error", (error) => resolve({ ok: false, status: "RUNTIME_HTTP_UNREACHABLE", url, status_code: null, error: error instanceof Error ? error.message : String(error) }));
    req.end();
  });
}

type BehavioralApplicability = {
  required: boolean;
  surface: "none" | "web_ui" | "mobile_ui" | "mixed";
  changed_files: string[];
  matched_files: string[];
  reasons: string[];
  discovered_runners: string[];
  expected_platforms: Array<"web" | "android" | "ios">;
};

async function discoverBehavioralVerificationApplicability(workspacePath: string, task: Record<string, unknown>): Promise<BehavioralApplicability> {
  const initialHead = stringField(task, "initial_head");
  const changed = new Set<string>();
  const commands: string[][] = [
    ["diff", "--name-only", "--", "."],
    ["ls-files", "--others", "--exclude-standard"],
  ];
  if (initialHead && /^[a-f0-9]{40}$/i.test(initialHead)) {
    commands.push(["diff", "--name-only", `${initialHead}..HEAD`, "--", "."]);
  }
  for (const args of commands) {
    const result = await runSupervisedCommand(workspacePath, "git", args, 30000, 4 * 1024 * 1024);
    if (result.ok !== true) continue;
    for (const line of result.stdout.split(/\r?\n/)) {
      const normalized = line.trim().replaceAll("\\", "/");
      if (normalized) changed.add(normalized);
    }
  }

  const changedFiles = [...changed].sort();
  const webPatterns = [
    /(^|\/)templates\//i,
    /(^|\/)assets\//i,
    /(^|\/)public\//i,
    /(^|\/)src\/Controller\//i,
    /(^|\/)src\/Form\//i,
    /(^|\/)(?:frontend|ui|browser|stimulus)\//i,
    /\.(?:twig|html?|css|scss|sass|jsx|tsx)$/i,
  ];
  const androidPatterns = [/(^|\/)client\/android\//i, /(^|\/)android\//i, /\.kt$/i];
  const iosPatterns = [/(^|\/)client\/ios\//i, /(^|\/)ios\//i, /\.swift$/i];
  const ignoredPatterns = [/(^|\/)docs?\//i, /(^|\/)var\//i, /(^|\/)vendor\//i, /(^|\/)node_modules\//i, /(^|\/)tests?\/Fixtures\//i, /(?:^|\/)README(?:\.|$)/i];

  const relevantFiles = changedFiles.filter((file) => !ignoredPatterns.some((pattern) => pattern.test(file)));
  const webFiles = relevantFiles.filter((file) => webPatterns.some((pattern) => pattern.test(file)));
  const androidFiles = relevantFiles.filter((file) => androidPatterns.some((pattern) => pattern.test(file)));
  const iosFiles = relevantFiles.filter((file) => iosPatterns.some((pattern) => pattern.test(file)));
  const matchedFiles = [...new Set([...webFiles, ...androidFiles, ...iosFiles])].sort();
  const expectedPlatforms: Array<"web" | "android" | "ios"> = [];
  if (webFiles.length > 0) expectedPlatforms.push("web");
  if (androidFiles.length > 0) expectedPlatforms.push("android");
  if (iosFiles.length > 0) expectedPlatforms.push("ios");
  const surface: BehavioralApplicability["surface"] = expectedPlatforms.length === 0
    ? "none"
    : expectedPlatforms.length > 1
      ? "mixed"
      : expectedPlatforms[0] === "web" ? "web_ui" : "mobile_ui";
  const runners = await discoverBehavioralRunners(workspacePath, expectedPlatforms);
  return {
    required: matchedFiles.length > 0,
    surface,
    changed_files: changedFiles,
    matched_files: matchedFiles,
    reasons: [
      ...(webFiles.length > 0 ? [`web_ui_files:${webFiles.length}`] : []),
      ...(androidFiles.length > 0 ? [`android_ui_files:${androidFiles.length}`] : []),
      ...(iosFiles.length > 0 ? [`ios_ui_files:${iosFiles.length}`] : []),
    ],
    discovered_runners: runners,
    expected_platforms: expectedPlatforms,
  };
}

async function discoverBehavioralRunners(workspacePath: string, expectedPlatforms: Array<"web" | "android" | "ios">): Promise<string[]> {
  const runners = new Set<string>();
  try {
    const packageJson = JSON.parse(await readFile(path.join(workspacePath, "package.json"), "utf8")) as { scripts?: Record<string, unknown> };
    for (const [name, command] of Object.entries(packageJson.scripts ?? {})) {
      if (typeof command !== "string") continue;
      if (/(playwright|e2e|browser|ui|behavior)/i.test(`${name} ${command}`)) runners.add(`npm:${name}`);
    }
  } catch {}
  try {
    const composerJson = JSON.parse(await readFile(path.join(workspacePath, "composer.json"), "utf8")) as { scripts?: Record<string, unknown>; require?: Record<string, unknown>; "require-dev"?: Record<string, unknown> };
    for (const [name, command] of Object.entries(composerJson.scripts ?? {})) {
      const text = typeof command === "string" ? command : JSON.stringify(command);
      if (/(panther|e2e|browser|ui|behavior)/i.test(`${name} ${text}`)) runners.add(`composer:${name}`);
    }
    const packages = { ...(composerJson.require ?? {}), ...(composerJson["require-dev"] ?? {}) };
    if ("symfony/panther" in packages) runners.add("composer:symfony-panther");
  } catch {}

  const knownScripts: Array<["web" | "android" | "ios", string]> = [
    ["android", "tool/android-test-access.ps1"],
    ["android", "tool/android-ui-login.ps1"],
    ["android", "tool/android-design-refresh.ps1"],
    ["ios", "tool/ios-ui-test.ps1"],
    ["web", "playwright.config.ts"],
    ["web", "playwright.config.js"],
  ];
  for (const [platform, relativePath] of knownScripts) {
    if (!expectedPlatforms.includes(platform)) continue;
    if (await readableFile(path.join(workspacePath, relativePath))) runners.add(`file:${relativePath}`);
  }
  return [...runners].sort();
}

async function discoverBehavioralVisualEvidence(workspacePath: string, task: Record<string, unknown>, applicability: BehavioralApplicability): Promise<Record<string, unknown>> {
  const component = path.win32.basename(workspacePath);
  const componentRoot = path.join(path.dirname(workspacePath), "var", component);
  const todayManifestPath = path.join(componentRoot, "today", "manifest.json");
  try {
    const today = JSON.parse(await readFile(todayManifestPath, "utf8")) as Record<string, unknown>;
    const target = typeof today.target === "string" ? today.target : null;
    if (!target) return { ok: false, status: "VISUAL_ARTIFACT_TODAY_TARGET_MISSING", today_manifest: todayManifestPath };
    const runDir = path.resolve(path.dirname(todayManifestPath), target);
    const relative = path.relative(componentRoot, runDir);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      return { ok: false, status: "VISUAL_ARTIFACT_TARGET_ESCAPES_COMPONENT_ROOT", today_manifest: todayManifestPath };
    }
    const runManifestPath = path.join(runDir, "manifest.json");
    const run = JSON.parse(await readFile(runManifestPath, "utf8")) as Record<string, unknown>;
    if (run.schema !== "visual-artifact-run-v1") {
      return { ok: false, status: "VISUAL_ARTIFACT_MANIFEST_SCHEMA_INVALID", run_manifest: runManifestPath };
    }
    const capturedAt = typeof run.captured_at === "string" ? Date.parse(run.captured_at) : Number.NaN;
    const taskCreatedAt = typeof task.created_at === "string" ? Date.parse(task.created_at) : Number.NaN;
    if (!Number.isFinite(capturedAt) || !Number.isFinite(taskCreatedAt) || capturedAt < taskCreatedAt) {
      return { ok: false, status: "VISUAL_ARTIFACT_NOT_FRESH_FOR_TASK", captured_at: run.captured_at ?? null, task_created_at: task.created_at ?? null, run_manifest: runManifestPath };
    }
    const platform = typeof run.platform === "string" ? run.platform : null;
    if (applicability.expected_platforms.length > 0 && (!platform || !applicability.expected_platforms.includes(platform as "web" | "android" | "ios"))) {
      return { ok: false, status: "VISUAL_ARTIFACT_PLATFORM_MISMATCH", platform, expected_platforms: applicability.expected_platforms, run_manifest: runManifestPath };
    }
    const producer = typeof run.producer === "string" ? run.producer : null;
    if (!producer || !["localhost-inspect", "playwright", "panther", "mobile-ui"].includes(producer)) {
      return { ok: false, status: "VISUAL_ARTIFACT_PRODUCER_UNVERIFIED", producer, run_manifest: runManifestPath };
    }
    const gallery = await resolveVisualGalleryReference(path.dirname(workspacePath), component);
    return {
      ok: true,
      status: "ENGINE_COMPLETION_BEHAVIORAL_VISUAL_EVIDENCE_FOUND",
      component,
      run_dir: runDir,
      run_manifest: runManifestPath,
      today_manifest: todayManifestPath,
      producer,
      platform,
      cohort: run.cohort ?? null,
      scenario: run.scenario ?? null,
      captured_at: run.captured_at ?? null,
      gallery_path: `/${encodeURIComponent(component)}/today`,
      gallery,
    };
  } catch (error) {
    return { ok: false, status: "VISUAL_ARTIFACT_EVIDENCE_NOT_FOUND", today_manifest: todayManifestPath, error: error instanceof Error ? error.message : String(error) };
  }
}

async function resolveVisualGalleryReference(workspaceRoot: string, component: string): Promise<Record<string, unknown>> {
  const statePath = path.join(workspaceRoot, "var", ".visual-gallery", "server.json");
  const relativePath = `/${encodeURIComponent(component)}/today`;
  try {
    const state = JSON.parse(await readFile(statePath, "utf8")) as Record<string, unknown>;
    const galleryUrl = typeof state.galleryUrl === "string" ? state.galleryUrl.replace(/\/$/, "") : null;
    if (!galleryUrl) {
      return { ok: false, status: "VISUAL_GALLERY_STATE_INVALID", state_path: statePath, path: relativePath };
    }
    const healthUrl = typeof state.healthUrl === "string" ? state.healthUrl : `${galleryUrl}/health`;
    const health = await probeEngineRuntimeUrl(healthUrl, 2000);
    return {
      ok: health.ok === true,
      status: health.ok === true ? "VISUAL_GALLERY_REACHABLE" : "VISUAL_GALLERY_UNREACHABLE",
      state_path: statePath,
      gallery_url: `${galleryUrl}${relativePath}`,
      root_url: `${galleryUrl}/`,
      path: relativePath,
      health,
    };
  } catch (error) {
    return {
      ok: false,
      status: "VISUAL_GALLERY_STATE_MISSING",
      state_path: statePath,
      path: relativePath,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function readableFile(filePath: string): Promise<boolean> {
  try {
    await readFile(filePath);
    return true;
  } catch {
    return false;
  }
}

async function discoverCompletionGateNames(workspacePath: string): Promise<string[]> {
  const gates: string[] = [];
  try {
    const packageJson = JSON.parse(await readFile(`${workspacePath}/package.json`, "utf8")) as { scripts?: Record<string, unknown> };
    const scripts = typeof packageJson.scripts === "object" && packageJson.scripts !== null ? packageJson.scripts : {};
    if (typeof scripts.typecheck === "string") gates.push("console_typecheck");
    if (typeof scripts.test === "string") gates.push("npm_test");
    if (typeof scripts.build === "string") gates.push("npm_build");
  } catch {}
  try {
    const composerJson = JSON.parse(await readFile(`${workspacePath}/composer.json`, "utf8")) as { scripts?: Record<string, unknown> };
    const scripts = typeof composerJson.scripts === "object" && composerJson.scripts !== null ? composerJson.scripts : {};
    gates.push("composer_validate");
    if ("qa" in scripts) gates.push("read_.package.composer.script.qa");
    else if ("test" in scripts) gates.push("read_.package.composer.script.test");
    else if ("phpstan" in scripts) gates.push("phpstan");
  } catch {}
  return [...new Set(gates)];
}

function buildDecisionDiagnostics(task: Record<string, unknown>): Record<string, unknown> {
  return {
    source: task.decision_source ?? null,
    confidence: task.decision_confidence ?? null,
    summary: task.decision_summary ?? null,
    signals: task.decision_signals ?? null,
    praise: task.decision_praise ?? null,
    correction: task.decision_correction ?? null,
    matched: task.decision_matched ?? null,
  };
}

const TRANSIENT_DRAFT_STATUSES = new Set([
  "COMPOSER_NOT_READY",
  "INPUT_NOT_FOUND",
  "COMPOSER_PREFLIGHT_NOT_READY",
  "COMPOSER_FOCUS_NOT_ACQUIRED",
  "INPUT_FOCUS_BLOCKED",
  "INPUT_DRAFT_TARGET_NOT_READY",
  "TARGET_ID_NOT_FOUND",
  "NEED_DEVTOOLS_WEBSOCKET",
]);

export function classifyEngineDraftRetry(result: Record<string, unknown>): { retryable: boolean; status: string | null } {
  const status = typeof result.status === "string" ? result.status : null;
  return { retryable: status !== null && TRANSIENT_DRAFT_STATUSES.has(status), status };
}

export function acceptWhitespaceEquivalentEngineDraft(drafted: Record<string, unknown>, ownership: Record<string, unknown>): Record<string, unknown> | null {
  if (drafted.mismatch_classification !== "whitespace_only") return null;
  if (ownership.ok !== true || ownership.ownership_classification !== "EXACT_EXPECTED") return null;
  const actualHash = stringField(ownership, "composer_text_hash");
  const actualLength = numberField(ownership, "composer_text_length");
  if (!actualHash || actualLength === null || actualLength <= 0) return null;
  return {
    ...drafted,
    ok: true,
    status: "ENGINE_DRAFT_WHITESPACE_EQUIVALENT_VERIFIED",
    retryable: false,
    draft_verification: "MATCH_WHITESPACE_EQUIVALENT",
    draft_hash: actualHash,
    draft_length: actualLength,
    whitespace_equivalent_ownership: ownership,
  };
}

async function waitForComposerOwnership(options: EngineBrowserCycleExecutorOptions, targetId: string, expectedText: string): Promise<Record<string, unknown>> {
  const attempts: Record<string, unknown>[] = [];
  const startedAt = Date.now();
  const maxAttempts = 8;
  const intervalMs = 400;
  const emptySettleMs = 2400;
  let lastOwnership: Record<string, unknown> | null = null;
  let consecutiveEmpty = 0;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const ownership = await inspectComposerOwnership({ ports: options.ports, targetId, expectedText, timeoutMs: options.timeoutMs });
    lastOwnership = ownership;
    const classification = stringField(ownership, "ownership_classification");
    consecutiveEmpty = classification === "EMPTY" ? consecutiveEmpty + 1 : 0;
    const elapsedMs = Date.now() - startedAt;
    attempts.push({ attempt, ok: ownership.ok === true, status: ownership.status ?? null, ownership_classification: classification, composer_text_length: ownership.composer_text_length ?? null, safe_to_attach: ownership.safe_to_attach === true, consecutive_empty: consecutiveEmpty, elapsed_ms: elapsedMs });
    if (ownership.ok === true && classification === "EXACT_EXPECTED") {
      return { ...ownership, ownership_attempts: attempts, ownership_attempt_count: attempt, ownership_elapsed_ms: elapsedMs };
    }
    if (ownership.ok === true && classification === "EMPTY" && consecutiveEmpty >= 3 && elapsedMs >= emptySettleMs) {
      return { ...ownership, ownership_attempts: attempts, ownership_attempt_count: attempt, ownership_elapsed_ms: elapsedMs };
    }
    if (attempt < maxAttempts) await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return {
    ...(lastOwnership ?? {}),
    ok: false,
    status: "COMPOSER_OWNERSHIP_NOT_READY",
    safe_to_attach: false,
    retryable: true,
    ownership_attempts: attempts,
    ownership_attempt_count: attempts.length,
    ownership_elapsed_ms: Date.now() - startedAt,
  };
}

async function attachEnginePromptFileWhenReady(options: EngineBrowserCycleExecutorOptions, targetId: string, filePath: string, fileSha256?: string, fileSizeBytes?: number): Promise<Record<string, unknown>> {
  const maxAttempts = 3;
  const attempts: Record<string, unknown>[] = [];
  let last: Record<string, unknown> = { ok: false, status: "ENGINE_ATTACHMENT_NOT_ATTEMPTED" };
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    last = await attachPromptFile({ ports: options.ports, targetId, filePath, fileSha256, fileSizeBytes, timeoutMs: options.timeoutMs, requireComposerScopedFileInput: true });
    const transportState = objectField(last, "prompt_transport_state") ?? {};
    const retryable = last.retryable === true || transportState.retryable === true;
    attempts.push({
      attempt,
      ok: last.ok === true,
      status: last.status ?? null,
      transport_status: transportState.status ?? null,
      attached: transportState.attached === true,
      confirmed: transportState.confirmed === true,
      retryable,
    });
    if (last.ok === true && transportState.confirmed === true) {
      return { ...last, attachment_attempts: attempts, attachment_attempt_count: attempt };
    }
    if (!retryable || attempt >= maxAttempts) break;
    await new Promise((resolve) => setTimeout(resolve, 750));
  }
  const transportState = objectField(last, "prompt_transport_state") ?? {};
  return {
    ...last,
    retryable: last.retryable === true || transportState.retryable === true,
    attachment_attempts: attempts,
    attachment_attempt_count: attempts.length,
  };
}

async function draftEngineInputWhenReady(options: EngineBrowserCycleExecutorOptions, targetId: string, draftText: string): Promise<Record<string, unknown>> {
  const maxAttempts = 5;
  const intervalMs = 400;
  const attempts: Record<string, unknown>[] = [];
  const startedAt = Date.now();
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const drafted = await draftBrowserSessionInput({ ports: options.ports, expectedTargetId: targetId, draftText, allowOverwrite: options.allowOverwrite, confirmDraft: true, timeoutMs: options.timeoutMs });
    const classification = classifyEngineDraftRetry(drafted);
    attempts.push({ attempt, ok: drafted.ok === true, status: classification.status, retryable: classification.retryable });
    if (drafted.ok === true) return { ...drafted, readiness_attempts: attempts, readiness_attempt_count: attempt, readiness_elapsed_ms: Date.now() - startedAt };
    if (!classification.retryable || attempt >= maxAttempts) return { ...drafted, retryable: classification.retryable, readiness_attempts: attempts, readiness_attempt_count: attempt, readiness_elapsed_ms: Date.now() - startedAt };
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  return { ok: false, status: "ENGINE_DRAFT_RETRY_EXHAUSTED", retryable: false, readiness_attempts: attempts, readiness_attempt_count: attempts.length, readiness_elapsed_ms: Date.now() - startedAt };
}

export function summarizeEngineCycleStageReceipt(result: Record<string, unknown>): Record<string, unknown> | null {
  const executed = typeof result.result === "object" && result.result !== null ? result.result as Record<string, unknown> : {};
  const source = objectField(executed, "drafted")
    ?? objectField(executed, "sent")
    ?? objectField(executed, "settled")
    ?? objectField(executed, "opened")
    ?? objectField(executed, "dispatched")
    ?? objectField(result, "drafted")
    ?? objectField(result, "sent")
    ?? objectField(result, "settled")
    ?? objectField(result, "opened")
    ?? objectField(result, "dispatched")
    ?? objectField(result, "ownership")
    ?? objectField(result, "attachment");
  const ownership = objectField(executed, "ownership")
    ?? objectField(result, "ownership")
    ?? objectField(executed, "ownership_after")
    ?? objectField(executed, "ownership_before");
  const attachment = objectField(executed, "attachment") ?? objectField(result, "attachment");
  const reasoning = objectField(executed, "reasoning") ?? objectField(result, "reasoning");
  const openedResult = objectField(result, "opened") ?? objectField(executed, "opened");
  const experience = objectField(executed, "experience") ?? objectField(result, "experience") ?? objectField(openedResult, "experience");
  const experienceBefore = objectField(experience, "before");
  const experienceAfter = objectField(experience, "after");
  const experienceMutation = objectField(experience, "mutation");
  const experienceTrustedClick = objectField(experience, "trusted_click");
  const experienceObservation = objectField(experience, "observation") ?? experienceAfter ?? experienceBefore;
  const preToggleComposerReset = objectField(openedResult, "pre_toggle_composer_reset");
  const composerPersistence = objectField(openedResult, "composer_persistence");
  const reasoningBefore = objectField(reasoning, "before");
  const reasoningAfter = objectField(reasoning, "after");
  const reasoningMutation = objectField(reasoning, "mutation");
  const readiness = objectField(executed, "readiness") ?? objectField(result, "readiness") ?? objectField(source, "readiness");
  const readinessClassification = objectField(readiness, "classification");
  const readinessPreflight = objectField(readiness, "preflight");
  const recovery = objectField(executed, "recovery") ?? objectField(result, "recovery");
  const recoveryVerification = objectField(executed, "recovery_verification") ?? objectField(result, "recovery_verification") ?? objectField(recovery, "verification");
  const temporaryChat = objectField(executed, "temporary_chat") ?? objectField(result, "temporary_chat") ?? objectField(source, "temporary_chat");
  const rateLimit = objectField(executed, "rate_limit") ?? objectField(result, "rate_limit");
  const rateLimitCooldown = objectField(rateLimit, "cooldown") ?? objectField(result, "rate_limit_cooldown");
  const transportState = objectField(attachment, "prompt_transport_state");
  const inputDiscovery = objectField(attachment, "input_discovery");
  const attachmentMetadataProbe = objectField(inputDiscovery, "metadata_probe");
  const attachmentPostSetProbe = objectField(inputDiscovery, "post_set_probe");
  const attachmentFailed = attachment !== null && attachment.ok !== true;
  if (!source && !ownership && !attachment && !reasoning && !readiness && !rateLimit && !rateLimitCooldown) return null;
  return {
    inner_status: attachmentFailed ? (attachment?.status ?? transportState?.status ?? null) : (source?.status ?? ownership?.status ?? attachment?.status ?? reasoning?.status ?? readiness?.status ?? null),
    retryable: source?.retryable === true || ownership?.retryable === true || transportState?.retryable === true || reasoning?.retryable === true || readiness?.retryable === true || readinessClassification?.retryable === true,
    attempt_count: source?.readiness_attempt_count ?? ownership?.ownership_attempt_count ?? null,
    elapsed_ms: source?.readiness_elapsed_ms ?? ownership?.ownership_elapsed_ms ?? null,
    target_id: source?.target_id ?? source?.expected_target_id ?? ownership?.target_id ?? readiness?.target_id ?? null,
    readiness_status: readiness?.status ?? null,
    readiness_retryable: readiness?.retryable === true,
    readiness_attempt_count: readiness?.attempt_count ?? null,
    readiness_elapsed_ms: readiness?.elapsed_ms ?? null,
    readiness_classification_status: readinessClassification?.status ?? null,
    readiness_classification_reason: readinessClassification?.reason ?? null,
    readiness_href: readinessPreflight?.href ?? null,
    readiness_temporary_chat: readinessPreflight?.temporary_chat ?? null,
    draft_verification: source?.draft_verification ?? null,
    mismatch_classification: source?.mismatch_classification ?? null,
    reason: source?.reason ?? source?.error ?? null,
    ownership_classification: ownership?.ownership_classification ?? null,
    composer_text_length: ownership?.composer_text_length ?? null,
    composer_text_hash: ownership?.composer_text_hash ?? null,
    expected_envelope_hash: ownership?.expected_text_hash ?? null,
    attachment_present: transportState?.attached === true,
    attachment_confirmed: transportState?.confirmed === true,
    attachment_hash: transportState?.sha256 ?? null,
    attachment_filename: transportState?.file_name ?? null,
    recovery_status: recovery?.status ?? null,
    recovery_ok: recovery?.ok === true,
    recovery_expected_existing_hash: recovery?.expected_existing_hash ?? null,
    recovery_current_existing_hash: recovery?.current_existing_hash ?? null,
    recovery_verification_classification: recoveryVerification?.ownership_classification ?? null,
    recovery_verification_hash: recoveryVerification?.composer_text_hash ?? null,
    reasoning_status: reasoning?.status ?? null,
    reasoning_ok: reasoning?.ok === true,
    reasoning_mutation_attempted: reasoning?.mutation_attempted === true,
    reasoning_before_status: reasoningBefore?.status ?? null,
    reasoning_after_status: reasoningAfter?.status ?? null,
    reasoning_mutation_status: reasoningMutation?.status ?? null,
    reasoning_mutation_picker_label: reasoningMutation?.picker_label ?? null,
    reasoning_mutation_control_sample: reasoningMutation?.control_sample ?? null,
    reasoning_observed_mode: reasoningAfter?.observed_mode ?? reasoningBefore?.observed_mode ?? null,
    reasoning_observed_effort: reasoningAfter?.observed_effort ?? reasoningBefore?.observed_effort ?? null,
    reasoning_observed_model_label: reasoningAfter?.observed_model_label ?? reasoningBefore?.observed_model_label ?? null,
    experience_status: experience?.status ?? null,
    experience_observed: experience?.observed_experience ?? experienceObservation?.observed_experience ?? null,
    experience_before_observed: experienceBefore?.observed_experience ?? null,
    experience_after_observed: experienceAfter?.observed_experience ?? null,
    experience_mutation_attempted: experience?.mutation_attempted === true,
    experience_mutation_status: experienceMutation?.status ?? null,
    experience_mutation_clicked_label: experienceMutation?.clicked_label ?? null,
    experience_mutation_click_x: experienceMutation?.click_center_x ?? null,
    experience_mutation_click_y: experienceMutation?.click_center_y ?? null,
    experience_mutation_cleared_composer_length: experienceMutation?.cleared_composer_length ?? null,
    experience_mutation_removed_storage_key_count: experienceMutation?.removed_storage_key_count ?? null,
    experience_trusted_activation_status: experienceTrustedClick?.status ?? null,
    experience_trusted_activation_ok: experienceTrustedClick?.ok === true,
    experience_trusted_move_status: objectField(experienceTrustedClick, "moved")?.status ?? null,
    experience_trusted_press_status: objectField(experienceTrustedClick, "pressed")?.status ?? null,
    experience_trusted_release_status: objectField(experienceTrustedClick, "released")?.status ?? null,
    experience_trusted_space_down_status: objectField(experienceTrustedClick, "key_down")?.status ?? null,
    experience_trusted_space_up_status: objectField(experienceTrustedClick, "key_up")?.status ?? null,
    experience_fresh_root: experienceObservation?.fresh_root ?? null,
    experience_chat_active: experienceObservation?.chat_active ?? null,
    experience_work_active: experienceObservation?.work_active ?? null,
    experience_control_sample: experienceObservation?.control_sample ?? null,
    pre_toggle_reset_status: preToggleComposerReset?.status ?? null,
    pre_toggle_reset_ok: preToggleComposerReset?.ok === true,
    pre_toggle_reset_composer_text_length: preToggleComposerReset?.composer_text_length ?? null,
    composer_persistence_status: composerPersistence?.status ?? null,
    composer_persistence_ok: composerPersistence?.ok === true,
    composer_persistence_text_length: composerPersistence?.composer_text_length ?? null,
    temporary_chat_status: temporaryChat?.status ?? null,
    temporary_chat_candidate_count: temporaryChat?.candidate_count ?? null,
    temporary_chat_control_samples: temporaryChat?.control_samples ?? null,
    rate_limit_status: rateLimit?.status ?? (rateLimitCooldown ? "ENGINE_RATE_LIMIT_COOLDOWN_ACTIVE" : null),
    rate_limit_detected: rateLimit?.detected === true || rateLimitCooldown !== null,
    rate_limit_attempt: rateLimitCooldown?.attempt ?? null,
    rate_limit_retry_after_ms: rateLimitCooldown?.retry_after_ms ?? null,
    rate_limit_cooldown_until: rateLimitCooldown?.cooldown_until ?? null,
    rate_limit_remaining_ms: rateLimitCooldown?.remaining_ms ?? null,
    rate_limit_dismissed: rateLimitCooldown?.dismissed === true,
  };
}

function objectField(source: Record<string, unknown> | null, key: string): Record<string, unknown> | null {
  const value = source?.[key];
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

async function executeChatBindStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const opened = await openEngineChatPage(options, stringField(context.task, "chat_id"));
  if (opened.ok !== true) return { ok: false, stage: "chat_bind", status: "ENGINE_CYCLE_STAGE_BLOCKED", opened };
  const bound = await bindEngineChatSession(context.paths, context.taskId, opened);
  return { ok: bound.ok === true, stage: "chat_bind", result: bound, next_action: "wait for stable composer readiness" };
}

async function executeComposerPreflightStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  let targetId = stringField(context.task, "target_id");
  if (!targetId) return bindingRequired("composer_preflight", context);
  let experience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId, timeoutMs: options.timeoutMs });
  if (experience.ok !== true) return { ok: false, stage: "composer_preflight", status: "ENGINE_CYCLE_STAGE_BLOCKED", experience, next_action: "rebind only to a verified normal Chat target; authenticated or composer-visible surfaces are insufficient" };
  let readiness = await waitForComposerReady({ ports: options.ports, targetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: options.maxWaitMs ?? 15000, pollMs: options.pollMs ?? 400, minStableSamples: 2 });
  if (readiness.ok !== true && readiness.retryable === true) {
    const reopened = await openEngineChatPage(options, stringField(context.task, "chat_id"));
    if (reopened.ok === true) {
      const rebound = await bindEngineChatSession(context.paths, context.taskId, reopened);
      const reboundTargetId = stringField(rebound, "target_id");
      if (rebound.ok !== true || !reboundTargetId) return { ok: false, stage: "composer_preflight",
        status: "ENGINE_CYCLE_STAGE_BLOCKED", reopened, rebound, next_action: "resolve rejected binding before continuing" };
      targetId = reboundTargetId;
      experience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId, timeoutMs: options.timeoutMs });
      if (experience.ok !== true) return { ok: false, stage: "composer_preflight", status: "ENGINE_CYCLE_STAGE_BLOCKED", experience, reopened, rebound, next_action: "rebind only to a verified normal Chat target; do not continue through Work or unknown experience" };
      readiness = await waitForComposerReady({ ports: options.ports, targetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: options.maxWaitMs ?? 15000, pollMs: options.pollMs ?? 400, minStableSamples: 2 });
    }
  }
  if (readiness.ok !== true) {
    const rateLimit = await handleEngineRateLimit(options, context, targetId);
    if (rateLimit.detected === true) return { ok: false, stage: "composer_preflight", status: "ENGINE_CYCLE_STAGE_NOT_READY", readiness, experience, rate_limit: rateLimit, next_action: "wait for durable rate-limit cooldown; then resume the same task" };
    const classification = typeof readiness.classification === "object" && readiness.classification !== null ? readiness.classification as Record<string, unknown> : {};
    return { ok: false, stage: "composer_preflight", status: classification.terminal === true ? "ENGINE_CYCLE_STAGE_BLOCKED" : "ENGINE_CYCLE_STAGE_NOT_READY", readiness, experience, next_action: classification.terminal === true ? "resolve authentication or non-rate-limit overlay" : "retry after ChatGPT composer hydration" };
  }
  await clearEngineRateLimitCooldown(context.paths, context.taskId);
  const recorded = await recordEngineComposerPreflight(context.paths, context.taskId, { ...readiness, experience });
  return { ok: recorded.ok === true, stage: "composer_preflight", result: recorded, readiness, experience, next_action: "draft phase prompt" };
}

async function executePromptDraftStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const built = await buildEnginePhasePrompt(context.paths, context.taskId);
  if (built.ok !== true) return built;
  let targetId = stringField(context.task, "target_id");
  if (!targetId) return bindingRequired("prompt_draft", context);
  let experience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId, timeoutMs: options.timeoutMs });
  if (experience.ok !== true) return { ok: false, stage: "prompt_draft", status: "ENGINE_CYCLE_STAGE_BLOCKED", experience, next_action: "normal Chat experience was not confirmed before prompt mutation" };
  const initialPrompt = stringField(context.task, "chat_id") === null;
  let finalReadiness = await waitForComposerReady({ ports: options.ports, targetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: Math.min(options.maxWaitMs ?? 5000, 5000), pollMs: 250, minStableSamples: 1 });
  if (finalReadiness.ok !== true) {
    const rateLimit = await handleEngineRateLimit(options, context, targetId);
    if (rateLimit.detected === true) return { ok: false, stage: "prompt_draft", status: "ENGINE_CYCLE_STAGE_NOT_READY", readiness: finalReadiness, rate_limit: rateLimit, next_action: "wait for durable rate-limit cooldown; preserve current draft state" };
    return { ok: false, stage: "prompt_draft", status: finalReadiness.retryable === true ? "ENGINE_CYCLE_STAGE_NOT_READY" : "ENGINE_CYCLE_STAGE_BLOCKED", readiness: finalReadiness, next_action: "revalidate composer before mutation" };
  }
  const envelope = String(built.prompt);
  let ownershipBefore = await waitForComposerOwnership(options, targetId, envelope);
  let recovery: Record<string, unknown> | null = null;
  if (ownershipBefore.ok !== true || ownershipBefore.safe_to_attach !== true) {
    const recoverableHash = stringField(ownershipBefore, "composer_text_hash");
    const recoverableClass = stringField(ownershipBefore, "ownership_classification");
    const readinessPreflight = objectField(finalReadiness, "preflight") ?? {};
    const targetInactive = readinessPreflight.has_focus === false
      || readinessPreflight.hidden === true
      || (typeof readinessPreflight.visibility_state === "string" && readinessPreflight.visibility_state !== "visible");
    const recoverableOwnership = recoverableClass === "FOREIGN_TEXT" || recoverableClass === "OWN_PARTIAL_PREFIX";
    const currentTaskUrl = stringField(context.task, "current_url");
    const freshEngineRootTarget = stringField(context.task, "chat_id") === null
      && currentTaskUrl !== null
      && currentTaskUrl.startsWith("https://chatgpt.com/")
      && numberField(readinessPreflight, "message_count") === 0;
    const recoveryAllowed = recoverableHash !== null
      && recoverableOwnership
      && (options.recoverComposer === true || targetInactive || freshEngineRootTarget);
    if (!recoveryAllowed) {
      return {
        ok: false,
        stage: "prompt_draft",
        status: "ENGINE_CYCLE_STAGE_BLOCKED",
        ownership: ownershipBefore,
        target_inactive: targetInactive,
        next_action: "preserve focused composer; retry with --recover-composer for hash-guarded compare-and-replace",
      };
    }
    recovery = await draftBrowserSessionInput({ ports: options.ports, expectedTargetId: targetId, draftText: envelope, allowOverwrite: true, expectedExistingHash: recoverableHash, confirmDraft: true, timeoutMs: options.timeoutMs });
    if (recovery.ok !== true) {
      const recoveryVerification = await waitForComposerOwnership(options, targetId, envelope);
      if (recoveryVerification.ok !== true || recoveryVerification.ownership_classification !== "EXACT_EXPECTED") {
        return { ok: false, stage: "prompt_draft", status: "ENGINE_CYCLE_STAGE_BLOCKED", ownership: ownershipBefore, recovery, recovery_verification: recoveryVerification, next_action: "composer recovery remained unverified; inspect recovery receipt before retry" };
      }
      recovery = { ...recovery, ok: true, status: "COMPOSER_RECOVERY_VERIFIED_AFTER_AMBIGUOUS_WRITE", verification: recoveryVerification };
    }
  }
  const attachmentPath = stringField(built, "prompt_attachment_path");
  let attachment = attachmentPath
    ? await attachEnginePromptFileWhenReady(options, targetId, attachmentPath, stringField(built, "execution_specification_hash") ?? undefined, numberField(built, "execution_specification_length") ?? undefined)
    : null;
  if (attachmentPath && attachment?.ok !== true) {
    const firstTransportState = objectField(attachment ?? {}, "prompt_transport_state") ?? {};
    const firstAttachmentStatus = stringField(attachment ?? {}, "status") ?? stringField(firstTransportState, "status");
    const staleTarget = firstAttachmentStatus === "CHATGPT_ATTACHMENT_TARGET_NOT_READY" || firstAttachmentStatus === "FILE_ATTACHMENT_TARGET_NOT_READY";
    if (staleTarget) {
      const reopened = await openEngineChatPage(options, stringField(context.task, "chat_id"));
      if (reopened.ok === true) {
        const rebound = await bindEngineChatSession(context.paths, context.taskId, reopened);
        const reboundTargetId = stringField(rebound, "target_id");
        if (rebound.ok !== true || !reboundTargetId) return { ok: false, stage: "prompt_draft",
          status: "ENGINE_CYCLE_STAGE_BLOCKED", reopened, rebound, next_action: "resolve rejected binding before attaching or drafting" };
        if (reboundTargetId) {
          targetId = reboundTargetId;
          experience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId, timeoutMs: options.timeoutMs });
          if (experience.ok !== true) return { ok: false, stage: "prompt_draft", status: "ENGINE_CYCLE_STAGE_BLOCKED", experience, rebound, next_action: "rebound target is not verified normal Chat; do not attach or mutate composer" };
          finalReadiness = await waitForComposerReady({ ports: options.ports, targetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: Math.min(options.maxWaitMs ?? 5000, 5000), pollMs: 250, minStableSamples: 1 });
          ownershipBefore = finalReadiness.ok === true ? await waitForComposerOwnership(options, targetId, envelope) : ownershipBefore;
          if (finalReadiness.ok === true && ownershipBefore.ok === true && ownershipBefore.safe_to_attach === true) {
            attachment = await attachEnginePromptFileWhenReady(options, targetId, attachmentPath, stringField(built, "execution_specification_hash") ?? undefined, numberField(built, "execution_specification_length") ?? undefined);
          }
        }
      }
    }
  }
  if (attachmentPath && attachment?.ok !== true) {
    const transportState = objectField(attachment ?? {}, "prompt_transport_state") ?? {};
    const retryable = attachment?.retryable === true || transportState.retryable === true;
    return {
      ok: false,
      stage: "prompt_draft",
      status: retryable ? "ENGINE_CYCLE_STAGE_NOT_READY" : "ENGINE_CYCLE_STAGE_BLOCKED",
      ownership: ownershipBefore,
      attachment,
      next_action: retryable
        ? "retry the same prompt_draft after attachment confirmation settles; preserve the exact attachment identity"
        : "inspect non-retryable prompt attachment failure before continuing",
    };
  }
  let drafted = ownershipBefore.draft_already_present === true
    ? {
        ok: true,
        status: "ENGINE_DRAFT_ALREADY_PRESENT",
        retryable: false,
        draft_verification: "MATCH",
        draft_hash: ownershipBefore.composer_text_hash ?? ownershipBefore.expected_text_hash,
        draft_length: ownershipBefore.composer_text_length ?? ownershipBefore.expected_text_length,
        target_id: targetId,
        readiness_attempt_count: 0,
        readiness_elapsed_ms: 0,
      }
    : attachmentPath
      ? await draftInputWithSettleRetry({ ports: options.ports, targetId, prompt: envelope, timeoutMs: options.timeoutMs }, 5, 400)
      : await draftEngineInputWhenReady(options, targetId, envelope);
  if (drafted.ok !== true && drafted.mismatch_classification === "whitespace_only") {
    const whitespaceOwnership = await waitForComposerOwnership(options, targetId, envelope);
    drafted = acceptWhitespaceEquivalentEngineDraft(drafted, whitespaceOwnership) ?? drafted;
  }
  if (drafted.ok !== true) {
    return { ok: false, stage: "prompt_draft", status: "ENGINE_CYCLE_STAGE_BLOCKED", ownership: ownershipBefore, drafted, attachment, next_action: attachmentPath ? "preserve confirmed attachment; retry short envelope draft after composer settles" : "draft phase prompt before continuing" };
  }
  const ownershipAfter = await waitForComposerOwnership(options, targetId, envelope);
  if (ownershipAfter.ok !== true || ownershipAfter.ownership_classification !== "EXACT_EXPECTED") {
    return { ok: false, stage: "prompt_draft", status: "ENGINE_CYCLE_STAGE_BLOCKED", ownership: ownershipAfter, drafted, attachment, next_action: "preserve drafted envelope and confirmed attachment; inspect post-attachment composer mutation" };
  }
  const reasoning = await enforceChatGptReasoning({
    ports: options.ports,
    targetId,
    timeoutMs: options.timeoutMs,
    requirement: {
      mode: "thinking",
      model: initialPrompt ? (options.initialReasoningModel ?? "gpt-5.5") : (options.continuationReasoningModel ?? "gpt-5.5"),
      minimumEffort: initialPrompt ? (options.initialReasoningEffort ?? "medium") : (options.continuationReasoningEffort ?? "medium"),
      enforcement: options.reasoningEnforcement ?? "observe",
    },
  });
  const recorded = await recordEnginePromptDraft(context.paths, context.taskId, { ...drafted, ownership_before: ownershipBefore, ownership_after: ownershipAfter, recovery, attachment, reasoning, reasoning_warning: reasoning.ok === true ? null : reasoning.status ?? "CHATGPT_REASONING_UNVERIFIED_BEFORE_SUBMIT", prompt_transport: built.prompt_transport ?? "INLINE_TEXT", prompt_hash: built.prompt_hash, prompt_path: built.prompt_path });
  return { ok: recorded.ok === true, stage: "prompt_draft", result: recorded, next_action: "submit phase prompt" };
}

async function executePromptSubmitStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const targetId = stringField(context.task, "target_id");
  if (!targetId) return bindingRequired("prompt_submit", context);
  let submitReadiness = await waitForComposerReady({ ports: options.ports, targetId, mode: "submit", timeoutMs: options.timeoutMs, maxWaitMs: Math.min(options.maxWaitMs ?? 15000, 15000), pollMs: options.pollMs ?? 400, minStableSamples: 2 });
  let storageQuotaRecovery: Record<string, unknown> | null = null;
  if (submitReadiness.ok !== true) {
    storageQuotaRecovery = await dismissChatGptStorageQuotaDialog({ ports: options.ports, targetId, timeoutMs: Math.min(options.timeoutMs, 10000) });
    if (storageQuotaRecovery.dismissed === true) {
      submitReadiness = await waitForComposerReady({ ports: options.ports, targetId, mode: "submit", timeoutMs: options.timeoutMs, maxWaitMs: Math.min(options.maxWaitMs ?? 15000, 15000), pollMs: options.pollMs ?? 400, minStableSamples: 2 });
    }
  }
  if (submitReadiness.ok !== true) {
    const rateLimit = await handleEngineRateLimit(options, context, targetId);
    if (rateLimit.detected === true) return { ok: false, stage: "prompt_submit", status: "ENGINE_CYCLE_STAGE_NOT_READY", readiness: submitReadiness, rate_limit: rateLimit, next_action: "wait for durable rate-limit cooldown; do not redraft or resubmit" };
    const classification = typeof submitReadiness.classification === "object" && submitReadiness.classification !== null ? submitReadiness.classification as Record<string, unknown> : {};
    const classificationStatus = stringField(classification, "status");
    const classificationReason = stringField(classification, "reason");
    const preSubmitRebindSafe = context.task.submitted_at == null
      && context.task.answer_captured_at == null
      && context.task.decision_recorded_at == null
      && context.task.reply_back_sent_at == null
      && stringField(context.task, "chat_id") === null
      && (classificationStatus === "COMPOSER_READINESS_WRONG_SURFACE" || classificationReason === "chatgpt_surface_not_ready");
    if (preSubmitRebindSafe) {
      const reset = await resetEngineTaskForPreSubmitReconfiguration(context.paths, context.taskId);
      if (reset.ok === true) {
        const reopened = await openEngineChatPage(options, null);
        if (reopened.ok === true) {
          const rebound = await bindEngineChatSession(context.paths, context.taskId, reopened);
          if (rebound.ok === true) {
            return {
              ok: true,
              stage: "prompt_submit",
              status: "ENGINE_PRE_SUBMIT_STALE_BINDING_RECOVERED",
              readiness: submitReadiness,
              reset,
              reopened,
              rebound,
              next_action: "rerun composer_preflight and prompt_draft on the fresh bound Chat root before submit",
            };
          }
        }
      }
    }
    return { ok: false, stage: "prompt_submit", status: classification.terminal === true ? "ENGINE_CYCLE_STAGE_BLOCKED" : "ENGINE_CYCLE_STAGE_NOT_READY", readiness: submitReadiness, next_action: classification.terminal === true ? "resolve submit blocker" : "retry after attachment and Send control settle" };
  }
  const experience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId, timeoutMs: options.timeoutMs });
  if (experience.ok !== true) return { ok: false, stage: "prompt_submit", status: "ENGINE_CYCLE_STAGE_BLOCKED", experience, next_action: "normal Chat experience was not confirmed before prompt submit; stop the CMCP cycle without submitting" };
  const beforeSubmit = await runChatGptMessageCapture({ ports: options.ports, preferredChatId: typeof context.task.chat_id === "string" ? String(context.task.chat_id) : undefined, expectedTargetId: targetId, requireChatId: typeof context.task.chat_id === "string", maxMessages: options.maxMessages, timeoutMs: options.timeoutMs });
  const latestAssistant = typeof beforeSubmit.latest_assistant === "object" && beforeSubmit.latest_assistant !== null ? beforeSubmit.latest_assistant as Record<string, unknown> : {};
  const baselineAssistantHash = stringField(latestAssistant, "hash");
  if (maintenanceReplayHeld(context.taskId)) return maintenanceReplayDenied(context.taskId);
  const sent = await submitBrowserSession({ ports: options.ports, expectedTargetId: targetId, expectedDraftHash: String(context.task.draft_hash), expectedDraftLength: Number(context.task.draft_length), confirmSubmit: true, timeoutMs: options.timeoutMs });
  const irreversibleSubmit = sent.submitted === true || sent.retry_safe === false;
  if (!irreversibleSubmit) return { ok: false, stage: "prompt_submit", status: "ENGINE_CYCLE_STAGE_BLOCKED", sent, recovery: classifySubmitRecovery(sent), next_action: "resolve submit blocker" };
  const recorded = await recordEnginePromptSubmit(context.paths, context.taskId, { ...sent, submit_action_dispatched: true, baseline_assistant_hash: baselineAssistantHash, experience });
  return { ok: recorded.ok === true, stage: "prompt_submit", result: recorded, sent, next_action: "capture assistant answer and materialized chat id" };
}

async function closeEngineBrowserTargetAtSafeCheckpoint(
  options: EngineBrowserCycleExecutorOptions,
  context: { paths: EnginePaths; taskId: string },
  reason: "one_shot_answer_captured" | "verified_completion_ready_to_delete" | "ephemeral_invocation_yield",
): Promise<Record<string, unknown>> {
  const status = await getEngineTaskStatus(context.paths, context.taskId);
  const task = typeof status.task === "object" && status.task !== null ? status.task as Record<string, unknown> : {};
  if (typeof task.browser_target_closed_at === "string") {
    return {
      ok: true,
      status: "ENGINE_BROWSER_TARGET_ALREADY_CLOSED",
      target_id: stringField(task, "browser_target_closed_id") ?? stringField(task, "target_id"),
      chat_id: stringField(task, "chat_id"),
      reason,
      closed: true,
      conversation_deleted: false,
    };
  }
  const targetId = stringField(task, "target_id");
  const chatId = stringField(task, "chat_id");
  if (!targetId || !chatId) {
    return {
      ok: false,
      status: "ENGINE_BROWSER_TARGET_CLOSE_BINDING_MISSING",
      target_id: targetId,
      chat_id: chatId,
      reason,
      closed: false,
      conversation_deleted: false,
    };
  }
  const close = await closeChatGptConversationTarget({
    ports: options.ports,
    targetId,
    chatId,
    timeoutMs: Math.min(Math.max(options.timeoutMs, 1000), 5000),
  });
  const closeStatus = typeof close.status === "string" ? close.status : "CHATGPT_TARGET_CLOSE_UNKNOWN";
  const closed = close.closed === true || close.already_closed === true;
  const recorded = await recordEngineBrowserTargetClosure(context.paths, context.taskId, {
    targetId,
    status: closeStatus,
    reason,
    closed,
    receipt: close,
  });
  return {
    ok: close.ok === true,
    status: closeStatus,
    target_id: targetId,
    chat_id: chatId,
    reason,
    closed,
    conversation_deleted: false,
    close,
    recorded,
  };
}

async function materializeEngineChatFromBoundTarget(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown> | null> {
  const existingChatId = stringField(context.task, "chat_id");
  const targetId = stringField(context.task, "target_id");
  if (existingChatId || !targetId) return existingChatId ? { ok: true, chat_id: existingChatId, target_id: targetId, already_materialized: true } : null;
  const inventory = await inventoryChatGptTargets({ ports: options.ports, timeoutMs: Math.min(Math.max(options.timeoutMs, 1000), 5000) }).catch(() => null);
  const targets = inventory && Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const target = targets.find((candidate) => stringField(candidate, "id") === targetId) ?? null;
  const chatId = target ? stringField(target, "chat_id") : null;
  const currentUrl = target ? stringField(target, "url") : null;
  if (!chatId) return null;
  const recorded = await recordEngineChatMaterialization(context.paths, context.taskId, { chatId, targetId, currentUrl, source: "engine" });
  return { ok: recorded.ok === true, chat_id: chatId, target_id: targetId, current_url: currentUrl, recorded };
}

async function tryEarlyEngineTitlePrefix(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext, chatId: string | null, targetId: string | null): Promise<Record<string, unknown> | null> {
  if (!chatId || !targetId || typeof context.task.title_prefixed_at === "string") return null;
  const workspacePath = stringField(context.task, "workspace_path");
  if (!workspacePath) return null;
  const titlePrefixPolicy = { ...options.policy, workspaceRoot: context.paths.workspaceRoot, allowedRoots: [...new Set([...options.policy.allowedRoots, context.paths.workspaceRoot])] };
  const titlePrefix = await applyBrowserSessionTitlePrefix(titlePrefixPolicy, {
    ports: options.ports,
    expectedTargetId: targetId,
    expectedChatId: chatId,
    workspacePath,
    chatTitleMode: "auto",
    waitForChatId: false,
    confirmTitlePrefix: true,
    timeoutMs: Math.min(Math.max(options.timeoutMs, 3000), 10000),
  }).catch((error) => ({ ok: false, status: "ENGINE_CHAT_TITLE_PREFIX_EXCEPTION", error: error instanceof Error ? error.message : String(error) }));
  const recorded = await recordEngineChatTitlePrefix(context.paths, context.taskId, titlePrefix);
  return { ok: recorded.ok === true, title_prefix: titlePrefix, recorded };
}

async function executeAnswerCaptureStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const baselineAssistantHash = stringField(context.task, "baseline_assistant_hash") ?? undefined;
  const initialChatId = stringField(context.task, "chat_id");
  const targetId = stringField(context.task, "target_id");
  const materialization = initialChatId ? null : await materializeEngineChatFromBoundTarget(options, context);
  const chatId = initialChatId ?? (materialization ? stringField(materialization, "chat_id") : null);
  const earlyTitlePrefix = await tryEarlyEngineTitlePrefix(options, context, chatId, targetId);
  const settled = await runChatGptAnswerSettle({ ports: options.ports, preferredChatId: chatId ?? undefined, expectedTargetId: targetId ?? undefined, expectedTaskId: context.taskId, requireChatId: Boolean(chatId), maxMessages: options.maxMessages, timeoutMs: options.timeoutMs, readinessProfile: options.readinessProfile, maxWaitMs: options.maxWaitMs, observationBudgetMs: options.observationBudgetMs, pollMs: options.pollMs, requireComposerSendMode: true, baselineAssistantHash, lastGuardedAssistantHash: baselineAssistantHash });
  let durableCapture: Record<string, unknown> = settled;
  if (settled.ok !== true || settled.settled !== true || settled.ready_for_gate !== true) {
    const backendCapture = chatId ? await readChatGptConversationLifecycle({ ports: options.ports, expectedChatId: chatId, timeoutMs: Math.min(Math.max(options.timeoutMs, 1000), 10000) }).catch(() => null) : null;
    const latestAssistant = backendCapture && typeof backendCapture.latest_assistant === "object" && backendCapture.latest_assistant !== null ? backendCapture.latest_assistant as Record<string, unknown> : null;
    const assistantText = latestAssistant ? stringField(latestAssistant, "text") : null;
    const assistantIdentity = latestAssistant ? (stringField(latestAssistant, "id") ?? stringField(latestAssistant, "hash")) : null;
    const backendAssistantHash = assistantIdentity ? `backend:${assistantIdentity}` : null;
    const backendRevisionIsNew = Boolean(assistantText) && (!baselineAssistantHash || !backendAssistantHash || backendAssistantHash !== baselineAssistantHash);
    if (assistantText && backendRevisionIsNew) {
      durableCapture = {
        ok: true,
        status: "MESSAGES_CAPTURED_BACKEND",
        settled: true,
        ready_for_gate: true,
        selected: { chat_id: chatId, id: targetId, url: `https://chatgpt.com/c/${chatId}` },
        latest_assistant: { text: assistantText, hash: backendAssistantHash },
        assistant_length: assistantText.length,
        backend_recovery: { status: backendCapture?.status ?? null, ui_settle_status: settled.status ?? null },
      };
    } else if (isEngineAnswerOrphaned(context.task, settled)) {
      return { ok: false, stage: "answer_capture", status: "ENGINE_CYCLE_ANSWER_ORPHANED", chat_id: chatId, materialization, early_title_prefix: earlyTitlePrefix, settled, backend_capture: backendCapture, next_action: "wait for a new assistant revision on the exact conversation; do not resubmit the repository prompt automatically" };
    } else {
      return { ok: false, stage: "answer_capture", status: "ENGINE_CYCLE_STAGE_NOT_READY", chat_id: chatId, materialization, early_title_prefix: earlyTitlePrefix, settled, backend_capture: backendCapture };
    }
  }
  const recorded = await recordEngineAnswerCapture(context.paths, context.taskId, durableCapture);
  const recordedChatId = stringField(objectField(settled, "selected") ?? {}, "chat_id") ?? stringField(settled, "chat_id") ?? chatId ?? null;
  const browserTargetCleanup = recorded.ok === true && context.task.conversation_policy === "one_shot"
    ? await closeEngineBrowserTargetAtSafeCheckpoint(options, context, "one_shot_answer_captured")
    : null;
  return { ok: recorded.ok === true, stage: "answer_capture", result: recorded, chat_id: recordedChatId, browser_target_cleanup: browserTargetCleanup, next_action: context.task.conversation_policy === "one_shot" ? "return captured one-shot answer to caller; conversation cleanup remains caller-owned" : "apply durable component title prefix" };
}

async function executeTitlePrefixStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const chatId = stringField(context.task, "chat_id");
  const targetId = stringField(context.task, "target_id");
  const workspacePath = stringField(context.task, "workspace_path");
  if (!chatId || !targetId || !workspacePath) {
    return { ok: false, stage: "title_prefix", status: "ENGINE_CYCLE_STAGE_NOT_READY", chat_id: chatId, target_id: targetId, workspace_path: workspacePath, next_action: "wait until answer capture materializes the ChatGPT conversation id" };
  }
  const titlePrefixPolicy = { ...options.policy, workspaceRoot: context.paths.workspaceRoot, allowedRoots: [...new Set([...options.policy.allowedRoots, context.paths.workspaceRoot])] };
  const titlePrefix = await applyBrowserSessionTitlePrefix(titlePrefixPolicy, {
    ports: options.ports,
    expectedTargetId: targetId,
    expectedChatId: chatId,
    workspacePath,
    chatTitleMode: "auto",
    waitForChatId: false,
    confirmTitlePrefix: true,
    timeoutMs: Math.min(Math.max(options.timeoutMs, 3000), 10000),
  }).catch((error) => ({ ok: false, status: "ENGINE_CHAT_TITLE_PREFIX_EXCEPTION", error: error instanceof Error ? error.message : String(error) }));
  if (titlePrefix.ok !== true) {
    return { ok: false, stage: "title_prefix", status: "ENGINE_CYCLE_STAGE_NOT_READY", title_prefix: titlePrefix, next_action: "retry title prefix on the same materialized chat without resubmitting the prompt" };
  }
  const recorded = await recordEngineChatTitlePrefix(context.paths, context.taskId, titlePrefix);
  return { ok: recorded.ok === true, stage: "title_prefix", status: "ENGINE_CHAT_TITLE_PREFIX_RECORDED", title_prefix: titlePrefix, result: recorded, next_action: "gateway decision" };
}

// Zero assistant messages past the settle timeout won't resolve on their own, unlike normal NOT_READY (still streaming).
export function isEngineAnswerOrphaned(task: Record<string, unknown>, settled: Record<string, unknown>): boolean {
  if (settled.latest_assistant !== null && settled.latest_assistant !== undefined) return false;
  const submittedAt = stringField(task, "submitted_at");
  if (!submittedAt) return false;
  const submittedAtMs = Date.parse(submittedAt);
  if (!Number.isFinite(submittedAtMs)) return false;
  const stability = typeof settled.stability === "object" && settled.stability !== null ? settled.stability as Record<string, unknown> : {};
  const maxWaitMs = typeof stability.max_wait_ms === "number" ? stability.max_wait_ms : null;
  if (maxWaitMs === null) return false;
  return Date.now() - submittedAtMs >= maxWaitMs;
}

async function executeGatewayDecisionStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const executorAnswer = extractLatestAssistantText(context.events);
  const routed = classifyActionMarkerFromText(executorAnswer);
  const routedForRecord = shouldSuppressEarlyEngineCompletion(context.task, routed.status)
    ? {
        ...routed,
        status: "continue",
        marker: "continue",
        reply_back_required: true,
        summary: "Early completion marker suppressed by the engine execution floor.",
        next_action: "Continue the bounded repository task under the engine-selected execution focus; do not treat the current response as final completion.",
        correction: [...routed.correction, "Do not stop yet. Continue materially under the engine-selected execution focus until the engine accepts factual completion."],
      }
    : routed;

  const jevShadowEnabled = options.jevShadow === true;
  const workspacePath = stringField(context.task, "workspace_path");
  const jevShadow = jevShadowEnabled && workspacePath
    ? await evaluateJevShadow({
        policy: options.policy,
        baseDir: options.baseDir,
        workspacePath,
        executorAnswer,
        deterministic: routedForRecord as typeof routed,
        task: context.task,
        timeoutMs: Math.min(options.gatewayTimeoutMs, 20000),
      }).catch((error) => ({
        enabled: true,
        attempted: true,
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      }))
    : {
        enabled: jevShadowEnabled,
        attempted: false,
        status: jevShadowEnabled ? "unavailable" : "disabled",
        error: jevShadowEnabled && !workspacePath ? "Engine task workspace path is unavailable." : null,
      };

  const recorded = await recordEngineGatewayDecision(context.paths, context.taskId, {
    ...routedForRecord,
    advisory: buildActionMarkerDecisionAdvisory(routedForRecord as typeof routed, jevShadow as Record<string, unknown>),
    jev_shadow: jevShadow,
  } as unknown as Record<string, unknown>);
  if (recorded.ok !== true || typeof recorded.decision_status !== "string" || recorded.decision_status.length === 0) {
    return {
      ok: false,
      stage: "gateway_decision",
      status: "ACTION_MARKER_DECISION_INVALID",
      retryable: true,
      result: recorded,
      routed,
      next_action: "retry gateway_decision",
    };
  }
  if (isHumanDecisionActionMarker(recorded.decision_status)) {
    return { ok: true, stage: "gateway_decision", status: "ENGINE_CYCLE_HUMAN_DECISION_REQUIRED", result: recorded, routed, next_action: "return decision packet to user; do not reply back automatically" };
  }
  if (isTerminalActionMarker(recorded.decision_status)) {
    return { ok: true, stage: "gateway_decision", status: "ENGINE_CYCLE_COMPLETION_CANDIDATE", result: recorded, routed, next_action: "verify factual repository completion before accepting done" };
  }
  return { ok: true, stage: "gateway_decision", status: "ACTION_MARKER_DECISION_RECORDED", result: recorded, routed, next_action: "draft reply-back" };
}

async function executeReplyDraftStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const decisionMarker = normalizeActionMarker(context.task.decision_status);
  const autoIterationCount = numberField(context.task, "auto_iteration_count") ?? 0;
  const maxAutoIterations = numberField(context.task, "max_auto_iterations");
  if (decisionMarker !== null && isContinuingActionMarker(decisionMarker) && maxAutoIterations !== null && autoIterationCount >= maxAutoIterations) {
    return {
      ok: false,
      stage: "reply_draft",
      status: "ENGINE_CYCLE_ITERATION_BUDGET_EXHAUSTED",
      task_id: context.taskId,
      auto_iteration_count: autoIterationCount,
      max_auto_iterations: maxAutoIterations,
      next_action: "continuation limit reached; preserve the current checkpoint and do not draft or submit another continuation",
    };
  }
  const replyText = buildReplyBackText(context.taskId, context.task);
  const replyHash = hashText(replyText);
  const targetId = stringField(context.task, "target_id");
  if (!targetId) return bindingRequired("reply_draft", context);
  const experience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId, timeoutMs: options.timeoutMs });
  if (experience.ok !== true) return { ok: false, stage: "reply_draft", status: "ENGINE_CYCLE_STAGE_BLOCKED", experience, next_action: "normal Chat experience was not confirmed before continuation draft mutation" };
  const finalReadiness = await waitForComposerReady({ ports: options.ports, targetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: Math.min(options.maxWaitMs ?? 5000, 5000), pollMs: 250, minStableSamples: 1 });
  if (finalReadiness.ok !== true) return { ok: false, stage: "reply_draft", status: finalReadiness.retryable === true ? "ENGINE_CYCLE_STAGE_NOT_READY" : "ENGINE_CYCLE_STAGE_BLOCKED", readiness: finalReadiness, next_action: "revalidate composer before reply mutation" };
  const drafted = await draftEngineInputWhenReady(options, targetId, replyText);
  if (drafted.ok !== true) return { ok: false, stage: "reply_draft", status: "ENGINE_CYCLE_STAGE_BLOCKED", drafted };
  const recorded = await recordEngineReplyBackDraft(context.paths, context.taskId, { ...drafted, reply_back_text: replyText, reply_back_hash: replyHash, reply_back_length: replyText.length });
  return { ok: recorded.ok === true, stage: "reply_draft", result: recorded, next_action: "submit reply-back" };
}

async function executeReplySubmitStage(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext): Promise<Record<string, unknown>> {
  const targetId = stringField(context.task, "target_id");
  if (!targetId) return bindingRequired("reply_submit", context);
  const experience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId, timeoutMs: options.timeoutMs });
  if (experience.ok !== true) return { ok: false, stage: "reply_submit", status: "ENGINE_CYCLE_STAGE_BLOCKED", experience, next_action: "normal Chat experience was not confirmed before continuation submit; stop the CMCP cycle without submitting" };
  if (maintenanceReplayHeld(context.taskId)) return maintenanceReplayDenied(context.taskId);
  const dispatched = await submitBrowserSession({ ports: options.ports, expectedTargetId: targetId, expectedDraftHash: String(context.task.reply_back_hash), expectedDraftLength: Number(context.task.reply_back_length), confirmSubmit: true, timeoutMs: options.timeoutMs });
  if (dispatched.submitted !== true) return { ok: false, stage: "reply_submit", status: "ENGINE_CYCLE_STAGE_BLOCKED", dispatched };
  const recorded = await recordEngineReplyBackDispatch(context.paths, context.taskId, { ...dispatched, experience });
  return { ok: recorded.ok === true, stage: "reply_submit", result: recorded, next_action: "cycle complete; capture next answer when ready" };
}

async function openEngineChatPage(options: EngineBrowserCycleExecutorOptions, preferredChatId: string | null = null): Promise<Record<string, unknown>> {
  const preferredUrl = preferredChatId ? `https://chatgpt.com/c/${encodeURIComponent(preferredChatId)}` : options.url;
  const first = await openChatGptChat(
    options.policy,
    { ports: options.ports, url: preferredUrl, activate: options.activate, confirmOpen: true, timeoutMs: options.timeoutMs },
    { forceNewTarget: preferredChatId === null },
  );
  const firstCheck = classifyEngineChatTarget(first, preferredChatId);
  // A durable conversation cannot be replaced by a fresh root merely because
  // its navigation or target observation was rejected.
  if (preferredChatId !== null && firstCheck.ok !== true) {
    return { ok: false, status: "ENGINE_CHAT_EXACT_REBIND_REJECTED", expected_chat_id: preferredChatId,
      current_url: firstCheck.current_url, opened: first, automatic_retry_allowed: false,
      next_action: "inspect and rebind the exact durable conversation; never substitute a new root" };
  }
  if (firstCheck.ok === true) {
    const firstSelected = objectField(first, "selected") ?? {};
    const firstTargetId = stringField(firstSelected, "id");
    if (!firstTargetId) return { ok: false, status: "ENGINE_CHAT_TARGET_ID_MISSING", opened: first };
    if (preferredChatId !== null) {
      const existingExperience = await assertChatGptNormalChatExperience({ ports: options.ports, targetId: firstTargetId, timeoutMs: options.timeoutMs });
      if (existingExperience.ok !== true) return { ok: false, status: "ENGINE_CHAT_EXISTING_CONVERSATION_NOT_NORMAL_CHAT", opened: first, experience: existingExperience, next_action: "resume only on the exact verified normal ChatGPT conversation" };
      const initialReadiness = await waitForComposerReady({ ports: options.ports, targetId: firstTargetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: 30000, pollMs: 300, minStableSamples: 2 });
      if (initialReadiness.ok !== true) return { ok: false, status: "ENGINE_CHAT_INITIAL_READINESS_BLOCKED", opened: first, readiness: initialReadiness, experience: existingExperience, next_action: initialReadiness.retryable === true ? "retry chat_bind after ChatGPT composer hydration" : "inspect chat_bind readiness receipt" };
      return { ...first, experience: existingExperience, existing_chat_rebind: true, durable_chat_required: true, post_toggle_readiness: initialReadiness };
    }
    const initialReadiness = await waitForComposerReady({ ports: options.ports, targetId: firstTargetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: 30000, pollMs: 300, minStableSamples: 2 });
    if (initialReadiness.ok !== true) return { ok: false, status: "ENGINE_CHAT_INITIAL_READINESS_BLOCKED", opened: first, readiness: initialReadiness, next_action: initialReadiness.retryable === true ? "retry chat_bind after ChatGPT composer hydration" : "inspect chat_bind readiness receipt" };
    const preToggleComposerReset = await resetPersistedComposerDraft({ ports: options.ports, targetId: firstTargetId, timeoutMs: options.timeoutMs, reloadAfterReset: false });
    const experience = await ensureChatGptChatExperience({ ports: options.ports, targetId: firstTargetId, timeoutMs: options.timeoutMs });
    if (experience.ok !== true) return { ok: false, status: "ENGINE_CHAT_EXPERIENCE_BLOCKED", opened: first, readiness: initialReadiness, pre_toggle_composer_reset: preToggleComposerReset, experience, next_action: "select Chat after the current root composer is empty" };
    const composerPersistence = await resetPersistedComposerDraft({ ports: options.ports, targetId: firstTargetId, timeoutMs: options.timeoutMs });
    if (composerPersistence.ok !== true) return { ok: false, status: "ENGINE_CHAT_COMPOSER_PERSISTENCE_RESET_BLOCKED", opened: first, pre_toggle_composer_reset: preToggleComposerReset, experience_before_reload: experience, composer_persistence: composerPersistence, next_action: "clear Chat-surface persisted composer state and verify it remains empty after reload" };
    const postResetExperience = await ensureChatGptChatExperience({ ports: options.ports, targetId: firstTargetId, timeoutMs: options.timeoutMs });
    if (postResetExperience.ok !== true) return { ok: false, status: "ENGINE_CHAT_POST_RESET_EXPERIENCE_BLOCKED", opened: first, pre_toggle_composer_reset: preToggleComposerReset, experience_before_reload: experience, composer_persistence: composerPersistence, experience: postResetExperience, next_action: "re-confirm Chat after the Chat-surface persistence reload" };
    const postToggleReadiness = await waitForComposerReady({ ports: options.ports, targetId: firstTargetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: 15000, pollMs: 300, minStableSamples: 1 });
    if (postToggleReadiness.ok !== true) return { ok: false, status: "ENGINE_CHAT_POST_TOGGLE_READINESS_BLOCKED", opened: first, pre_toggle_composer_reset: preToggleComposerReset, composer_persistence: composerPersistence, experience: postResetExperience, readiness: postToggleReadiness };
    const postToggleComposer = objectField(objectField(postToggleReadiness, "preflight") ?? {}, "composer") ?? {};
    if ((numberField(postToggleComposer, "textLength") ?? 0) !== 0) return { ok: false, status: "ENGINE_CHAT_POST_TOGGLE_COMPOSER_NOT_EMPTY", opened: first, pre_toggle_composer_reset: preToggleComposerReset, composer_persistence: composerPersistence, experience: postResetExperience, readiness: postToggleReadiness };
    const temporaryChat = { ok: true, status: "ENGINE_TEMPORARY_CHAT_DISABLED_DURABLE_SESSION_REQUIRED", enabled: false };
    return { ...first, pre_toggle_composer_reset: preToggleComposerReset, composer_persistence: composerPersistence, experience_before_reload: experience, experience: postResetExperience, temporary_chat: temporaryChat, durable_chat_required: true, post_toggle_readiness: postToggleReadiness };
  }
  if (first.ok !== true) return first;
  const fallback = await openChatGptChat(
    options.policy,
    { ports: options.ports, url: "https://chatgpt.com/", activate: options.activate, confirmOpen: true, timeoutMs: options.timeoutMs },
    { forceNewTarget: true },
  );
  const fallbackCheck = classifyEngineChatTarget(fallback);
  if (fallbackCheck.ok === true) {
    const fallbackSelected = objectField(fallback, "selected") ?? {};
    const fallbackTargetId = stringField(fallbackSelected, "id");
    if (!fallbackTargetId) return { ok: false, status: "ENGINE_CHAT_FALLBACK_TARGET_ID_MISSING", opened: fallback };
    const fallbackReadiness = await waitForComposerReady({ ports: options.ports, targetId: fallbackTargetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: 30000, pollMs: 300, minStableSamples: 2 });
    if (fallbackReadiness.ok !== true) return { ok: false, status: "ENGINE_CHAT_FALLBACK_READINESS_BLOCKED", opened: fallback, readiness: fallbackReadiness };
    const fallbackPreToggleComposerReset = await resetPersistedComposerDraft({ ports: options.ports, targetId: fallbackTargetId, timeoutMs: options.timeoutMs, reloadAfterReset: false });
    const fallbackExperience = await ensureChatGptChatExperience({ ports: options.ports, targetId: fallbackTargetId, timeoutMs: options.timeoutMs });
    if (fallbackExperience.ok !== true) return { ok: false, status: "ENGINE_CHAT_FALLBACK_EXPERIENCE_BLOCKED", opened: fallback, readiness: fallbackReadiness, pre_toggle_composer_reset: fallbackPreToggleComposerReset, experience: fallbackExperience };
    const fallbackComposerPersistence = await resetPersistedComposerDraft({ ports: options.ports, targetId: fallbackTargetId, timeoutMs: options.timeoutMs });
    if (fallbackComposerPersistence.ok !== true) return { ok: false, status: "ENGINE_CHAT_FALLBACK_COMPOSER_PERSISTENCE_RESET_BLOCKED", opened: fallback, pre_toggle_composer_reset: fallbackPreToggleComposerReset, experience_before_reload: fallbackExperience, composer_persistence: fallbackComposerPersistence };
    const fallbackPostResetExperience = await ensureChatGptChatExperience({ ports: options.ports, targetId: fallbackTargetId, timeoutMs: options.timeoutMs });
    if (fallbackPostResetExperience.ok !== true) return { ok: false, status: "ENGINE_CHAT_FALLBACK_POST_RESET_EXPERIENCE_BLOCKED", opened: fallback, pre_toggle_composer_reset: fallbackPreToggleComposerReset, experience_before_reload: fallbackExperience, composer_persistence: fallbackComposerPersistence, experience: fallbackPostResetExperience };
    const fallbackPostToggleReadiness = await waitForComposerReady({ ports: options.ports, targetId: fallbackTargetId, mode: "draft", timeoutMs: options.timeoutMs, maxWaitMs: 15000, pollMs: 300, minStableSamples: 1 });
    if (fallbackPostToggleReadiness.ok !== true) return { ok: false, status: "ENGINE_CHAT_FALLBACK_POST_TOGGLE_READINESS_BLOCKED", opened: fallback, pre_toggle_composer_reset: fallbackPreToggleComposerReset, composer_persistence: fallbackComposerPersistence, experience: fallbackPostResetExperience, readiness: fallbackPostToggleReadiness };
    const fallbackPostToggleComposer = objectField(objectField(fallbackPostToggleReadiness, "preflight") ?? {}, "composer") ?? {};
    if ((numberField(fallbackPostToggleComposer, "textLength") ?? 0) !== 0) return { ok: false, status: "ENGINE_CHAT_FALLBACK_POST_TOGGLE_COMPOSER_NOT_EMPTY", opened: fallback, pre_toggle_composer_reset: fallbackPreToggleComposerReset, composer_persistence: fallbackComposerPersistence, experience: fallbackPostResetExperience, readiness: fallbackPostToggleReadiness };
    return { ...fallback, fallback_from_rejected_url: firstCheck.current_url ?? null, readiness: fallbackReadiness, pre_toggle_composer_reset: fallbackPreToggleComposerReset, composer_persistence: fallbackComposerPersistence, experience_before_reload: fallbackExperience, experience: fallbackPostResetExperience, post_toggle_readiness: fallbackPostToggleReadiness };
  }
  return { ok: false, status: "ENGINE_CHAT_TARGET_REJECTED", current_url: fallbackCheck.current_url ?? firstCheck.current_url ?? null, first_opened: first, fallback_opened: fallback, next_action: "open a regular https://chatgpt.com/ chat target and retry bind" };
}

function classifySubmitRecovery(sent: Record<string, unknown>): Record<string, unknown> | null {
  const status = typeof sent.status === "string" ? sent.status : null;
  if (status === "INPUT_DRAFT_HASH_MISMATCH" || status === "INPUT_DRAFT_LENGTH_MISMATCH") {
    return {
      status: "ENGINE_PROMPT_REDRAFT_REQUIRED",
      reason: "persisted_draft_guard_mismatch",
      next_action: "clear persisted draft metadata or run prompt_draft again before submit",
      expected_hash: sent.expected_draft_hash ?? null,
      current_hash: sent.current_draft_hash ?? null,
      expected_length: sent.expected_draft_length ?? null,
      current_length: sent.current_draft_length ?? null,
      input_snapshot: sent.input_snapshot ?? null,
    };
  }
  return null;
}

function bindingRequired(stage: EngineCycleStage, context: EngineCycleContext): Record<string, unknown> {
  return {
    ok: false,
    stage,
    status: "ENGINE_CYCLE_BINDING_REQUIRED",
    task_id: context.taskId,
    target_id: null,
    current_url: stringField(context.task, "current_url"),
    next_action: "run chat_bind before browser draft/submit stage",
  };
}

function stringField(source: Record<string, unknown>, key: string): string | null {
  const value = source[key];
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberField(source: Record<string, unknown>, key: string): number | null {
  const value = source[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function inspectEngineRateLimitCooldown(task: Record<string, unknown>): Record<string, unknown> & { active: boolean } {
  const cooldownUntil = stringField(task, "rate_limit_cooldown_until");
  const untilMs = cooldownUntil ? Date.parse(cooldownUntil) : Number.NaN;
  const remainingMs = Number.isFinite(untilMs) ? Math.max(0, untilMs - Date.now()) : 0;
  return {
    active: remainingMs > 0,
    attempt: numberField(task, "rate_limit_attempt") ?? 0,
    detected_at: stringField(task, "rate_limit_detected_at"),
    dismissed_at: stringField(task, "rate_limit_dismissed_at"),
    cooldown_until: cooldownUntil,
    remaining_ms: remainingMs,
    target_id: stringField(task, "rate_limit_target_id") ?? stringField(task, "target_id"),
  };
}

async function handleEngineRateLimit(options: EngineBrowserCycleExecutorOptions, context: EngineCycleContext, targetId: string): Promise<Record<string, unknown>> {
  const detection = await detectChatGptRateLimit({ ports: options.ports, expectedTargetId: targetId, maxInspect: 1, timeoutMs: Math.min(options.timeoutMs, 10000) });
  if (detection.detected !== true) return { ok: true, detected: false, status: "ENGINE_RATE_LIMIT_NOT_DETECTED", detection };
  const dismissals = await dismissDetectedRateLimitTargets(options, detection, targetId);
  const dismissal = dismissals.find((item) => stringField(objectField(item, "selected") ?? {}, "id") === targetId)
    ?? dismissals.find((item) => item.dismissed === true)
    ?? { ok: false, dismissed: false, status: "ENGINE_RATE_LIMIT_DISMISS_NOT_APPLIED" };
  const signal = Array.isArray(detection.signals) && detection.signals.length > 0 && typeof detection.signals[0] === "object" && detection.signals[0] !== null ? detection.signals[0] as Record<string, unknown> : {};
  const probe = objectField(signal, "probe") ?? {};
  const retryAfterMs = numberField(dismissal, "retry_after_ms") ?? numberField(probe, "retryAfterMs");
  const dismissedCount = dismissals.filter((item) => item.dismissed === true).length;
  const cooldown = await recordEngineRateLimitCooldown(context.paths, context.taskId, { targetId, retryAfterMs, dismissed: dismissedCount > 0, detection, dismissal: { primary: dismissal, all: dismissals } });
  return { ok: cooldown.ok === true, detected: true, dismissed: dismissedCount > 0, dismissed_count: dismissedCount, status: "ENGINE_RATE_LIMIT_COOLDOWN_RECORDED", detection, dismissal, dismissals, cooldown };
}

async function dismissDetectedRateLimitTargets(options: EngineBrowserCycleExecutorOptions, detection: Record<string, unknown>, fallbackTargetId: string): Promise<Record<string, unknown>[]> {
  const targetIds = new Set<string>();
  const signals = Array.isArray(detection.signals) ? detection.signals : [];
  for (const item of signals) {
    if (typeof item !== "object" || item === null) continue;
    const target = objectField(item as Record<string, unknown>, "target") ?? {};
    const id = stringField(target, "id");
    if (id) targetIds.add(id);
  }
  if (targetIds.size === 0) targetIds.add(fallbackTargetId);
  const dismissals: Record<string, unknown>[] = [];
  for (const expectedTargetId of targetIds) {
    dismissals.push(await dismissChatGptRateLimit({ ports: options.ports, expectedTargetId, confirmDismiss: true, timeoutMs: Math.min(options.timeoutMs, 10000) }));
  }
  return dismissals;
}

function extractRateLimitRecovery(result: Record<string, unknown>): { detected: boolean; dismissed: boolean; retryAfterMs: number | null; remainingMs: number | null; dismissedCount: number } {
  const rateLimit = objectField(result, "rate_limit") ?? objectField(objectField(result, "result") ?? {}, "rate_limit") ?? {};
  const cooldown = objectField(rateLimit, "cooldown") ?? objectField(result, "rate_limit_cooldown") ?? {};
  return {
    detected: rateLimit.detected === true || numberField(cooldown, "remaining_ms") !== null,
    dismissed: rateLimit.dismissed === true || cooldown.dismissed === true,
    retryAfterMs: numberField(cooldown, "retry_after_ms") ?? numberField(rateLimit, "retry_after_ms"),
    remainingMs: numberField(cooldown, "remaining_ms"),
    dismissedCount: numberField(rateLimit, "dismissed_count") ?? 0,
  };
}

export function classifyEngineChatTarget(opened: Record<string, unknown>, preferredChatId: string | null = null): { ok: true; current_url: string } | { ok: false; current_url: string | null } {
  if (opened.ok !== true) return { ok: false, current_url: null };
  const currentUrl = typeof opened.current_url === "string" ? opened.current_url : "";
  const selected = typeof opened.selected === "object" && opened.selected !== null ? opened.selected as Record<string, unknown> : {};
  const selectedUrl = typeof selected.url === "string" ? selected.url : currentUrl;
  const reject = { ok: false as const, current_url: selectedUrl || null };
  if (!isEngineChatTargetUrl(selectedUrl)) return reject;
  if (preferredChatId !== null) {
    const exactUrl = (value: unknown): boolean => {
      if (typeof value !== "string" || !isEngineChatTargetUrl(value)) return false;
      try {
        const u = new URL(value);
        if (u.origin !== "https://chatgpt.com" || u.username || u.password || u.search || u.hash) return false;
        const m = /^\/c\/([^/]+)\/?$/.exec(u.pathname);
        return m !== null && decodeURIComponent(m[1]) === preferredChatId;
      } catch { return false; }
    };
    if (typeof selected.id !== "string" || !selected.id || selected.chat_id !== preferredChatId ||
        (opened.chat_id !== undefined && opened.chat_id !== preferredChatId) ||
        !exactUrl(selected.url) || !exactUrl(opened.current_url) ||
        (selected.runtime_href != null && !exactUrl(selected.runtime_href)) ||
        (selected.runtime_chat_id != null && selected.runtime_chat_id !== preferredChatId)) return reject;
  }
  return { ok: true, current_url: selectedUrl };
}

function isEngineChatTargetUrl(value: string): boolean {
  if (!value.startsWith("https://chatgpt.com/")) return false;
  const lower = value.toLowerCase();
  return !ENGINE_CHAT_URL_BLOCKLIST.some((fragment) => lower.includes(fragment));
}

function hashText(value: string): string {
  return Buffer.from(value).toString("base64url").slice(0, 64);
}

export function buildReplyBackText(taskId: string, task: Record<string, unknown>): string {
  const currentIteration = numberField(task, "auto_iteration_count") ?? 0;
  const maxAutoIterations = Math.max(1, numberField(task, "max_auto_iterations") ?? 5);
  const nextIteration = Math.min(maxAutoIterations, currentIteration + 1);
  const mutationPolicy = task.mutation_policy === "read_only" ? "read_only" : "write_allowed";
  const mandate = resolveEngineIterationMandate(nextIteration, mutationPolicy);
  const readOnlyCompletionBootstrap = mutationPolicy === "read_only"
    ? [
        "",
        "Read-only completion bootstrap rule: do not treat the absence of the completion receipt that this same execution would create as an independent factual blocker.",
        "Decide whether to emit the terminal DONE marker from independently verifiable repository facts and gates only. The engine completion verifier remains authoritative and must reject DONE if worktree, HEAD policy, git diff --check, applicability-driven behavioral evidence, or deterministic gates fail.",
        "A migration/evidence gate whose only missing class is this execution's own verified-completion receipt is the measurement target, not a prerequisite for proposing DONE.",
      ]
    : [];
  return [
    `Current execution focus: ${mandate}`,
    "Engine orchestration accounting is internal. Do not simulate, increment, complete, or report orchestration counters in the assistant response.",
    "Within this response, continue through as many safe in-scope work passes as useful before returning a material checkpoint.",
    ...readOnlyCompletionBootstrap,
    "",
    buildActionMarkerReplyBackText(taskId, task),
  ].join("\n");
}

function extractLatestAssistantText(events: Record<string, unknown>[]): string {
  const latestCapture = [...events].reverse().find((event) => event.event === "executor_answer_captured") ?? null;
  const captureData = typeof latestCapture?.data === "object" && latestCapture.data !== null ? latestCapture.data as Record<string, unknown> : {};
  const latestAssistant = typeof captureData.latest_assistant === "object" && captureData.latest_assistant !== null ? captureData.latest_assistant as Record<string, unknown> : {};
  return typeof latestAssistant.text === "string" ? latestAssistant.text.slice(0, 12000) : "";
}

