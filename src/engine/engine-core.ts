import { linuxSiteConfig } from "../Policy/LinuxSiteConfig.js";
import {legacyOrchestrationAdmission,legacyOrchestrationHeld,legacyOrchestrationDenied} from "./legacy-orchestration-admission.js";
import { assertDeploymentProducerSupported, deploymentAdmissionRequired } from "../Infrastructure/Process/DeploymentCommissioning.js";
import { assertEngineOwnedDirectory, durableEngineWrite, durableEngineAppend, readEngineRevision, acquireDurableEngineLock, releaseDurableEngineLock, syncEngineDirectory } from "./EngineDurablePublication.js";
import { maintenanceReplayHeld, maintenanceReplayDenied, maintenanceReplayNewTaskSuffix } from "./maintenance-replay-hold.js";
import { mkdir, open, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import crypto from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { captureOwnerBaseline, requiresOwnerBaseline, baselineProvenanceMatches } from "./preservation-baseline.js";
import { runSupervisedCommand } from "../Infrastructure/Process/SupervisedCommand.js";

export type EnginePaths = {
  root: string;
  workspaceRoot: string;
  runDir: string;
  taskDir: string;
  lockDir: string;
  workerDir: string;
  sessionDir: string;
  logDir: string;
  eventLog: string;
  workerLog: string;
  errorLog: string;
};

export type EngineEvent = {
  event_id: string;
  ts: string;
  task_id: string | null;
  event: string;
  source: "cli" | "mcp" | "engine";
  data: Record<string, unknown>;
};

export type EngineConsumerBinding = {
  consumer: string;
  transport: string;
  binding_id: string;
  conversation_id?: string | null;
  session_id?: string | null;
  target_id?: string | null;
  current_url?: string | null;
  model?: string | null;
  metadata?: Record<string, unknown> | null;
  created_at: string;
  updated_at: string;
};

type EngineTask = {
  task_id: string;
  source: "cli" | "mcp";
  component: string;
  component_label: string;
  workspace_path: string;
  status: string;
  management_state?: "active" | "paused" | "stopped" | "cancelled";
  created_at: string;
  updated_at: string;
  attempt: number;
  dry_run: boolean;
  next_action: string;
  last_event_id: string | null;
  phase_index?: number;
  phase_key?: string;
  phase_plan?: string[];
  executor_request_id?: string;
  executor_request_path?: string;
  session_binding_id?: string;
  session_binding_path?: string;
  consumer_bindings?: EngineConsumerBinding[];
  chat_id?: string | null;
  target_id?: string | null;
  current_url?: string | null;
  composer_ready_at?: string | null;
  composer_preflight_status?: string | null;
  composer_preflight_target_id?: string | null;
  execution_blocked_stage?: string | null;
  execution_blocked_reason?: string | null;
  execution_blocked_receipt?: Record<string, unknown> | null;
  execution_completed_at?: string | null;
  draft_hash?: string | null;
  draft_length?: number | null;
  prompt_path?: string | null;
  execution_specification_path?: string | null;
  execution_specification_hash?: string | null;
  execution_specification_length?: number | null;
  execution_specification_transport?: "FILE_ATTACHMENT" | null;
  execution_specification_template_version?: string | null;
  background_dispatch_class?: "red_evidence" | "foreground" | null;
  run_spec_path?: string | null;
  run_spec_hash?: string | null;
  mutation_policy?: "read_only" | "write_allowed";
  task_origin?: "explicit_user_task" | "component_autodiscovery";
  git_stage_policy?: "forbidden" | "follow_specification";
  git_commit_policy?: "forbidden" | "follow_specification";
  git_push_policy?: "forbidden" | "follow_specification";
  initial_head?: string | null;
  initial_git_status_hash?: string | null;
  initial_worktree_fingerprint?: string | null;
  cycle_progress_fingerprint?: string | null;
  cycle_progress_repeat_count?: number;
  cycle_checkpoint_at?: string | null;
  cycle_checkpoint_round_index?: number | null;
  cycle_checkpoint_stop_reason?: string | null;
  submitted_at?: string | null;
  submit_confirmed?: boolean | null;
  title_prefixed_at?: string | null;
  title_prefix_status?: string | null;
  title_prefix_attempted_at?: string | null;
  title_prefix_abandoned_at?: string | null;
  submitted_hash?: string | null;
  submitted_length?: number | null;
  assistant_hash?: string | null;
  baseline_assistant_hash?: string | null;
  assistant_length?: number | null;
  answer_captured_at?: string | null;
  ready_to_delete?: boolean | null;
  delete_ready_at?: string | null;
  conversation_policy?: "standard" | "one_shot";
  browser_target_policy?: "persistent" | "ephemeral";
  browser_target_close_attempted_at?: string | null;
  browser_target_closed_at?: string | null;
  browser_target_close_status?: string | null;
  browser_target_closed_id?: string | null;
  browser_target_close_reason?: string | null;
  conversation_delete_attempted_at?: string | null;
  conversation_delete_attempt_count?: number;
  conversation_delete_status?: string | null;
  conversation_delete_transport?: string | null;
  conversation_delete_latency_ms?: number | null;
  conversation_delete_requires_page_reopen?: boolean | null;
  conversation_deleted_at?: string | null;
  conversation_delete_receipt?: Record<string, unknown> | null;
  decision_status?: string | null;
  decision_next_action?: string | null;
  decision_recorded_at?: string | null;
  decision_source?: string | null;
  decision_consumer?: string | null;
  decision_model?: string | null;
  decision_summary?: string | null;
  decision_confidence?: number | null;
  decision_signals?: Record<string, unknown> | null;
  decision_praise?: string[] | null;
  decision_correction?: string[] | null;
  decision_matched?: string[] | null;
  decision_advisory?: Record<string, unknown> | null;
  decision_jev_shadow?: Record<string, unknown> | null;
  reply_back_hash?: string | null;
  reply_back_length?: number | null;
  reply_back_path?: string | null;
  reply_back_sent_at?: string | null;
  reply_back_sent_hash?: string | null;
  reply_back_sent_length?: number | null;
  execution_authorized?: boolean;
  execution_authorized_by?: "adopt" | "go";
  execution_authorized_at?: string | null;
  execution_grant_id?: string | null;
  execution_grant_sequence?: number | null;
  max_auto_iterations?: number | null;
  auto_iteration_count?: number;
  cycle_round_index?: number;
  rate_limit_attempt?: number;
  rate_limit_detected_at?: string | null;
  rate_limit_dismissed_at?: string | null;
  rate_limit_cooldown_until?: string | null;
  rate_limit_target_id?: string | null;
};

const COMPONENT_WORKSPACE: Record<string, string> = {
  looping: "mcp/looping",
  cataloging: "cataloging",
  shipping: "shipping",
  attaching: "attaching",
  paying: "paying",
  mobiling: "mobiling",
  cruding: "cruding",
  navigating: "navigating",
  interfacing: "interfacing",
};

const TERMINAL_TASK_STATUSES = new Set(["done", "completed", "cancelled", "failed", "blocked"]);

const REPO_RC_PHASE_PLAN = [
  "reconnaissance",
  "workspace_state",
  "boundary_policy",
  "implementation_plan",
  "patch_materialization",
  "gate_execution",
  "status_report",
] as const;

export function createEnginePaths(root: string, workspaceRoot = linuxSiteConfig()?.workspaceRoot ?? process.env.CONSOLE_MCP_WORKSPACE_ROOT ?? path.resolve(root,"..")): EnginePaths {
  const runDir = path.join(root, "var", "run", "engine");
  const logDir = path.join(root, "var", "log", "engine");
  return {
    root,
    workspaceRoot: path.resolve(workspaceRoot),
    runDir,
    taskDir: path.join(runDir, "task"),
    lockDir: path.join(runDir, "lock"),
    workerDir: path.join(runDir, "worker"),
    sessionDir: path.join(runDir, "session"),
    logDir,
    eventLog: path.join(logDir, "event.jsonl"),
    workerLog: path.join(logDir, "worker.jsonl"),
    errorLog: path.join(logDir, "error.jsonl"),
  };
}

export type EngineWorkspaceResolution = {
  ok: boolean;
  workspacePath: string;
  source: "explicit" | "component_mapping" | "component_name";
  withinWorkspaceRoot: boolean;
};

export function resolveEngineWorkspacePath(paths: EnginePaths, component: string, explicitWorkspacePath?: string): EngineWorkspaceResolution {
  const source = explicitWorkspacePath
    ? "explicit"
    : (COMPONENT_WORKSPACE[component] ? "component_mapping" : "component_name");
  const workspacePath = explicitWorkspacePath
    ? path.resolve(explicitWorkspacePath)
    : path.resolve(paths.workspaceRoot, COMPONENT_WORKSPACE[component] ?? component);
  const relative = path.relative(paths.workspaceRoot, workspacePath);
  const withinWorkspaceRoot = relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
  return { ok: withinWorkspaceRoot, workspacePath, source, withinWorkspaceRoot };
}

export async function enqueueTask(
  paths: EnginePaths,
  componentInput: string,
  live = false,
  source: "cli" | "mcp" = "mcp",
  explicitWorkspacePath?: string,
  options: { reuseActiveComponentWorkspace?: boolean; executionSpecificationHash?: string } = {},
): Promise<Record<string, unknown>> {
  const replaySuffix = maintenanceReplayNewTaskSuffix();
  assertDeploymentProducerSupported("engine_enqueue");
  if (replaySuffix === null) return maintenanceReplayDenied();
  await ensureWriteRuntime(paths);
  const component = componentInput.trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
  if (!component) return { ok: false, error: "component_required" };
  const workspace = resolveEngineWorkspacePath(paths, component, explicitWorkspacePath);
  const workspacePath = workspace.workspacePath;
  const workspaceExists = workspace.ok && existsSync(workspacePath);
  const enqueueLock = options.reuseActiveComponentWorkspace === true && workspaceExists
    ? await acquireEngineEnqueueDedupeLock(paths, component, workspacePath)
    : null;
  if (enqueueLock && enqueueLock.ok !== true) {
    return {
      ok: false,
      status: enqueueLock.status,
      component,
      workspace_path: workspacePath,
      next_command: null,
    };
  }
  try {
    if (options.reuseActiveComponentWorkspace === true && workspaceExists) {
      const existing = await findActiveEngineTaskByComponentWorkspace(paths, { component, workspacePath, executionSpecificationHash: options.executionSpecificationHash });
      if (existing && existing.dry_run === !live) {
        if (typeof existing.task_id !== "string" || maintenanceReplayHeld(existing.task_id)) return maintenanceReplayDenied(typeof existing.task_id === "string" ? existing.task_id : undefined);
        return {
          ok: true,
          status: "ENGINE_TASK_REUSED_ACTIVE",
          reused: true,
          task_id: existing.task_id,
          component: component.charAt(0).toUpperCase() + component.slice(1),
          requested_workspace_path: explicitWorkspacePath ?? null,
          workspace_path: workspacePath,
          workspace_path_source: workspace.source,
          workspace_within_root: workspace.withinWorkspaceRoot,
          dry_run: !live,
          next_command: live ? "engine tick" : null,
        };
      }
    }
  const now = new Date().toISOString();
  const taskId = "engine-" + stamp() + "-" + component + "-" + crypto.randomBytes(3).toString("hex") + replaySuffix;
  const initialGit = workspaceExists ? await captureInitialGitState(workspacePath) : { head: null, statusHash: null, worktreeFingerprint: null };
  if (maintenanceReplayNewTaskSuffix() !== replaySuffix || maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
  const task: EngineTask = {
    task_id: taskId,
    source,
    component,
    component_label: component.charAt(0).toUpperCase() + component.slice(1),
    workspace_path: workspacePath,
    execution_specification_hash: options.executionSpecificationHash ?? null,
    status: workspaceExists ? "queued" : "blocked",
    created_at: now,
    updated_at: now,
    attempt: 0,
    dry_run: !live,
    next_action: workspaceExists ? "engine tick: reconnaissance" : (workspace.ok ? "fix workspace path or component name" : "workspace path escapes configured workspace root"),
    last_event_id: null,
    phase_index: 0,
    phase_key: REPO_RC_PHASE_PLAN[0],
    phase_plan: [...REPO_RC_PHASE_PLAN],
    initial_head: initialGit.head,
    initial_git_status_hash: initialGit.statusHash,
    initial_worktree_fingerprint: initialGit.worktreeFingerprint,
    auto_iteration_count: 0,
  };
  const event = await appendEvent(paths, { task_id: taskId, event: workspaceExists ? "task_queued" : "task_blocked", source, data: { component, requested_workspace_path: explicitWorkspacePath ?? null, workspace_path: workspacePath, workspace_path_source: workspace.source, workspace_within_root: workspace.withinWorkspaceRoot, workspace_exists: workspaceExists, dry_run: !live } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
    return { ok: workspaceExists, reused: false, task_id: taskId, status: task.status, component: task.component_label, requested_workspace_path: explicitWorkspacePath ?? null, workspace_path: workspacePath, workspace_path_source: workspace.source, workspace_within_root: workspace.withinWorkspaceRoot, dry_run: !live, next_command: workspaceExists ? "engine tick" : null };
  } finally {
    if (enqueueLock?.ok === true) await releaseEngineEnqueueDedupeLock(enqueueLock);
  }
}

export async function findActiveEngineTaskByChatBinding(paths: EnginePaths, input: { chatId: string; component: string; workspacePath: string }): Promise<Record<string, unknown> | null> {
  await ensureReadRuntime(paths);
  const component = input.component.trim().toLowerCase();
  const workspacePath = path.resolve(input.workspacePath).toLowerCase();
  const tasks = await readTaskSummary(paths);
  const match = tasks.find((task) => !TERMINAL_TASK_STATUSES.has(task.status)
    && typeof task.conversation_deleted_at !== "string"
    && task.chat_id === input.chatId
    && !(task.execution_blocked_stage === "answer_capture" && task.execution_blocked_reason === "TASK_BINDING_NOT_FOUND")
    && task.component === component
    && path.resolve(task.workspace_path).toLowerCase() === workspacePath);
  return match ? {
    task_id: match.task_id,
    status: match.status,
    chat_id: match.chat_id ?? null,
    target_id: match.target_id ?? null,
    component: match.component,
    workspace_path: match.workspace_path,
    dry_run: match.dry_run,
    execution_authorized: match.execution_authorized === true,
    max_auto_iterations: match.max_auto_iterations ?? null,
    mutation_policy: match.mutation_policy ?? null,
    submitted_at: match.submitted_at ?? null,
    answer_captured_at: match.answer_captured_at ?? null,
    decision_recorded_at: match.decision_recorded_at ?? null,
    reply_back_sent_at: match.reply_back_sent_at ?? null,
    auto_iteration_count: match.auto_iteration_count ?? 0,
    cycle_round_index: match.cycle_round_index ?? 0,
    execution_specification_hash: match.execution_specification_hash ?? null,
    execution_specification_path: match.execution_specification_path ?? null,
    rate_limit_cooldown_until: match.rate_limit_cooldown_until ?? null,
  } : null;
}

export function isPreparedEngineAdoptionPromotable(task: Record<string, unknown>): boolean {
  return task.dry_run === true
    && task.execution_authorized !== true
    && task.submitted_at == null
    && task.answer_captured_at == null
    && task.decision_recorded_at == null
    && task.reply_back_sent_at == null
    && (typeof task.auto_iteration_count !== "number" || task.auto_iteration_count === 0)
    && (typeof task.cycle_round_index !== "number" || task.cycle_round_index === 0)
    && typeof task.chat_id === "string"
    && task.chat_id.length > 0
    && typeof task.target_id === "string"
    && task.target_id.length > 0;
}

export async function promotePreparedEngineAdoption(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, status: "ENGINE_ADOPTION_PROMOTION_TASK_NOT_FOUND", task_id: taskId };
  const snapshot = task as unknown as Record<string, unknown>;
  if (!isPreparedEngineAdoptionPromotable(snapshot)) {
    return {
      ok: false,
      status: "ENGINE_ADOPTION_PROMOTION_NOT_SAFE",
      task_id: task.task_id,
      dry_run: task.dry_run,
      execution_authorized: task.execution_authorized === true,
      submitted_at: task.submitted_at ?? null,
      answer_captured_at: task.answer_captured_at ?? null,
      decision_recorded_at: task.decision_recorded_at ?? null,
      reply_back_sent_at: task.reply_back_sent_at ?? null,
      auto_iteration_count: task.auto_iteration_count ?? 0,
      cycle_round_index: task.cycle_round_index ?? 0,
    };
  }
  const baseline = await captureInitialGitState(task.workspace_path);
  if (!baseline.head || !baseline.statusHash || !baseline.worktreeFingerprint) {
    return { ok: false, status: "ENGINE_ADOPTION_PROMOTION_BASELINE_UNAVAILABLE", task_id: task.task_id };
  }
  const promotedAt = new Date().toISOString();
  task.dry_run = false;
  task.initial_head = baseline.head;
  task.initial_git_status_hash = baseline.statusHash;
  task.initial_worktree_fingerprint = baseline.worktreeFingerprint;
  task.phase_index = 0;
  task.phase_key = REPO_RC_PHASE_PLAN[0];
  task.phase_plan = [...REPO_RC_PHASE_PLAN];
  task.auto_iteration_count = 0;
  task.cycle_round_index = 0;
  task.cycle_progress_fingerprint = null;
  task.cycle_progress_repeat_count = 0;
  task.cycle_checkpoint_at = null;
  task.cycle_checkpoint_round_index = null;
  task.cycle_checkpoint_stop_reason = null;
  task.execution_blocked_stage = null;
  task.execution_blocked_reason = null;
  task.execution_blocked_receipt = null;
  task.execution_completed_at = null;
  task.composer_ready_at = null;
  task.composer_preflight_status = null;
  task.composer_preflight_target_id = null;
  task.status = "queued";
  task.next_action = "engine tick: reconnaissance";
  task.updated_at = promotedAt;
  const event = await appendEvent(paths, {
    task_id: task.task_id,
    event: "engine_adoption_promoted_to_live",
    source: "engine",
    data: {
      promoted_at: promotedAt,
      chat_id: task.chat_id ?? null,
      target_id: task.target_id ?? null,
      initial_head: baseline.head,
      initial_git_status_hash: baseline.statusHash,
      initial_worktree_fingerprint: baseline.worktreeFingerprint,
    },
  });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return {
    ok: true,
    status: "ENGINE_ADOPTION_PROMOTED_TO_LIVE",
    task_id: task.task_id,
    chat_id: task.chat_id ?? null,
    target_id: task.target_id ?? null,
    initial_head: baseline.head,
    initial_git_status_hash: baseline.statusHash,
    initial_worktree_fingerprint: baseline.worktreeFingerprint,
    event_id: event.event_id,
  };
}

export async function findActiveEngineTaskByComponentWorkspace(paths: EnginePaths, input: { component: string; workspacePath: string; executionSpecificationHash?: string }): Promise<Record<string, unknown> | null> {
  await ensureReadRuntime(paths);
  const component = input.component.trim().toLowerCase();
  const workspacePath = path.resolve(input.workspacePath).toLowerCase();
  const tasks = await readTaskSummary(paths);
  const match = [...tasks].reverse().find((task) => !TERMINAL_TASK_STATUSES.has(task.status)
    && typeof task.conversation_deleted_at !== "string"
    && !(task.execution_blocked_stage === "answer_capture" && task.execution_blocked_reason === "TASK_BINDING_NOT_FOUND")
    && task.component === component
    && (!input.executionSpecificationHash || task.execution_specification_hash === input.executionSpecificationHash)
    && path.resolve(task.workspace_path).toLowerCase() === workspacePath);
  return match ? {
    task_id: match.task_id,
    status: match.status,
    chat_id: match.chat_id ?? null,
    target_id: match.target_id ?? null,
    component: match.component,
    workspace_path: match.workspace_path,
    dry_run: match.dry_run,
    mutation_policy: match.mutation_policy ?? null,
    execution_authorized: match.execution_authorized === true,
    max_auto_iterations: match.max_auto_iterations ?? null,
    rate_limit_attempt: match.rate_limit_attempt ?? 0,
    rate_limit_cooldown_until: match.rate_limit_cooldown_until ?? null,
    execution_specification_hash: match.execution_specification_hash ?? null,
    execution_specification_path: match.execution_specification_path ?? null,
    submitted_at: match.submitted_at ?? null,
    answer_captured_at: match.answer_captured_at ?? null,
    decision_recorded_at: match.decision_recorded_at ?? null,
    reply_back_sent_at: match.reply_back_sent_at ?? null,
    auto_iteration_count: match.auto_iteration_count ?? 0,
    cycle_round_index: match.cycle_round_index ?? 0,
  } : null;
}

export function isEngineTaskPreSubmitReconfigurable(task: Record<string, unknown>): boolean {
  return typeof task.task_id === "string"
    && task.submitted_at == null
    && task.answer_captured_at == null
    && task.decision_recorded_at == null
    && task.reply_back_sent_at == null
    && (typeof task.auto_iteration_count !== "number" || task.auto_iteration_count === 0)
    && (typeof task.cycle_round_index !== "number" || task.cycle_round_index === 0);
}

export async function resetEngineTaskForPreSubmitReconfiguration(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, status: "ENGINE_PRE_SUBMIT_RECONFIGURATION_TASK_NOT_FOUND", task_id: taskId };
  const snapshot = task as unknown as Record<string, unknown>;
  if (!isEngineTaskPreSubmitReconfigurable(snapshot)) {
    return { ok: false, status: "ENGINE_PRE_SUBMIT_RECONFIGURATION_NOT_SAFE", task_id: taskId, submitted_at: task.submitted_at ?? null, answer_captured_at: task.answer_captured_at ?? null, auto_iteration_count: task.auto_iteration_count ?? 0, cycle_round_index: task.cycle_round_index ?? 0 };
  }
  const previous = {
    mutation_policy: task.mutation_policy ?? null,
    execution_specification_hash: task.execution_specification_hash ?? null,
    chat_id: task.chat_id ?? null,
    target_id: task.target_id ?? null,
    draft_hash: task.draft_hash ?? null,
    rate_limit_cooldown_until: task.rate_limit_cooldown_until ?? null,
  };
  task.session_binding_id = undefined;
  task.session_binding_path = undefined;
  task.consumer_bindings = task.consumer_bindings?.filter((binding) => binding.consumer !== "chatgpt");
  // These markers belong to the abandoned conversation, not the unchanged execution specification.
  for (const key of [
    "conversation_deleted_at", "conversation_delete_attempted_at", "conversation_delete_status",
    "conversation_delete_transport", "conversation_delete_latency_ms", "conversation_delete_requires_page_reopen", "conversation_delete_receipt",
    "browser_target_close_attempted_at", "browser_target_closed_at", "browser_target_close_status", "browser_target_closed_id", "browser_target_close_reason",
    "title_prefixed_at", "title_prefix_status", "title_prefix_attempted_at", "title_prefix_abandoned_at",
    "ready_to_delete", "delete_ready_at", "baseline_assistant_hash",
  ]) snapshot[key] = null;
  task.conversation_delete_attempt_count = 0;
  task.chat_id = null;
  task.target_id = null;
  task.current_url = null;
  task.composer_ready_at = null;
  task.composer_preflight_status = null;
  task.composer_preflight_target_id = null;
  task.draft_hash = null;
  task.draft_length = null;
  task.prompt_path = null;
  task.rate_limit_attempt = 0;
  task.rate_limit_detected_at = null;
  task.rate_limit_dismissed_at = null;
  task.rate_limit_cooldown_until = null;
  task.rate_limit_target_id = null;
  task.execution_blocked_stage = null;
  task.execution_blocked_reason = null;
  task.execution_blocked_receipt = null;
  task.execution_completed_at = null;
  task.status = "executing";
  task.next_action = "bind fresh Chat root after pre-submit reconfiguration";
  task.updated_at = new Date().toISOString();
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_pre_submit_reconfiguration_reset", source: "engine", data: { previous, next_action: task.next_action } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, status: "ENGINE_PRE_SUBMIT_RECONFIGURATION_RESET", task_id: task.task_id, event_id: event.event_id, previous };
}

export async function getEngineStatus(paths: EnginePaths): Promise<Record<string, unknown>> {
  await ensureReadRuntime(paths);
  const tasks = await readTaskSummary(paths);
  const counts = tasks.reduce<Record<string, number>>((carry, task) => {
    carry[task.status] = (carry[task.status] ?? 0) + 1;
    return carry;
  }, {});
  const dispatchReadyTasks = tasks.filter((task) => task.status === "dispatch_ready");
  const dispatchReadyByTemplate = dispatchReadyTasks.reduce<Record<string, number>>((carry, task) => {
    const dispatchClass = task.background_dispatch_class ?? "legacy_or_unclassified";
    carry[dispatchClass] = (carry[dispatchClass] ?? 0) + 1;
    return carry;
  }, {});
  const backgroundDispatchReadyCount = dispatchReadyTasks.filter((task) => task.background_dispatch_class === "red_evidence").length;
  const legacyDispatchReadyCount = dispatchReadyTasks.length - backgroundDispatchReadyCount;
  const freshCutoff = Date.now() - 6 * 60 * 60 * 1000;
  const pressureCounts: Record<string, number> = {};
  let staleNonterminalTaskCount = 0;
  for (const task of tasks) {
    if (["paused", "stopped", "cancelled"].includes(task.management_state ?? "active") || task.status === "paused" || TERMINAL_TASK_STATUSES.has(task.status) || task.ready_to_delete === true || typeof task.execution_completed_at === "string" || typeof task.conversation_deleted_at === "string") continue;
    const executionUpdatedAt = task.status === "waiting_assistant"
      ? (task.submitted_at ?? task.updated_at ?? "")
      : (task.status === "evaluating" ? (task.answer_captured_at ?? task.updated_at ?? "") : (task.updated_at ?? ""));
    const updatedAt = Date.parse(executionUpdatedAt);
    if (!Number.isFinite(updatedAt) || updatedAt < freshCutoff) {
      staleNonterminalTaskCount += 1;
      continue;
    }
    pressureCounts[task.status] = (pressureCounts[task.status] ?? 0) + 1;
  }
  const pressureTaskCount = Object.values(pressureCounts).reduce((sum, count) => sum + count, 0);
  const activeTaskCount = ["executing", "waiting_assistant", "running"].reduce((sum, status) => sum + (pressureCounts[status] ?? 0), 0);
  const queuedTaskCount = ["queued", "pending", "ready", "planned", "dispatch_ready"].reduce((sum, status) => sum + (pressureCounts[status] ?? 0), 0);
  const pressureTasks = tasks
    .filter((task) => {
      if (["paused", "stopped", "cancelled"].includes(task.management_state ?? "active") || task.status === "paused" || TERMINAL_TASK_STATUSES.has(task.status) || task.ready_to_delete === true || typeof task.execution_completed_at === "string" || typeof task.conversation_deleted_at === "string") return false;
      const executionUpdatedAt = task.status === "waiting_assistant"
        ? (task.submitted_at ?? task.updated_at ?? "")
        : (task.status === "evaluating" ? (task.answer_captured_at ?? task.updated_at ?? "") : (task.updated_at ?? ""));
      const updatedAt = Date.parse(executionUpdatedAt);
      return Number.isFinite(updatedAt) && updatedAt >= freshCutoff;
    })
    .sort((a, b) => (b.updated_at ?? "").localeCompare(a.updated_at ?? ""))
    .slice(0, 50)
    .map((task) => ({
      task_id: task.task_id,
      component: task.component,
      status: task.status,
      updated_at: task.updated_at,
      next_action: task.next_action,
      execution_blocked_stage: task.execution_blocked_stage ?? null,
      execution_blocked_reason: task.execution_blocked_reason ?? null,
    }));
  const latest = (await tailEngineEvent(paths, undefined, 1)).events[0] ?? null;
  return { ok: true, root: paths.root, run_dir: paths.runDir, log_dir: paths.logDir, task_count: tasks.length, counts, dispatch_ready_breakdown: { total: dispatchReadyTasks.length, background_eligible: backgroundDispatchReadyCount, legacy_or_unclassified: legacyDispatchReadyCount, by_template: dispatchReadyByTemplate }, pressure_counts: pressureCounts, pressure_task_count: pressureTaskCount, stale_nonterminal_task_count: staleNonterminalTaskCount, execution_pressure: { active_task_count: activeTaskCount, queued_task_count: queuedTaskCount }, pressure_tasks: pressureTasks, latest_event: latest };
}

export async function setEngineManagementState(paths: EnginePaths, taskId: string, action: "pause" | "resume"): Promise<Record<string, unknown>> {
  if (action === "resume" && maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
  await ensureWriteRuntime(paths);
  if (!/^engine-[a-zA-Z0-9-]+$/.test(taskId)) return { ok: false, status: "ENGINE_TASK_ID_INVALID" };
  const lockPath = path.join(paths.lockDir, taskId + ".management.lock");
  let lock;
  try {
    lock = await acquireManagementLock(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { ok: false, status: "ENGINE_TASK_BUSY", task_id: taskId };
    throw error;
  }
  try {
    const task = await readTask(paths, taskId);
    if (!task) return { ok: false, status: "ENGINE_TASK_NOT_FOUND", task_id: taskId };
    if (TERMINAL_TASK_STATUSES.has(task.status)) return { ok: false, status: "ENGINE_TASK_TERMINAL", task_id: taskId, task_status: task.status };
    const previous = task.management_state ?? "active";
    if (action === "resume" && previous !== "paused") return { ok: false, status: "ENGINE_TASK_NOT_MANUALLY_PAUSED", task_id: taskId, management_state: previous };
    const next = action === "pause" ? "paused" : "active";
    if (previous === next) return { ok: true, status: "ENGINE_MANAGEMENT_UNCHANGED", task_id: taskId, management_state: next };
    const event = await appendEvent(paths, { task_id: taskId, event: "engine_management_" + action, source: "cli", data: { previous, next, task_status: task.status, reason: "explicit_operator_request" } });
    task.management_state = next;
    task.updated_at = event.ts;
    task.last_event_id = event.event_id;
    await writeTaskFile(paths, task);
    return { ok: true, status: "ENGINE_MANAGEMENT_" + action.toUpperCase(), task_id: taskId, task_status: task.status, management_state: next, event_id: event.event_id };
  } finally {
    await lock.close();
    await unlink(lockPath).catch(() => undefined);
  }
}

export async function listEngineTask(paths: EnginePaths): Promise<Record<string, unknown>> {
  await ensureReadRuntime(paths);
  const tasks = await readTaskSummary(paths);
  return { ok: true, count: tasks.length, tasks };
}

export async function workerTick(paths: EnginePaths, taskId?: string): Promise<Record<string, unknown>> {
  if (taskId !== undefined && !/^engine-[a-zA-Z0-9_-]{1,200}$/.test(taskId)) throw new Error("ENGINE_TASK_IDENTITY_INVALID");
  if (!deploymentAdmissionRequired()) return workerTickInternal(paths, taskId, process.platform === "linux");
  // No path override or fixture helper can be selected via the MCP route.
  if (!paths.taskDir || !paths.runDir || !paths.lockDir || !paths.sessionDir || !paths.logDir || !paths.eventLog) throw new Error("DEPLOYMENT_PRODUCER_NOT_ADMITTED:engine_tick_paths");
  const run=await assertEngineOwnedDirectory(paths.runDir);
  if (run!=="/var/lib/console-mcp/run/engine" ||
      await assertEngineOwnedDirectory(paths.taskDir)!==path.join(run,"task") ||
      await assertEngineOwnedDirectory(paths.lockDir)!==path.join(run,"lock") ||
      await assertEngineOwnedDirectory(paths.sessionDir)!==path.join(run,"session") ||
      await realpath(path.dirname(paths.eventLog))!==await assertEngineOwnedDirectory(paths.logDir) ||
      path.basename(paths.eventLog)!=="event.jsonl") throw new Error("DEPLOYMENT_PRODUCER_NOT_ADMITTED:engine_tick_paths");
  const { withDeploymentSharedAdmission } = await import("../Infrastructure/Process/DeploymentAdmission.js");
  return withDeploymentSharedAdmission(async()=>{
    const result=await workerTickInternal(paths,taskId,true,true);
    return {value:result,disposition:"release_confirmed"};
  });
}

async function workerTickInternal(paths: EnginePaths, taskId: string | undefined, durable: boolean, preprovisioned = false): Promise<Record<string, unknown>> {
  if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
  if (!preprovisioned) await ensureWriteRuntime(paths);
  let task = taskId ? await readTask(paths, taskId) : (await readTaskSummary(paths)).find((item) => (item.status === "queued" || item.status === "planned" || item.status === "running") && !["paused", "stopped", "cancelled"].includes(item.management_state ?? "active"));
  if (!task) {
    const event = await appendEvent(paths, { task_id: null, event: "tick_no_task", source: "engine", data: {} });
    return { ok: true, status: "idle", event_id: event.event_id };
  }
  if (task.management_state === "paused" || task.management_state === "stopped" || task.management_state === "cancelled" || task.status === "paused") {
    return { ok: true, status: "management_hold", task_id: task.task_id, next_action: "explicit operator resume required" };
  }
  if (TERMINAL_TASK_STATUSES.has(task.status)) {
    const event = await appendEvent(paths, { task_id: task.task_id, event: "tick_skipped_terminal", source: "engine", data: { status: task.status, next_action: task.next_action } });
    return { ok: true, status: "idle", task_id: task.task_id, after_status: task.status, next_action: task.next_action, event_id: event.event_id };
  }
  if (!/^engine-[a-zA-Z0-9_-]{1,200}$/.test(task.task_id)) throw new Error("ENGINE_TASK_IDENTITY_INVALID");
  const lockPath = path.join(paths.lockDir, task.task_id + ".lock");
  let tickLock: Awaited<ReturnType<typeof open>>;
  try {
    tickLock = durable ? await acquireDurableEngineLock(lockPath) : await open(lockPath,"wx");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code!=="EEXIST") throw error;
    const event = await appendEvent(paths, { task_id: task.task_id, event: "tick_skipped_locked", source: "engine", data: { lock_path: lockPath } });
    return { ok: false, status: "locked", task_id: task.task_id, event_id: event.event_id };
  }
  let completed=false;
  try {
    if(!durable) await tickLock.writeFile(JSON.stringify({task_id:task.task_id,pid:process.pid}));
    const id=task.task_id;
    const file=path.join(paths.taskDir,id+".json");
    const revision=durable ? await readEngineRevision(file) : await readFile(file);
    const refreshed=await readTask(paths,id);
    if(!refreshed||!(durable?await readEngineRevision(file):await readFile(file)).equals(revision))throw new Error("ENGINE_TICK_REVISION_DRIFT");
    task=refreshed;
    if(maintenanceReplayHeld(id)||task.management_state==="paused"||task.management_state==="stopped"||task.management_state==="cancelled"||!["queued","planned","running"].includes(task.status)){
      completed=true;return {ok:true,status:"management_hold",task_id:id,next_action:"task state no longer eligible for tick"};
    }
    normalizePhase(task);
    const before = task.status;
    const phaseBefore = task.phase_key ?? REPO_RC_PHASE_PLAN[0];
    const currentIndex = task.phase_index ?? 0;
    const isLastPhase = currentIndex >= REPO_RC_PHASE_PLAN.length - 1;
    const authorized = isTaskExecutionAuthorized(task);
    const decision = isLastPhase
      ? (authorized
        ? { status: "dispatch_ready", event: "task_phase_plan_complete_dispatch_ready", next: "repo_rc_implementation phase plan complete; execution_authorized=true; dispatch executor wave via write.engine.cycle.step/run_n" }
        : { status: "waiting_user", event: "task_waiting_user", next: "repo_rc_implementation phase plan complete; approve executor wave" })
      : { status: "running", event: "task_phase_completed", next: "engine tick: " + REPO_RC_PHASE_PLAN[currentIndex + 1] };
    task.status = decision.status;
    task.phase_index = isLastPhase ? currentIndex : currentIndex + 1;
    task.phase_key = REPO_RC_PHASE_PLAN[task.phase_index];
    task.phase_plan = [...REPO_RC_PHASE_PLAN];
    task.next_action = decision.next;
    task.updated_at = new Date().toISOString();
    const event = await appendEvent(paths, { task_id: task.task_id, event: decision.event, source: "engine", data: { before_status: before, after_status: task.status, phase_before: phaseBefore, phase_after: task.phase_key, next_action: task.next_action, component: task.component, workspace_path: task.workspace_path, dry_run: task.dry_run } });
    const executorRequest = await writeExecutorRequest(paths, task, phaseBefore);
    const executorEvent = await appendEvent(paths, { task_id: task.task_id, event: "executor_request_prepared", source: "engine", data: executorRequest });
    task.executor_request_id = String(executorRequest.request_id);
    task.executor_request_path = String(executorRequest.request_path);
    task.last_event_id = executorEvent.event_id;
    await saveTask(paths, task, durable ? revision : undefined);
    completed=true;
    return { ok: true, task_id: task.task_id, before_status: before, after_status: task.status, phase_before: phaseBefore, phase_after: task.phase_key, event_id: event.event_id, executor_event_id: executorEvent.event_id, next_action: task.next_action, executor_request: executorRequest };
  } finally {
    // Unknown outcome retains a durable lock instead of claiming recovery.
    if(durable){
      if(completed)await releaseDurableEngineLock(lockPath,tickLock);
      else await tickLock.close();
    }else{
      await tickLock.close();
      if(completed)await rename(lockPath,path.join(paths.lockDir,task.task_id+"."+Date.now()+".released"));
    }
  }
}

export async function runWorkerLoop(paths: EnginePaths, options: { taskId?: string; maxTicks?: number; stopOnIdle?: boolean; stopOnWaitingUser?: boolean } = {}): Promise<Record<string, unknown>> {
  assertDeploymentProducerSupported("engine_worker_loop");
  await ensureWriteRuntime(paths);
  const maxTicks = options.maxTicks === undefined ? null : Math.max(1, Math.min(options.maxTicks, 50));
  const stopOnIdle = options.stopOnIdle ?? true;
  const stopOnWaitingUser = options.stopOnWaitingUser ?? true;
  const loopId = "worker-" + stamp() + "-" + crypto.randomBytes(4).toString("hex");
  const tickResults: Record<string, unknown>[] = [];
  let stopReason = "max_ticks";
  let previousTickSignature: string | null = null;
  for (let index = 0; maxTicks === null || index < maxTicks; index += 1) {
    const result = await workerTick(paths, options.taskId);
    tickResults.push(result);
    await appendWorkerLog(paths, { loop_id: loopId, tick_index: index, result });
    if (stopOnIdle && result.status === "idle") {
      stopReason = "idle";
      break;
    }
    if (stopOnWaitingUser && result.after_status === "waiting_user") {
      stopReason = "waiting_user";
      break;
    }
    if (result.after_status === "dispatch_ready") {
      stopReason = "dispatch_ready";
      break;
    }
    if (result.ok === true && typeof result.after_status === "string") {
      const signature = JSON.stringify({ phase_before: result.phase_before ?? null, phase_after: result.phase_after ?? null, next_action: result.next_action ?? null, status: result.after_status });
      if (previousTickSignature !== null && signature === previousTickSignature) {
        stopReason = "ENGINE_WORKER_STALLED_NO_PROGRESS";
        break;
      }
      previousTickSignature = signature;
    } else {
      previousTickSignature = null;
    }
  }
  return { ok: true, loop_id: loopId, task_id: options.taskId ?? null, max_ticks: maxTicks, tick_count: tickResults.length, stop_reason: stopReason, ticks: tickResults };
}


function upsertEngineConsumerBinding(task: EngineTask, binding: EngineConsumerBinding): void {
  const existing = Array.isArray(task.consumer_bindings) ? task.consumer_bindings : [];
  const index = existing.findIndex((candidate) => candidate.consumer === binding.consumer && candidate.transport === binding.transport);
  if (index >= 0) {
    const previous = existing[index];
    existing[index] = { ...binding, created_at: previous.created_at || binding.created_at };
  } else {
    existing.push(binding);
  }
  task.consumer_bindings = existing;
}

export async function bindEngineConsumerSession(
  paths: EnginePaths,
  taskId: string,
  input: {
    consumer: string;
    transport: string;
    conversationId?: string | null;
    sessionId?: string | null;
    targetId?: string | null;
    currentUrl?: string | null;
    model?: string | null;
    metadata?: Record<string, unknown> | null;
  },
): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const consumer = input.consumer.trim().toLowerCase();
  const transport = input.transport.trim().toLowerCase();
  if (!consumer || !transport) return { ok: false, error: "consumer_and_transport_required", task_id: taskId };

  const recordedAt = new Date().toISOString();
  const bindingId = "consumer-binding-" + stamp() + "-" + crypto.randomBytes(4).toString("hex");
  const bindingPath = path.join(paths.sessionDir, bindingId + ".json");
  const binding: EngineConsumerBinding = {
    consumer,
    transport,
    binding_id: bindingId,
    conversation_id: input.conversationId ?? null,
    session_id: input.sessionId ?? null,
    target_id: input.targetId ?? null,
    current_url: input.currentUrl ?? null,
    model: input.model ?? null,
    metadata: input.metadata ?? null,
    created_at: recordedAt,
    updated_at: recordedAt,
  };
  await writeFile(bindingPath, JSON.stringify({ ok: true, task_id: task.task_id, ...binding }, null, 2) + "\n", "utf8");
  upsertEngineConsumerBinding(task, binding);
  const event = await appendEvent(paths, {
    task_id: task.task_id,
    event: "engine_consumer_bound",
    source: "engine",
    data: { ...binding, binding_path: bindingPath },
  });
  task.last_event_id = event.event_id;
  task.updated_at = recordedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, binding_path: bindingPath, event_id: event.event_id, ...binding };
}

export async function bindEngineChatSession(paths: EnginePaths, taskId: string, bindingInput: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const bindingId = "binding-" + stamp() + "-" + crypto.randomBytes(4).toString("hex");
  const bindingPath = path.join(paths.sessionDir, bindingId + ".json");
  const selected = typeof bindingInput.selected === "object" && bindingInput.selected !== null ? bindingInput.selected as Record<string, unknown> : {};
  const chatId = stringOrNull(bindingInput.chat_id) ?? stringOrNull(selected.chat_id);
  const targetId = stringOrNull(selected.id) ?? stringOrNull(bindingInput.target_id);
  const currentUrl = stringOrNull(bindingInput.current_url) ?? stringOrNull(selected.url);
  const existingChatId = stringOrNull(task.chat_id);
  if (existingChatId !== null && chatId !== existingChatId) {
    return {
      ok: false,
      status: "ENGINE_CHAT_BIND_CHAT_ID_MISMATCH",
      task_id: task.task_id,
      expected_chat_id: existingChatId,
      observed_chat_id: chatId,
      target_id: targetId,
      current_url: currentUrl,
      next_action: "rebind the exact durable conversation; do not replace an existing chat identity with a root or different chat",
    };
  }
  const binding = {
    ok: true,
    binding_id: bindingId,
    binding_path: bindingPath,
    task_id: task.task_id,
    component: task.component,
    workspace_path: task.workspace_path,
    chat_id: chatId,
    target_id: targetId,
    current_url: currentUrl,
    status: "ENGINE_CHAT_SESSION_BOUND",
    opened: bindingInput,
    created_at: new Date().toISOString(),
  };
  await writeFile(bindingPath, JSON.stringify(binding, null, 2) + "\n", "utf8");
  const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_chat_bound", source: "engine", data: binding });
  task.session_binding_id = bindingId;
  task.session_binding_path = bindingPath;
  task.chat_id = chatId;
  task.target_id = targetId;
  task.current_url = currentUrl;
  upsertEngineConsumerBinding(task, {
    consumer: "chatgpt",
    transport: "browser",
    binding_id: bindingId,
    conversation_id: chatId,
    session_id: null,
    target_id: targetId,
    current_url: currentUrl,
    model: null,
    metadata: null,
    created_at: String(binding.created_at),
    updated_at: String(binding.created_at),
  });
  task.browser_target_close_attempted_at = null;
  task.browser_target_close_status = null;
  task.browser_target_closed_id = null;
  task.browser_target_close_reason = null;
  task.browser_target_closed_at = null;
  task.composer_ready_at = null;
  task.composer_preflight_status = null;
  task.composer_preflight_target_id = null;
  task.status = "executing";
  task.execution_blocked_stage = null;
  task.execution_blocked_reason = null;
  task.execution_blocked_receipt = null;
  task.next_action = "wait for stable composer readiness";
  task.last_event_id = event.event_id;
  task.updated_at = new Date().toISOString();
  await saveTask(paths, task);
  return { ...binding, event_id: event.event_id };
}

export async function recordEngineConversationDeletion(paths: EnginePaths, taskId: string, input: { status: string; deleted: boolean; receipt?: Record<string, unknown> | null }): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const recordedAt = new Date().toISOString();
  const receipt = input.receipt ?? null;
  const deleteReadyAt = typeof task.delete_ready_at === "string" ? task.delete_ready_at : (typeof task.answer_captured_at === "string" ? task.answer_captured_at : null);
  const deleteReadyAtMs = deleteReadyAt ? Date.parse(deleteReadyAt) : Number.NaN;
  const deleteLatencyMs = Number.isFinite(deleteReadyAtMs) ? Math.max(0, Date.parse(recordedAt) - deleteReadyAtMs) : null;
  const deleteTransport = receipt && typeof receipt.auth_session_http_status === "number"
    ? "authenticated_backend"
    : (receipt && typeof receipt.transport === "string" ? String(receipt.transport) : "browser_session_unknown");
  const requiresPageReopen = input.deleted !== true && deleteTransport !== "authenticated_backend";
  const attemptCount = (task.conversation_delete_attempt_count ?? 0) + 1;
  const event = await appendEvent(paths, {
    task_id: task.task_id,
    event: input.deleted ? "conversation_deleted" : "conversation_delete_attempted",
    source: "engine",
    data: { status: input.status, deleted: input.deleted, receipt, recorded_at: recordedAt, delete_ready_at: deleteReadyAt, delete_latency_ms: deleteLatencyMs, delete_transport: deleteTransport, delete_attempt_count: attemptCount, requires_page_reopen: requiresPageReopen },
  });
  task.conversation_delete_attempted_at = recordedAt;
  task.conversation_delete_attempt_count = attemptCount;
  task.conversation_delete_status = input.status;
  task.conversation_delete_transport = deleteTransport;
  task.conversation_delete_latency_ms = deleteLatencyMs;
  task.conversation_delete_requires_page_reopen = requiresPageReopen;
  task.conversation_delete_receipt = receipt;
  if (input.deleted) {
    task.conversation_deleted_at = recordedAt;
    if (task.ready_to_delete === true) {
      task.status = "completed";
      task.execution_blocked_stage = null;
      task.execution_blocked_reason = null;
      task.execution_blocked_receipt = null;
      task.execution_completed_at = recordedAt;
      task.next_action = "execution complete";
    }
  }
  task.last_event_id = event.event_id;
  task.updated_at = recordedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, conversation_delete_status: input.status, conversation_deleted_at: input.deleted ? recordedAt : null };
}

