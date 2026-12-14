import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { resolveCmcpActiveTaskReuse, resolveCmcpGoAutoDispatch } from "../dist/tool/chatgpt-chat-open.js";
import { runChatGptRunLoopPlan } from "../dist/tool/chatgpt-message-capture.js";
import { authorizeEngineTaskExecution, bindEngineChatSession, buildEnginePhasePrompt, captureGitWorktreeFingerprint, createEnginePaths, detectEngineMutationPolicy, enqueueTask, findActiveEngineTaskByChatBinding, findActiveEngineTaskByComponentWorkspace, getEngineTaskStatus, getEngineTaskHandoff, projectLegacyGrantObservation, setEngineManagementState, workerTick, isPreparedEngineAdoptionPromotable, promotePreparedEngineAdoption, recordEngineCycleCheckpoint, recordEngineExecutionSpecification, resolveEngineIterationMandate, resolveEngineWorkspacePath } from "../dist/engine/engine-core.js";
import { normalizeChatGptLocation, resolveRegisteredChatGptLocation } from "../dist/service/chatgpt-component-label.js";
import { buildChatGptEntrypointPlan, detectEntrypointExecutionAuthority, stripExecutorControlSyntax } from "../dist/service/chatgpt-entrypoint-preset.js";
import { acceptWhitespaceEquivalentEngineDraft, buildReplyBackText, classifyEngineDraftRetry, requiresEngineCompletionBaselineMatch, shouldSuppressEarlyEngineCompletion, summarizeEngineCycleStageReceipt } from "../dist/engine/engine-cycle-browser.js";
import { detectEngineCycleStage } from "../dist/engine/engine-cycle.js";
import { classifyComposerOwnership, classifyImplicitDefaultChatExperience } from "../dist/service/browser-session-executor.js";
import { createChatGptPromptDraft } from "../dist/Consumer/ChatGpt/Draft/ChatGptPromptDraft.js";
import { hashChatGptArtifactText } from "../dist/service/chatgpt-artifact-guard.js";
import { buildRedEvidenceEnvelope, buildVerificationEvidenceEnvelope } from "../dist/service/red-evidence-envelope.js";

assert.equal(detectEngineCycleStage({ target_id: "t", composer_ready_at: "now", composer_preflight_target_id: "t", draft_hash: "d", draft_length: 1, submitted_at: "now", assistant_hash: "a", assistant_length: 1 }), "title_prefix");
assert.equal(detectEngineCycleStage({ target_id: "t", composer_ready_at: "now", composer_preflight_target_id: "t", draft_hash: "d", draft_length: 1, submitted_at: "now", assistant_hash: "a", assistant_length: 1, title_prefixed_at: "now" }), "gateway_decision");
assert.equal(detectEngineCycleStage({ target_id: "t", submitted_at: "now", composer_ready_at: null, composer_preflight_target_id: null, draft_hash: "d", draft_length: 1 }), "answer_capture", "recorded irreversible submit must never regress into composer_preflight or prompt_draft after a rebind");
assert.equal(detectEngineCycleStage({ submitted_at: "now", chat_id: "chat-1", target_id: null }), "chat_bind", "submitted task with a missing browser target must rebind the exact conversation before answer capture");

// Isolated smoke test for the M30 "go" auto-dispatch gate: once the phase plan reaches
// done/dispatch-ready for an authorized task, the round-driving logic must be reached with the
// authorized task's max_auto_iterations, with no manual write.engine.cycle.rounds.run call
// required. This test only exercises the pure decision
// function extracted in src/tool/chatgpt-chat-open.ts; it does not touch any repo/task-bank state
// or start a browser/CDP session.

const m10EntrypointPlan = buildChatGptEntrypointPlan({
  rawPrompt: "Cmcp go Objecting M10",
  workspacePath: "D:\\PhpstormProjects\\www\\Objecting",
  componentName: "Objecting",
  taskPreset: "repo_rc_implementation",
  maxAutoIterations: 10,
});
assert.equal(m10EntrypointPlan.daemon.maxAutoIterations, 10);
assert.match(m10EntrypointPlan.enrichedPrompt, /Do not skip reconnaissance because the initiating request was short\./);
assert.match(m10EntrypointPlan.enrichedPrompt, /Resolved orchestration preset: repository_implementation\./);
assert.match(m10EntrypointPlan.enrichedPrompt, /Mandatory read-and-comply contour: Gating, Canonization, and Inspecting\./);
assert.match(m10EntrypointPlan.enrichedPrompt, /Inspecting is a standalone external quality\/architecture analysis engine, not an application dependency/i);
assert.match(m10EntrypointPlan.enrichedPrompt, /Do not dismiss Inspecting as scope expansion merely because the target repository has no direct source or Composer reference to Inspecting/i);
assert.match(m10EntrypointPlan.enrichedPrompt, /Original user request: Objecting/);
assert.doesNotMatch(m10EntrypointPlan.enrichedPrompt, /Original user request: Cmcp go/);
assert.doesNotMatch(m10EntrypointPlan.enrichedPrompt, /\bM10\b|Automatic interaction cycle limit|maxAutoIterations/i);
assert.doesNotMatch(m10EntrypointPlan.enrichedPrompt, /M<number>/i);
assert.equal(stripExecutorControlSyntax("Cmcp go console-mcp M2. Live soak verification only."), "console-mcp Live soak verification only.");
assert.equal(stripExecutorControlSyntax("Cmcp go console-mcp M2, live soak verification only."), "console-mcp live soak verification only.");
const punctuatedM2EntrypointPlan = buildChatGptEntrypointPlan({
  rawPrompt: "Cmcp go console-mcp M2. Live soak verification only.",
  workspacePath: "D:\\PhpstormProjects\\www\\mcp\\console-mcp",
  componentName: "console-mcp",
  taskPreset: "repo_rc_implementation",
  maxAutoIterations: 2,
});
assert.match(punctuatedM2EntrypointPlan.enrichedPrompt, /Original user request: console-mcp Live soak verification only\./);
assert.equal(punctuatedM2EntrypointPlan.daemon.maxAutoIterations, 2, "M2 must remain exact");
assert.doesNotMatch(punctuatedM2EntrypointPlan.enrichedPrompt, /Original user request:[^\r\n]*\bM2\b|milestone/i);
const m4EntrypointPlan = buildChatGptEntrypointPlan({ rawPrompt: "Cmcp go console-mcp M4", workspacePath: "D:\\PhpstormProjects\\www\\mcp\\console-mcp", componentName: "console-mcp", taskPreset: "repo_rc_implementation", maxAutoIterations: 4 });
assert.equal(m4EntrypointPlan.daemon.maxAutoIterations, 4, "M4 must remain exact");
const defaultEntrypointPlan = buildChatGptEntrypointPlan({ rawPrompt: "Cmcp go console-mcp", workspacePath: "D:\\PhpstormProjects\\www\\mcp\\console-mcp", componentName: "console-mcp", taskPreset: "repo_rc_implementation" });
assert.equal(defaultEntrypointPlan.daemon.maxAutoIterations, 5, "omitted M must default to M5");
for (const executionMode of ["go", "adopt"]) {
  const input = { rawPrompt: "repository implementation", taskPreset: "repo_rc_implementation", executionMode };
  for (let budget = 1; budget <= 100; budget++) {
    assert.equal(buildChatGptEntrypointPlan({ ...input, maxAutoIterations: budget }).daemon.maxAutoIterations, budget);
  }
  for (const invalid of [0, 101, -1, 1.5, NaN, Infinity, null]) {
    assert.throws(() => buildChatGptEntrypointPlan({ ...input, maxAutoIterations: invalid }), RangeError);
  }
}
const m6EntrypointPlan = buildChatGptEntrypointPlan({ rawPrompt: "Cmcp go console-mcp M6", workspacePath: "D:\\PhpstormProjects\\www\\mcp\\console-mcp", componentName: "console-mcp", taskPreset: "repo_rc_implementation", maxAutoIterations: 6 });
assert.equal(m6EntrypointPlan.daemon.maxAutoIterations, 6, "M6+ must preserve the explicitly requested larger budget");
assert.equal(/\{\{[^}]+\}\}/.test(m10EntrypointPlan.enrichedPrompt), false, "enriched prompt must not contain unresolved template variables");