export async function recordEngineChatMaterialization(paths: EnginePaths, taskId: string, input: { chatId: string; targetId: string; currentUrl?: string | null; source?: "cli" | "mcp" | "engine" }): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const recordedAt = new Date().toISOString();
  const event = await appendEvent(paths, {
    task_id: task.task_id,
    event: "executor_chat_materialized",
    source: input.source ?? "engine",
    data: { chat_id: input.chatId, target_id: input.targetId, current_url: input.currentUrl ?? null, materialized_at: recordedAt },
  });
  task.chat_id = input.chatId;
  task.target_id = input.targetId;
  if (input.currentUrl) task.current_url = input.currentUrl;
  task.last_event_id = event.event_id;
  task.updated_at = recordedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, chat_id: input.chatId, target_id: input.targetId, current_url: input.currentUrl ?? null, materialized_at: recordedAt };
}

export async function recordEngineComposerPreflight(paths: EnginePaths, taskId: string, preflight: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  if (preflight.ok !== true || preflight.ready !== true) return { ok: false, error: "composer_preflight_not_ready", task_id: taskId };
  const readyAt = new Date().toISOString();
  task.composer_ready_at = readyAt;
  task.composer_preflight_status = stringOrNull(preflight.status) ?? "COMPOSER_READINESS_READY";
  task.composer_preflight_target_id = stringOrNull(preflight.target_id) ?? task.target_id ?? null;
  task.status = "executing";
  task.next_action = "draft phase prompt";
  task.updated_at = readyAt;
  const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_composer_ready", source: "engine", data: { ...preflight, composer_ready_at: readyAt } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, composer_ready_at: readyAt, composer_preflight_status: task.composer_preflight_status, target_id: task.composer_preflight_target_id };
}

export async function recordEngineRateLimitCooldown(paths: EnginePaths, taskId: string, input: { targetId: string | null; retryAfterMs?: number | null; dismissed: boolean; detection?: Record<string, unknown> | null; dismissal?: Record<string, unknown> | null }): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const attempt = Math.max(1, (task.rate_limit_attempt ?? 0) + 1);
  const schedule = [90000, 180000, 300000, 600000, 900000];
  const fallbackMs = schedule[Math.min(attempt - 1, schedule.length - 1)];
  const retryAfterMs = Math.max(30000, Math.min(input.retryAfterMs ?? fallbackMs, 900000));
  const detectedAt = new Date().toISOString();
  const cooldownUntil = new Date(Date.now() + retryAfterMs).toISOString();
  task.rate_limit_attempt = attempt;
  task.rate_limit_detected_at = detectedAt;
  task.rate_limit_dismissed_at = input.dismissed ? detectedAt : task.rate_limit_dismissed_at ?? null;
  task.rate_limit_cooldown_until = cooldownUntil;
  task.rate_limit_target_id = input.targetId;
  task.status = "waiting_runtime";
  task.execution_blocked_stage = "rate_limit_cooldown";
  task.execution_blocked_reason = "CHATGPT_RATE_LIMIT_COOLDOWN";
  task.next_action = `wait until ${cooldownUntil}; then re-probe the same bound target without creating a new task`;
  task.updated_at = detectedAt;
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_rate_limit_cooldown_recorded", source: "engine", data: { attempt, detected_at: detectedAt, cooldown_until: cooldownUntil, retry_after_ms: retryAfterMs, target_id: input.targetId, dismissed: input.dismissed, detection: input.detection ?? null, dismissal: input.dismissal ?? null } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, status: task.status, attempt, detected_at: detectedAt, cooldown_until: cooldownUntil, retry_after_ms: retryAfterMs, dismissed: input.dismissed, event_id: event.event_id };
}