const redEvidence = buildRedEvidenceEnvelope([
  "D:\\PhpstormProjects\\www\\.canon-scanning\\reports\\run\\repositories\\Objecting.json",
  "D:\\PhpstormProjects\\www\\.canon-scanning\\reports\\run\\repositories\\Objecting.json",
  "D:\\PhpstormProjects\\www\\Objecting\\var\\phpstan.json",
], "static-quality");
assert.equal(redEvidence.front, "static-quality");
assert.equal(redEvidence.report_paths.length, 2, "red evidence must deduplicate durable report references");
assert.match(redEvidence.text, /Remediation front: static-quality/);
assert.match(redEvidence.text, /initial failure backlog and evidence, not as a file allowlist or scope boundary/i);
assert.match(redEvidence.text, /do not restrict fixes only to paths named by a report/i);
assert.match(redEvidence.text, /Objecting\.json/);
assert.match(redEvidence.text, /phpstan\.json/);
const inspectingRedEvidence = buildRedEvidenceEnvelope([
  "D:\\PhpstormProjects\\www\\.canon-scanning\\reports\\run\\repositories\\Projecting.inspecting.json",
], "inspecting");
assert.match(inspectingRedEvidence.text, /Inspecting is mandatory for this remediation front as an external verification engine/i);
assert.match(inspectingRedEvidence.text, /remediate applicable actionable findings, and re-run Inspecting before claiming this front green/i);
assert.match(inspectingRedEvidence.text, /Do not dismiss this front because the target repository has no direct Composer\/source reference to Inspecting/i);
const verificationEvidence = buildVerificationEvidenceEnvelope([
  "D:\\PhpstormProjects\\www\\.canon-scanning\\reports\\run\\repositories\\Projecting.inspecting.json",
], "verification-fingerprint-1");
assert.equal(verificationEvidence.report_paths.length, 1);
assert.equal(verificationEvidence.fingerprint, "verification-fingerprint-1");
assert.match(verificationEvidence.text, /already produced by the upstream CanonScanning verification pass/i);
assert.match(verificationEvidence.text, /do not re-run an already represented verifier/i);
assert.match(verificationEvidence.text, /GREEN\/passed report is reusable acceptance evidence/i);
assert.match(verificationEvidence.text, /only after relevant repository mutation, when the evidence is missing\/stale/i);

const readOnlyEntrypointPlan = buildChatGptEntrypointPlan({
  rawPrompt: "Cmcp go console-mcp. Live soak verification only. Do not modify, stage, commit, reset, clean, or delete repository files.",
  workspacePath: "D:\\PhpstormProjects\\www\\mcp\\console-mcp",
  componentName: "console-mcp",
  taskPreset: "repo_rc_implementation",
  maxAutoIterations: 5,
});
assert.equal(readOnlyEntrypointPlan.executionAuthority, "READ_ONLY");
assert.match(readOnlyEntrypointPlan.enrichedPrompt, /^Execution authority: READ_ONLY\./);
assert.match(readOnlyEntrypointPlan.enrichedPrompt, /overrides any generic implementation, patching, commit, cleanup, or repair wording/i);
assert.match(readOnlyEntrypointPlan.enrichedPrompt, /Do not modify, stage, commit, reset, clean, delete, rename, or generate repository files/i);
assert.equal(detectEngineMutationPolicy("Live soak verification only. Do not modify, stage, commit, reset, clean, or delete repository files."), "read_only");
assert.equal(detectEngineMutationPolicy("Implement the bounded fix and commit when green."), "write_allowed");
assert.equal(detectEngineMutationPolicy("Implement the bounded fix. Do not commit or push."), "write_allowed");
assert.equal(detectEntrypointExecutionAuthority("Implement the bounded fix. Do not commit or push."), "WRITE_ALLOWED");
assert.equal(detectEntrypointExecutionAuthority("Bring Rolling to a canonical clean state. Read Canonization as read-only reference material and do not modify it."), "WRITE_ALLOWED", "scoped read-only reference constraints must not downgrade the target mutation task");
assert.equal(detectEntrypointExecutionAuthority("Execution authority: READ_ONLY. Inspect Rolling only."), "READ_ONLY");
assert.equal(resolveEngineIterationMandate(1, "write_allowed"), "RECONNAISSANCE_AND_BASELINE");
assert.equal(resolveEngineIterationMandate(2, "write_allowed"), "MATERIAL_IMPLEMENTATION");
assert.equal(resolveEngineIterationMandate(2, "read_only"), "TARGETED_VERIFICATION");
assert.equal(resolveEngineIterationMandate(3, "write_allowed"), "VERIFICATION_AND_FIX");
assert.equal(resolveEngineIterationMandate(3, "read_only"), "VERIFICATION_AND_CONTINUATION_DECISION");
assert.equal(resolveEngineIterationMandate(4, "write_allowed"), "DEBT_CLOSURE_AND_INTEGRATION");
assert.equal(resolveEngineIterationMandate(5, "write_allowed"), "FINAL_ACCEPTANCE_AND_HANDOFF");
assert.equal(resolveEngineIterationMandate(6, "write_allowed"), "CONTINUOUS_RC_EXECUTION");
assert.equal(shouldSuppressEarlyEngineCompletion({ mutation_policy: "read_only", auto_iteration_count: 0 }, "done"), false);
assert.equal(shouldSuppressEarlyEngineCompletion({ mutation_policy: "write_allowed", auto_iteration_count: 0 }, "done"), true);
assert.equal(shouldSuppressEarlyEngineCompletion({ auto_iteration_count: 0, max_auto_iterations: 70 }, "done"), true);
assert.equal(shouldSuppressEarlyEngineCompletion({ auto_iteration_count: 1, max_auto_iterations: 70 }, "done"), true);
assert.equal(shouldSuppressEarlyEngineCompletion({ auto_iteration_count: 2, max_auto_iterations: 70 }, "done"), true);
assert.equal(shouldSuppressEarlyEngineCompletion({ auto_iteration_count: 3, max_auto_iterations: 70 }, "done"), true);
assert.equal(shouldSuppressEarlyEngineCompletion({ auto_iteration_count: 4, max_auto_iterations: 70 }, "done"), false);
assert.equal(shouldSuppressEarlyEngineCompletion({ auto_iteration_count: 0, max_auto_iterations: 70 }, "human decision required"), false);
assert.equal(requiresEngineCompletionBaselineMatch({ mutation_policy: "read_only" }), true);
assert.equal(requiresEngineCompletionBaselineMatch({ mutation_policy: "write_allowed" }), false);
const readOnlyReply = buildReplyBackText("task-read-only", { mutation_policy: "read_only", decision_status: "next", auto_iteration_count: 4, max_auto_iterations: 5, workspace_path: "D:\\Repo" });
assert.match(readOnlyReply, /Read-only completion bootstrap rule/);
assert.match(readOnlyReply, /engine completion verifier remains authoritative/i);
const writeReply = buildReplyBackText("task-write", { mutation_policy: "write_allowed", decision_status: "next", auto_iteration_count: 4, max_auto_iterations: 5, workspace_path: "D:\\Repo" });
assert.doesNotMatch(writeReply, /Read-only completion bootstrap rule/);
assert.deepEqual(resolveCmcpActiveTaskReuse({ task_id: "task-1", chat_id: "chat-1", execution_specification_hash: "same" }, "same"), { reuse: true, reason: "execution_specification_match", preserve_existing_specification: true });
assert.deepEqual(resolveCmcpActiveTaskReuse({ task_id: "task-2", chat_id: "chat-2", execution_specification_hash: "old", status: "waiting_runtime", execution_authorized: true, execution_blocked_stage: "answer_capture", execution_blocked_reason: "ANSWER_HUNG_STREAM_CANDIDATE" }, "new"), { reuse: true, reason: "recoverable_answer_capture_runtime_wait", preserve_existing_specification: true });
assert.equal(resolveCmcpActiveTaskReuse({ task_id: "task-3", chat_id: "chat-3", execution_specification_hash: "old", status: "running", execution_authorized: true }, "new").reuse, false);
assert.equal(resolveCmcpActiveTaskReuse({ task_id: "task-4", chat_id: "chat-4", execution_specification_hash: "old", status: "waiting_runtime", execution_authorized: true, execution_blocked_stage: "answer_capture", execution_blocked_reason: "TASK_BINDING_NOT_FOUND" }, "new").reuse, false);
assert.deepEqual(resolveCmcpActiveTaskReuse({ task_id: "task-deleted", chat_id: "chat-deleted", conversation_deleted_at: "2026-09-28T18:00:00.000Z", execution_specification_hash: "same" }, "same"), { reuse: false, reason: "backing_conversation_deleted", preserve_existing_specification: false });
assert.doesNotMatch(m10EntrypointPlan.enrichedPrompt, /\biterations?\b|\bM\d+\b|budget normalization|Current iteration|Iteration mandate|CONTINUOUS_RC_EXECUTION/i, "GPT-visible enriched prompt must not expose executor-owned iteration terminology, budget, or round position");
assert.match(m10EntrypointPlan.enrichedPrompt, /repository integration requires a PR, inspect mergeability, checks, and conflicts/i);
assert.match(m10EntrypointPlan.enrichedPrompt, /engine-selected execution focus/i);
assert.equal(resolveEngineIterationMandate(3, "read_only"), "VERIFICATION_AND_CONTINUATION_DECISION");