export async function clearEngineRateLimitCooldown(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  if (!task.rate_limit_cooldown_until && !task.rate_limit_detected_at) return { ok: true, task_id: task.task_id, cleared: false, status: "ENGINE_RATE_LIMIT_STATE_ALREADY_CLEAR" };
  const previous = { attempt: task.rate_limit_attempt ?? 0, detected_at: task.rate_limit_detected_at ?? null, dismissed_at: task.rate_limit_dismissed_at ?? null, cooldown_until: task.rate_limit_cooldown_until ?? null, target_id: task.rate_limit_target_id ?? null };
  task.rate_limit_attempt = 0;
  task.rate_limit_detected_at = null;
  task.rate_limit_dismissed_at = null;
  task.rate_limit_cooldown_until = null;
  task.rate_limit_target_id = null;
  task.updated_at = new Date().toISOString();
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_rate_limit_cooldown_cleared", source: "engine", data: { previous } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, cleared: true, status: "ENGINE_RATE_LIMIT_STATE_CLEARED", event_id: event.event_id, previous };
}

export async function recordEngineExecutionOutcome(paths: EnginePaths, taskId: string, input: { status: "blocked" | "waiting_runtime" | "completed" | "failed"; stage?: string | null; reason?: string | null; nextAction?: string | null; receipt?: Record<string, unknown> | null }): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const recordedAt = new Date().toISOString();
  task.status = input.status;
  task.execution_blocked_stage = input.status === "completed" ? null : input.stage ?? null;
  task.execution_blocked_reason = input.status === "completed" ? null : input.reason ?? null;
  task.execution_blocked_receipt = input.status === "completed" ? null : input.receipt ?? null;
  task.execution_completed_at = input.status === "completed" ? recordedAt : null;
  task.next_action = input.nextAction ?? (input.status === "completed" ? "execution complete" : "inspect execution outcome and retry safely");
  task.updated_at = recordedAt;
  const event = await appendEvent(paths, { task_id: task.task_id, event: `engine_execution_${input.status}`, source: "engine", data: { status: input.status, stage: input.stage ?? null, reason: input.reason ?? null, receipt: input.receipt ?? null, next_action: task.next_action, recorded_at: recordedAt } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, status: task.status, event_id: event.event_id, stage: task.execution_blocked_stage, reason: task.execution_blocked_reason, receipt: task.execution_blocked_receipt ?? null };
}

export async function recordEngineBrowserTargetClosure(paths: EnginePaths, taskId: string, input: { targetId: string; status: string; reason: string; closed: boolean; receipt?: Record<string, unknown> | null }): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const recordedAt = new Date().toISOString();
  task.browser_target_close_attempted_at = recordedAt;
  task.browser_target_close_status = input.status;
  task.browser_target_closed_id = input.targetId;
  task.browser_target_close_reason = input.reason;
  task.browser_target_closed_at = input.closed ? recordedAt : null;
  if (input.closed) {
    task.target_id = null;
    task.composer_ready_at = null;
    task.composer_preflight_status = null;
    task.composer_preflight_target_id = null;
    if (task.rate_limit_target_id === input.targetId) task.rate_limit_target_id = null;
  }
  task.updated_at = recordedAt;
  const event = await appendEvent(paths, {
    task_id: task.task_id,
    event: input.closed ? "engine_browser_target_closed" : "engine_browser_target_close_not_completed",
    source: "engine",
    data: {
      target_id: input.targetId,
      chat_id: task.chat_id ?? null,
      status: input.status,
      reason: input.reason,
      closed: input.closed,
      conversation_deleted: false,
      receipt: input.receipt ?? null,
      recorded_at: recordedAt,
    },
  });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return {
    ok: true,
    task_id: task.task_id,
    event_id: event.event_id,
    target_id: input.targetId,
    chat_id: task.chat_id ?? null,
    closed: input.closed,
    conversation_deleted: false,
    browser_target_closed_at: task.browser_target_closed_at,
    browser_target_close_status: input.status,
  };
}

/**
 * Repair a missing read-only baseline before any execution. The old RunSpec is
 * immutable; the task file is the publication point for the new content-addressed revision.
 */
export async function recoverEnginePreSubmitBaseline(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
  await ensureWriteRuntime(paths);
  if (!/^engine-[a-zA-Z0-9-]+$/.test(taskId)) return { ok: false, status: "ENGINE_TASK_ID_INVALID" };
  const lockPath = path.join(paths.lockDir, taskId + ".management.lock");
  let lock: Awaited<ReturnType<typeof open>>;
  try {
    lock = await acquireManagementLock(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return { ok: false, status: "ENGINE_TASK_BUSY", task_id: taskId };
    throw error;
  }
  try {
    const task = await readTask(paths, taskId);
    if (!task) return { ok: false, status: "ENGINE_TASK_NOT_FOUND", task_id: taskId };
    const reject = (status: string) => ({ ok: false, status, task_id: taskId });
    if (task.mutation_policy !== "read_only" || task.dry_run || task.execution_authorized === true
      || !isEngineTaskPreSubmitReconfigurable(task as unknown as Record<string, unknown>)
      || task.draft_hash != null || task.submitted_hash != null || task.submit_confirmed === true
      || task.assistant_hash != null || task.reply_back_hash != null || task.execution_completed_at != null
      || !["queued", "running", "waiting_user", "blocked", "executing"].includes(task.status)
      || (task.management_state != null && task.management_state !== "active")) return reject("ENGINE_BASELINE_RECOVERY_NOT_SAFE");
    if (hasEngineGitBaseline(task)) return reject("ENGINE_BASELINE_ALREADY_PRESENT");
    if (existsSync(path.join(paths.lockDir, taskId + ".lock")) || existsSync(path.join(paths.lockDir, taskId + ".cycle.lock"))) return reject("ENGINE_TASK_BUSY");
    const before = JSON.stringify(task);
    if (!task.run_spec_path || !task.run_spec_hash || !task.execution_specification_hash) return reject("ENGINE_BASELINE_RECOVERY_SPEC_REQUIRED");
    if (path.resolve(task.run_spec_path) !== path.resolve(paths.sessionDir, "run-spec-" + taskId + ".json")) return reject("ENGINE_BASELINE_RECOVERY_SPEC_PATH_INVALID");
    const previousText = await readFile(task.run_spec_path, "utf8");
    if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
    if (sha256(previousText) !== task.run_spec_hash) return reject("ENGINE_BASELINE_RECOVERY_SPEC_HASH_MISMATCH");
    const previous = JSON.parse(previousText) as Record<string, unknown>;
    if (previous.task_id !== taskId || previous.workspace_path !== task.workspace_path
      || previous.mutation_policy !== "read_only" || previous.execution_specification_hash !== task.execution_specification_hash
      || (previous.initial_head ?? null) !== (task.initial_head ?? null)
      || (previous.initial_git_status_hash ?? null) !== (task.initial_git_status_hash ?? null)
      || (previous.initial_worktree_fingerprint ?? null) !== (task.initial_worktree_fingerprint ?? null)) return reject("ENGINE_BASELINE_RECOVERY_SPEC_MISMATCH");
    const baseline = await captureInitialGitState(task.workspace_path);
    if (!baseline.head || !baseline.statusHash || !baseline.worktreeFingerprint) return reject("ENGINE_READ_ONLY_BASELINE_UNAVAILABLE");
    if ((task.initial_head != null && task.initial_head !== baseline.head)
      || (task.initial_git_status_hash != null && task.initial_git_status_hash !== baseline.statusHash)
      || (task.initial_worktree_fingerprint != null && task.initial_worktree_fingerprint !== baseline.worktreeFingerprint)) return reject("ENGINE_BASELINE_RECOVERY_PARTIAL_MISMATCH");
    const repeated = await captureInitialGitState(task.workspace_path);
    if (JSON.stringify(baseline) !== JSON.stringify(repeated)) return reject("ENGINE_BASELINE_RECOVERY_UNSTABLE");
    const current = await readTask(paths, taskId);
    if (JSON.stringify(current) !== before || existsSync(path.join(paths.lockDir, taskId + ".lock")) || existsSync(path.join(paths.lockDir, taskId + ".cycle.lock"))) return reject("ENGINE_TASK_BUSY");
    if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
    const recoveredAt = new Date().toISOString();
    const revision = {
      ...previous,
      initial_head: baseline.head,
      initial_git_status_hash: baseline.statusHash,
      initial_worktree_fingerprint: baseline.worktreeFingerprint,
      baseline_recovery: { recovered_at: recoveredAt, previous_run_spec_hash: task.run_spec_hash, previous_run_spec_path: task.run_spec_path },
    };
    const revisionText = JSON.stringify(revision, null, 2) + "\n";
    const revisionHash = sha256(revisionText);
    const revisionPath = path.join(paths.sessionDir, "run-spec-" + taskId + "-" + revisionHash + ".json");
    await writeFile(revisionPath, revisionText, { encoding: "utf8", flag: "wx" });
    const event = await appendEvent(paths, { task_id: taskId, event: "engine_pre_submit_baseline_revision_prepared", source: "engine", data: {
      previous_run_spec_hash: task.run_spec_hash, previous_run_spec_path: task.run_spec_path,
      run_spec_hash: revisionHash, run_spec_path: revisionPath,
      initial_head: baseline.head, initial_git_status_hash: baseline.statusHash, initial_worktree_fingerprint: baseline.worktreeFingerprint,
      chat_id: task.chat_id ?? null, target_id: task.target_id ?? null, publication: "task_file_commit_point",
    } });
    task.initial_head = baseline.head;
    task.initial_git_status_hash = baseline.statusHash;
    task.initial_worktree_fingerprint = baseline.worktreeFingerprint;
    task.run_spec_path = revisionPath;
    task.run_spec_hash = revisionHash;
    task.updated_at = recoveredAt;
    task.last_event_id = event.event_id;
    task.next_action = "authorize execution with explicit iteration budget";
    if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
    await writeTaskFile(paths, task);
    return { ok: true, status: "ENGINE_PRE_SUBMIT_BASELINE_RECOVERED", task_id: taskId, run_spec_hash: revisionHash, run_spec_path: revisionPath, event_id: event.event_id, execution_authorized: false };
  } finally {
    await lock.close();
    await unlink(lockPath).catch(() => undefined);
  }
}

export async function authorizeEngineTaskExecution(paths: EnginePaths, taskId: string, input: { authorizedBy: "adopt" | "go"; maxAutoIterations: number }): Promise<Record<string, unknown>> {
  if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  if (task.mutation_policy === "read_only" && !hasEngineGitBaseline(task)) {
    return { ok: false, status: "ENGINE_READ_ONLY_BASELINE_UNAVAILABLE", task_id: taskId, execution_authorized: false };
  }
  if (!Number.isInteger(input.maxAutoIterations) || input.maxAutoIterations < 1 || input.maxAutoIterations > 100)
    return { ok:false, status:"ENGINE_EXECUTION_BUDGET_INVALID", task_id:taskId, execution_authorized:false };
  const authorizedAt = new Date().toISOString();
  const maxAutoIterations = input.maxAutoIterations;
  // Do not invent a sequence for pre-migration or ambiguous grant history.
  const priorGrants = (await readEvent(paths)).filter(e=>e.task_id===taskId && e.event==="engine_execution_authorized");
  const previous = priorGrants.at(-1);
  const grantSequence = priorGrants.length===0 && task.execution_authorized_at==null ? 1 :
    previous?.event_id===task.execution_grant_id && Number.isSafeInteger(task.execution_grant_sequence) &&
      Number(task.execution_grant_sequence)>0 && previous?.data.grant_sequence===task.execution_grant_sequence &&
      priorGrants.length===task.execution_grant_sequence ? Number(task.execution_grant_sequence)+1 : null;
  task.execution_authorized = true;
  task.execution_authorized_by = input.authorizedBy;
  task.execution_authorized_at = authorizedAt;
  task.max_auto_iterations = maxAutoIterations;
  task.updated_at = authorizedAt;
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_execution_authorized", source: "engine", data: { authorized_by: input.authorizedBy, authorized_at: authorizedAt, max_auto_iterations: maxAutoIterations, browser_submit: true, grant_sequence:grantSequence } });
  task.execution_grant_id=event.event_id;
  task.execution_grant_sequence=grantSequence;
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, execution_authorized: true, execution_authorized_by: input.authorizedBy, execution_authorized_at: authorizedAt, max_auto_iterations: maxAutoIterations, event_id: event.event_id, grant_sequence:grantSequence };
}