const mobilingEntrypointPlan = buildChatGptEntrypointPlan({
  rawPrompt: "Mobiling M70",
  workspacePath: "D:\\PhpstormProjects\\www\\Mobiling",
  componentName: "Mobiling",
  taskPreset: "repo_rc_implementation",
  maxAutoIterations: 70,
});
assert.match(mobilingEntrypointPlan.enrichedPrompt, /Original user request: Mobiling/);
assert.doesNotMatch(mobilingEntrypointPlan.enrichedPrompt, /\bM70\b|maxAutoIterations|Automatic interaction cycle limit/i);

const adoptEntrypointPlan = buildChatGptEntrypointPlan({
  rawPrompt: "Adopt go Objecting M10",
  workspacePath: "D:\\PhpstormProjects\\www\\Objecting",
  componentName: "Objecting",
  taskPreset: "repo_rc_implementation",
  maxAutoIterations: 10,
  executionMode: "adopt",
});
assert.equal(adoptEntrypointPlan.executionMode, "adopt");
assert.match(adoptEntrypointPlan.enrichedPrompt, /Original user request: Objecting/);
assert.doesNotMatch(adoptEntrypointPlan.enrichedPrompt, /Original user request: Adopt go/);
assert.match(adoptEntrypointPlan.enrichedPrompt, /Resolved orchestration preset: repo_rc_adopt_continuation\./);
assert.match(adoptEntrypointPlan.enrichedPrompt, /Continuation expansion:/);
assert.doesNotMatch(adoptEntrypointPlan.enrichedPrompt, /\bM10\b|Automatic interaction cycle limit|maxAutoIterations/i);
assert.match(adoptEntrypointPlan.enrichedPrompt, /Что достигнуто\? Что осталось до RC\?/i);
assert.doesNotMatch(adoptEntrypointPlan.enrichedPrompt, /Required opening mixin/i);
assert.doesNotMatch(adoptEntrypointPlan.enrichedPrompt, /M<number>/i);
assert.doesNotMatch(adoptEntrypointPlan.enrichedPrompt, /milestone|roadmap item|phase|wave|task number/i);
assert.equal(/\{\{[^}]+\}\}/.test(adoptEntrypointPlan.enrichedPrompt), false, "adopt prompt must not contain unresolved template variables");
assert.notEqual(adoptEntrypointPlan.enrichedPrompt, m10EntrypointPlan.enrichedPrompt, "adopt must use its continuation template instead of the go template");

const adoptReadOnlyEntrypointPlan = buildChatGptEntrypointPlan({
  rawPrompt: "Adopt go console-mcp M1.",
  workspacePath: "D:\\PhpstormProjects\\www\\mcp\\console-mcp",
  componentName: "console-mcp",
  taskPreset: "repo_rc_implementation",
  maxAutoIterations: 1,
  executionMode: "adopt",
  executionAuthority: "READ_ONLY",
});
assert.equal(adoptReadOnlyEntrypointPlan.executionAuthority, "READ_ONLY");
assert.match(adoptReadOnlyEntrypointPlan.enrichedPrompt, /^Execution authority: READ_ONLY\./);
assert.match(adoptReadOnlyEntrypointPlan.enrichedPrompt, /Original user request: console-mcp/i);
assert.doesNotMatch(adoptReadOnlyEntrypointPlan.enrichedPrompt, /Original user request: Adopt go|\bM1\b/i);

const authorizedDoneTask = {
  status: "done",
  execution_authorized: true,
  max_auto_iterations: 5,
};
const authorizedDecision = resolveCmcpGoAutoDispatch(authorizedDoneTask);
assert.equal(authorizedDecision.dispatch, true);
assert.equal(authorizedDecision.maxRounds, 5);
const deletedAuthorizedDecision = resolveCmcpGoAutoDispatch({
  status: "done",
  execution_authorized: true,
  max_auto_iterations: 5,
  conversation_deleted_at: "2026-09-28T18:00:00.000Z",
});
assert.equal(deletedAuthorizedDecision.dispatch, false, "deleted backing conversation must block post-authorization auto-dispatch");

const waitingUserTask = {
  status: "waiting_user",
  execution_authorized: false,
  max_auto_iterations: null,
};
const waitingUserDecision = resolveCmcpGoAutoDispatch(waitingUserTask);
assert.equal(waitingUserDecision.dispatch, false);
assert.equal(waitingUserDecision.status, "ENGINE_CYCLE_RUN_N_DISPATCH_SKIPPED");
assert.equal(waitingUserDecision.task_status, "waiting_user");
assert.equal(waitingUserDecision.execution_authorized, false);

const doneNotAuthorizedTask = {
  status: "done",
  execution_authorized: false,
  max_auto_iterations: 3,
};
const doneNotAuthorizedDecision = resolveCmcpGoAutoDispatch(doneNotAuthorizedTask);
assert.equal(doneNotAuthorizedDecision.dispatch, false);
assert.equal(doneNotAuthorizedDecision.execution_authorized, false);

const zeroIterationsTask = {
  status: "done",
  execution_authorized: true,
  max_auto_iterations: 0,
};
const zeroIterationsDecision = resolveCmcpGoAutoDispatch(zeroIterationsTask);
assert.equal(zeroIterationsDecision.dispatch, false);
assert.equal(zeroIterationsDecision.max_auto_iterations, 0);

const missingIterationsTask = {
  status: "done",
  execution_authorized: true,
};
const missingIterationsDecision = resolveCmcpGoAutoDispatch(missingIterationsTask);
assert.equal(missingIterationsDecision.dispatch, false);
assert.equal(missingIterationsDecision.max_auto_iterations, null);