export async function recordEngineExecutionSpecification(paths: EnginePaths, taskId: string, input: { content: string; sourcePrompt: string; templateVersion?: string; backgroundDispatchClass?: "red_evidence" | "foreground"; mutationPolicy?: "read_only" | "write_allowed"; conversationPolicy?: "standard" | "one_shot"; browserTargetPolicy?: "persistent" | "ephemeral" }): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const content = input.content.trim();
  if (!content) return { ok: false, error: "execution_specification_empty", task_id: taskId };
  const mutationPolicy = input.mutationPolicy ?? detectEngineMutationPolicy(input.sourcePrompt);
  const conversationPolicy = input.conversationPolicy ?? "standard";
  const browserTargetPolicy = input.browserTargetPolicy ?? (conversationPolicy === "one_shot" ? "ephemeral" : "persistent");
  const taskOrigin = detectEngineTaskOrigin(input.sourcePrompt, task.component);
  const gitStagePolicy = detectGitOperationPolicy(input.sourcePrompt, "stage");
  const gitCommitPolicy = detectGitOperationPolicy(input.sourcePrompt, "commit");
  const gitPushPolicy = detectGitOperationPolicy(input.sourcePrompt, "push");
  task.mutation_policy = mutationPolicy;
  task.conversation_policy = conversationPolicy;
  task.browser_target_policy = browserTargetPolicy;
  task.task_origin = taskOrigin;
  task.git_stage_policy = gitStagePolicy;
  task.git_commit_policy = gitCommitPolicy;
  task.git_push_policy = gitPushPolicy;
  const specificationHash = hashEngineExecutionSpecification(content);
  const specificationPath = path.join(paths.sessionDir, `prompt-${specificationHash}.md`);
  await writeFile(specificationPath, content + "\n", "utf8");
  const runSpec = {
    spec_version: "cmcp-go-run-spec-v1",
    task_id: task.task_id,
    original_request: input.sourcePrompt.trim(),
    workspace_path: task.workspace_path,
    component: task.component,
    mutation_policy: mutationPolicy,
    conversation_policy: conversationPolicy,
    task_origin: taskOrigin,
    execution_specification_hash: specificationHash,
    execution_specification_path: specificationPath,
    initial_head: task.initial_head ?? null,
    initial_git_status_hash: task.initial_git_status_hash ?? null,
    initial_worktree_fingerprint: task.initial_worktree_fingerprint ?? null,
    constraints: {
      workspace_boundary: task.workspace_path,
      mutation_policy: mutationPolicy,
      repository_mutation: mutationPolicy === "read_only" ? "forbidden" : "allowed",
      git_stage: gitStagePolicy,
      git_commit: gitCommitPolicy,
      git_push: gitPushPolicy,
      destructive_operations: "forbidden",
      destructive_guessing: "forbidden",
      completion_authority: "engine_verification",
    },
    verification: {
      deterministic: "required",
      runtime: "auto",
      behavioral: "auto",
      visual_artifacts: "on_ui_change",
      cohorts: ["new-user", "existing-user"],
      artifact_root: path.join(paths.workspaceRoot, "var", path.win32.basename(task.workspace_path)),
      artifact_layout: "<component>/<YYYY-MM-DD>/<run-id>/screenshots/<platform>/<cohort>",
      runtime_policy: "reuse_existing_first",
    },
    created_at: new Date().toISOString(),
  };
  const runSpecText = JSON.stringify(runSpec, null, 2) + "\n";
  const runSpecHash = sha256(runSpecText);
  const runSpecPath = path.join(paths.sessionDir, `run-spec-${task.task_id}.json`);
  await writeFile(runSpecPath, runSpecText, "utf8");
  task.execution_specification_path = specificationPath;
  task.execution_specification_hash = specificationHash;
  task.execution_specification_length = content.length;
  task.execution_specification_transport = "FILE_ATTACHMENT";
  task.execution_specification_template_version = input.templateVersion ?? "repo_rc_implementation_v1";
  task.background_dispatch_class = input.backgroundDispatchClass ?? "foreground";
  task.run_spec_path = runSpecPath;
  task.run_spec_hash = runSpecHash;
  task.updated_at = new Date().toISOString();
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_execution_specification_recorded", source: "engine", data: { specification_path: specificationPath, specification_hash: specificationHash, specification_length: content.length, specification_transport: "FILE_ATTACHMENT", run_spec_path: runSpecPath, run_spec_hash: runSpecHash, template_version: input.templateVersion ?? "repo_rc_implementation_v1", source_prompt_hash: sha256(input.sourcePrompt) } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, specification_path: specificationPath, specification_hash: specificationHash, specification_length: content.length, specification_transport: "FILE_ATTACHMENT", run_spec_path: runSpecPath, run_spec_hash: runSpecHash };
}

export async function isEngineTaskExecutionAuthorized(paths: EnginePaths, taskId: string): Promise<boolean> {
  if (maintenanceReplayHeld(taskId)) return false;
  await ensureReadRuntime(paths);
  const task = await readTask(paths, taskId);
  return task !== null && isTaskExecutionAuthorized(task);
}

export function hasEngineGitBaseline(task: { workspace_path?: unknown; initial_head?: unknown; initial_git_status_hash?: unknown; initial_worktree_fingerprint?: unknown }): boolean {
  return typeof task.initial_head === "string" && /^[a-f0-9]{40}$/.test(task.initial_head)
    && typeof task.initial_git_status_hash === "string" && /^[a-f0-9]{64}$/.test(task.initial_git_status_hash)
    && baselineProvenanceMatches(typeof task.workspace_path === "string" ? task.workspace_path : "", task.initial_worktree_fingerprint);
}

function isTaskExecutionAuthorized(task: EngineTask): boolean {
  return task.execution_authorized === true && typeof task.max_auto_iterations === "number" && task.max_auto_iterations > 0
    && (task.mutation_policy !== "read_only" || hasEngineGitBaseline(task));
}

export function isEngineEphemeralCleanupSafe(task: { browser_target_policy?: unknown; submitted_at?: unknown; chat_id?: unknown; answer_captured_at?: unknown; decision_recorded_at?: unknown; status?: unknown }): boolean {
  return task.browser_target_policy === "ephemeral"
    && typeof task.submitted_at === "string" && typeof task.chat_id === "string"
    && typeof task.answer_captured_at === "string" && typeof task.decision_recorded_at === "string"
    && Date.parse(task.decision_recorded_at) >= Date.parse(task.answer_captured_at)
    && ["completed", "failed", "blocked", "waiting_runtime", "waiting_user", "dispatch_ready"].includes(String(task.status));
}

export function buildEngineWorkspaceAccessLines(workspacePath: string, workspaceRoot: string): string[] {
  const windowsWorkspace = /^[A-Za-z]:[\\/]|^\\\\/.test(workspacePath);
  const identityLines = windowsWorkspace ? [
    "Treat the Windows Workspace path as a Console-MCP-resolved repository locator, not as a path that must exist in ChatGPT's container filesystem.",
  ] : [
    "This is a Linux/Ubuntu repository task; the workspace is a path on the Ubuntu Console MCP host.",
    `Authoritative expected Console MCP identity: workspace_root=${workspaceRoot}`,
    "Before repository conclusions, verify the active Console MCP server platform and workspace_root using its describe/health capabilities.",
    "If the active connector reports Windows or a different workspace_root, stop with CONNECTOR_WORKSPACE_MISMATCH; do not substitute its repository or use container fallback paths.",
  ];
  return [
    "Workspace access contract: Console MCP is the mandatory execution plane for the target repository.",
    ...identityLines,
    "Do not probe /mnt, /mnt/data, /workspace, /workspaces, or other container paths to decide whether the target workspace is available.",
    "Do not substitute GitHub for the local workspace. Use GitHub only for explicitly required remote integration after local state has been inspected through Console MCP.",
    "The attached specification may be staged from container storage; that attachment location is instructions transport only and is never the target repository location.",
    "A workspace/runtime blocker is valid only after the relevant Console MCP repository capability fails or the connector lacks the required capability.",
  ];
}

export async function buildEnginePhasePrompt(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  if (legacyOrchestrationHeld()) return legacyOrchestrationDenied();
  await ensureReadRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const phase = task.phase_key ?? REPO_RC_PHASE_PLAN[0];
  const firstRound = (task.cycle_round_index ?? 0) === 0;
  const specificationPath = firstRound ? task.execution_specification_path ?? null : null;
  let attachmentIdentity:{sha256:string;size_bytes:number}|null=null;
  if(specificationPath){
    try {
      const bytes=await readFile(specificationPath),text=bytes.toString("utf8");
      if(text!==text.trim()+"\n" || text.trim().length!==task.execution_specification_length ||
         hashEngineExecutionSpecification(text)!==task.execution_specification_hash)
        return {ok:false,status:"ENGINE_PROMPT_ATTACHMENT_SPECIFICATION_MISMATCH",task_id:taskId};
      attachmentIdentity={sha256:crypto.createHash("sha256").update(bytes).digest("hex"),size_bytes:bytes.length};
    }catch{return {ok:false,status:"ENGINE_PROMPT_ATTACHMENT_UNAVAILABLE",task_id:taskId};}
  }
  const maxAutoIterations = Math.max(1, task.max_auto_iterations ?? 5);
  const currentIteration = Math.min(maxAutoIterations, (task.cycle_round_index ?? 0) + 1);
  const taskOrigin = task.task_origin ?? "explicit_user_task";
  const iterationMandate = resolveEngineIterationMandate(currentIteration, task.mutation_policy ?? "write_allowed");
  const workspaceAccessLines = buildEngineWorkspaceAccessLines(task.workspace_path, paths.workspaceRoot);
  const galleryReference = await resolveEngineVisualGalleryReference(paths, task);
  const capabilityLines = [
    "Execution mode: AUTONOMOUS_REPOSITORY_RC",
    `Task origin: ${taskOrigin.toUpperCase()}`,
    `Current execution focus: ${iterationMandate}`,
    "Engine round accounting is orchestration-internal. Do not simulate, increment, complete, or report engine rounds in the assistant response.",
    "Use the current response as one execution window and perform as many safe in-scope work passes as useful before returning a material checkpoint.",
    `Repository mutation: ${task.mutation_policy === "read_only" ? "FORBIDDEN" : "ALLOWED"}`,
    `Git stage: ${(task.git_stage_policy ?? "follow_specification").toUpperCase()}`,
    `Git commit: ${(task.git_commit_policy ?? "follow_specification").toUpperCase()}`,
    `Git push: ${(task.git_push_policy ?? "follow_specification").toUpperCase()}`,
    "Destructive operations: FORBIDDEN",
    "Verification contract: deterministic gates are required; runtime and behavioral verification are applicability-driven; visual artifacts are required for user-observable UI changes.",
    "Runtime policy: REUSE_EXISTING_FIRST. Probe the existing managed Symfony/mobile runtime before any restart; do not start or restart a healthy runtime just because this CMCP Go run began.",
    "Behavioral policy: when changed files affect browser/mobile UI, navigation, forms, interaction, or user flows, discover and execute the repository's existing Panther/Playwright/mobile UI stack where configured.",
    "Cohort policy: verify new-user and existing-user cohorts when the repository exposes those cohorts; do not invent missing cohorts.",
    "Visual artifact policy: route screenshots through the central visual artifact contract under the workspace root var/<component>/<date>/<run-id>; do not invent per-tool screenshot roots.",
    `Visual Gallery: ${galleryReference.url}`,
    "Response policy: include the exact Visual Gallery URL above on its own line near the end of every assistant response, even when no new screenshot was produced in that round. If visual evidence exists, briefly mention whether it is GREEN, ATTENTION, or NOT_VERIFIED before the URL.",
    ...(task.conversation_policy === "one_shot"
      ? ["Conversation policy: ONE_SHOT. Return only the requested assessment response. Conversation cleanup is owned by the caller; do not append a ready_to_delete control object."]
      : ["Conversation cleanup signal: the final line of every assistant response must be exactly one JSON object with exactly one boolean field named ready_to_delete: {\"ready_to_delete\":true} or {\"ready_to_delete\":false}. Use true only when the substantive objective of the original task is complete and this conversation is no longer needed for that task; otherwise use false. Do not add text after this JSON line."]),
    "Completion policy: applicable behavioral/UI evidence is part of engine verification; a textual claim of completion is insufficient when required evidence is absent.",
  ];
  const prompt = specificationPath
    ? [
        "Engine task execution request.",
        "",
        `Task ID: ${task.task_id}`,
        `Component: ${task.component_label}`,
        `Workspace: ${task.workspace_path}`,
        ...workspaceAccessLines,
        `Execution authority: ${task.mutation_policy === "read_only" ? "READ_ONLY" : "WRITE_ALLOWED"}`,
        ...capabilityLines,
        "",
        "The attached file is the complete authoritative execution specification for this task.",
        "Read the attachment in full before making conclusions or changing files.",
        "Execute the repository task described in the attachment; do not stop after task initialization or planning.",
        "Complete factual reconnaissance and initialize/update the root CMCP_CHANGELOG.md orchestration journal when repository mutation is allowed.",
        "Reconnaissance or journal initialization alone is never terminal completion for a WRITE_ALLOWED autonomous run; materially execute and verify the task while safe in-scope work remains.",
        "Preserve every stated repository boundary, runtime restriction, canon rule, and progress-reporting requirement.",
      ].join("\n")
    : [
        "Engine task execution request.",
        "",
        `Task ID: ${task.task_id}`,
        `Component: ${task.component_label}`,
        `Workspace: ${task.workspace_path}`,
        ...workspaceAccessLines,
        `Execution authority: ${task.mutation_policy === "read_only" ? "READ_ONLY" : "WRITE_ALLOWED"}`,
        ...capabilityLines,
        `Current phase: ${phase}`,
        `Next action: ${task.next_action}`,
        "",
        "Execute only this phase. Return a concise status, changed files if any, gates run, and the next safe action.",
      ].join("\n");
  const promptHash = sha256(prompt);
  const promptPath = path.join(paths.sessionDir, "prompt-" + stamp() + "-" + crypto.randomBytes(4).toString("hex") + ".txt");
  await writeFile(promptPath, prompt + "\n", "utf8");
  return { ok: true, task_id: task.task_id, phase, prompt, prompt_hash: promptHash, prompt_length: prompt.length, prompt_path: promptPath, target_id: task.target_id ?? null, prompt_transport: specificationPath ? "FILE_ATTACHMENT" : "INLINE_TEXT", prompt_attachment_path: specificationPath, prompt_attachment_sha256: attachmentIdentity?.sha256??null, prompt_attachment_size_bytes: attachmentIdentity?.size_bytes??null, execution_specification_hash: specificationPath ? task.execution_specification_hash ?? null : null, execution_specification_length: specificationPath ? task.execution_specification_length ?? null : null };
}

export async function recordEnginePromptDraft(paths: EnginePaths, taskId: string, draft: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const draftHash = stringOrNull(draft.draft_hash);
  const draftLength = numberOrNull(draft.draft_length);
  const promptPath = stringOrNull(draft.prompt_path);
  const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_prompt_drafted", source: "engine", data: { ...draft, draft_hash: draftHash, draft_length: draftLength, prompt_path: promptPath } });
  task.draft_hash = draftHash;
  task.draft_length = draftLength;
  task.prompt_path = promptPath;
  task.status = "executing";
  task.next_action = "submit phase prompt";
  task.last_event_id = event.event_id;
  task.updated_at = new Date().toISOString();
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, draft_hash: draftHash, draft_length: draftLength, prompt_path: promptPath };
}

export async function recordEnginePromptSubmit(paths: EnginePaths, taskId: string, submit: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const submitActionDispatched = submit.submitted === true || submit.submit_action_dispatched === true;
  if (!submitActionDispatched) return { ok: false, error: "prompt_submit_not_dispatched", task_id: taskId, submitted: false };
  const submitConfirmed = submit.submitted === true;
  const submittedHash = stringOrNull(submit.current_draft_hash) ?? stringOrNull(submit.submitted_hash) ?? task.draft_hash ?? null;
  const submittedLength = numberOrNull(submit.current_draft_length) ?? numberOrNull(submit.submitted_length) ?? task.draft_length ?? null;
  const submittedAt = new Date().toISOString();
  const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_prompt_submitted", source: "engine", data: { ...submit, submitted_at: submittedAt, submitted_hash: submittedHash, submitted_length: submittedLength } });
  const selectedAfterSubmit = objectOrNull(submit.selected_after_submit);
  const postSubmit = objectOrNull(submit.post_submit);
  const canonicalChatId = stringOrNull(selectedAfterSubmit?.chat_id)
    ?? stringOrNull(postSubmit?.chat_id)
    ?? stringOrNull(postSubmit?.location_chat_id)
    ?? stringOrNull(postSubmit?.runtime_chat_id);
  const canonicalTargetId = stringOrNull(selectedAfterSubmit?.id) ?? stringOrNull(submit.target_id);
  const canonicalUrl = stringOrNull(selectedAfterSubmit?.url) ?? stringOrNull(postSubmit?.href);
  task.submitted_at = submittedAt;
  task.submit_confirmed = submitConfirmed;
  task.submitted_hash = submittedHash;
  task.submitted_length = submittedLength;
  task.baseline_assistant_hash = stringOrNull(submit.baseline_assistant_hash) ?? task.baseline_assistant_hash ?? null;
  if (canonicalChatId) task.chat_id = canonicalChatId;
  if (canonicalTargetId) task.target_id = canonicalTargetId;
  if (canonicalUrl) task.current_url = canonicalUrl;
  task.status = "waiting_assistant";
  task.next_action = "capture assistant answer";
  task.last_event_id = event.event_id;
  task.updated_at = submittedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, submitted_at: submittedAt, submit_confirmed: submitConfirmed, submitted_hash: submittedHash, submitted_length: submittedLength };
}

export async function recordEngineChatTitlePrefix(paths: EnginePaths, taskId: string, titlePrefix: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const status = stringOrNull(titlePrefix.status);
  const retryableStatus = Boolean(status && /WAITING|NOT_READY|PENDING|STARTED/u.test(status));
  const terminal = titlePrefix.terminal === true;
  const confirmed = titlePrefix.ok === true && !retryableStatus && !terminal;
  const recordedAt = new Date().toISOString();
  if (terminal) {
    const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_chat_title_prefix_abandoned", source: "engine", data: { ...titlePrefix, title_prefix_status: status, title_prefix_attempted_at: recordedAt, title_prefix_abandoned_at: recordedAt } });
    task.title_prefixed_at = null;
    task.title_prefix_status = status;
    task.title_prefix_attempted_at = recordedAt;
    task.title_prefix_abandoned_at = recordedAt;
    task.last_event_id = event.event_id;
    task.updated_at = recordedAt;
    await saveTask(paths, task);
    return { ok: true, terminal: true, title_prefixed: false, task_id: taskId, event_id: event.event_id, title_prefix_status: status, title_prefix_abandoned_at: recordedAt };
  }
  if (!confirmed) {
    const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_chat_title_prefix_pending", source: "engine", data: { ...titlePrefix, title_prefix_status: status, title_prefix_attempted_at: recordedAt } });
    task.title_prefixed_at = null;
    task.title_prefix_status = status;
    task.title_prefix_attempted_at = recordedAt;
    task.title_prefix_abandoned_at = null;
    task.last_event_id = event.event_id;
    task.updated_at = recordedAt;
    await saveTask(paths, task);
    return { ok: false, retryable: true, error: "title_prefix_not_confirmed", task_id: taskId, event_id: event.event_id, title_prefix_status: status };
  }
  const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_chat_title_prefixed", source: "engine", data: { ...titlePrefix, title_prefixed_at: recordedAt } });
  task.title_prefixed_at = recordedAt;
  task.title_prefix_status = status;
  task.title_prefix_attempted_at = recordedAt;
  task.title_prefix_abandoned_at = null;
  task.last_event_id = event.event_id;
  task.updated_at = recordedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, title_prefixed_at: recordedAt, title_prefix_status: status };
}

export async function recordEngineAnswerCapture(paths: EnginePaths, taskId: string, capture: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const latest = typeof capture.latest_assistant === "object" && capture.latest_assistant !== null ? capture.latest_assistant as Record<string, unknown> : {};
  const assistantHash = stringOrNull(latest.hash) ?? stringOrNull(capture.assistant_hash);
  const text = typeof latest.text === "string" ? latest.text : "";
  const assistantLength = text.length > 0 ? text.length : numberOrNull(capture.assistant_length);
  const readyToDelete = parseReadyToDeleteSignal(text);
  const selected = typeof capture.selected === "object" && capture.selected !== null ? capture.selected as Record<string, unknown> : {};
  const selectedChatId = stringOrNull(selected.chat_id);
  const selectedTargetId = stringOrNull(selected.id);
  const selectedUrl = stringOrNull(selected.url);
  const capturedAt = new Date().toISOString();
  const deleteReadyAt = readyToDelete === true ? (task.delete_ready_at ?? capturedAt) : (task.delete_ready_at ?? null);
  const event = await appendEvent(paths, { task_id: task.task_id, event: "executor_answer_captured", source: "engine", data: { ...capture, assistant_hash: assistantHash, assistant_length: assistantLength, answer_captured_at: capturedAt, ready_to_delete: readyToDelete, delete_ready_at: deleteReadyAt } });
  task.assistant_hash = assistantHash;
  task.assistant_length = assistantLength;
  task.answer_captured_at = capturedAt;
  task.ready_to_delete = readyToDelete;
  if (readyToDelete === true && typeof task.delete_ready_at !== "string") task.delete_ready_at = capturedAt;
  task.execution_blocked_stage = null;
  task.execution_blocked_reason = null;
  task.execution_blocked_receipt = null;
  task.execution_completed_at = null;
  if (selectedChatId) task.chat_id = selectedChatId;
  if (selectedTargetId) task.target_id = selectedTargetId;
  if (selectedUrl) task.current_url = selectedUrl;
  task.status = "evaluating";
  task.next_action = "record gateway decision";
  task.last_event_id = event.event_id;
  task.updated_at = capturedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, assistant_hash: assistantHash, assistant_length: assistantLength, answer_captured_at: capturedAt, ready_to_delete: readyToDelete, delete_ready_at: task.delete_ready_at ?? null };
}

export async function recordEngineGatewayDecision(paths: EnginePaths, taskId: string, decision: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const parsed = typeof decision.stdout_json === "object" && decision.stdout_json !== null ? decision.stdout_json as Record<string, unknown> : {};
  const directResponse = typeof parsed.direct_response === "object" && parsed.direct_response !== null ? parsed.direct_response as Record<string, unknown> : {};
  const nestedJson = typeof directResponse.json === "object" && directResponse.json !== null ? directResponse.json as Record<string, unknown> : {};
  const decisionStatus = stringOrNull(parsed.status) ?? stringOrNull(parsed.decision_status) ?? stringOrNull(parsed.verdict) ?? stringOrNull(nestedJson.status) ?? stringOrNull(nestedJson.decision_status) ?? stringOrNull(nestedJson.verdict) ?? stringOrNull(decision.status);
  const decisionNextAction = stringOrNull(parsed.next_action) ?? stringOrNull(parsed.decision_next_action) ?? stringOrNull(parsed.recommended_next_action) ?? stringOrNull(nestedJson.next_action) ?? stringOrNull(nestedJson.decision_next_action) ?? stringOrNull(nestedJson.recommended_next_action) ?? stringOrNull(nestedJson.chatgpt_comment) ?? stringOrNull(decision.next_action);
  const decisionSource = stringOrNull(parsed.source) ?? stringOrNull(nestedJson.source) ?? stringOrNull(decision.source);
  const decisionSummary = stringOrNull(parsed.summary) ?? stringOrNull(nestedJson.summary) ?? stringOrNull(decision.summary);
  const decisionConsumer = stringOrNull(parsed.consumer) ?? stringOrNull(nestedJson.consumer) ?? stringOrNull(decision.consumer);
  const decisionModel = stringOrNull(parsed.model) ?? stringOrNull(nestedJson.model) ?? stringOrNull(decision.model);
  const decisionConfidence = numberOrNull(parsed.confidence) ?? numberOrNull(nestedJson.confidence) ?? numberOrNull(decision.confidence);
  const decisionSignals = objectOrNull(parsed.signals) ?? objectOrNull(nestedJson.signals) ?? objectOrNull(decision.signals);
  const decisionPraise = stringArrayOrNull(parsed.praise) ?? stringArrayOrNull(nestedJson.praise) ?? stringArrayOrNull(decision.praise);
  const decisionCorrection = stringArrayOrNull(parsed.correction) ?? stringArrayOrNull(nestedJson.correction) ?? stringArrayOrNull(decision.correction);
  const decisionMatched = stringArrayOrNull(parsed.matched) ?? stringArrayOrNull(nestedJson.matched) ?? stringArrayOrNull(decision.matched);
  const decisionAdvisory = objectOrNull(parsed.advisory) ?? objectOrNull(nestedJson.advisory) ?? objectOrNull(decision.advisory);
  const jevShadow = objectOrNull(parsed.jev_shadow) ?? objectOrNull(nestedJson.jev_shadow) ?? objectOrNull(decision.jev_shadow);
  const jevShadowStatus = jevShadow ? stringOrNull(jevShadow.status) : null;
  const jevShadowModel = jevShadow ? stringOrNull(jevShadow.model) : null;
  const jevShadowDerivedMarker = jevShadow ? stringOrNull(jevShadow.derived_shadow_marker) : null;
  const jevShadowParity = jevShadow && typeof jevShadow.parity === "boolean" ? jevShadow.parity : null;
  const jevShadowLatencyMs = jevShadow ? numberOrNull(jevShadow.latency_ms) : null;
  const recordedAt = new Date().toISOString();
  const priorIterationCount = typeof task.auto_iteration_count === "number"
    ? task.auto_iteration_count
    : Math.max(0, task.cycle_round_index ?? 0);
  const autoIterationCount = priorIterationCount + 1;
  const diagnostics = {
    decision_source: decisionSource,
    decision_summary: decisionSummary,
    decision_consumer: decisionConsumer,
    decision_model: decisionModel,
    decision_confidence: decisionConfidence,
    decision_signals: decisionSignals,
    decision_praise: decisionPraise,
    decision_correction: decisionCorrection,
    decision_matched: decisionMatched,
    decision_advisory: decisionAdvisory,
    jev_shadow_status: jevShadowStatus,
    jev_shadow_model: jevShadowModel,
    jev_shadow_derived_marker: jevShadowDerivedMarker,
    jev_shadow_parity: jevShadowParity,
    jev_shadow_latency_ms: jevShadowLatencyMs,
  };
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_decision_recorded", source: "engine", data: { ...decision, decision_status: decisionStatus, decision_next_action: decisionNextAction, decision_recorded_at: recordedAt, auto_iteration_count: autoIterationCount, max_auto_iterations: task.max_auto_iterations ?? null, ...diagnostics } });
  task.decision_status = decisionStatus;
  task.decision_next_action = decisionNextAction;
  task.decision_recorded_at = recordedAt;
  task.decision_source = decisionSource;
  task.decision_consumer = decisionConsumer;
  task.decision_model = decisionModel;
  task.decision_summary = decisionSummary;
  task.decision_confidence = decisionConfidence;
  task.decision_signals = decisionSignals;
  task.decision_praise = decisionPraise;
  task.decision_correction = decisionCorrection;
  task.decision_matched = decisionMatched;
  task.decision_advisory = decisionAdvisory;
  task.decision_jev_shadow = jevShadow;
  task.auto_iteration_count = autoIterationCount;
  task.status = "executing";
  task.next_action = "draft reply-back";
  task.last_event_id = event.event_id;
  task.updated_at = recordedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, decision_status: decisionStatus, decision_next_action: decisionNextAction, decision_recorded_at: recordedAt, ...diagnostics };
}

export async function recordEngineReplyBackDraft(paths: EnginePaths, taskId: string, reply: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const replyText = typeof reply.reply_back_text === "string" ? reply.reply_back_text : "";
  const replyHash = stringOrNull(reply.reply_back_hash) ?? (replyText.length > 0 ? sha256(replyText) : null);
  const replyLength = numberOrNull(reply.reply_back_length) ?? (replyText.length > 0 ? replyText.length : null);
  const replyPath = stringOrNull(reply.reply_back_path);
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_reply_back_drafted", source: "engine", data: { ...reply, reply_back_hash: replyHash, reply_back_length: replyLength, reply_back_path: replyPath } });
  task.reply_back_hash = replyHash;
  task.reply_back_length = replyLength;
  task.reply_back_path = replyPath;
  task.status = "executing";
  task.next_action = "submit reply-back";
  task.last_event_id = event.event_id;
  task.updated_at = new Date().toISOString();
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, reply_back_hash: replyHash, reply_back_length: replyLength, reply_back_path: replyPath };
}

export async function recordEngineReplyBackDispatch(paths: EnginePaths, taskId: string, dispatch: Record<string, unknown>): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  if (dispatch.submitted !== true) return { ok: false, error: "reply_back_submit_not_confirmed", task_id: taskId, submitted: false };
  const replyHash = stringOrNull(dispatch.current_draft_hash) ?? stringOrNull(dispatch.reply_back_sent_hash) ?? task.reply_back_hash ?? null;
  const replyLength = numberOrNull(dispatch.current_draft_length) ?? numberOrNull(dispatch.reply_back_sent_length) ?? task.reply_back_length ?? null;
  const recordedAt = new Date().toISOString();
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_reply_back_dispatched", source: "engine", data: { ...dispatch, reply_back_sent_at: recordedAt, reply_back_sent_hash: replyHash, reply_back_sent_length: replyLength } });
  task.reply_back_sent_at = recordedAt;
  task.reply_back_sent_hash = replyHash;
  task.reply_back_sent_length = replyLength;
  task.status = "waiting_assistant";
  task.next_action = "capture next assistant answer";
  task.last_event_id = event.event_id;
  task.updated_at = recordedAt;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, event_id: event.event_id, reply_back_sent_at: recordedAt, reply_back_sent_hash: replyHash, reply_back_sent_length: replyLength };
}

export async function resetEngineCycleRoundState(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  if (maintenanceReplayHeld(taskId)) return maintenanceReplayDenied(taskId);
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const completedRoundIndex = task.cycle_round_index ?? 0;
  const nextRoundIndex = completedRoundIndex + 1;
  const previousAssistantHash = task.assistant_hash ?? null;
  const nextPromptHash = task.reply_back_sent_hash ?? task.reply_back_hash ?? null;
  const nextPromptLength = task.reply_back_sent_length ?? task.reply_back_length ?? null;
  const nextPromptPath = task.reply_back_path ?? null;
  const nextSubmittedAt = task.reply_back_sent_at ?? null;
  task.cycle_round_index = nextRoundIndex;
  task.draft_hash = nextPromptHash;
  task.draft_length = nextPromptLength;
  task.prompt_path = nextPromptPath;
  task.submitted_at = nextSubmittedAt;
  task.submitted_hash = nextPromptHash;
  task.submitted_length = nextPromptLength;
  task.baseline_assistant_hash = previousAssistantHash;
  task.assistant_hash = null;
  task.assistant_length = null;
  task.answer_captured_at = null;
  task.ready_to_delete = null;
  task.decision_status = null;
  task.decision_next_action = null;
  task.decision_recorded_at = null;
  task.decision_source = null;
  task.decision_consumer = null;
  task.decision_model = null;
  task.decision_summary = null;
  task.decision_confidence = null;
  task.decision_signals = null;
  task.decision_praise = null;
  task.decision_correction = null;
  task.decision_matched = null;
  task.decision_advisory = null;
  task.reply_back_hash = null;
  task.reply_back_length = null;
  task.reply_back_path = null;
  task.reply_back_sent_at = null;
  task.reply_back_sent_hash = null;
  task.reply_back_sent_length = null;
  task.execution_blocked_stage = null;
  task.execution_blocked_reason = null;
  task.execution_blocked_receipt = null;
  task.execution_completed_at = null;
  task.status = nextSubmittedAt ? "waiting_assistant" : "executing";
  task.next_action = nextSubmittedAt ? "capture next assistant answer" : "continue next cycle stage";
  const recordedAt = new Date().toISOString();
  task.updated_at = recordedAt;
  const event = await appendEvent(paths, { task_id: task.task_id, event: "engine_cycle_round_reset", source: "engine", data: { completed_round_index: completedRoundIndex, next_round_index: nextRoundIndex, chat_id: task.chat_id ?? null, target_id: task.target_id ?? null } });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return { ok: true, task_id: task.task_id, completed_round_index: completedRoundIndex, next_round_index: nextRoundIndex, event_id: event.event_id };
}