const nestedWorkspace = path.resolve(fileURLToPath(new URL("../", import.meta.url)));
const workspaceRoot = path.resolve(nestedWorkspace, "..", "..");
const enginePaths = createEnginePaths(nestedWorkspace, workspaceRoot);
const explicitNested = resolveEngineWorkspacePath(enginePaths, "console-mcp", nestedWorkspace);
assert.equal(explicitNested.ok, true);
assert.equal(explicitNested.workspacePath, nestedWorkspace);
assert.equal(explicitNested.source, "explicit");
const fingerprintFixture = await mkdtemp(path.join(os.tmpdir(), "cmcp-fingerprint-"));
try {
  execFileSync("git", ["init", "-b", "fix/fixture"], { cwd: fingerprintFixture, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=Console MCP Regression", "-c", "user.email=regression@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=./fixture-no-hooks", "commit", "--allow-empty", "-m", "fixture"], { cwd: fingerprintFixture, stdio: "inherit" });
  const currentWorktreeFingerprint = await captureGitWorktreeFingerprint(fingerprintFixture);
  assert.match(currentWorktreeFingerprint.fingerprint, /^[a-f0-9]{64}$/);
  assert.match(currentWorktreeFingerprint.statusHash, /^[a-f0-9]{64}$/);
} finally { await rm(fingerprintFixture, { recursive: true, force: true }); }

const loopingWorkspace = resolveEngineWorkspacePath(enginePaths, "looping");
assert.equal(loopingWorkspace.ok, true);
assert.equal(loopingWorkspace.workspacePath, path.resolve(workspaceRoot, "mcp", "looping"));
assert.equal(loopingWorkspace.source, "component_mapping");

const componentFallback = resolveEngineWorkspacePath(enginePaths, "paying");
assert.equal(componentFallback.ok, true);
assert.equal(componentFallback.workspacePath, path.resolve(workspaceRoot, "paying"));
assert.equal(componentFallback.source, "component_mapping");

const nestedMissing = resolveEngineWorkspacePath(enginePaths, "missing", path.resolve(workspaceRoot, "group", "missing"));
assert.equal(nestedMissing.ok, true);
assert.equal(nestedMissing.source, "explicit");

const outsideWorkspace = resolveEngineWorkspacePath(enginePaths, "console-mcp", path.resolve(workspaceRoot, "..", "outside"));
assert.equal(outsideWorkspace.ok, false);
assert.equal(outsideWorkspace.withinWorkspaceRoot, false);

assert.equal(classifyEngineDraftRetry({ status: "COMPOSER_NOT_READY" }).retryable, true);
assert.equal(classifyEngineDraftRetry({ status: "INPUT_FOCUS_BLOCKED" }).retryable, true);
assert.equal(classifyEngineDraftRetry({ status: "COMPOSER_NOT_EMPTY" }).retryable, false);
assert.equal(classifyEngineDraftRetry({ status: "DRAFT_MISMATCH" }).retryable, false);
const whitespaceAccepted = acceptWhitespaceEquivalentEngineDraft(
  { ok: false, status: "INPUT_DRAFT_BLOCKED", mismatch_classification: "whitespace_only", draft_verification: "MISMATCH" },
  { ok: true, ownership_classification: "EXACT_EXPECTED", composer_text_hash: "a".repeat(64), composer_text_length: 547 },
);
assert.equal(whitespaceAccepted?.ok, true);
assert.equal(whitespaceAccepted?.status, "ENGINE_DRAFT_WHITESPACE_EQUIVALENT_VERIFIED");
assert.equal(whitespaceAccepted?.draft_hash, "a".repeat(64));
assert.equal(whitespaceAccepted?.draft_length, 547);
assert.equal(acceptWhitespaceEquivalentEngineDraft(
  { mismatch_classification: "whitespace_only" },
  { ok: true, ownership_classification: "FOREIGN_TEXT", composer_text_hash: "b".repeat(64), composer_text_length: 547 },
), null);
assert.equal(acceptWhitespaceEquivalentEngineDraft(
  { mismatch_classification: "content_mismatch" },
  { ok: true, ownership_classification: "EXACT_EXPECTED", composer_text_hash: "c".repeat(64), composer_text_length: 547 },
), null);

const defaultChatSurface = {
  root: true,
  fresh_root: true,
  message_count: 0,
  composer_text_length: 0,
  observed_experience: "unknown",
  work_active: false,
  work_control_count: 0,
};
const defaultChatPreflight = {
  auth_state: { authenticated: true, login_required: false },
  composer: { found: true, visible: true },
};
assert.equal(classifyImplicitDefaultChatExperience(defaultChatSurface, defaultChatPreflight).ok, true);
assert.equal(classifyImplicitDefaultChatExperience({ ...defaultChatSurface, work_active: true }, defaultChatPreflight).ok, false);
assert.equal(classifyImplicitDefaultChatExperience({ ...defaultChatSurface, work_control_count: 1 }, defaultChatPreflight).ok, false);
assert.equal(classifyImplicitDefaultChatExperience(defaultChatSurface, { ...defaultChatPreflight, auth_state: { authenticated: false, login_required: true } }).ok, false);
assert.equal(classifyImplicitDefaultChatExperience(defaultChatSurface, { ...defaultChatPreflight, composer: { found: true, visible: false } }).ok, false);
assert.equal(classifyImplicitDefaultChatExperience({ ...defaultChatSurface, fresh_root: false }, defaultChatPreflight).ok, false);

const expectedEnvelope = "Engine task execution request.\nRead the attached authoritative specification.";
const emptyOwnership = classifyComposerOwnership("", expectedEnvelope);
assert.equal(emptyOwnership.ownership_classification, "EMPTY");
assert.equal(emptyOwnership.safe_to_attach, true);
assert.equal(emptyOwnership.draft_required, true);
const exactOwnership = classifyComposerOwnership(expectedEnvelope, expectedEnvelope);
assert.equal(exactOwnership.ownership_classification, "EXACT_EXPECTED");
assert.equal(exactOwnership.safe_to_attach, true);
assert.equal(exactOwnership.draft_already_present, true);
const whitespaceOwnership = classifyComposerOwnership("Engine task execution request.   Read the attached authoritative specification.", expectedEnvelope);
assert.equal(whitespaceOwnership.ownership_classification, "EXACT_EXPECTED");
assert.equal(whitespaceOwnership.safe_to_attach, true);
assert.equal(whitespaceOwnership.whitespace_equivalent, true);
const partialOwnership = classifyComposerOwnership(expectedEnvelope.slice(0, 24), expectedEnvelope);
assert.equal(partialOwnership.ownership_classification, "OWN_PARTIAL_PREFIX");
assert.equal(partialOwnership.safe_to_attach, false);
const foreignOwnership = classifyComposerOwnership("unrelated user draft", expectedEnvelope);
assert.equal(foreignOwnership.ownership_classification, "FOREIGN_TEXT");
assert.equal(foreignOwnership.safe_to_attach, false);

const staleComposerText = "\r\n  stale composer text  \r\n";
const canonicalStaleComposerHash = hashChatGptArtifactText("stale composer text");
let focusCalls = 0;
let snapshotReads = 0;
let commandCalls = 0;
const compareAndReplaceDraft = createChatGptPromptDraft({
  resolveTarget: async () => ({ ok: true, status: "READY", target: { id: "target-recovery", port: 9223, web_socket_debugger_url: "ws://target" } }),
  readInputSnapshot: async () => {
    snapshotReads += 1;
    if (snapshotReads === 1 || snapshotReads === 2) return { ok: true, text: staleComposerText };
    return { ok: true, text: expectedEnvelope };
  },
  safeEvaluateInTarget: async () => { focusCalls += 1; return { ok: true, targetTag: "DIV" }; },
  safeSendDevToolsCommand: async () => { commandCalls += 1; return { ok: true }; },
  buildComposerFocusExpression: () => "focus",
  compactChatGptTarget: (target) => target,
  redactInputSnapshot: (snapshot) => snapshot,
  normalizeTimeout: () => 3000,
});
const rejectedRecovery = await compareAndReplaceDraft.draftInput({ ports: [9223], targetId: "target-recovery", prompt: expectedEnvelope, allowOverwrite: true, expectedExistingHash: "0".repeat(64), timeoutMs: 3000 });
assert.equal(rejectedRecovery.ok, false);
assert.equal(rejectedRecovery.status, "COMPOSER_COMPARE_AND_REPLACE_REJECTED");
assert.equal(focusCalls, 0);
const acceptedRecovery = await compareAndReplaceDraft.draftInput({ ports: [9223], targetId: "target-recovery", prompt: expectedEnvelope, allowOverwrite: true, expectedExistingHash: canonicalStaleComposerHash, timeoutMs: 3000 });
assert.equal(acceptedRecovery.status, "INPUT_DRAFT_WRITTEN");
assert.equal(focusCalls, 1);
assert.equal(commandCalls, 2);

const blockedDraftReceipt = summarizeEngineCycleStageReceipt({
  result: {
    drafted: {
      status: "COMPOSER_NOT_READY",
      retryable: true,
      readiness_attempt_count: 3,
      readiness_elapsed_ms: 1200,
      expected_target_id: "target-1",
    },
  },
});
assert.equal(blockedDraftReceipt.inner_status, "COMPOSER_NOT_READY");
assert.equal(blockedDraftReceipt.retryable, true);
assert.equal(blockedDraftReceipt.attempt_count, 3);
assert.equal(blockedDraftReceipt.target_id, "target-1");

const nestedOwnershipReceipt = summarizeEngineCycleStageReceipt({
  result: {
    ok: false,
    stage: "prompt_draft",
    status: "ENGINE_CYCLE_STAGE_BLOCKED",
    ownership: {
      status: "COMPOSER_OWNERSHIP_CLASSIFIED",
      ownership_classification: "FOREIGN_TEXT",
      composer_text_length: 62,
      composer_text_hash: "foreign-hash",
      expected_text_hash: "expected-hash",
      safe_to_attach: false,
      retryable: false,
      target_id: "target-2",
    },
  },
});
assert.equal(nestedOwnershipReceipt.inner_status, "COMPOSER_OWNERSHIP_CLASSIFIED");
assert.equal(nestedOwnershipReceipt.ownership_classification, "FOREIGN_TEXT");
assert.equal(nestedOwnershipReceipt.composer_text_length, 62);
assert.equal(nestedOwnershipReceipt.attachment_present, false);

const readinessBlockedReceipt = summarizeEngineCycleStageReceipt({
  readiness: {
    ok: false,
    status: "COMPOSER_READINESS_OVERLAY_BLOCKED",
    retryable: false,
    target_id: "target-overlay",
    classification: {
      status: "COMPOSER_READINESS_OVERLAY_BLOCKED",
      retryable: false,
      reason: "overlay_present",
    },
    preflight: {
      href: "https://chatgpt.com/c/overlay",
      temporary_chat: false,
    },
  },
});
assert.equal(readinessBlockedReceipt.inner_status, "COMPOSER_READINESS_OVERLAY_BLOCKED");
assert.equal(readinessBlockedReceipt.retryable, false);
assert.equal(readinessBlockedReceipt.target_id, "target-overlay");
assert.equal(readinessBlockedReceipt.readiness_classification_reason, "overlay_present");

const reasoningBlockedReceipt = summarizeEngineCycleStageReceipt({
  reasoning: {
    ok: false,
    status: "CHATGPT_REASONING_REQUIREMENT_UNVERIFIED",
    mutation_attempted: true,
    before: {
      status: "CHATGPT_REASONING_INSPECTED",
      observed_mode: "agent",
      observed_effort: "high",
      observed_model_label: "GPT-5.5 Thinking",
    },
    mutation: {
      status: "CHATGPT_REASONING_MUTATION_OPTION_NOT_FOUND",
    },
    after: {
      status: "CHATGPT_REASONING_INSPECTED",
      observed_mode: "agent",
      observed_effort: "high",
      observed_model_label: "GPT-5.5 Thinking",
    },
  },
});
assert.equal(reasoningBlockedReceipt.inner_status, "CHATGPT_REASONING_REQUIREMENT_UNVERIFIED");
assert.equal(reasoningBlockedReceipt.reasoning_status, "CHATGPT_REASONING_REQUIREMENT_UNVERIFIED");
assert.equal(reasoningBlockedReceipt.reasoning_mutation_attempted, true);
assert.equal(reasoningBlockedReceipt.reasoning_mutation_status, "CHATGPT_REASONING_MUTATION_OPTION_NOT_FOUND");
assert.equal(reasoningBlockedReceipt.reasoning_observed_effort, "high");
assert.equal(reasoningBlockedReceipt.reasoning_observed_model_label, "GPT-5.5 Thinking");

const tempRoot = await mkdtemp(path.join(os.tmpdir(), "console-mcp-engine-spec-"));
try {
  const tempWorkspaceRoot = path.join(tempRoot, "workspace");
  const tempWorkspace = path.join(tempWorkspaceRoot, "nested", "component");
  const tempEngineRoot = path.join(tempRoot, "engine");
  await mkdir(tempWorkspace, { recursive: true });
  const tempPaths = createEnginePaths(tempEngineRoot, tempWorkspaceRoot);

  execFileSync("git", ["init", "-b", "fix/fixture"], { cwd: tempWorkspace, stdio: "ignore" });
  execFileSync("git", ["-c", "user.name=Console MCP Regression", "-c", "user.email=regression@example.invalid", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=./fixture-no-hooks", "commit", "--allow-empty", "-m", "fixture"], { cwd: tempWorkspace, stdio: "inherit" });
  const promotionPaths = createEnginePaths(path.join(tempRoot, "promotion-engine"), tempWorkspaceRoot);
  const preparedAdoption = await enqueueTask(promotionPaths, "console-mcp", false, "mcp", tempWorkspace);
  assert.equal(preparedAdoption.ok, true);
  assert.equal(preparedAdoption.dry_run, true);
  const preparedChatId = "22222222-2222-2222-2222-222222222222";
  await bindEngineChatSession(promotionPaths, preparedAdoption.task_id, { chat_id: preparedChatId, target_id: "target-prepared-adoption", current_url: `https://chatgpt.com/c/${preparedChatId}` });
  const preparedMatch = await findActiveEngineTaskByChatBinding(promotionPaths, { chatId: preparedChatId, component: "console-mcp", workspacePath: tempWorkspace });
  assert.equal(preparedMatch?.task_id, preparedAdoption.task_id);
  assert.equal(preparedMatch?.dry_run, true);
  assert.equal(preparedMatch?.execution_authorized, false);
  assert.equal(isPreparedEngineAdoptionPromotable(preparedMatch), true, "an adoption-only dry-run binding with no submitted work must be promotable");
  const preparedBeforePromotion = await getEngineTaskStatus(promotionPaths, preparedAdoption.task_id);
  const preparedBindingId = preparedBeforePromotion.task.session_binding_id;
  const promotion = await promotePreparedEngineAdoption(promotionPaths, preparedAdoption.task_id);
  assert.equal(promotion.ok, true);
  assert.equal(promotion.status, "ENGINE_ADOPTION_PROMOTED_TO_LIVE");
  assert.equal(promotion.task_id, preparedAdoption.task_id, "promotion must reuse the same engine task id");
  assert.equal(promotion.chat_id, preparedChatId);
  assert.equal(promotion.target_id, "target-prepared-adoption");
  assert.match(promotion.initial_head, /^[a-f0-9]{40}$/);
  assert.match(promotion.initial_git_status_hash, /^[a-f0-9]{64}$/);
  assert.match(promotion.initial_worktree_fingerprint, /^[a-f0-9]{64}$/);
  const promotedStatus = await getEngineTaskStatus(promotionPaths, preparedAdoption.task_id);
  assert.equal(promotedStatus.task.dry_run, false);
  assert.equal(promotedStatus.task.execution_authorized, undefined);
  assert.equal(promotedStatus.task.phase_index, 0);
  assert.equal(promotedStatus.task.auto_iteration_count, 0);
  assert.equal(promotedStatus.task.cycle_round_index, 0);
  assert.equal(promotedStatus.task.session_binding_id, preparedBindingId, "promotion must preserve the original durable binding artifact");
  const promotedSpec = await recordEngineExecutionSpecification(promotionPaths, preparedAdoption.task_id, { content: adoptReadOnlyEntrypointPlan.enrichedPrompt, sourcePrompt: "Adopt go console-mcp M3.", templateVersion: "repo_rc_adopt_continuation_v1", mutationPolicy: "read_only" });
  assert.equal(promotedSpec.ok, true);
  const promotedAuthorization = await authorizeEngineTaskExecution(promotionPaths, preparedAdoption.task_id, { authorizedBy: "adopt", maxAutoIterations: 3 });
  assert.equal(promotedAuthorization.ok, true);
  const promotedAuthorizedStatus = await getEngineTaskStatus(promotionPaths, preparedAdoption.task_id);
  assert.equal(promotedAuthorizedStatus.task.mutation_policy, "read_only");
  assert.equal(promotedAuthorizedStatus.task.execution_authorized, true);
  assert.equal(promotedAuthorizedStatus.task.execution_authorized_by, "adopt");
  assert.equal(promotedAuthorizedStatus.task.max_auto_iterations, 3);
  assert.equal(isPreparedEngineAdoptionPromotable(promotedAuthorizedStatus.task), false, "an authorized promoted task must never be promotable again");

  const held = await enqueueTask(tempPaths, "pause-regression", true, "cli", tempWorkspace);
  assert.equal(held.ok, true);
  const executionLock = path.join(tempPaths.lockDir, held.task_id + ".lock");
  await writeFile(executionLock, "synthetic in-flight worker");
  try {
    const paused = await setEngineManagementState(tempPaths, held.task_id, "pause");
    assert.equal(paused.ok, true, "operator pause must persist despite active worker execution lock");
    assert.equal(paused.management_state, "paused");
    const heldTick = await workerTick(tempPaths, held.task_id);
    assert.equal(heldTick.status, "management_hold", "paused task cannot be dispatched by explicit worker tick");
    const persisted = await getEngineTaskStatus(tempPaths, held.task_id);
    assert.equal(persisted.task.management_state, "paused");
  } finally {
    await rm(executionLock, { force: true });
  }

  const [autodiscoveryFirst, autodiscoverySecond] = await Promise.all([
    enqueueTask(tempPaths, "autodiscovery-component", true, "cli", tempWorkspace, { reuseActiveComponentWorkspace: true }),
    enqueueTask(tempPaths, "autodiscovery-component", true, "cli", tempWorkspace, { reuseActiveComponentWorkspace: true }),
  ]);
  assert.equal(autodiscoveryFirst.ok, true);
  assert.equal(autodiscoverySecond.ok, true);
  assert.equal(autodiscoveryFirst.task_id, autodiscoverySecond.task_id, "concurrent component autodiscovery must reuse one active task per component/workspace");
  assert.equal([autodiscoveryFirst.reused, autodiscoverySecond.reused].filter(Boolean).length, 1, "exactly one concurrent autodiscovery enqueue must be the reuse path");

  // RED/front admission must be idempotent for identical specifications even when concurrent.
  // Different evidence/front specifications remain independent tasks.
  const evidenceHashA = "a".repeat(64);
  const evidenceHashB = "b".repeat(64);
  const sameEvidenceRuns = await Promise.all(Array.from({ length: 12 }, () =>
    enqueueTask(tempPaths, "red-front-component", true, "cli", tempWorkspace, {
      reuseActiveComponentWorkspace: true,
      executionSpecificationHash: evidenceHashA,
    })));
  assert.equal(new Set(sameEvidenceRuns.map((item) => item.task_id)).size, 1, "same RED execution specification must yield exactly one task");
  assert.equal(sameEvidenceRuns.filter((item) => item.reused === false).length, 1, "only first RED request may create a task");
  const otherFront = await enqueueTask(tempPaths, "red-front-component", true, "cli", tempWorkspace, {
    reuseActiveComponentWorkspace: true,
    executionSpecificationHash: evidenceHashB,
  });
  assert.notEqual(otherFront.task_id, sameEvidenceRuns[0].task_id, "different semantic RED front must not reuse another specification");
  const otherFrontReuse = await enqueueTask(tempPaths, "red-front-component", true, "cli", tempWorkspace, {
    reuseActiveComponentWorkspace: true,
    executionSpecificationHash: evidenceHashB,
  });
  assert.equal(otherFrontReuse.task_id, otherFront.task_id, "second RED front must reuse its own exact task");

  const enqueued = await enqueueTask(tempPaths, "component", true, "mcp", tempWorkspace);
  const repeated = await enqueueTask(tempPaths, "component", true, "mcp", tempWorkspace);
  assert.equal(enqueued.ok, true);
  assert.equal(repeated.ok, true);
  assert.notEqual(enqueued.task_id, repeated.task_id, "repeat adoption must create a distinct bounded task");
  const chatId = "11111111-1111-1111-1111-111111111111";
  await bindEngineChatSession(tempPaths, enqueued.task_id, { chat_id: chatId, target_id: "target-active", current_url: `https://chatgpt.com/c/${chatId}` });
  const checkpoint = await recordEngineCycleCheckpoint(tempPaths, enqueued.task_id, { progressFingerprint: "a".repeat(64), repeatCount: 2, roundIndex: 4, stopReason: "complete" });
  assert.equal(checkpoint.ok, true);
  assert.equal(checkpoint.repeat_count, 2);
  const checkpointStatus = await getEngineTaskStatus(tempPaths, enqueued.task_id);
  assert.equal(checkpointStatus.task.cycle_progress_fingerprint, "a".repeat(64));
  assert.equal(checkpointStatus.task.cycle_progress_repeat_count, 2);
  assert.equal(checkpointStatus.task.cycle_checkpoint_round_index, 4);
  assert.equal(checkpointStatus.task.cycle_checkpoint_stop_reason, "complete");
  const activeMatch = await findActiveEngineTaskByChatBinding(tempPaths, { chatId, component: "component", workspacePath: tempWorkspace });
  assert.equal(activeMatch?.task_id, enqueued.task_id);
  const componentWorkspaceMatch = await findActiveEngineTaskByComponentWorkspace(tempPaths, { component: "component", workspacePath: tempWorkspace });
  assert.equal(componentWorkspaceMatch?.task_id, repeated.task_id);
  const repeatedTaskPath = path.join(tempPaths.taskDir, `${repeated.task_id}.json`);
  const repeatedTask = JSON.parse(await readFile(repeatedTaskPath, "utf8"));
  repeatedTask.conversation_deleted_at = new Date().toISOString();
  await writeFile(repeatedTaskPath, `${JSON.stringify(repeatedTask, null, 2)}\n`, "utf8");
  const fallbackComponentWorkspaceMatch = await findActiveEngineTaskByComponentWorkspace(tempPaths, { component: "component", workspacePath: tempWorkspace });
  assert.equal(fallbackComponentWorkspaceMatch?.task_id, enqueued.task_id, "deleted latest task must fall back to the next recoverable component/workspace task");
  const activeTaskPath = path.join(tempPaths.taskDir, `${enqueued.task_id}.json`);
  const activeTask = JSON.parse(await readFile(activeTaskPath, "utf8"));
  activeTask.conversation_deleted_at = new Date().toISOString();
  await writeFile(activeTaskPath, `${JSON.stringify(activeTask, null, 2)}\n`, "utf8");
  const deletedChatMatch = await findActiveEngineTaskByChatBinding(tempPaths, { chatId, component: "component", workspacePath: tempWorkspace });
  assert.equal(deletedChatMatch, null, "deleted conversations must be evacuated from chat-binding active task lookup");
  const deletedComponentWorkspaceMatch = await findActiveEngineTaskByComponentWorkspace(tempPaths, { component: "component", workspacePath: tempWorkspace });
  assert.equal(deletedComponentWorkspaceMatch, null, "deleted conversations must be evacuated from component/workspace active task lookup");
  activeTask.status = "completed";
  await writeFile(activeTaskPath, `${JSON.stringify(activeTask, null, 2)}\n`, "utf8");
  const terminalMatch = await findActiveEngineTaskByChatBinding(tempPaths, { chatId, component: "component", workspacePath: tempWorkspace });
  assert.equal(terminalMatch, null, "terminal tasks must be evacuated from the active task set");
  assert.equal(normalizeChatGptLocation("@6A58715C10"), "6a58715c10");
  assert.equal(normalizeChatGptLocation("[viewing:6a58715c10]"), "viewing:6a58715c10");
  const registryPolicy = { transcriptDir: tempRoot };
  await writeFile(path.join(tempRoot, "chatgpt-component-chat-registry.json"), JSON.stringify({ schema: "console-mcp.chatgpt-component-chat-registry.v1", updated_at: new Date().toISOString(), chats: { [chatId]: { provider: "chatgpt-web", chat_id: chatId, component_token: "viewing", package_token: "viewing", composer_name: "viewing/viewing", workspace_path: tempWorkspace, workspace_folder: "viewing", chat_stamp: "6a58715c10", title_prefix: "[viewing:6a58715c10]", desired_title: "[viewing:6a58715c10] Cleaner investigation", rename_status: "CHAT_TITLE_RENAMED", updated_at: new Date().toISOString() } } }, null, 2), "utf8");
  const registryMatch = await resolveRegisteredChatGptLocation(registryPolicy, "@6a58715c10", "viewing");
  assert.equal(registryMatch.length, 1);
  assert.equal(registryMatch[0].chat_id, chatId);
  const specificationText = "Original user request: Cmcp go component M70\n\nRequired reconnaissance before conclusions or patches:\n- Objecting\n- Cruding\n- Canonisating\n- Viewing\n- Interfacing\n- Navigating";
  const specification = await recordEngineExecutionSpecification(tempPaths, enqueued.task_id, { content: specificationText, sourcePrompt: "Cmcp go component M70. Read-only verification only. Do not modify, stage, commit, reset, clean, or delete repository files." });
  assert.equal(specification.ok, true);
  assert.match(specification.specification_path, /prompt-[a-f0-9]{64}\.md$/);
  assert.match(specification.run_spec_path, /run-spec-engine-.+\.json$/);
  assert.match(specification.run_spec_hash, /^[a-f0-9]{64}$/);
  const runSpec = JSON.parse(await readFile(specification.run_spec_path, "utf8"));
  assert.equal(runSpec.spec_version, "cmcp-go-run-spec-v1");
  assert.equal(runSpec.workspace_path, tempWorkspace);
  assert.equal(runSpec.mutation_policy, "read_only");
  assert.equal(runSpec.constraints.mutation_policy, "read_only");
  assert.equal(runSpec.execution_specification_hash, specification.specification_hash);
  assert.equal(runSpec.constraints.destructive_guessing, "forbidden");
  assert.equal(runSpec.constraints.completion_authority, "engine_verification");
  const oneRoundAuthorization = await authorizeEngineTaskExecution(tempPaths, enqueued.task_id, { authorizedBy: "go", maxAutoIterations: 1 });
  assert.equal(oneRoundAuthorization.max_auto_iterations, 1, "M1 must remain exactly one authorized round");
  const minimumBudgetAuthorization = await authorizeEngineTaskExecution(tempPaths, enqueued.task_id, { authorizedBy: "go", maxAutoIterations: 2 });
  assert.equal(minimumBudgetAuthorization.max_auto_iterations, 2, "engine authorization must preserve the explicitly requested M2 budget");
  assert.equal(oneRoundAuthorization.grant_sequence,1);
  assert.equal(minimumBudgetAuthorization.grant_sequence,2);
  assert.notEqual(oneRoundAuthorization.event_id,minimumBudgetAuthorization.event_id);
  const grantHandoff=await getEngineTaskHandoff(tempPaths,enqueued.task_id);
  assert.equal(grantHandoff.grant_observation.status,"COMMITTED_GRANT_OBSERVED");
  assert.equal(grantHandoff.grant_observation.grant_id,minimumBudgetAuthorization.event_id);
  assert.equal(grantHandoff.grant_observation.grant_sequence,2);
  assert.equal(grantHandoff.grant_observation.budget,2);
  assert.equal(grantHandoff.grant_observation.dispatch_authorized,false);
  const snapshot=await getEngineTaskStatus(tempPaths,enqueued.task_id);
  const grants=snapshot.events.filter(e=>e.event==="engine_execution_authorized");
  assert.equal(projectLegacyGrantObservation(snapshot.task,[...grants,{...grants.at(-1),event_id:"unpublished"}]).status,"GRANT_HISTORY_RECONCILIATION_REQUIRED");
  assert.equal(projectLegacyGrantObservation({...snapshot.task,execution_grant_id:null},grants).dispatch_authorized,false);
  for(const bad of [0,101,1.5,NaN])assert.equal((await authorizeEngineTaskExecution(tempPaths,enqueued.task_id,{authorizedBy:"go",maxAutoIterations:bad})).ok,false);

  const firstPrompt = await buildEnginePhasePrompt(tempPaths, enqueued.task_id);
  assert.equal(firstPrompt.prompt_transport, "FILE_ATTACHMENT");
  assert.equal(firstPrompt.prompt_attachment_path, specification.specification_path);
  const attachmentBytes=await readFile(specification.specification_path);
  assert.equal(firstPrompt.prompt_attachment_size_bytes,attachmentBytes.length);
  assert.equal(firstPrompt.prompt_attachment_sha256,(await import("node:crypto")).createHash("sha256").update(attachmentBytes).digest("hex"));
  assert.notEqual(firstPrompt.prompt_attachment_sha256,firstPrompt.execution_specification_hash,"raw file identity includes the canonical newline");

  assert.match(firstPrompt.prompt, /complete authoritative execution specification/i);
  assert.match(firstPrompt.prompt, /Execution authority: READ_ONLY/);
  assert.match(firstPrompt.prompt, /Console MCP is the mandatory execution plane for the target repository/i);
  assert.match(firstPrompt.prompt, /Do not probe \/mnt, \/mnt\/data, \/workspace, \/workspaces/i);
  assert.match(firstPrompt.prompt, /Do not substitute GitHub for the local workspace/i);
  assert.match(firstPrompt.prompt, /attachment location is instructions transport only/i);
  assert.match(firstPrompt.prompt, /blocker is valid only after the relevant Console MCP repository capability fails/i);
  assert.match(firstPrompt.prompt, /Execution mode: AUTONOMOUS_REPOSITORY_RC/);
  assert.match(firstPrompt.prompt, /Task origin: EXPLICIT_USER_TASK/);
  assert.doesNotMatch(firstPrompt.prompt, /\biterations?\b|Iteration budget|Current iteration|Iteration mandate|\bM\d+\b|\d+\/\d+/i, "GPT-visible engine envelope must not expose executor-owned iteration terminology, budget, or round position");
  assert.match(firstPrompt.prompt, /Current execution focus: RECONNAISSANCE_AND_BASELINE/);
  assert.match(firstPrompt.prompt, /Repository mutation: FORBIDDEN/);
  assert.match(firstPrompt.prompt, /Git commit: FORBIDDEN/);
  assert.match(firstPrompt.prompt, /CMCP_CHANGELOG\.md/);
  assert.equal(firstPrompt.prompt.includes("Required reconnaissance before conclusions or patches"), false);
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}

const stableCapturePlan = runChatGptRunLoopPlan({
  phase: "reply_watch",
  taskClass: "repo_rc_implementation",
  iteration: 3,
  maxIterations: 70,
  watchStatus: "READY_FOR_STABLE_CAPTURE",
  chatId: "00000000-0000-0000-0000-000000000000",
  workspacePath: "D:\\PhpstormProjects\\www\\Paying",
  beforeHead: "0000000000000000000000000000000000000000",
  attempt: 3,
});
assert.equal(stableCapturePlan.next_action, "RUN_PRE_ASK_CAPTURE");
assert.equal(stableCapturePlan.recommended_call?.tool, "read_.browser.chatgpt.implementation.ask.preflight.capture");

const attachmentSafeSelector = '[contenteditable="false"], button, input, [data-testid*=attachment], [data-testid*=file], [class*=attachment], [class*=file], [aria-label*=attachment i], [aria-label*=file i]';
const executorSource = await readFile(path.resolve("src/service/browser-session-executor.ts"), "utf8");
const executorDist = await readFile(path.resolve("dist/service/browser-session-executor.js"), "utf8");
const engineCycleSource = await readFile(path.resolve("src/engine/engine-cycle-browser.ts"), "utf8");
const engineCycleDist = await readFile(path.resolve("dist/engine/engine-cycle-browser.js"), "utf8");
const engineToolSource = await readFile(path.resolve("src/tool/engine.ts"), "utf8");
const engineToolDist = await readFile(path.resolve("dist/tool/engine.js"), "utf8");
const browserExecutorSource = await readFile(path.resolve("src/service/browser-session-executor.ts"), "utf8");
const browserExecutorDist = await readFile(path.resolve("dist/service/browser-session-executor.js"), "utf8");
assert.match(engineCycleSource, /expectedTargetId: targetId \?\? undefined, expectedTaskId: context\.taskId, requireChatId: Boolean\(chatId\)/);
assert.match(engineCycleSource, /materializeEngineChatFromBoundTarget/);
assert.match(engineCycleSource, /recordEngineChatMaterialization/);
assert.match(engineCycleDist, /expectedTargetId: targetId \?\? undefined, expectedTaskId: context\.taskId, requireChatId: Boolean\(chatId\)/);
assert.match(engineCycleSource, /titlePrefixPolicy/);
assert.match(engineCycleSource, /chatTitleMode: "auto"/);
assert.match(engineCycleSource, /sent\.submitted === true \|\| sent\.retry_safe === false/);
assert.match(engineCycleSource, /submit_action_dispatched: true/);
assert.match(engineCycleSource, /case "title_prefix": return await executeTitlePrefixStage\(options, context\)/);
assert.match(engineCycleSource, /wait until answer capture materializes the ChatGPT conversation id/);
assert.match(engineCycleSource, /waitForChatId: false/);
assert.match(engineCycleSource, /reasoning_warning: reasoning\.ok === true \? null : reasoning\.status/);
assert.match(engineCycleSource, /ensureChatGptChatExperience\(\{ ports: options\.ports, targetId: firstTargetId/);
assert.match(engineCycleSource, /ENGINE_CHAT_EXPERIENCE_BLOCKED/);
assert.match(engineCycleSource, /ENGINE_CHAT_FALLBACK_EXPERIENCE_BLOCKED/);
assert.match(engineCycleDist, /ensureChatGptChatExperience\(\{ ports: options\.ports, targetId: firstTargetId/);
assert.match(browserExecutorSource, /CHATGPT_EXPERIENCE_CHAT_REQUIRES_FRESH_ROOT/);
assert.match(browserExecutorSource, /CHATGPT_EXPERIENCE_CHAT_SELECTION_ATTEMPTED/);
assert.match(browserExecutorSource, /observed_experience: observed/);
assert.match(browserExecutorDist, /CHATGPT_EXPERIENCE_CHAT_REQUIRES_FRESH_ROOT/);
assert.match(browserExecutorSource, /CHATGPT_EXPERIENCE_WORK_DETECTED/);
assert.match(engineCycleSource, /assertChatGptNormalChatExperience\(\{ ports: options\.ports, targetId, timeoutMs: options\.timeoutMs \}\)/);
assert.match(browserExecutorSource, /CHATGPT_EXPERIENCE_NORMAL_CHAT_NOT_CONFIRMED/);
assert.match(browserExecutorSource, /ok: implicitDefaultChat\.ok === true/);
assert.match(engineCycleSource, /composer_preflight"[\s\S]*authenticated or composer-visible surfaces are insufficient/);
assert.match(engineCycleSource, /normal Chat experience was not confirmed before prompt submit/);
assert.match(engineCycleSource, /normal Chat experience was not confirmed before continuation submit/);
assert.match(engineCycleSource, /normal Chat experience was not confirmed before prompt mutation/);
assert.match(engineCycleSource, /normal Chat experience was not confirmed before continuation draft mutation/);
assert.match(engineCycleSource, /rebound target is not verified normal Chat; do not attach or mutate composer/);
assert.match(engineCycleSource, /ENGINE_CHAT_POST_RESET_EXPERIENCE_BLOCKED/);
const existingChatBranchStart = engineCycleSource.indexOf("if (preferredChatId !== null) {");
const existingChatExperienceIndex = engineCycleSource.indexOf("assertChatGptNormalChatExperience({ ports: options.ports, targetId: firstTargetId", existingChatBranchStart);
const existingChatReadinessIndex = engineCycleSource.indexOf("waitForComposerReady({ ports: options.ports, targetId: firstTargetId", existingChatBranchStart);
assert.ok(existingChatBranchStart >= 0 && existingChatExperienceIndex > existingChatBranchStart && existingChatReadinessIndex > existingChatExperienceIndex, "existing chat admission must prove normal Chat before composer readiness");
assert.match(engineCycleDist, /ENGINE_CHAT_POST_RESET_EXPERIENCE_BLOCKED/);
assert.match(engineCycleSource, /recordEnginePromptSubmit\(context\.paths, context\.taskId, \{ \.\.\.sent, submit_action_dispatched: true, baseline_assistant_hash: baselineAssistantHash, experience \}\)/);
assert.match(engineCycleSource, /recordEngineReplyBackDispatch\(context\.paths, context\.taskId, \{ \.\.\.dispatched, experience \}\)/);
assert.match(engineCycleSource, /recordEngineAnswerCapture\(context\.paths, context\.taskId, durableCapture\)/);
assert.match(engineCycleSource, /recordEngineChatTitlePrefix\(context\.paths, context\.taskId, titlePrefix\)/);
assert.match(engineCycleDist, /titlePrefixPolicy/);
assert.match(engineCycleDist, /chatTitleMode: "auto"/);
assert.match(engineCycleDist, /submit_action_dispatched: true/);
assert.match(engineToolSource, /expectedTargetId: targetId, expectedTaskId: taskId, requireChatId: chatId !== undefined/);
assert.match(engineToolDist, /expectedTargetId: targetId, expectedTaskId: taskId, requireChatId: chatId !== undefined/);
assert.match(browserExecutorSource, /const inForm = form \? inputs\.find\(\(node\) => form\.contains\(node\)\) : null/);
assert.match(browserExecutorSource, /function buildFileInputHandleExpression\(requireComposerScopedFileInput = false\)/);
assert.match(browserExecutorSource, /requireComposerScopedFileInput \? "null" : "inputs\.find\(\(node\) => node\.multiple === true\)"/);
assert.match(browserExecutorSource, /selection_source: selectionSource/);
assert.match(browserExecutorSource, /require_composer_scoped:/);
assert.match(browserExecutorDist, /const inForm = form \? inputs\.find\(\(node\) => form\.contains\(node\)\) : null/);
assert.match(browserExecutorDist, /function buildFileInputHandleExpression\(requireComposerScopedFileInput = false\)/);
assert.ok(executorSource.split(attachmentSafeSelector).length - 1 >= 4, "composer source must sanitize attachment UI in snapshot, preflight, focus, and post-submit reads");
assert.ok(executorDist.split(attachmentSafeSelector).length - 1 >= 4, "built composer executor must preserve attachment-safe extraction");

process.stdout.write(`${JSON.stringify({
  ok: true,
  authorized_done_dispatches_with_max_rounds: authorizedDecision.dispatch === true && authorizedDecision.maxRounds === 5,
  waiting_user_skipped: waitingUserDecision.dispatch === false,
  done_without_authorization_skipped: doneNotAuthorizedDecision.dispatch === false,
  zero_iterations_skipped: zeroIterationsDecision.dispatch === false,
  missing_iterations_skipped: missingIterationsDecision.dispatch === false,
  stable_capture_dispatches_pre_ask: stableCapturePlan.next_action === "RUN_PRE_ASK_CAPTURE",
})}\n`);