export async function recordEngineCycleCheckpoint(paths: EnginePaths, taskId: string, input: { progressFingerprint?: string | null; repeatCount?: number; roundIndex?: number | null; stopReason?: string | null }): Promise<Record<string, unknown>> {
  await ensureWriteRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const recordedAt = new Date().toISOString();
  if (input.progressFingerprint !== undefined) task.cycle_progress_fingerprint = input.progressFingerprint;
  if (typeof input.repeatCount === "number") task.cycle_progress_repeat_count = Math.max(0, Math.floor(input.repeatCount));
  if (input.roundIndex !== undefined) task.cycle_checkpoint_round_index = input.roundIndex;
  if (input.stopReason !== undefined) task.cycle_checkpoint_stop_reason = input.stopReason;
  task.cycle_checkpoint_at = recordedAt;
  task.updated_at = recordedAt;
  const event = await appendEvent(paths, {
    task_id: task.task_id,
    event: "engine_cycle_checkpoint_recorded",
    source: "engine",
    data: {
      progress_fingerprint: task.cycle_progress_fingerprint ?? null,
      repeat_count: task.cycle_progress_repeat_count ?? 0,
      round_index: task.cycle_checkpoint_round_index ?? null,
      stop_reason: task.cycle_checkpoint_stop_reason ?? null,
      recorded_at: recordedAt,
    },
  });
  task.last_event_id = event.event_id;
  await saveTask(paths, task);
  return {
    ok: true,
    task_id: task.task_id,
    event_id: event.event_id,
    progress_fingerprint: task.cycle_progress_fingerprint ?? null,
    repeat_count: task.cycle_progress_repeat_count ?? 0,
    round_index: task.cycle_checkpoint_round_index ?? null,
    stop_reason: task.cycle_checkpoint_stop_reason ?? null,
    checkpoint_at: recordedAt,
  };
}

export function buildEngineConsumerContext(task: Record<string, unknown>): Record<string, unknown> {
  const chatId = stringOrNull(task.chat_id);
  const targetId = stringOrNull(task.target_id);
  const currentUrl = stringOrNull(task.current_url);
  const sessionBindingId = stringOrNull(task.session_binding_id);
  const hasChatGptBinding = chatId !== null || targetId !== null || sessionBindingId !== null;
  const persistedBindings = Array.isArray(task.consumer_bindings)
    ? task.consumer_bindings.filter((binding): binding is Record<string, unknown> => typeof binding === "object" && binding !== null)
    : [];
  const consumerBindings = persistedBindings.length > 0
    ? persistedBindings
    : (hasChatGptBinding
      ? [{
          consumer: "chatgpt",
          transport: "browser",
          binding_id: sessionBindingId,
          conversation_id: chatId,
          session_id: null,
          target_id: targetId,
          current_url: currentUrl,
          model: null,
          metadata: null,
        }]
      : []);

  return {
    schema: "cmcp-engine-consumer-context-v1",
    task: {
      task_id: stringOrNull(task.task_id),
      component: stringOrNull(task.component),
      component_label: stringOrNull(task.component_label),
      workspace_path: stringOrNull(task.workspace_path),
      status: stringOrNull(task.status),
      next_action: stringOrNull(task.next_action),
      mutation_policy: stringOrNull(task.mutation_policy),
      execution_authorized: task.execution_authorized === true,
      execution_authorized_by: stringOrNull(task.execution_authorized_by),
      task_origin: stringOrNull(task.task_origin),
    },
    baseline: {
      initial_head: stringOrNull(task.initial_head),
      initial_git_status_hash: stringOrNull(task.initial_git_status_hash),
      initial_worktree_fingerprint: stringOrNull(task.initial_worktree_fingerprint),
      execution_specification_hash: stringOrNull(task.execution_specification_hash),
      run_spec_hash: stringOrNull(task.run_spec_hash),
    },
    progress: {
      phase_index: numberOrNull(task.phase_index),
      phase_key: stringOrNull(task.phase_key),
      auto_iteration_count: numberOrNull(task.auto_iteration_count) ?? 0,
      max_auto_iterations: numberOrNull(task.max_auto_iterations),
      cycle_round_index: numberOrNull(task.cycle_round_index) ?? 0,
      cycle_progress_fingerprint: stringOrNull(task.cycle_progress_fingerprint),
      cycle_progress_repeat_count: numberOrNull(task.cycle_progress_repeat_count) ?? 0,
      cycle_checkpoint_round_index: numberOrNull(task.cycle_checkpoint_round_index),
      cycle_checkpoint_stop_reason: stringOrNull(task.cycle_checkpoint_stop_reason),
      cycle_checkpoint_at: stringOrNull(task.cycle_checkpoint_at),
    },
    decision: {
      status: stringOrNull(task.decision_status),
      summary: stringOrNull(task.decision_summary),
      next_action: stringOrNull(task.decision_next_action),
      source: stringOrNull(task.decision_source),
      consumer: stringOrNull(task.decision_consumer),
      model: stringOrNull(task.decision_model),
      confidence: numberOrNull(task.decision_confidence),
      advisory: objectOrNull(task.decision_advisory),
      recorded_at: stringOrNull(task.decision_recorded_at),
    },
    blocker: {
      stage: stringOrNull(task.execution_blocked_stage),
      reason: stringOrNull(task.execution_blocked_reason),
    },
    completion: {
      execution_completed_at: stringOrNull(task.execution_completed_at),
      ready_to_delete: typeof task.ready_to_delete === "boolean" ? task.ready_to_delete : null,
    },
    consumer_bindings: consumerBindings,
  };
}

async function resolveEngineVisualGalleryReference(paths: EnginePaths, task: EngineTask): Promise<{ url: string; rootUrl: string; statePath: string; source: "managed_state" | "fallback" }> {
  const statePath = path.join(paths.workspaceRoot, "var", ".visual-gallery", "server.json");
  const artifactComponent = path.win32.basename(task.workspace_path);
  const componentPath = `/${encodeURIComponent(artifactComponent)}/today`;
  try {
    const state = JSON.parse(await readFile(statePath, "utf8")) as Record<string, unknown>;
    const galleryUrl = typeof state.galleryUrl === "string" ? state.galleryUrl.replace(/\/$/, "") : null;
    if (galleryUrl) {
      return { url: `${galleryUrl}${componentPath}`, rootUrl: `${galleryUrl}/`, statePath, source: "managed_state" };
    }
  } catch {}
  const fallbackRoot = "http://127.0.0.1:9477";
  return { url: `${fallbackRoot}${componentPath}`, rootUrl: `${fallbackRoot}/`, statePath, source: "fallback" };
}

export async function getEngineTaskStatus(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  await ensureReadRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const events = (await readEvent(paths)).filter((event) => event.task_id === taskId).slice(-20);
  return { ok: true, task, consumer_context: buildEngineConsumerContext(task as unknown as Record<string, unknown>), events };
}

export async function getEngineTaskHandoff(paths: EnginePaths, taskId: string): Promise<Record<string, unknown>> {
  await ensureReadRuntime(paths);
  const task = await readTask(paths, taskId);
  if (!task) return { ok: false, error: "task_not_found", task_id: taskId };
  const context = buildEngineConsumerContext(task as unknown as Record<string, unknown>);
  const events=(await readEvent(paths)).filter(event=>event.task_id===taskId && event.event==="engine_execution_authorized");
  const reread=await readTask(paths,taskId);
  const eventsAgain=(await readEvent(paths)).filter(event=>event.task_id===taskId && event.event==="engine_execution_authorized");
  const stable=JSON.stringify(task)===JSON.stringify(reread) && JSON.stringify(events)===JSON.stringify(eventsAgain);
  const grantObservation=stable?projectLegacyGrantObservation(task as unknown as Record<string,unknown>,events):{status:"GRANT_OBSERVATION_DRIFT",dispatch_authorized:false};
  return {
    ok: true,
    schema: "cmcp-engine-task-handoff-v1",
    grant_observation:grantObservation,
    legacy_owner_admission:legacyOrchestrationAdmission(),
    task_id: task.task_id,
    handoff: context,
    recommended_reads: [
      "read_.repo.context.capture",
      "read_.git.diff.stat",
      "read_.engine.event.tail",
    ],
    recommended_writes: [
      "write.engine.consumer.bind",
    ],
    expansion_policy: {
      initial_snapshot: "compact",
      full_task_status_tool: "read_.engine.task.status",
      event_tail_tool: "read_.engine.event.tail",
      repository_context_tool: "read_.repo.context.capture",
    },
  };
}

/** Migration evidence only. A committed legacy grant is NOT permission for a
 * second consumer to spend it. The legacy task file is the publication point. */
export function projectLegacyGrantObservation(task:Record<string,unknown>,events:readonly EngineEvent[]):Record<string,unknown> {
  const denied=(status:string)=>({schema:"legacy-grant-observation/v1",status,task_id:task.task_id??null,source_owner:"legacy-console-engine",dispatch_authorized:false});
  if(task.execution_authorized!==true)return denied("NO_AUTHORIZED_GRANT");
  const grants=events.filter(e=>e.task_id===task.task_id && e.event==="engine_execution_authorized");
  const event=grants.at(-1), sequence=task.execution_grant_sequence;
  if(!event||event.source!=="engine"||event.event_id!==task.execution_grant_id||!Number.isSafeInteger(sequence)||Number(sequence)<1||
    grants.length!==sequence||new Set(grants.map(e=>e.event_id)).size!==grants.length||
    grants.some((e,i)=>e.source!=="engine"||e.data.grant_sequence!==i+1))return denied("GRANT_HISTORY_RECONCILIATION_REQUIRED");
  const origin=task.execution_authorized_by,budget=task.max_auto_iterations;
  if((origin!=="go"&&origin!=="adopt")||!Number.isInteger(budget)||Number(budget)<1||Number(budget)>100||
    event.data.authorized_by!==origin||event.data.authorized_at!==task.execution_authorized_at||
    event.data.max_auto_iterations!==budget||event.data.browser_submit!==true)return denied("GRANT_TASK_EVENT_MISMATCH");
  return {...denied("COMMITTED_GRANT_OBSERVED"),grant_id:event.event_id,grant_sequence:sequence,origin,budget,
    authorized_at:task.execution_authorized_at,authority:task.mutation_policy??null,profile:task.conversation_policy==="one_shot"?"one_shot":"interactive",
    chat_id:task.chat_id??null,target_id:task.target_id??null,task_status:task.status??null,management_state:task.management_state??null,
    dry_run:task.dry_run??null,auto_iteration_count:task.auto_iteration_count??null,submitted_at:task.submitted_at??null,
    draft_hash:task.draft_hash??null,reply_back_sent_at:task.reply_back_sent_at??null,execution_completed_at:task.execution_completed_at??null,
    task_revision:sha256(JSON.stringify(task)),history_complete:true};
}

export async function tailEngineEvent(paths: EnginePaths, taskId?: string, limit = 30): Promise<{ ok: true; task_id: string | null; count: number; events: EngineEvent[] }> {
  await ensureReadRuntime(paths);
  const safeLimit = Number.isFinite(limit) && limit > 0 && limit <= 500 ? limit : 30;
  const events = (await readEvent(paths)).filter((event) => !taskId || event.task_id === taskId).slice(-safeLimit);
  return { ok: true, task_id: taskId ?? null, count: events.length, events };
}

async function ensureWriteRuntime(paths: EnginePaths): Promise<void> {
  if (legacyOrchestrationHeld()) throw new Error("LEGACY_ORCHESTRATION_RETIRED_OR_INVALID");
  await Promise.all([
    mkdir(paths.taskDir, { recursive: true }),
    mkdir(paths.lockDir, { recursive: true }),
    mkdir(paths.workerDir, { recursive: true }),
    mkdir(paths.sessionDir, { recursive: true }),
    mkdir(paths.logDir, { recursive: true }),
  ]);
  await Promise.all([touch(paths.eventLog), touch(paths.workerLog), touch(paths.errorLog)]);
}

async function ensureReadRuntime(paths: EnginePaths): Promise<void> {
  // Observation must not provision runtime directories. Missing state is empty;
  // malformed or inaccessible state remains an error, not a healthy empty view.
  await Promise.all([paths.taskDir, paths.logDir].map(async (directory) => {
    try {
      if (!(await stat(directory)).isDirectory()) throw new Error("ENGINE_READ_RUNTIME_NOT_DIRECTORY");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
  }));
}

async function writeExecutorRequest(paths: EnginePaths, task: EngineTask, phaseBefore: string): Promise<Record<string, unknown>> {
  const requestId = "executor-" + stamp() + "-" + crypto.randomBytes(4).toString("hex");
  const requestPath = path.join(paths.sessionDir, requestId + ".json");
  const request = {
    ok: true,
    request_id: requestId,
    request_path: requestPath,
    executor: "chatgpt_browser",
    mode: "prepare_only",
    action: "repo_rc_phase_execution_request",
    task_id: task.task_id,
    component: task.component,
    workspace_path: task.workspace_path,
    dry_run: task.dry_run,
    phase_before: phaseBefore,
    phase_after: task.phase_key,
    next_action: task.next_action,
    safety_boundary: "no_browser_mutation_in_wave_5",
  };
  if(process.platform==="linux")await durableEngineWrite(requestPath,JSON.stringify(request,null,2)+"\n",false);
  else await writeFile(requestPath, JSON.stringify(request, null, 2) + "\n", "utf8");
  return request;
}

function normalizePhase(task: EngineTask): void {
  const index = Number.isInteger(task.phase_index) ? task.phase_index as number : 0;
  task.phase_index = Math.max(0, Math.min(index, REPO_RC_PHASE_PLAN.length - 1));
  task.phase_plan = [...REPO_RC_PHASE_PLAN];
  task.phase_key = REPO_RC_PHASE_PLAN[task.phase_index] ?? REPO_RC_PHASE_PLAN[0];
}

async function touch(filePath: string): Promise<void> {
  // Create with the same custody contract as later durable appends. Never
  // truncate an existing log or chmod an untrusted historical file.
  if (process.platform === "linux") {
    await durableEngineAppend(filePath, "");
    return;
  }
  if (!existsSync(filePath)) await writeFile(filePath, "", {encoding:"utf8",flag:"ax",mode:0o600}).catch(error => {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  });
}

type EngineEnqueueDedupeLock =
  | { ok: true; lockPath: string; handle: Awaited<ReturnType<typeof open>> }
  | { ok: false; status: "ENGINE_ENQUEUE_DEDUPE_LOCK_TIMEOUT"; lockPath: string };

async function acquireEngineEnqueueDedupeLock(paths: EnginePaths, component: string, workspacePath: string): Promise<EngineEnqueueDedupeLock> {
  const scopeHash = crypto.createHash("sha256").update(component + "\0" + path.resolve(workspacePath).toLowerCase()).digest("hex").slice(0, 24);
  const lockPath = path.join(paths.lockDir, "enqueue-" + scopeHash + ".lock");
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const handle = await open(lockPath, "wx");
      await handle.writeFile(JSON.stringify({ component, workspace_path: workspacePath, pid: process.pid, created_at: new Date().toISOString() }) + "\n", "utf8");
      return { ok: true, lockPath, handle };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      const info = await stat(lockPath).catch(() => null);
      if (info && Date.now() - info.mtimeMs > 30_000) {
        await unlink(lockPath).catch(() => undefined);
        continue;
      }
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  return { ok: false, status: "ENGINE_ENQUEUE_DEDUPE_LOCK_TIMEOUT", lockPath };
}

async function releaseEngineEnqueueDedupeLock(lock: Extract<EngineEnqueueDedupeLock, { ok: true }>): Promise<void> {
  await lock.handle.close().catch(() => undefined);
  await unlink(lock.lockPath).catch(() => undefined);
}

async function acquireManagementLock(lockPath: string): Promise<Awaited<ReturnType<typeof open>>> {
  try {
    const handle = await open(lockPath, "wx");
    try {
      await handle.writeFile(JSON.stringify({ pid: process.pid, created_at: new Date().toISOString() }));
      return handle;
    } catch (error) {
      await handle.close();
      await unlink(lockPath).catch(() => undefined);
      throw error;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  // Never reclaim live, malformed, recently created, or unverifiable locks.
  const observed = await stat(lockPath).catch(() => null);
  if (!observed || Date.now() - observed.mtimeMs < 60000) {
    throw Object.assign(new Error("ENGINE_MANAGEMENT_LOCK_BUSY"), { code: "EEXIST" });
  }
  const metadata = await readFile(lockPath, "utf8").then((value) => JSON.parse(value) as { pid?: unknown }).catch(() => null);
  const pid = metadata?.pid;
  if (!Number.isSafeInteger(pid) || (pid as number) <= 0 || pid === process.pid) {
    throw Object.assign(new Error("ENGINE_MANAGEMENT_LOCK_BUSY"), { code: "EEXIST" });
  }
  try {
    process.kill(pid as number, 0);
    throw Object.assign(new Error("ENGINE_MANAGEMENT_LOCK_BUSY"), { code: "EEXIST" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
  const recoveryPath = lockPath + ".recovery.lock";
  let recovery: Awaited<ReturnType<typeof open>>;
  try {
    recovery = await open(recoveryPath, "wx");
  } catch {
    throw Object.assign(new Error("ENGINE_MANAGEMENT_LOCK_BUSY"), { code: "EEXIST" });
  }
  try {
    const latest = await stat(lockPath).catch(() => null);
    if (!latest || latest.mtimeMs !== observed.mtimeMs || latest.size !== observed.size) {
      throw Object.assign(new Error("ENGINE_MANAGEMENT_LOCK_BUSY"), { code: "EEXIST" });
    }
    const quarantine = lockPath + ".stale." + crypto.randomBytes(8).toString("hex");
    await rename(lockPath, quarantine);
    await unlink(quarantine).catch(() => undefined);
    return await acquireManagementLock(lockPath);
  } finally {
    await recovery.close();
    await unlink(recoveryPath).catch(() => undefined);
  }
}

async function saveTask(paths: EnginePaths, task: EngineTask, expectedRevision?: Buffer): Promise<void> {
  const managementLockPath = path.join(paths.lockDir, task.task_id + ".management.lock");
  let lock: Awaited<ReturnType<typeof open>> | null = null;
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try {
      lock = expectedRevision ? await acquireDurableEngineLock(managementLockPath) : await acquireManagementLock(managementLockPath);
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
  }
  if (!lock) throw new Error("ENGINE_MANAGEMENT_LOCK_BUSY");
  try {
    if(expectedRevision && !(await readEngineRevision(path.join(paths.taskDir,task.task_id+".json"))).equals(expectedRevision))throw new Error("ENGINE_TICK_REVISION_DRIFT");
    const persisted = await readTask(paths, task.task_id);
    // A writer that read the task before baseline recovery must not overwrite
    // the published revision with its stale snapshot.
    if (persisted && persisted.run_spec_path && persisted.run_spec_hash
      && persisted.run_spec_path !== task.run_spec_path
      && path.basename(persisted.run_spec_path) === "run-spec-" + task.task_id + "-" + persisted.run_spec_hash + ".json") {
      throw new Error("ENGINE_TASK_BASELINE_REVISION_CONFLICT");
    }
    if (persisted && persisted.management_state !== undefined) task.management_state = persisted.management_state;
    await writeTaskFile(paths, task);
  } finally {
    if(expectedRevision)await releaseDurableEngineLock(managementLockPath,lock);
    else{
      await lock.close();
      await unlink(managementLockPath).catch(() => undefined);
    }
  }
}

async function writeTaskFile(paths: EnginePaths, task: EngineTask): Promise<void> {
  if (legacyOrchestrationHeld()) throw new Error("LEGACY_ORCHESTRATION_RETIRED_OR_INVALID");
  const finalPath = path.join(paths.taskDir, task.task_id + ".json");
  if(process.platform==="linux"){
    await durableEngineWrite(finalPath,JSON.stringify(task,null,2)+"\n",true);return;
  }
  const temporaryPath = `${finalPath}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temporaryPath, JSON.stringify(task, null, 2) + "\n", "utf8");
  await rename(temporaryPath, finalPath);
}

async function appendEvent(paths: EnginePaths, input: Omit<EngineEvent, "event_id" | "ts">): Promise<EngineEvent> {
  if (legacyOrchestrationHeld()) throw new Error("LEGACY_ORCHESTRATION_RETIRED_OR_INVALID");
  const event: EngineEvent = { event_id: "event-" + stamp() + "-" + crypto.randomBytes(4).toString("hex"), ts: new Date().toISOString(), ...input };
  if(process.platform==="linux")await durableEngineAppend(paths.eventLog,JSON.stringify(event)+"\n");
  else await writeFile(paths.eventLog, JSON.stringify(event) + "\n", { encoding: "utf8", flag: "a" });
  return event;
}

async function appendWorkerLog(paths: EnginePaths, data: Record<string, unknown>): Promise<void> {
  if (legacyOrchestrationHeld()) throw new Error("LEGACY_ORCHESTRATION_RETIRED_OR_INVALID");
  await writeFile(paths.workerLog, JSON.stringify({ ts: new Date().toISOString(), ...data }) + "\n", { encoding: "utf8", flag: "a" });
}

export function parseReadyToDeleteSignal(text: string): boolean | null {
  const visibleLines: string[] = [];
  let insideFence = false;
  for (const line of text.split(/\r?\n|\r/u)) {
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      insideFence = !insideFence;
      continue;
    }
    if (!insideFence && trimmed.length > 0) visibleLines.push(trimmed);
  }
  const tail = visibleLines.slice(-5);
  const hasTrue = tail.includes('{"ready_to_delete":true}');
  const hasFalse = tail.includes('{"ready_to_delete":false}');
  if (hasTrue === hasFalse) return null;
  return hasTrue;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function objectOrNull(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function stringArrayOrNull(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((item) => typeof item === "string") ? value : null;
}

export function hashEngineExecutionSpecification(content: string): string {
  return sha256(content.trim());
}

export function detectEngineMutationPolicy(sourcePrompt: string): "read_only" | "write_allowed" {
  const normalized = sourcePrompt.replace(/\s+/g, " ").trim();
  const explicitGlobalReadOnly = /\b(?:execution\s+authority\s*:\s*read[- _]only|read[- _]only\s+(?:task|run|execution)|verification\s+only)\b/i.test(normalized)
    || /\b(?:no\s+repository\s+(?:changes|modifications)|do\s+not\s+(?:modify|edit|write|change)\s+(?:the\s+)?(?:target\s+)?repository)\b/i.test(normalized)
    || /\b(?:только\s+провер(?:ка|ить)|не\s+изменя(?:й|ть)\s+(?:целевой\s+)?репозиторий|только\s+read[- _]only)\b/iu.test(normalized);
  if (explicitGlobalReadOnly) return "read_only";
  const explicitWriteIntent = /\b(?:implement|fix|repair|refactor|rename|move|canonicali[sz]e|bring\s+.{0,80}\b(?:canonical|clean|green)|update\s+files|modify\s+the\s+target)\b/i.test(normalized)
    || /\b(?:исправ(?:ь|ить)|почини(?:ть)?|переимену(?:й|ть)|перенес(?:и|ти)|привести\s+.{0,100}\b(?:канонич|чист)|довести\s+.{0,100}\b(?:состояни|зел[её]н)|измен(?:и|ить)\s+целевой)\b/iu.test(normalized);
  if (explicitWriteIntent) return "write_allowed";
  if (/^\s*(?:read[- _]only|verification\s+only)\b/i.test(normalized)) return "read_only";
  if (/\bdo\s+not\b.{0,100}\b(?:modify|edit|write|change)\b/i.test(normalized) && !/\b(?:reference|sibling|other|canon(?:ization|isating)?)\b/i.test(normalized)) return "read_only";
  if (/\b(?:не\s+изменя(?:й|ть)|не\s+редактиру(?:й|ть))\b/iu.test(normalized) && !/\b(?:этот\s+справочн|соседн|друг(?:ой|ие)|canon(?:ization|isating)?)\b/iu.test(normalized)) return "read_only";
  return "write_allowed";
}

export function resolveEngineIterationMandate(iteration: number, mutationPolicy: "read_only" | "write_allowed"): "RECONNAISSANCE_AND_BASELINE" | "MATERIAL_IMPLEMENTATION" | "TARGETED_VERIFICATION" | "VERIFICATION_AND_FIX" | "VERIFICATION_AND_CONTINUATION_DECISION" | "DEBT_CLOSURE_AND_INTEGRATION" | "FINAL_ACCEPTANCE_AND_HANDOFF" | "CONTINUOUS_RC_EXECUTION" {
  if (iteration <= 1) return "RECONNAISSANCE_AND_BASELINE";
  if (iteration === 2) return mutationPolicy === "read_only" ? "TARGETED_VERIFICATION" : "MATERIAL_IMPLEMENTATION";
  if (iteration === 3) return mutationPolicy === "read_only" ? "VERIFICATION_AND_CONTINUATION_DECISION" : "VERIFICATION_AND_FIX";
  if (iteration === 4) return "DEBT_CLOSURE_AND_INTEGRATION";
  if (iteration === 5) return "FINAL_ACCEPTANCE_AND_HANDOFF";
  return "CONTINUOUS_RC_EXECUTION";
}

function detectEngineTaskOrigin(sourcePrompt: string, component: string): "explicit_user_task" | "component_autodiscovery" {
  const stripped = sourcePrompt
    .replace(/^\s*(?:cmcp\s+go|adopt\s+go)\s+/iu, "")
    .replace(/(?:^|\s)M\d+(?:[.,;:!?])?(?=\s|$)/giu, " ")
    .replace(/\s+/gu, " ")
    .replace(/[.,;:!?]+$/u, "")
    .trim();
  return stripped.toLowerCase() === component.toLowerCase() ? "component_autodiscovery" : "explicit_user_task";
}

function detectGitOperationPolicy(sourcePrompt: string, operation: "stage" | "commit" | "push"): "forbidden" | "follow_specification" {
  const normalized = sourcePrompt.replace(/\s+/g, " ").trim();
  const english = new RegExp(`\\bdo\\s+not\\b.{0,120}\\b${operation}\\b`, "i");
  const russian = operation === "stage"
    ? /\bне\s+(?:стейдж(?:ь|ить)|индексиру(?:й|ть))\b/iu
    : operation === "commit"
      ? /\bне\s+коммит(?:ь|ить)\b/iu
      : /\bне\s+пуш(?:ь|ить)\b/iu;
  return english.test(normalized) || russian.test(normalized) ? "forbidden" : "follow_specification";
}

function sha256(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

async function captureInitialGitState(workspacePath: string): Promise<{ head: string | null; statusHash: string | null; worktreeFingerprint: string | null }> {
  try {
    if (requiresOwnerBaseline(workspacePath)) {
      const baseline = await captureOwnerBaseline(workspacePath);
      return { head: baseline.head, statusHash: baseline.statusHash, worktreeFingerprint: baseline.worktreeFingerprint };
    }
    const [headResult, worktree] = await Promise.all([
      runSupervisedCommand(workspacePath, "git", ["rev-parse", "HEAD"], 30000, 1024 * 1024),
      captureGitWorktreeFingerprint(workspacePath),
    ]);
    const head = headResult.ok === true && /^[a-f0-9]{40}$/i.test(headResult.stdout.trim()) ? headResult.stdout.trim() : null;
    return { head: worktree.fingerprint ? head : null, statusHash: worktree.statusHash, worktreeFingerprint: worktree.fingerprint };
  } catch {
    return { head: null, statusHash: null, worktreeFingerprint: null };
  }
}

export async function captureGitWorktreeFingerprint(workspacePath: string): Promise<{ fingerprint: string | null; statusHash: string | null; untrackedCount: number }> {
  try {
    if (requiresOwnerBaseline(workspacePath)) {
      const baseline = await captureOwnerBaseline(workspacePath);
      return { fingerprint: baseline.worktreeFingerprint, statusHash: baseline.statusHash, untrackedCount: baseline.untrackedCount };
    }
    const top = await runSupervisedCommand(workspacePath, "git", ["rev-parse", "--show-toplevel"], 30000, 1024 * 1024);
    if (!top.ok || !top.stdout.trim() || await realpath(top.stdout.trim()) !== await realpath(workspacePath)) {
      return { fingerprint: null, statusHash: null, untrackedCount: 0 };
    }
    const [statusResult, diffResult, untrackedResult] = await Promise.all([
      runSupervisedCommand(workspacePath, "git", ["status", "--porcelain=v1", "-z"], 30000, 16 * 1024 * 1024),
      runSupervisedCommand(workspacePath, "git", ["diff", "--binary", "HEAD", "--", "."], 30000, 16 * 1024 * 1024),
      runSupervisedCommand(workspacePath, "git", ["ls-files", "--others", "--exclude-standard", "-z"], 30000, 4 * 1024 * 1024),
    ]);
    if (statusResult.ok !== true || diffResult.ok !== true || untrackedResult.ok !== true) {
      return { fingerprint: null, statusHash: statusResult.ok === true ? sha256(statusResult.stdout) : null, untrackedCount: 0 };
    }
    const untracked = untrackedResult.stdout.split("\0").filter(Boolean).sort();
    if (untracked.length > 200) {
      return { fingerprint: null, statusHash: sha256(statusResult.stdout), untrackedCount: untracked.length };
    }
    const untrackedHashes: string[] = [];
    for (const relativePath of untracked) {
      const hashed = await runSupervisedCommand(workspacePath, "git", ["hash-object", "--no-filters", "--", relativePath], 30000, 1024 * 1024);
      if (hashed.ok !== true || !/^[a-f0-9]{40}$/i.test(hashed.stdout.trim())) {
        return { fingerprint: null, statusHash: sha256(statusResult.stdout), untrackedCount: untracked.length };
      }
      untrackedHashes.push(`${relativePath}\0${hashed.stdout.trim()}`);
    }
    const fingerprint = sha256([statusResult.stdout, "\n--DIFF--\n", diffResult.stdout, "\n--UNTRACKED--\n", untrackedHashes.join("\n")].join(""));
    return { fingerprint, statusHash: sha256(statusResult.stdout), untrackedCount: untracked.length };
  } catch {
    return { fingerprint: null, statusHash: null, untrackedCount: 0 };
  }
}

function stamp(): string {
  return new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
}

async function readTask(paths: EnginePaths, taskId: string): Promise<EngineTask | null> {
  const filePath = path.join(paths.taskDir, taskId + ".json");
  if (!existsSync(filePath)) return null;
  const task = JSON.parse(await readFile(filePath, "utf8")) as EngineTask;
  if (task.task_id !== taskId) throw new Error("ENGINE_TASK_IDENTITY_MISMATCH");
  if (!task.mutation_policy && task.run_spec_path && existsSync(task.run_spec_path)) {
    try {
      const runSpec = JSON.parse(await readFile(task.run_spec_path, "utf8")) as Record<string, unknown>;
      const originalRequest = stringOrNull(runSpec.original_request);
      if (originalRequest) task.mutation_policy = detectEngineMutationPolicy(originalRequest);
    } catch {
      // Legacy or partially written run specs remain readable; missing authority stays backward-compatible.
    }
  }
  return task;
}

async function readTaskSummary(paths: EnginePaths): Promise<EngineTask[]> {
  if (!existsSync(paths.taskDir)) return [];
  const { readdir } = await import("node:fs/promises");
  const files = (await readdir(paths.taskDir)).filter((file) => file.endsWith(".json"));
  const tasks = await Promise.all(files.map(async (file) => JSON.parse(await readFile(path.join(paths.taskDir, file), "utf8")) as EngineTask));
  return tasks.sort((a, b) => a.created_at.localeCompare(b.created_at));
}

async function readEvent(paths: EnginePaths): Promise<EngineEvent[]> {
  if (!existsSync(paths.eventLog)) return [];
  const raw = await readFile(paths.eventLog, "utf8");
  return raw.split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line) as EngineEvent);
}
