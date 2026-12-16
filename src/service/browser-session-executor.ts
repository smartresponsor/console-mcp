import { request } from "node:http";
import { buildChatGptMessageCaptureExpression } from "../Consumer/ChatGpt/Message/ChatGptMessageCapture.js";
import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { resolveBrowserUploadPath } from "./browser-upload-path.js";
import { extractChatGptChatId, hashChatGptArtifactText } from "../Consumer/ChatGpt/ArtifactGuard/ChatGptArtifactGuard.js";
import { createChatGptPromptDraft } from "../Consumer/ChatGpt/Draft/ChatGptPromptDraft.js";
import { verifyDraft } from "../Consumer/ChatGpt/Draft/ChatGptDraftVerifier.js";
import { createChatGptPromptSubmit } from "../Consumer/ChatGpt/Submit/ChatGptPromptSubmit.js";
import { buildChatGptTargetAuthProbeExpression } from "../Consumer/ChatGpt/Session/ChatGptTargetAuthProbe.js";
import { classifyChatGptAuthState, classifyChatGptSendAuthOutcome, classifyPostSubmitProbeState, classifySessionWarmth, classifySubmitOutcome, classifyWarmthRepairEligibility, chooseWarmthRepairKeepTargetId } from "../Consumer/ChatGpt/Session/ChatGptSessionClassifier.js";
import { classifyTargetSelectionSnapshot, compactChatGptTarget, planRootTargetPrune } from "../Consumer/ChatGpt/Target/ChatGptTargetPlanner.js";
import { sanitizeForOutput } from "../Runtime/Browser/BrowserSessionSanitizer.js";

export type BrowserDebugTarget = { id?: string; type?: string; title?: string; url?: string; webSocketDebuggerUrl?: string };
export type ChatGptTarget = BrowserDebugTarget & { port: number; chat_id: string | null; web_socket_debugger_url: string | null; runtime_href?: string | null; runtime_chat_id?: string | null };
export type PromptTransport = "INLINE_TEXT" | "FILE_ATTACHMENT";
export type ChatGptExperience = "chat" | "work" | "unknown";
export type ChatGptReasoningMode = "thinking" | "instant" | "agent" | "unknown";
export type ChatGptReasoningEffort = "low" | "medium" | "high" | "unknown";
export type ChatGptReasoningEnforcement = "observe" | "require" | "set_if_needed" | "set_and_require";
export type ChatGptReasoningRequirement = {
  mode: "thinking";
  model?: "gpt-5.5";
  minimumEffort: "medium" | "high";
  enforcement: ChatGptReasoningEnforcement;
};
export type { DraftVerificationStatus, MismatchClassification } from "../Consumer/ChatGpt/Draft/ChatGptDraftVerifier.js";
export { verifyDraft } from "../Consumer/ChatGpt/Draft/ChatGptDraftVerifier.js";
export { classifyChatGptAuthState, classifyChatGptSendAuthOutcome, classifyPostSubmitProbeState, classifySessionWarmth, classifySubmitOutcome, classifyWarmthRepairEligibility, chooseWarmthRepairKeepTargetId } from "../Consumer/ChatGpt/Session/ChatGptSessionClassifier.js";
export { classifyTargetSelectionSnapshot, compactChatGptTarget, planRootTargetPrune } from "../Consumer/ChatGpt/Target/ChatGptTargetPlanner.js";
export { sanitizeForOutput } from "../Runtime/Browser/BrowserSessionSanitizer.js";

export type BrowserSessionOptions = {
  ports?: number[];
  timeoutMs?: number;
  durationMs?: number;
  targetId?: string;
  chatId?: string;
  title?: string;
  allowOverwrite?: boolean;
  expectedExistingHash?: string;
  expectedChatId?: string;
  expectedRoot?: boolean;
  allowGuestRootSession?: boolean;
  requireComposerScopedFileInput?: boolean;
  profileDir?: string;
  keepTargetId?: string;
  confirmCleanup?: boolean;
  confirmRepair?: boolean;
  dryRun?: boolean;
};

export async function inspectChatGptReasoning(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const selected = await resolveTargetForInspection(input);
  if (!selected.ok || !selected.target) return { ...selected, ok: false, status: "CHATGPT_REASONING_TARGET_NOT_READY" };
  const target = selected.target;
  if (!target.web_socket_debugger_url) return { ok: false, status: "CHATGPT_REASONING_WEBSOCKET_MISSING", selected: compactChatGptTarget(target) };
  const observation = asRecord(await safeEvaluateInTarget(target.web_socket_debugger_url, buildReasoningInspectionExpression(), Math.min(Math.max(normalizeTimeout(input.timeoutMs), 1000), 5000), "CHATGPT_REASONING_INSPECTION_FAILED"));
  return { ...observation, ok: observation.ok === true, status: String(observation.status ?? "CHATGPT_REASONING_INSPECTION_FAILED"), selected: compactChatGptTarget(target), target_id: target.id ?? null, port: target.port };
}

export async function enforceChatGptReasoning(input: BrowserSessionOptions & { requirement: ChatGptReasoningRequirement }): Promise<Record<string, unknown>> {
  const before = await inspectChatGptReasoning(input);
  const beforeSatisfied = reasoningRequirementSatisfied(before, input.requirement);
  if (beforeSatisfied || input.requirement.enforcement === "observe") return { ok: beforeSatisfied || input.requirement.enforcement === "observe", status: beforeSatisfied ? "CHATGPT_REASONING_REQUIREMENT_CONFIRMED" : "CHATGPT_REASONING_OBSERVED_UNSATISFIED", requirement: input.requirement, before, mutation_attempted: false, after: before };
  if (input.requirement.enforcement === "require") return { ok: false, status: "CHATGPT_REASONING_REQUIREMENT_NOT_MET", requirement: input.requirement, before, mutation_attempted: false, after: before };
  const selected = await resolveTargetForInspection(input);
  if (!selected.ok || !selected.target?.web_socket_debugger_url) return { ok: false, status: "CHATGPT_REASONING_MUTATION_TARGET_NOT_READY", requirement: input.requirement, before, mutation_attempted: false };
  const mutation = asRecord(await safeEvaluateInTarget(selected.target.web_socket_debugger_url, buildReasoningSelectionExpression(input.requirement.minimumEffort, input.requirement.model), Math.min(Math.max(normalizeTimeout(input.timeoutMs), 3000), 15000), "CHATGPT_REASONING_MUTATION_FAILED"));
  await delay(500);
  const after = await inspectChatGptReasoning(input);
  const verified = reasoningRequirementSatisfied(after, input.requirement);
  const mutationTrusted = mutation.ok === true && (mutation.status === "CHATGPT_REASONING_SELECTION_ATTEMPTED" || mutation.status === "CHATGPT_REASONING_EFFORT_SELECTION_ATTEMPTED");
  const explicitMismatch = after.ok === true && !verified;
  const trusted = !verified && mutationTrusted && !explicitMismatch;
  return {
    ok: verified || trusted,
    status: verified ? "CHATGPT_REASONING_REQUIREMENT_ENFORCED" : (trusted ? "CHATGPT_REASONING_TRUSTED_MUTATION" : (explicitMismatch ? "CHATGPT_REASONING_REQUIREMENT_MISMATCH" : "CHATGPT_REASONING_REQUIREMENT_UNVERIFIED")),
    verification: verified ? "VERIFIED" : (trusted ? "TRUSTED_MUTATION" : (explicitMismatch ? "MISMATCH" : "UNVERIFIED")),
    requirement: input.requirement,
    before,
    mutation_attempted: true,
    mutation,
    after,
  };
}

export async function inspectChatGptExperience(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const selected = await resolveTargetForInspection(input);
  if (!selected.ok || !selected.target) return { ...selected, ok: false, status: "CHATGPT_EXPERIENCE_TARGET_NOT_READY", observed_experience: "unknown" };
  const target = selected.target;
  if (!target.web_socket_debugger_url) return { ok: false, status: "CHATGPT_EXPERIENCE_WEBSOCKET_MISSING", observed_experience: "unknown", selected: compactChatGptTarget(target) };
  const observation = asRecord(await safeEvaluateInTarget(target.web_socket_debugger_url, buildExperienceInspectionExpression(), Math.min(Math.max(normalizeTimeout(input.timeoutMs), 1000), 5000), "CHATGPT_EXPERIENCE_INSPECTION_FAILED"));
  return { ...observation, ok: observation.ok === true, status: String(observation.status ?? "CHATGPT_EXPERIENCE_INSPECTION_FAILED"), selected: compactChatGptTarget(target), target_id: target.id ?? null, port: target.port };
}

export async function assertChatGptNormalChatExperience(input: BrowserSessionOptions & { targetId: string }): Promise<Record<string, unknown>> {
  const observation = await inspectChatGptExperience(input);
  const preflight = await inspectComposerPreflight(input);
  const classification = classifyNormalChatExperience(observation, preflight);
  return {
    ...classification,
    required_experience: "chat",
    mutation_attempted: false,
    observation,
    preflight,
  };
}

export function classifyImplicitDefaultChatExperience(before: Record<string, unknown>, preflight: Record<string, unknown>): Record<string, unknown> {
  const authState = asRecord(preflight.auth_state);
  const composer = asRecord(preflight.composer);
  const safeFreshRoot = before.root === true
    && before.fresh_root === true
    && Number(before.message_count ?? -1) === 0
    && Number(before.composer_text_length ?? -1) === 0;
  const noWorkSignal = before.observed_experience === "unknown"
    && before.work_active !== true
    && Number(before.work_control_count ?? 0) === 0;
  const ordinaryComposer = composer.found === true && composer.visible === true;
  const authenticated = authState.authenticated === true && authState.login_required !== true;
  const accepted = safeFreshRoot && noWorkSignal && ordinaryComposer && authenticated;
  return {
    ok: accepted,
    status: accepted ? "CHATGPT_EXPERIENCE_DEFAULT_CHAT_CONFIRMED" : "CHATGPT_EXPERIENCE_DEFAULT_CHAT_NOT_CONFIRMED",
    safe_fresh_root: safeFreshRoot,
    no_work_signal: noWorkSignal,
    ordinary_composer: ordinaryComposer,
    authenticated,
  };
}
export function classifyNormalChatExperience(observation: Record<string, unknown>, preflight: Record<string, unknown>): Record<string, unknown> {
  const observedExperience = observation.observed_experience ?? "unknown";
  if (observedExperience === "chat") return { ok: true, status: "CHATGPT_EXPERIENCE_CHAT_CONFIRMED", observed_experience: observedExperience };
  if (observedExperience === "work") return { ok: false, status: "CHATGPT_EXPERIENCE_WORK_DETECTED", observed_experience: observedExperience };
  const href = String(observation.href ?? preflight.href ?? "");
  const normalConversationRoute = /^https:\/\/chatgpt\.com\/c\/[0-9a-f-]{36}\/?$/i.test(href);
  const authState = asRecord(preflight.auth_state);
  const composer = asRecord(preflight.composer);
  const sendControl = asRecord(preflight.sendControl ?? preflight.send_control);
  const overlay = asRecord(preflight.overlay);
  const noWorkSignal = observation.work_active !== true && Number(observation.work_control_count ?? 0) === 0;
  const routeConfirmedChat = normalConversationRoute
    && authState.authenticated === true && authState.guest_mode !== true && authState.login_required !== true
    && composer.found === true && composer.visible === true
    && sendControl.found === true && sendControl.enabled === true && sendControl.disabled !== true
    && overlay.present !== true && noWorkSignal;
  if (routeConfirmedChat) return { ok: true, status: "CHATGPT_EXPERIENCE_CHAT_CONFIRMED_BY_CONVERSATION_ROUTE", observed_experience: observedExperience, evidence: { normal_conversation_route: true, authenticated: true, composer_visible: true, send_enabled: true, overlay_absent: true, work_signals_absent: true } };
  const implicitDefaultChat = classifyImplicitDefaultChatExperience(observation, preflight);
  return {
    ok: implicitDefaultChat.ok === true,
    status: implicitDefaultChat.ok === true ? "CHATGPT_EXPERIENCE_DEFAULT_CHAT_CONFIRMED" : "CHATGPT_EXPERIENCE_NORMAL_CHAT_NOT_CONFIRMED",
    observed_experience: observedExperience,
    implicit_default_chat: implicitDefaultChat,
  };
}

export async function ensureChatGptChatExperience(input: BrowserSessionOptions & { targetId: string }): Promise<Record<string, unknown>> {
  const before = await inspectChatGptExperience(input);
  const safeRootSurface = before.root === true && Number(before.message_count ?? -1) === 0;
  if (!safeRootSurface) return { ok: false, status: "CHATGPT_EXPERIENCE_CHAT_REQUIRES_FRESH_ROOT", required_experience: "chat", before, mutation_attempted: false, after: before };
  if (before.observed_experience === "chat" && before.composer_text_length === 0) return { ok: true, status: "CHATGPT_EXPERIENCE_CHAT_CONFIRMED", required_experience: "chat", before, mutation_attempted: false, after: before };
  const preflight = await inspectComposerPreflight(input);
  const implicitDefaultChat = classifyImplicitDefaultChatExperience(before, preflight);
  if (implicitDefaultChat.ok === true) return { ok: true, status: "CHATGPT_EXPERIENCE_DEFAULT_CHAT_CONFIRMED", verification: "DEFAULT_CHAT_SURFACE", required_experience: "chat", before, preflight, implicit_default_chat: implicitDefaultChat, mutation_attempted: false, after: before };
  const selected = await resolveTargetForInspection(input);
  if (!selected.ok || !selected.target?.web_socket_debugger_url) return { ok: false, status: "CHATGPT_EXPERIENCE_MUTATION_TARGET_NOT_READY", required_experience: "chat", before, mutation_attempted: false };
  let mutation: Record<string, unknown> = { ok: false, status: "CHATGPT_EXPERIENCE_CHAT_SELECTION_NOT_ATTEMPTED" };
  const mutationAttempts: Record<string, unknown>[] = [];
  for (let attempt = 1; attempt <= 24; attempt += 1) {
    mutation = asRecord(await safeEvaluateInTarget(selected.target.web_socket_debugger_url, buildExperienceChatSelectionExpression(), Math.min(Math.max(normalizeTimeout(input.timeoutMs), 3000), 10000), "CHATGPT_EXPERIENCE_CHAT_SELECTION_FAILED"));
    mutationAttempts.push({ attempt, ok: mutation.ok === true, status: mutation.status ?? null, chat_control_count: mutation.chat_control_count ?? null, work_control_count: mutation.work_control_count ?? null, pair_count: mutation.pair_count ?? null });
    if (mutation.ok === true || mutation.status !== "CHATGPT_EXPERIENCE_CHAT_CONTROL_NOT_FOUND") break;
    if (attempt < 6) await delay(250);
  }
  const clickX = numberOrNull(mutation.click_center_x);
  const clickY = numberOrNull(mutation.click_center_y);
  const workX = numberOrNull(mutation.work_center_x);
  const workY = numberOrNull(mutation.work_center_y);
  let trustedClick: Record<string, unknown> | null = null;
  if (mutation.ok === true && clickX !== null && clickY !== null) {
    const moved = await safeSendDevToolsCommand(selected.target.web_socket_debugger_url, "Input.dispatchMouseEvent", { type: "mouseMoved", x: clickX, y: clickY, button: "none", buttons: 0 }, Math.min(Math.max(normalizeTimeout(input.timeoutMs), 1000), 5000), "CHATGPT_EXPERIENCE_CHAT_TRUSTED_MOVE_FAILED");
    const pressed = await safeSendDevToolsCommand(selected.target.web_socket_debugger_url, "Input.dispatchMouseEvent", { type: "mousePressed", x: clickX, y: clickY, button: "left", buttons: 1, clickCount: 1, pointerType: "mouse" }, Math.min(Math.max(normalizeTimeout(input.timeoutMs), 1000), 5000), "CHATGPT_EXPERIENCE_CHAT_TRUSTED_CLICK_PRESS_FAILED");
    const released = pressed.ok === true
      ? await safeSendDevToolsCommand(selected.target.web_socket_debugger_url, "Input.dispatchMouseEvent", { type: "mouseReleased", x: clickX, y: clickY, button: "left", buttons: 0, clickCount: 1, pointerType: "mouse" }, Math.min(Math.max(normalizeTimeout(input.timeoutMs), 1000), 5000), "CHATGPT_EXPERIENCE_CHAT_TRUSTED_CLICK_RELEASE_FAILED")
      : { ok: false, status: "CHATGPT_EXPERIENCE_CHAT_TRUSTED_CLICK_RELEASE_SKIPPED" };
    trustedClick = { ok: pressed.ok === true && released.ok === true, status: pressed.ok === true && released.ok === true ? "CHATGPT_EXPERIENCE_CHAT_TRUSTED_ACTIVATION_SENT" : "CHATGPT_EXPERIENCE_CHAT_TRUSTED_ACTIVATION_PARTIAL", x: clickX, y: clickY, moved, pressed, released, key_down: null, key_up: null, roving_focus: null };
    void workX;
    void workY;
  }
  await delay(700);
  const after = await inspectChatGptExperience(input);
  const explicitConfirmed = after.observed_experience === "chat";
  const trustedSelection = mutation.ok === true && mutation.status === "CHATGPT_EXPERIENCE_CHAT_SELECTION_ATTEMPTED" && after.fresh_root === true && after.observed_experience !== "work";
  return { ok: explicitConfirmed || trustedSelection, status: explicitConfirmed ? "CHATGPT_EXPERIENCE_CHAT_ENFORCED" : (trustedSelection ? "CHATGPT_EXPERIENCE_CHAT_TRUSTED_SELECTION" : "CHATGPT_EXPERIENCE_CHAT_NOT_CONFIRMED"), verification: explicitConfirmed ? "VERIFIED" : (trustedSelection ? "TRUSTED_SELECTION" : "UNVERIFIED"), required_experience: "chat", before, mutation_attempted: true, mutation, trusted_click: trustedClick, after };
}

export function reasoningRequirementSatisfied(observation: Record<string, unknown>, requirement: ChatGptReasoningRequirement): boolean {
  const effort = asString(observation.observed_effort) as ChatGptReasoningEffort | null;
  const effortSatisfied = requirement.minimumEffort === "high" ? effort === "high" : effort === "medium" || effort === "high";
  const mode = asString(observation.observed_mode) as ChatGptReasoningMode | null;
  const modeSatisfied = mode === requirement.mode || (mode === "unknown" && effortSatisfied);
  if (!modeSatisfied) return false;
  if (!reasoningModelRequirementSatisfied(observation, requirement)) return false;
  return effortSatisfied;
}

function reasoningModelRequirementSatisfied(observation: Record<string, unknown>, requirement: ChatGptReasoningRequirement): boolean {
  if (!requirement.model) return true;
  const label = asString(observation.observed_model_label) ?? "";
  const normalized = label.toLowerCase().replace(/\s+/g, " ");
  if (requirement.model === "gpt-5.5" && /(?:gpt[-\s]*)?5\.5\b/.test(normalized)) return true;
  const effort = asString(observation.observed_effort) as ChatGptReasoningEffort | null;
  const effortOnlyLabel = /\bmedium\b|\bhigh\b|extra high|\blow\b/.test(normalized) && !/gpt|model|instant|agent|mini|legacy|temporary/.test(normalized);
  return requirement.model === "gpt-5.5" && effort !== null && effort !== "unknown" && effortOnlyLabel;
}

type DevToolsWebSocket = { onopen: null | (() => void); onerror: null | ((event: unknown) => void); onmessage: null | ((event: { data: unknown }) => void); close: () => void; send: (data: string) => void };
type DevToolsWebSocketConstructor = new (url: string) => DevToolsWebSocket;
type DevToolsRpcResponse = { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: unknown }; error?: unknown };

const DEFAULT_PORTS = [9222, 9223];
const SMOKE_PROMPT = "Please reply with OK. This is a browser automation smoke test.";
const FILE_ATTACHMENT_INSTRUCTION = "Please read the attached prompt artifact and follow its instructions.";
const PROMPT_TRANSPORT_DIR = path.join("var", "run", "chatgpt-prompt-transport");
const FILE_ATTACHMENT_MAX_BYTES = 20 * 1024 * 1024;
const FILE_ATTACHMENT_EXTENSIONS = new Set([".txt", ".md", ".markdown"]);

export function defaultChatGptPorts(ports?: number[]): number[] {
  const values = ports && ports.length > 0 ? ports : DEFAULT_PORTS;
  return [...new Set(values)].filter((port) => Number.isInteger(port) && port >= 1024 && port <= 65535);
}


export async function closeChatGptConversationTarget(input: { ports?: number[]; targetId: string; chatId: string; timeoutMs?: number }): Promise<Record<string, unknown>> {
  const ports = defaultChatGptPorts(input.ports);
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const target = await findDevToolsTargetById(ports, input.targetId, timeoutMs);
  if (!target) {
    return { ok: true, status: "CHATGPT_TARGET_ALREADY_CLOSED", target_id: input.targetId, chat_id: input.chatId, closed: false, already_closed: true };
  }
  const observedChatId = target.runtime_chat_id ?? target.chat_id ?? (typeof target.url === "string" ? extractChatGptChatId(target.url) : null);
  if (observedChatId !== input.chatId) {
    return {
      ok: false,
      status: "CHATGPT_TARGET_CLOSE_CHAT_ID_MISMATCH",
      target_id: input.targetId,
      expected_chat_id: input.chatId,
      observed_chat_id: observedChatId,
      observed_url: target.url ?? null,
      closed: false,
    };
  }
  try {
    await closeDevToolsTarget(target.port, input.targetId, timeoutMs);
  } catch (error) {
    return {
      ok: false,
      status: "CHATGPT_TARGET_CLOSE_FAILED",
      target_id: input.targetId,
      chat_id: input.chatId,
      port: target.port,
      closed: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
  const closeVerificationMs = Math.min(Math.max(timeoutMs, 1500), 5000);
  const closeDeadline = Date.now() + closeVerificationMs;
  let remaining: ChatGptTarget | null = target;
  do {
    remaining = await findDevToolsTargetById(ports, input.targetId, Math.min(timeoutMs, 1500)).catch(() => null);
    if (remaining === null) break;
    if (Date.now() >= closeDeadline) break;
    await delay(250);
  } while (Date.now() <= closeDeadline);
  return {
    ok: remaining === null,
    status: remaining === null ? "CHATGPT_TARGET_CLOSED" : "CHATGPT_TARGET_CLOSE_NOT_CONFIRMED",
    target_id: input.targetId,
    chat_id: input.chatId,
    port: target.port,
    closed: remaining === null,
    conversation_deleted: false,
    close_verification_ms: closeVerificationMs,
  };
}

export async function inventoryChatGptTargets(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const ports = defaultChatGptPorts(input.ports);
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const attempts: Array<Record<string, unknown>> = [];
  const targets: ChatGptTarget[] = [];
  const nonSelectable: Array<Record<string, unknown>> = [];

  for (const port of ports) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", timeoutMs);
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      for (const target of Array.isArray(list) ? list : []) {
        const normalized = normalizeTarget(port, target);
        if (normalized) targets.push(normalized);
        else if (target.type === "page" && typeof target.url === "string" && target.url.includes("chatgpt")) {
          nonSelectable.push({ port, id: target.id ?? null, type: target.type ?? null, title: target.title ?? null, url: target.url ?? null, reason: "CHATGPT_NON_SEND_TARGET" });
        }
      }
      attempts.push({ port, ok: true, target_count: targets.filter((target) => target.port === port).length });
    } catch (error) {
      attempts.push({ port, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const rootTargets = targets.filter((target) => isChatGptRootUrl(target.url ?? ""));
  const chatTargets = targets.filter((target) => Boolean(target.chat_id));
  const authLoginSettingsTargets = targets.filter((target) => isAuthLoginSettingsTarget(target.url ?? ""));
  const byChatId = new Map<string, ChatGptTarget[]>();
  for (const target of chatTargets) {
    if (!target.chat_id) continue;
    const items = byChatId.get(target.chat_id) ?? [];
    items.push(target);
    byChatId.set(target.chat_id, items);
  }
  const duplicateChatIds = [...byChatId.entries()]
    .filter(([, items]) => items.length > 1)
    .map(([chatId, items]) => ({ chat_id: chatId, count: items.length, targets: items.map(compactChatGptTarget) }));

  return {
    ok: true,
    status: "CHATGPT_INVENTORY_READY",
    ports,
    attempts,
    total_targets: targets.length,
    total_chatgpt_targets: targets.length,
    root_target_count: rootTargets.length,
    empty_home_count: rootTargets.length,
    chat_target_count: chatTargets.length,
    auth_login_settings_target_count: authLoginSettingsTargets.length,
    unique_chat_id_count: byChatId.size,
    duplicate_chat_id_count: duplicateChatIds.length,
    duplicate_chat_ids: duplicateChatIds,
    selected_target_candidates: rootTargets.map(compactChatGptTarget),
    root_targets: rootTargets.map(compactChatGptTarget),
    empty_home_targets: rootTargets,
    chat_targets: chatTargets.map(compactChatGptTarget),
    auth_login_settings_targets: authLoginSettingsTargets.map(compactChatGptTarget),
    non_selectable_targets: nonSelectable,
    targets: targets.map(compactChatGptTarget),
  };
}

export async function selectCleanChatGptRootTarget(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const inventory = await inventoryChatGptTargets(input);
  const targets = extractInventoryTargets(inventory);

  if (input.targetId) {
    const target = targets.find((candidate) => candidate.id === input.targetId) ?? await findDevToolsTargetById(defaultChatGptPorts(input.ports), input.targetId, timeoutMs);
    if (!target) return { ok: false, status: "TARGET_ID_NOT_FOUND", target: null, inventory_summary: summarizeInventory(inventory) };
    if (!target.web_socket_debugger_url) {
      const rejection = buildCandidateRejection(target, {}, {}, "NEED_DEVTOOLS_WEBSOCKET");
      return { ok: false, status: "TARGET_SELECTION_NOT_READY", target: compactChatGptTarget(target), inventory_summary: summarizeInventory(inventory), reason: "NEED_DEVTOOLS_WEBSOCKET", candidate_rejections: [rejection] };
    }
    if (!isChatGptRootUrl(target.url ?? "") && !target.chat_id) {
      const rejection = buildCandidateRejection(target, {}, {}, "TARGET_NOT_CHATGPT_ROOT_OR_CHAT");
      return { ok: false, status: "TARGET_SELECTION_NOT_READY", target: compactChatGptTarget(target), inventory_summary: summarizeInventory(inventory), reason: "TARGET_NOT_CHATGPT_ROOT_OR_CHAT", candidate_rejections: [rejection] };
    }
    if (isChatGptRootUrl(target.url ?? "") && input.allowOverwrite !== true) {
      const snapshot = await readInputSnapshot(target, timeoutMs);
      const snapshotLength = numberOrNull(snapshot.textLength);
      if (snapshotLength !== null && snapshotLength > 0) {
        const preflight = await inspectComposerPreflightForTarget(target, timeoutMs);
        const rejection = buildCandidateRejection(target, preflight, snapshot, "COMPOSER_NOT_EMPTY");
        return { ok: false, status: "TARGET_SELECTION_REJECTED_COMPOSER_NOT_EMPTY", target: compactChatGptTarget(target), input_snapshot: redactInputSnapshot(snapshot, null), inventory_summary: summarizeInventory(inventory), reason: "COMPOSER_NOT_EMPTY", candidate_rejections: [rejection] };
      }
    }
    return { ok: true, status: "TARGET_SELECTED", target, selected_target: compactChatGptTarget(target), inventory_summary: summarizeInventory(inventory) };
  }

  if (input.chatId) {
    const target = targets.find((candidate) => candidate.chat_id === input.chatId) ?? await findBestChatGptTargetForChatId(defaultChatGptPorts(input.ports), input.chatId, timeoutMs);
    if (!target) return { ok: false, status: "TARGET_SELECTION_NOT_READY", target: null, inventory_summary: summarizeInventory(inventory), reason: "CHAT_ID_TARGET_NOT_FOUND" };
    return { ok: true, status: "TARGET_SELECTED", target, selected_target: compactChatGptTarget(target), inventory_summary: summarizeInventory(inventory) };
  }

  const clean: ChatGptTarget[] = [];
  const candidateRejections: Array<Record<string, unknown>> = [];
  for (const target of targets.filter((candidate) => isChatGptRootUrl(candidate.url ?? "") && Boolean(candidate.web_socket_debugger_url))) {
    const preflight = await inspectComposerPreflightForTarget(target, timeoutMs);
    const snapshot = await readInputSnapshot(target, timeoutMs);
    const snapshotLength = numberOrNull(snapshot.textLength);
    const draftReadiness = classifyComposerReadiness(preflight, "draft");
    if (draftReadiness.ready === true && (input.allowOverwrite === true || snapshotLength === 0)) clean.push(target);
    else candidateRejections.push(buildCandidateRejection(target, preflight, snapshot, classifyCandidateRejection(preflight, snapshot, input.allowOverwrite === true)));
  }
  const rejectedComposerNotEmpty = candidateRejections.length === 1 && candidateRejections[0]?.rejection_status === "TARGET_SELECTION_REJECTED_COMPOSER_NOT_EMPTY";
  if (clean.length === 1) return { ok: true, status: "TARGET_SELECTED", target: clean[0], selected_target: compactChatGptTarget(clean[0]), inventory_summary: summarizeInventory(inventory), candidate_rejections: candidateRejections, blocked_candidates: candidateRejections };
  if (clean.length > 1) return { ok: false, status: "TARGET_SELECTION_AMBIGUOUS", target: null, selected_target_candidates: clean.map(compactChatGptTarget), inventory_summary: summarizeInventory(inventory), candidate_rejections: candidateRejections, blocked_candidates: candidateRejections };
  return { ok: false, status: rejectedComposerNotEmpty ? "TARGET_SELECTION_REJECTED_COMPOSER_NOT_EMPTY" : "TARGET_SELECTION_NOT_READY", target: null, selected_target_candidates: [], inventory_summary: summarizeInventory(inventory), candidate_rejections: candidateRejections, blocked_candidates: candidateRejections };
}

export async function inspectComposerPreflight(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  if (input.targetId || input.chatId) {
    const resolvedDirect = await resolveTargetForInspection(input);
    if (!resolvedDirect.ok || !resolvedDirect.target) return { ...resolvedDirect, ok: false, status: String(resolvedDirect.status ?? "PREFLIGHT_TARGET_NOT_READY") };
    return await inspectComposerPreflightForTarget(resolvedDirect.target, normalizeTimeout(input.timeoutMs));
  }
  const resolved = await resolveTarget(input);
  if (!resolved.ok || !resolved.target) return { ...resolved, ok: false, status: String(resolved.status ?? "PREFLIGHT_TARGET_NOT_READY") };
  return await inspectComposerPreflightForTarget(resolved.target, normalizeTimeout(input.timeoutMs));
}

export async function resetPersistedComposerDraft(input: BrowserSessionOptions & { targetId: string; reloadAfterReset?: boolean }): Promise<Record<string, unknown>> {
  const resolved = await resolveTargetForInspection(input);
  if (!resolved.ok || !resolved.target) return { ...resolved, ok: false, status: "COMPOSER_PERSISTENCE_TARGET_NOT_READY" };
  const target = resolved.target;
  if (!target.web_socket_debugger_url) return { ok: false, status: "COMPOSER_PERSISTENCE_WEBSOCKET_MISSING", selected: compactChatGptTarget(target) };
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const reset = await safeEvaluateInTarget(
    target.web_socket_debugger_url,
    buildResetPersistedComposerDraftExpression(),
    Math.min(Math.max(timeoutMs, 5000), 15000),
    "COMPOSER_PERSISTENCE_RESET_EVALUATION_FAILED",
  );
  const resetRecord = asRecord(reset);
  if (resetRecord.ok !== true) return { ...resetRecord, ok: false, selected: compactChatGptTarget(target), target_id: target.id ?? null, port: target.port };
  const reload = input.reloadAfterReset === false
    ? { ok: true, status: "COMPOSER_PERSISTENCE_RELOAD_SKIPPED" }
    : await safeSendDevToolsCommand(target.web_socket_debugger_url, "Page.reload", { ignoreCache: true }, Math.min(Math.max(timeoutMs, 3000), 10000), "COMPOSER_PERSISTENCE_RELOAD_FAILED");
  if (reload.ok !== true) return { ok: false, status: "COMPOSER_PERSISTENCE_RELOAD_FAILED", reset: resetRecord, reload, selected: compactChatGptTarget(target), target_id: target.id ?? null, port: target.port };
  await delay(input.reloadAfterReset === false ? 700 : 1200);
  const readiness = await waitForComposerReady({ ports: input.ports, targetId: input.targetId, mode: "draft", timeoutMs, maxWaitMs: 15000, pollMs: 300, minStableSamples: 1 });
  const preflight = asRecord(readiness.preflight);
  const composer = asRecord(preflight.composer);
  const empty = readiness.ok === true && numberOrZero(composer.textLength) === 0;
  return {
    ok: empty,
    status: empty ? "COMPOSER_PERSISTENCE_RESET_CONFIRMED" : "COMPOSER_PERSISTENCE_RESET_NOT_CONFIRMED",
    reset: resetRecord,
    reload,
    readiness,
    composer_text_length: numberOrZero(composer.textLength),
    selected: compactChatGptTarget(target),
    target_id: target.id ?? null,
    port: target.port,
  };
}

export async function enableTemporaryChat(input: BrowserSessionOptions & { targetId: string }): Promise<Record<string, unknown>> {
  const resolved = await resolveTargetForInspection(input);
  if (!resolved.ok || !resolved.target) return { ...resolved, ok: false, status: "TEMPORARY_CHAT_TARGET_NOT_READY" };
  const target = resolved.target;
  if (!target.web_socket_debugger_url) return { ok: false, status: "TEMPORARY_CHAT_WEBSOCKET_MISSING", selected: compactChatGptTarget(target) };
  const result = await safeEvaluateInTarget(
    target.web_socket_debugger_url,
    buildEnableTemporaryChatExpression(),
    Math.min(Math.max(normalizeTimeout(input.timeoutMs), 5000), 15000),
    "TEMPORARY_CHAT_ENABLE_EVALUATION_FAILED",
  );
  const record = asRecord(result);
  return {
    ...record,
    ok: record.ok === true,
    status: String(record.status ?? "TEMPORARY_CHAT_ENABLE_FAILED"),
    selected: compactChatGptTarget(target),
    target_id: target.id ?? null,
    port: target.port,
  };
}

export type ComposerReadinessMode = "draft" | "submit";

export function classifyComposerReadiness(preflight: Record<string, unknown>, mode: ComposerReadinessMode = "draft"): Record<string, unknown> {
  const composer = asRecord(preflight.composer);
  const sendControl = asRecord(preflight.sendControl ?? preflight.send_control);
  const overlay = asRecord(preflight.overlay);
  const rateLimit = asRecord(preflight.rate_limit);
  const authState = asRecord(preflight.auth_state);
  const href = asString(preflight.href);
  const readyState = asString(preflight.readyState);
  const documentReady = readyState === "interactive" || readyState === "complete";
  const chatGptSurface = Boolean(href && href !== "about:blank" && isChatGptUrl(href));
  const retryable = (status: string, reason: string) => ({ ok: false, ready: false, terminal: false, retryable: true, status, reason, mode });
  const terminal = (status: string, reason: string) => ({ ok: false, ready: false, terminal: true, retryable: false, status, reason, mode });

  if (authState.login_required === true) return terminal("COMPOSER_READINESS_AUTH_REQUIRED", "authentication_required");
  if (rateLimit.detected === true) return terminal("COMPOSER_READINESS_RATE_LIMITED", "rate_limit_detected");
  if (overlay.present === true) return terminal("COMPOSER_READINESS_OVERLAY_BLOCKED", "overlay_present");
  if (!chatGptSurface) return retryable("COMPOSER_READINESS_WRONG_SURFACE", href === "about:blank" ? "about_blank" : "chatgpt_surface_not_ready");
  if (!documentReady) return retryable("COMPOSER_READINESS_PAGE_LOADING", "document_not_ready");
  if (composer.found !== true) return retryable("COMPOSER_READINESS_NOT_MOUNTED", "composer_not_found");
  if (composer.visible !== true) return retryable("COMPOSER_READINESS_HIDDEN", "composer_not_visible");
  if (mode === "submit" && sendControl.found !== true) return retryable("COMPOSER_READINESS_SEND_CONTROL_NOT_MOUNTED", "send_control_not_found");
  if (mode === "submit" && sendControl.enabled !== true) return retryable("COMPOSER_READINESS_SEND_CONTROL_DISABLED", "send_control_disabled");

  return { ok: true, ready: true, terminal: false, retryable: false, status: "COMPOSER_READINESS_READY", reason: null, mode };
}

export async function waitForComposerReady(input: BrowserSessionOptions & {
  targetId: string;
  mode?: ComposerReadinessMode;
  maxWaitMs?: number;
  pollMs?: number;
  minStableSamples?: number;
}): Promise<Record<string, unknown>> {
  const mode = input.mode ?? "draft";
  const maxWaitMs = Math.min(Math.max(input.maxWaitMs ?? 15000, 1000), 60000);
  const pollMs = Math.min(Math.max(input.pollMs ?? 400, 100), 5000);
  const minStableSamples = Math.min(Math.max(input.minStableSamples ?? 2, 1), 10);
  const startedAt = Date.now();
  const deadline = startedAt + maxWaitMs;
  const attempts: Record<string, unknown>[] = [];
  let stableSamples = 0;
  let lastPreflight: Record<string, unknown> = {};
  let lastClassification: Record<string, unknown> = { ok: false, status: "COMPOSER_READINESS_NOT_PROBED" };

  while (Date.now() <= deadline) {
    lastPreflight = await inspectComposerPreflight({ ports: input.ports, targetId: input.targetId, timeoutMs: input.timeoutMs });
    lastClassification = classifyComposerReadiness(lastPreflight, mode);
    const composer = asRecord(lastPreflight.composer);
    const sendControl = asRecord(lastPreflight.sendControl ?? lastPreflight.send_control);
    attempts.push({ attempt: attempts.length + 1, status: lastClassification.status ?? null, reason: lastClassification.reason ?? null, href: lastPreflight.href ?? null, title: lastPreflight.title ?? null, ready_state: lastPreflight.readyState ?? null, composer_found: composer.found === true, composer_visible: composer.visible === true, send_control_found: sendControl.found === true, send_control_enabled: sendControl.enabled === true });
    if (lastClassification.ready === true) {
      stableSamples += 1;
      if (stableSamples >= minStableSamples) return { ok: true, ready: true, status: "COMPOSER_READINESS_READY", mode, target_id: input.targetId, stable_samples: stableSamples, attempt_count: attempts.length, elapsed_ms: Date.now() - startedAt, attempts, classification: lastClassification, preflight: lastPreflight };
    } else {
      stableSamples = 0;
      if (lastClassification.terminal === true) break;
    }
    if (Date.now() < deadline) await delay(Math.min(pollMs, Math.max(0, deadline - Date.now())));
  }

  return { ok: false, ready: false, status: lastClassification.terminal === true ? String(lastClassification.status ?? "COMPOSER_READINESS_BLOCKED") : "COMPOSER_READINESS_TIMEOUT", mode, target_id: input.targetId, stable_samples: stableSamples, attempt_count: attempts.length, elapsed_ms: Date.now() - startedAt, attempts, classification: lastClassification, preflight: lastPreflight, retryable: lastClassification.retryable === true };
}

export async function dismissChatGptStorageQuotaDialog(input: BrowserSessionOptions & { targetId: string }): Promise<Record<string, unknown>> {
  const selected = await resolveTargetForInspection(input);
  if (!selected.ok || !selected.target) return { ...selected, ok: false, dismissed: false, status: "STORAGE_QUOTA_DIALOG_TARGET_NOT_READY" };
  const target = selected.target;
  if (!target.web_socket_debugger_url) return { ok: false, dismissed: false, status: "STORAGE_QUOTA_DIALOG_WEBSOCKET_MISSING", selected: compactChatGptTarget(target) };
  const result = asRecord(await safeEvaluateInTarget(
    target.web_socket_debugger_url,
    buildStorageQuotaDialogDismissExpression(),
    Math.min(Math.max(normalizeTimeout(input.timeoutMs), 2000), 10000),
    "STORAGE_QUOTA_DIALOG_DISMISS_EVALUATION_FAILED",
  ));
  return { ...result, ok: result.dismissed === true || result.status === "STORAGE_QUOTA_DIALOG_NOT_PRESENT", selected: compactChatGptTarget(target), target_id: target.id ?? null, port: target.port };
}

export async function inspectAuthStatus(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const inventory = await inventoryChatGptTargets(input);
  const target = await resolveAuthProbeTarget(input, inventory, timeoutMs);
  if (!target) {
    const authState = buildAuthState({ inventory });
    return { ok: false, status: "CHATGPT_AUTH_TARGET_NOT_READY", auth_state: authState, selected: null, inventory_summary: summarizeInventory(inventory), visible_text_sample: "" };
  }
  const preflight = target.web_socket_debugger_url ? await inspectComposerPreflightForTarget(target, timeoutMs) : {};
  const authState = buildAuthState({ target, preflight, inventory });
  return {
    ok: true,
    status: "CHATGPT_AUTH_STATUS_READY",
    auth_state: authState,
    selected: compactChatGptTarget(target),
    inventory_summary: summarizeInventory(inventory),
    visible_text_sample: asString(preflight.visible_text_sample) ?? "",
    href: preflight.href ?? target.url ?? null,
    title: preflight.title ?? target.title ?? null,
    readyState: preflight.readyState ?? null,
  };
}

export async function inspectSessionWarmth(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const profile = resolveProfileDir(input.profileDir);
  const stateFile = path.join(process.cwd(), "var", "run", "chatgpt-session-warmth.json");
  const inventory = await inventoryChatGptTargets(input);
  const authStatus = await inspectAuthStatus(input);
  const selected = await selectCleanChatGptRootTarget(input);
  const selectedTarget = isChatGptTarget(selected.target) ? selected.target : null;
  const preflight = selectedTarget ? await inspectComposerPreflightForTarget(selectedTarget, timeoutMs) : {};
  const authState = asRecord(authStatus.auth_state);
  const result = classifySessionWarmth({
    profileDir: profile.profile_dir,
    profileSource: profile.profile_source,
    inventory,
    authState,
    selected,
    selectedTarget: selectedTarget ? compactChatGptTarget(selectedTarget) : null,
    visibleTextSample: asString(authStatus.visible_text_sample) ?? asString(preflight.visible_text_sample) ?? "",
    preflight,
    stateFile,
  });
  await persistJson(stateFile, result);
  return result;
}

export async function pruneRootTargets(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const before = await inventoryChatGptTargets(input);
  const plan = planRootTargetPrune(extractPruneCandidateRecords(before), input.keepTargetId, input.confirmCleanup === true, input.dryRun === true);
  if (plan.ok !== true || plan.dry_run === true || asArrayRecords(plan.selected_for_close).length === 0) {
    return { ...plan, before_inventory_summary: summarizeInventory(before), after_inventory_summary: null, closed: [], errors: [], next_action: plan.next_action ?? "chatgpt-session-warmth" };
  }
  const closed: Array<Record<string, unknown>> = [];
  const errors: Array<Record<string, unknown>> = [];
  for (const item of asArrayRecords(plan.selected_for_close)) {
    const port = numberOrNull(item.port);
    const targetId = asString(item.id);
    if (port === null || targetId === null) {
      errors.push({ target: item, error: "INVALID_TARGET_CLOSE_REQUEST" });
      continue;
    }
    try {
      const body = await closeDevToolsTarget(port, targetId, timeoutMs);
      closed.push({ ok: true, target_id: targetId, port, body });
    } catch (error) {
      errors.push({ target_id: targetId, port, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const after = await inventoryChatGptTargets(input);
  return {
    ok: errors.length === 0,
    status: errors.length === 0 ? "CHATGPT_ROOT_PRUNE_DONE" : "CHATGPT_ROOT_PRUNE_FAILED",
    dry_run: false,
    keep_target_id: input.keepTargetId ?? null,
    before_inventory_summary: summarizeInventory(before),
    selected_for_close: plan.selected_for_close,
    closed,
    after_inventory_summary: summarizeInventory(after),
    errors,
    next_action: "chatgpt-session-warmth",
  };
}

export async function repairSessionWarmth(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const beforeWarmth = await inspectSessionWarmth(input);
  const eligibility = classifyWarmthRepairEligibility(beforeWarmth);
  if (eligibility.status === "CHATGPT_SESSION_WARMTH_REPAIR_NOOP") {
    return {
      ok: true,
      status: "CHATGPT_SESSION_WARMTH_REPAIR_NOOP",
      before_warmth: beforeWarmth,
      repair_action: "none",
      keep_target_id: null,
      prune_result: null,
      after_warmth: beforeWarmth,
    };
  }
  if (eligibility.status === "CHATGPT_SESSION_WARMTH_REPAIR_NOT_APPLICABLE") {
    return {
      ok: beforeWarmth.ok === true,
      status: "CHATGPT_SESSION_WARMTH_REPAIR_NOT_APPLICABLE",
      before_warmth: beforeWarmth,
      repair_action: "none",
      keep_target_id: null,
      prune_result: null,
      after_warmth: beforeWarmth,
    };
  }
  if (eligibility.ok !== true) {
    return buildWarmthRepairSkipped(String(eligibility.status), beforeWarmth, String(eligibility.repair_skip_reason ?? "not_eligible"));
  }

  const inventory = await inventoryChatGptTargets(input);
  const keep = chooseWarmthRepairKeepTargetId(inventory, beforeWarmth);
  const keepTargetId = asString(keep.keep_target_id);
  if (!keepTargetId) {
    return buildWarmthRepairSkipped("CHATGPT_SESSION_WARMTH_REPAIR_SKIPPED_KEEP_TARGET_UNRESOLVED", beforeWarmth, "keep_target_unresolved");
  }
  const confirmed = input.confirmRepair === true;
  const pruneResult = await pruneRootTargets({
    ...input,
    keepTargetId,
    confirmCleanup: confirmed,
    dryRun: input.dryRun === true || !confirmed,
  });
  const afterWarmth = confirmed && pruneResult.dry_run !== true ? await inspectSessionWarmth(input) : beforeWarmth;
  return {
    ok: afterWarmth.ok === true,
    status: afterWarmth.ok === true ? "CHATGPT_SESSION_WARMTH_REPAIR_DONE" : (confirmed ? "CHATGPT_SESSION_WARMTH_REPAIR_ATTEMPTED" : "CHATGPT_SESSION_WARMTH_REPAIR_DRY_RUN"),
    before_warmth: beforeWarmth,
    repair_action: "prune_duplicate_root_targets",
    keep_target_id: keepTargetId,
    keep_reason: keep.keep_reason,
    prune_result: pruneResult,
    after_warmth: afterWarmth,
  };
}

async function inspectComposerPreflightForTarget(target: ChatGptTarget, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, status: "NEED_DEVTOOLS_WEBSOCKET", selected: compactChatGptTarget(target) };
  const probe = await safeEvaluateInTarget(target.web_socket_debugger_url, buildComposerPreflightExpression(), Math.min(timeoutMs, 2000), "COMPOSER_PREFLIGHT_EVALUATION_FAILED");
  const record = asRecord(probe);
  const overlay = asRecord(record.overlay);
  const composer = asRecord(record.composer);
  const sendControl = asRecord(record.sendControl);
  const rateLimit = await detectRateLimitForTarget(target, timeoutMs);
  const overlayPresent = overlay.present === true;
  const composerReady = composer.found === true && composer.visible === true;
  const sendReady = sendControl.found === true && sendControl.enabled === true;
  const rateLimited = rateLimit.detected === true;
  const ready = record.ok === true && !overlayPresent && composerReady && sendReady && !rateLimited;
  const result = {
    ok: ready,
    status: ready ? "COMPOSER_PREFLIGHT_READY" : (rateLimited ? "COMPOSER_PREFLIGHT_BLOCKED_RATE_LIMIT" : (overlayPresent ? "COMPOSER_PREFLIGHT_BLOCKED_OVERLAY" : String(record.status ?? "COMPOSER_PREFLIGHT_BLOCKED"))),
    target_id: target.id ?? null,
    port: target.port,
    selected: compactChatGptTarget(target),
    href: record.href ?? target.url ?? null,
    title: record.title ?? target.title ?? null,
    readyState: record.readyState ?? null,
    composer,
    sendControl,
    send_control: sendControl,
    overlay,
    visible_text_sample: record.visible_text_sample ?? null,
    message_count: numberOrZero(record.message_count),
    user_message_count: numberOrZero(record.user_message_count),
    assistant_message_count: numberOrZero(record.assistant_message_count),
    rate_limit: rateLimit,
    temporary_chat: record.temporary_chat ?? null,
    probe: record,
  };
  const initialAuth = buildAuthState({ target, preflight: result });
  // Only resolve an unknown fresh-root state using this exact target's
  // bounded same-origin session observation. No login or guest override.
  if (initialAuth.authenticated === "unknown" && result.href === "https://chatgpt.com/"
      && target.url === result.href && target.id && composerReady && !overlayPresent
      && !rateLimited && numberOrZero(record.message_count) === 0
      && composer.textLength === 0) {
    const authProbe = asRecord(await safeEvaluateInTarget(target.web_socket_debugger_url,
      buildChatGptTargetAuthProbeExpression(result.href), Math.min(Math.max(timeoutMs, 1000), 5000),
      "CHATGPT_TARGET_AUTH_PROBE_FAILED"));
    const observed = { ...result, target_session_authenticated: authProbe.authenticated === true };
    return { ...observed, auth_state: buildAuthState({ target, preflight: observed }) };
  }
  return { ...result, auth_state: initialAuth };
}

const chatGptPromptDraft = createChatGptPromptDraft({
  resolveTarget,
  readInputSnapshot,
  safeEvaluateInTarget,
  safeSendDevToolsCommand,
  buildComposerFocusExpression,
  compactChatGptTarget,
  redactInputSnapshot,
  normalizeTimeout,
});

export const draftInput = chatGptPromptDraft.draftInput;
export const verifyDraftInTarget = chatGptPromptDraft.verifyDraftInTarget;

export type ComposerOwnershipClassification = "EMPTY" | "EXACT_EXPECTED" | "OWN_PARTIAL_PREFIX" | "FOREIGN_TEXT";

export function normalizeComposerOwnershipText(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
}

export function hashComposerOwnershipText(value: string): string | null {
  const normalized = normalizeComposerOwnershipText(value);
  return normalized.length > 0 ? hashChatGptArtifactText(normalized) : null;
}

export function classifyComposerOwnership(currentText: string, expectedText: string): Record<string, unknown> {
  const normalize = normalizeComposerOwnershipText;
  const current = normalize(currentText);
  const expected = normalize(expectedText);
  const whitespaceNormalizedCurrent = current.replace(/\s+/gu, " ");
  const whitespaceNormalizedExpected = expected.replace(/\s+/gu, " ");
  const whitespaceEquivalent = current.length > 0 && whitespaceNormalizedCurrent === whitespaceNormalizedExpected;
  const classification: ComposerOwnershipClassification = current.length === 0
    ? "EMPTY"
    : (current === expected || whitespaceEquivalent
      ? "EXACT_EXPECTED"
      : (current.length >= 16 && expected.startsWith(current) ? "OWN_PARTIAL_PREFIX" : "FOREIGN_TEXT"));
  return {
    ok: true,
    status: "COMPOSER_OWNERSHIP_CLASSIFIED",
    ownership_classification: classification,
    safe_to_attach: classification === "EMPTY" || classification === "EXACT_EXPECTED",
    draft_required: classification === "EMPTY",
    draft_already_present: classification === "EXACT_EXPECTED",
    composer_text_length: current.length,
    composer_text_hash: current.length > 0 ? hashChatGptArtifactText(current) : null,
    expected_text_length: expected.length,
    expected_text_hash: expected.length > 0 ? hashChatGptArtifactText(expected) : null,
    whitespace_equivalent: whitespaceEquivalent,
    retryable: false,
  };
}

export async function inspectComposerOwnership(input: BrowserSessionOptions & { expectedText: string }): Promise<Record<string, unknown>> {
  const selected = await resolveTargetForInspection(input);
  if (!selected.ok || !selected.target) {
    return { ok: false, status: selected.status, ownership_classification: null, safe_to_attach: false, retryable: true };
  }
  const snapshot = await readInputSnapshot(selected.target, normalizeTimeout(input.timeoutMs));
  if (snapshot.ok !== true) {
    return { ...snapshot, ok: false, ownership_classification: null, safe_to_attach: false, retryable: true, selected: compactChatGptTarget(selected.target) };
  }
  const text = asString(snapshot.text) ?? "";
  const classified = classifyComposerOwnership(text, input.expectedText);
  return {
    ...classified,
    selected: compactChatGptTarget(selected.target),
    target_id: selected.target.id ?? null,
    port: selected.target.port,
    target_fingerprint: snapshot.targetFingerprint ?? null,
    candidate_count: snapshot.candidateCount ?? null,
    visible_candidate_count: snapshot.visibleCandidateCount ?? null,
    non_empty_visible_candidate_count: snapshot.nonEmptyVisibleCandidateCount ?? null,
    href: snapshot.href ?? selected.target.url ?? null,
    ready_state: snapshot.readyState ?? null,
  };
}

function verifyAttachmentInstructionDraft(draftResult: Record<string, unknown>, expected: string): Record<string, unknown> {
  // draftResult.ok / draftResult.draft_verification come from a REAL DOM read inside draftInput()
  // (readInputSnapshot -> verifyDraft). The nested draftResult.draft.activeText/afterText fields
  // are only an echo of the *requested* text (set equal to input.prompt by construction whenever
  // typing was attempted at all), so comparing against them can never actually detect a typing
  // failure or DOM mismatch - it can only tell us draftInput() reached the typing step. Trust the
  // real, DOM-sourced verification first; only fall back to "not attempted" when draftInput()
  // bailed out before typing (no nested .draft object at all).
  const reachedTyping = draftResult && typeof draftResult === "object" && "draft" in draftResult;
  if (reachedTyping) {
    const draftVerification = String(draftResult.draft_verification ?? "");
    const ok = draftResult.ok === true && draftVerification !== "MISMATCH";
    return {
      ok,
      status: ok ? "ATTACHMENT_INSTRUCTION_CONFIRMED" : "ATTACHMENT_INSTRUCTION_MISMATCH",
      expected_length: expected.length,
      draft_ok: draftResult.ok === true,
      draft_verification: draftVerification || null,
      mismatch_classification: draftResult.mismatch_classification ?? null,
      verified_via: "dom_read",
    };
  }
  return {
    ok: false,
    status: "ATTACHMENT_INSTRUCTION_NOT_ATTEMPTED",
    expected_length: expected.length,
    draft_ok: false,
    draft_verification: null,
    mismatch_classification: null,
    verified_via: "pretype_guard",
    pretype_status: String(draftResult.status ?? "UNKNOWN"),
  };
}

const ATTACHMENT_INSTRUCTION_RETRY_STATUSES = new Set([
  "COMPOSER_NOT_READY",
  "COMPOSER_NOT_EMPTY",
  "NEED_DEVTOOLS_WEBSOCKET",
  "INPUT_FOCUS_BLOCKED",
  "INPUT_DRAFT_TARGET_NOT_READY",
]);

// The composer DOM node can be transiently unmounted/remounted right after the attachment chip
// appears (React re-renders the composer form once the file-attached state lands). draftInput()
// landing in that window sees zero matching selectors and bails with a pre-typing guard status -
// this is exactly the "sometimes CMCP_GO_DRAFT_BLOCKED" flakiness. Retry a few times with a short
// settle delay before giving up, but only for statuses that are plausibly a timing race; anything
// else (e.g. an actual DOM mismatch reported by draftInput itself) fails immediately.
export function resolveDraftSettleRetryDelayMs(status: string, intervalMs: number): number {
  return status === "INPUT_FOCUS_BLOCKED" ? Math.max(intervalMs, 1200) : intervalMs;
}

export async function draftInputWithSettleRetry(
  args: BrowserSessionOptions & { prompt: string },
  attempts = 4,
  intervalMs = 350,
): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> = { ok: false, status: "ATTACHMENT_INSTRUCTION_DRAFT_NOT_ATTEMPTED" };
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = await draftInput(args);
    if (last.ok === true) return { ...last, settle_attempts: attempt };
    const status = String(last.status ?? "");
    if (!ATTACHMENT_INSTRUCTION_RETRY_STATUSES.has(status)) return { ...last, settle_attempts: attempt };
    if (attempt < attempts) {
      const settleDelayMs = resolveDraftSettleRetryDelayMs(status, intervalMs);
      await delay(settleDelayMs);
    }
  }
  return { ...last, settle_attempts: attempts };
}

async function waitForSubmitControlReady(webSocketUrl: string, timeoutMs: number): Promise<Record<string, unknown>> {
  const started = Date.now();
  const waitMs = Math.min(Math.max(timeoutMs, 30000), 120000);
  const deadline = started + waitMs;
  let attempts = 0;
  let finalControl: Record<string, unknown> | null = null;
  while (Date.now() <= deadline) {
    attempts++;
    const control = await safeEvaluateInTarget(webSocketUrl, buildSubmitControlProbeExpression(), Math.min(waitMs, 1000), "CONTROL_PROBE_EVALUATION_FAILED");
    finalControl = asRecord(control);
    const found = finalControl.found === true;
    const enabled = finalControl.enabled === true;
    const disabled = finalControl.disabled === true;
    if (found && enabled && !disabled) {
      return {
        ok: true,
        status: "SUBMIT_CONTROL_READY",
        attempts,
        elapsed_ms: Date.now() - started,
        final_control: finalControl,
      };
    }
    await delay(500);
  }
  return {
    ok: false,
    status: "SUBMIT_CONTROL_WAIT_TIMEOUT",
    attempts,
    elapsed_ms: Date.now() - started,
    final_control: finalControl ?? null,
  };
}

const chatGptPromptSubmit = createChatGptPromptSubmit({
  inventoryChatGptTargets,
  selectCleanChatGptRootTarget,
  resolveTarget,
  inspectComposerPreflight,
  classifyComposerReadiness,
  inspectAuthStatus,
  detectRateLimitForTarget,
  draftInput,
  verifyDraftInTarget,
  captureMessages,
  resolveChatGptDocumentTargetWithChatId,
  safeEvaluateInTarget,
  safeSendDevToolsCommand,
  buildInputSnapshotExpression,
  buildSubmitControlProbeExpression,
  buildComposerEmptyProbeExpression,
  buildSendExpression,
  buildPostSubmitProbeExpression,
  buildSendOutcome,
  compactChatGptTarget,
  isChatGptRootUrl,
  normalizeTimeout,
  delay,
  smokePrompt: SMOKE_PROMPT,
});

export const submitDraft = chatGptPromptSubmit.submitDraft;
export const resolvePostSubmitState = chatGptPromptSubmit.resolvePostSubmitState;
export const sendPrompt = chatGptPromptSubmit.sendPrompt;
export const sendSmoke = chatGptPromptSubmit.sendSmoke;

function compactTransportState(input: {
  status: string;
  filePath?: string | null;
  fileName?: string | null;
  sha256?: string | null;
  sizeBytes?: number | null;
  attached?: boolean;
  confirmed?: boolean;
  retryable?: boolean;
  nextAction?: string | null;
  cleanup?: Record<string, unknown> | null;
}): Record<string, unknown> {
  const state: Record<string, unknown> = {
    transport_mode: "FILE_ATTACHMENT",
    status: input.status,
    file_path: input.filePath ?? null,
    file_name: input.fileName ?? null,
    sha256: input.sha256 ?? null,
    size_bytes: input.sizeBytes ?? null,
    attached: input.attached === true,
    confirmed: input.confirmed === true,
    retryable: input.retryable === true,
    next_action: input.nextAction ?? null,
  };
  if (input.cleanup) state.cleanup = input.cleanup;
  return state;
}

async function preparePromptAttachmentArtifact(sourceFilePath: string): Promise<Record<string, unknown>> {
  const sourcePath = path.resolve(sourceFilePath);
  const ext = path.extname(sourcePath).toLowerCase();
  if (!FILE_ATTACHMENT_EXTENSIONS.has(ext)) {
    return compactTransportState({ status: "FILE_ATTACHMENT_UNSUPPORTED_TYPE", filePath: sourcePath, fileName: path.basename(sourcePath), retryable: false, nextAction: "use a .txt, .md, or .markdown prompt file" });
  }

  let fileStat: Awaited<ReturnType<typeof stat>>;
  try {
    fileStat = await stat(sourcePath);
  } catch {
    return compactTransportState({ status: "FILE_ATTACHMENT_MISSING", filePath: sourcePath, fileName: path.basename(sourcePath), retryable: true, nextAction: "provide an existing prompt file" });
  }
  if (!fileStat.isFile()) return compactTransportState({ status: "FILE_ATTACHMENT_NOT_FILE", filePath: sourcePath, fileName: path.basename(sourcePath), retryable: false, nextAction: "provide a regular prompt file" });
  if (fileStat.size <= 0) return compactTransportState({ status: "FILE_ATTACHMENT_EMPTY", filePath: sourcePath, fileName: path.basename(sourcePath), sizeBytes: fileStat.size, retryable: true, nextAction: "write prompt content before sending" });
  if (fileStat.size > FILE_ATTACHMENT_MAX_BYTES) return compactTransportState({ status: "FILE_ATTACHMENT_TOO_LARGE", filePath: sourcePath, fileName: path.basename(sourcePath), sizeBytes: fileStat.size, retryable: false, nextAction: `keep prompt artifact at or below ${FILE_ATTACHMENT_MAX_BYTES} bytes` });

  const bytes = await readFile(sourcePath);
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const fileName = `prompt-${sha256}${ext}`;
  const artifactDir = path.resolve(process.cwd(), PROMPT_TRANSPORT_DIR);
  const artifactPath = path.join(artifactDir, fileName);
  await mkdir(artifactDir, { recursive: true });
  if (path.normalize(sourcePath).toLowerCase() !== path.normalize(artifactPath).toLowerCase()) {
    await copyFile(sourcePath, artifactPath);
  }
  return compactTransportState({ status: "FILE_ATTACHMENT_READY", filePath: artifactPath, fileName, sha256, sizeBytes: bytes.length, retryable: false, nextAction: "attach prompt artifact" });
}

export async function sendPromptFileAttachment(input: BrowserSessionOptions & { promptArtifactFilePath: string; instruction?: string; confirmSend?: boolean }): Promise<Record<string, unknown>> {
  const startedAt = new Date().toISOString();
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const preparedTransport = await preparePromptAttachmentArtifact(input.promptArtifactFilePath);
  if (preparedTransport.status !== "FILE_ATTACHMENT_READY") {
    return {
      ok: false,
      status: "CHATGPT_PROMPT_TRANSPORT_REJECTED",
      submitted: false,
      prompt_transport: "FILE_ATTACHMENT",
      transport_mode: "FILE_ATTACHMENT",
      prompt_transport_state: preparedTransport,
      nextAction: preparedTransport.next_action ?? null,
      timestamps: { started_at: startedAt, ended_at: new Date().toISOString() },
      timeout_ms: timeoutMs,
    };
  }
  const inventory = await inventoryChatGptTargets(input);
  const selected = await selectCleanChatGptRootTarget(input);
  const target = selected.target as ChatGptTarget | undefined;
  const beforeUrl = target?.url ?? null;
  if (!selected.ok || !target) return buildSendOutcome({ ok: false, status: selected.status === "TARGET_SELECTION_AMBIGUOUS" ? "CHATGPT_SEND_TARGET_AMBIGUOUS" : "CHATGPT_SEND_TARGET_NOT_READY", selected, inventory, timeoutMs, startedAt, beforeUrl, promptTransport: "FILE_ATTACHMENT", promptTransportState: preparedTransport });
  const preflight = await inspectComposerPreflight({ ...input, targetId: target.id, timeoutMs });
  const authStatus = await inspectAuthStatus({ ...input, targetId: target.id, timeoutMs });
  const authState = asRecord(authStatus.auth_state);
  if (authState.login_required === true && input.allowGuestRootSession !== true) {
    return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_AUTH_REQUIRED", selected, inventory, preflight, authStatus, timeoutMs, startedAt, beforeUrl, submittedFlag: false, nextAction: "login in the supervised browser profile or rerun with explicit AllowGuestRootSession", promptTransport: "FILE_ATTACHMENT", promptTransportState: preparedTransport });
  }
  if (asRecord(preflight.rate_limit).detected === true) return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_RATE_LIMIT_BLOCKED", selected, inventory, preflight, authStatus, timeoutMs, startedAt, beforeUrl, promptTransport: "FILE_ATTACHMENT", promptTransportState: preparedTransport });
  if (asRecord(preflight.overlay).present === true) return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_OVERLAY_BLOCKED", selected, inventory, preflight, authStatus, timeoutMs, startedAt, beforeUrl, promptTransport: "FILE_ATTACHMENT", promptTransportState: preparedTransport });
  if (preflight.ok !== true) return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_PREFLIGHT_BLOCKED", selected, inventory, preflight, authStatus, timeoutMs, startedAt, beforeUrl, promptTransport: "FILE_ATTACHMENT", promptTransportState: preparedTransport });

  const artifactPath = String(preparedTransport.file_path ?? "");
  const attachment = await attachPromptFile({ ...input, targetId: target.id, filePath: artifactPath, fileSha256: String(preparedTransport.sha256 ?? ""), fileSizeBytes: numberOrNull(preparedTransport.size_bytes) ?? undefined, timeoutMs });
  const attachmentTransportState = asRecord(attachment.prompt_transport_state);
  const transportState = attachmentTransportState.status ? attachmentTransportState : preparedTransport;
  if (transportState.status !== "FILE_ATTACHMENT_CONFIRMED") return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_ATTACHMENT_BLOCKED", selected, inventory, preflight, authStatus, attachment, timeoutMs, startedAt, beforeUrl, submittedFlag: false, promptTransport: "FILE_ATTACHMENT", promptTransportState: transportState });

  const instruction = String(input.instruction || FILE_ATTACHMENT_INSTRUCTION).trim() || FILE_ATTACHMENT_INSTRUCTION;
  const draft = await draftInputWithSettleRetry({ ...input, targetId: target.id, prompt: instruction, timeoutMs });
  const attachmentInstructionVerification = verifyAttachmentInstructionDraft(draft, instruction);
  const attachmentDraft = {
    ...draft,
    ok: attachmentInstructionVerification.ok === true,
    status: attachmentInstructionVerification.ok === true ? "INPUT_DRAFT_WRITTEN" : "INPUT_DRAFT_BLOCKED",
    draft_verification: attachmentInstructionVerification.status,
    attachment_instruction_verification: attachmentInstructionVerification,
    inline_verification: draft.verification ?? null,
  };
  if (attachmentInstructionVerification.ok !== true) return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_DRAFT_BLOCKED", selected, inventory, preflight, authStatus, draft: attachmentDraft, attachment, timeoutMs, startedAt, beforeUrl, promptTransport: "FILE_ATTACHMENT", promptTransportState: transportState });
  if (input.confirmSend !== true) return buildSendOutcome({ ok: false, status: "CONFIRM_CHATGPT_SEND_REQUIRED", selected, inventory, preflight, authStatus, draft: attachmentDraft, attachment, timeoutMs, startedAt, beforeUrl, promptTransport: "FILE_ATTACHMENT", promptTransportState: transportState });

  const expectedChatId = target.chat_id ?? input.chatId ?? null;
  const reboundTarget = expectedChatId
    ? await findBestChatGptTargetForChatId(defaultChatGptPorts(input.ports), expectedChatId, timeoutMs)
    : target;
  if (!reboundTarget || !reboundTarget.id || !reboundTarget.web_socket_debugger_url) {
    const submitted: Record<string, unknown> = { ok: false, status: "SUBMIT_TARGET_REBIND_FAILED", submitted: false, original_target_id: target.id ?? null, expected_chat_id: expectedChatId };
    return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_SUBMIT_TARGET_REBIND_FAILED", selected, inventory, preflight, authStatus, draft: attachmentDraft, attachment, submitted, timeoutMs, startedAt, beforeUrl, submittedFlag: false, nextAction: "rebind the current DevTools target for the expected chat before submitting", promptTransport: "FILE_ATTACHMENT", promptTransportState: transportState });
  }
  const targetChangedBeforeSubmit = reboundTarget.id !== target.id;
  if (targetChangedBeforeSubmit) {
    const reboundOwnership = await inspectComposerOwnership({ ...input, targetId: reboundTarget.id, expectedText: instruction, timeoutMs });
    const reboundAttachment = await waitForAttachmentConfirmation(reboundTarget.web_socket_debugger_url, String(transportState.file_name ?? ""), asString(transportState.sha256), Math.min(Math.max(timeoutMs, 3000), 5000));
    if (reboundOwnership.ownership_classification !== "EXACT_EXPECTED" || reboundAttachment.ok !== true) {
      const submitted: Record<string, unknown> = { ok: false, status: "SUBMIT_TARGET_CHANGED_STATE_NOT_PRESENT", submitted: false, original_target_id: target.id ?? null, rebound_target_id: reboundTarget.id, expected_chat_id: expectedChatId, rebound_ownership: reboundOwnership, rebound_attachment: reboundAttachment };
      return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_SUBMIT_TARGET_CHANGED_BLOCKED", selected, inventory, preflight, authStatus, draft: attachmentDraft, attachment, submitted, timeoutMs, startedAt, beforeUrl, submittedFlag: false, nextAction: "redraft and reattach on the current DevTools target", promptTransport: "FILE_ATTACHMENT", promptTransportState: transportState });
    }
  }

  const submitControlWait = await waitForSubmitControlReady(reboundTarget.web_socket_debugger_url, timeoutMs);
  if (asRecord(submitControlWait).ok !== true) {
    const submitted: Record<string, unknown> = { ok: false, status: "SUBMIT_CONTROL_NOT_READY", submitted: false, submit_control_wait: submitControlWait, rebound_target_id: reboundTarget.id };
    return buildSendOutcome({ ok: false, status: "CHATGPT_SEND_SUBMIT_CONTROL_TIMEOUT", selected, inventory, preflight, authStatus, draft: attachmentDraft, attachment, submitted, timeoutMs, startedAt, beforeUrl, submittedFlag: false, nextAction: "wait for ChatGPT submit control to become enabled or inspect upload/indexing state", promptTransport: "FILE_ATTACHMENT", promptTransportState: transportState });
  }

  const submittedResult = await submitDraft({ ...input, targetId: reboundTarget.id, confirmSubmit: true, timeoutMs });
  const taskIdMatch = instruction.match(/Task ID:\s*([^\s]+)/i);
  const expectedTaskId = taskIdMatch?.[1] ?? null;
  const postSubmitTarget = expectedChatId
    ? await findBestChatGptTargetForChatId(defaultChatGptPorts(input.ports), expectedChatId, timeoutMs)
    : reboundTarget;
  const messages = postSubmitTarget?.id
    ? await captureMessages({ ...input, chatId: expectedChatId ?? undefined, requireChatId: Boolean(expectedChatId), timeoutMs: Math.min(Math.max(timeoutMs, 5000), 15000) })
    : { ok: false, status: "POST_SUBMIT_TARGET_REBIND_FAILED", messages: [], message_count: 0, user_message_count: 0, assistant_message_count: 0 };
  const capturedMessages = asArrayRecords(messages.messages);
  const taskMessageConfirmed = Boolean(expectedTaskId) && capturedMessages.some((message) => message.role === "user" && String(message.text ?? "").includes(`Task ID: ${expectedTaskId}`));
  const submitted: Record<string, unknown> = {
    ...submittedResult,
    ok: submittedResult.ok === true && taskMessageConfirmed,
    status: taskMessageConfirmed ? "SESSION_SUBMITTED_TASK_MESSAGE_CONFIRMED" : "SESSION_SUBMIT_TASK_MESSAGE_NOT_CONFIRMED",
    submitted: submittedResult.submitted === true && taskMessageConfirmed,
    submit_control_wait: submitControlWait,
    original_target_id: target.id ?? null,
    rebound_target_id: reboundTarget.id,
    post_submit_target_id: postSubmitTarget?.id ?? null,
    target_changed_before_submit: targetChangedBeforeSubmit,
    expected_task_id: expectedTaskId,
    task_message_confirmed: taskMessageConfirmed,
  };
  const finalTarget = postSubmitTarget ?? reboundTarget;
  const afterUrl = finalTarget.runtime_href ?? finalTarget.url ?? asString(asRecord(submitted.post_submit).href) ?? null;
  const chatId = finalTarget.runtime_chat_id ?? finalTarget.chat_id ?? (afterUrl ? extractChatGptChatId(afterUrl) : null) ?? asString(asRecord(submitted.post_submit).chat_id);
  const durable = submitted.submitted === true && taskMessageConfirmed && Boolean(chatId);
  const rootUnconfirmed = isChatGptRootUrl(afterUrl ?? "") && !durable;
  const authenticated = authState.authenticated === true;
  const guestDone = input.allowGuestRootSession === true && authState.guest_mode === true && durable;
  const persistentDone = authenticated && Boolean(chatId) && durable;
  return buildSendOutcome({
    ok: persistentDone || guestDone,
    status: persistentDone ? "CHATGPT_SEND_DONE" : (guestDone ? "CHATGPT_SEND_GUEST_DONE" : (submitted.ok === true && !rootUnconfirmed ? "CHATGPT_SEND_SUBMIT_UNCONFIRMED" : "CHATGPT_SEND_SUBMIT_BLOCKED")),
    selected, inventory, preflight, authStatus, draft: attachmentDraft, attachment, submitted, messages, resolved: finalTarget, timeoutMs, startedAt, beforeUrl, afterUrl, chatId, promptTransport: "FILE_ATTACHMENT", promptTransportState: transportState,
  });
}

export type ExactAttachmentIdentity = { fileName:string; sha256:string; sizeBytes:number };
type ExactAttachmentBinding = BrowserSessionOptions & { attachment:ExactAttachmentIdentity };
export function buildExactAttachmentSelectionExpression(href:string,attachment:ExactAttachmentIdentity,empty=false):string {
  return "(async()=>{const expected="+JSON.stringify({href,attachment,empty})+";"+String.raw`
    const fail=status=>({ok:false,status});
    const visible=n=>{if(!n)return false;for(let p=n;p;p=p.parentElement){const s=getComputedStyle(p);if(p.hidden||p.getAttribute('aria-hidden')==='true'||s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false;}const r=n.getBoundingClientRect();return r.width>0&&r.height>0;};
    const current=()=>{
      if(location.href!==expected.href||document.visibilityState!=='visible'||!document.hasFocus())return null;
      const composers=Array.from(document.querySelectorAll('#prompt-textarea,[data-testid="prompt-textarea"]')).filter(visible);
      if(composers.length!==1)return null;
      const composer=composers[0],form=composer.closest('form');if(!form)return null;
      const inputs=Array.from(form.querySelectorAll('input[type="file"]'));
      if(inputs.length!==1||!inputs[0].files)return null;
      const selector='[data-testid*="attachment" i],[data-testid*="file-chip" i]';
      const chips=Array.from(form.querySelectorAll(selector)).filter(n=>visible(n)&&!n.parentElement?.closest(selector));
      return {composer,form,input:inputs[0],files:Array.from(inputs[0].files),names:chips.map(n=>String(n.textContent||n.getAttribute('aria-label')||'').trim())};
    };
    const before=current();if(!before)return fail('EXACT_ATTACHMENT_COMPOSER_UNVERIFIED');
    if(expected.empty)return before.files.length===0&&before.names.length===0?{ok:true,status:'EXACT_ATTACHMENT_EMPTY'}:fail('EXACT_ATTACHMENT_FOREIGN_OR_EXISTING_STATE');
    if(before.files.length!==1||before.names.length!==1||before.names[0]!==expected.attachment.fileName)return fail('EXACT_ATTACHMENT_CHIP_OR_FILE_MISMATCH');
    const file=before.files[0];
    if(file.name!==expected.attachment.fileName||file.size!==expected.attachment.sizeBytes)return fail('EXACT_ATTACHMENT_FILE_IDENTITY_MISMATCH');
    const bytes=await file.arrayBuffer();
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
    const after=current();
    if(!after||after.composer!==before.composer||after.form!==before.form||after.input!==before.input||
       after.files.length!==1||after.files[0]!==file||JSON.stringify(after.names)!==JSON.stringify(before.names))
      return fail('EXACT_ATTACHMENT_SELECTION_CHANGED');
    if(hash!==expected.attachment.sha256||bytes.byteLength!==expected.attachment.sizeBytes)return fail('EXACT_ATTACHMENT_BYTES_MISMATCH');
    return {ok:true,status:'EXACT_ATTACHMENT_SELECTION_VERIFIED',file_name:file.name,sha256:hash,size_bytes:bytes.byteLength,
      browser_file_bytes_verified:true,composer_chip_verified:true,server_upload_verified:false,submitted:false};
  })()`;
}
export async function verifyExactAttachmentSelection(input:ExactAttachmentBinding,empty=false):Promise<Record<string,unknown>> {
  const denied={ok:false,status:"EXACT_ATTACHMENT_BINDING_UNVERIFIED",submitted:false,automatic_retry_allowed:false};
  const root=input.expectedRoot===true,identity=input.attachment;
  if(root===Boolean(input.expectedChatId)||!input.targetId||input.ports?.length!==1||
    !/^[a-f0-9]{64}$/.test(identity.sha256)||!Number.isSafeInteger(identity.sizeBytes)||identity.sizeBytes<1||identity.sizeBytes>FILE_ATTACHMENT_MAX_BYTES||
    !new RegExp("^prompt-"+identity.sha256+"[.](txt|md|markdown)$").test(identity.fileName))return denied;
  const href=root?"https://chatgpt.com/":"https://chatgpt.com/c/"+input.expectedChatId;
  const timeout=normalizeTimeout(input.timeoutMs);
  const target=await findDevToolsTargetById(input.ports,input.targetId,timeout);
  if(!target?.web_socket_debugger_url||target.url!==href||target.chat_id!==(root?null:input.expectedChatId))return denied;
  const observed=asRecord(await safeEvaluateInTarget(target.web_socket_debugger_url,buildExactAttachmentSelectionExpression(href,identity,empty),timeout,"EXACT_ATTACHMENT_PROBE_FAILED"));
  const after=await findDevToolsTargetById(input.ports,input.targetId,timeout);
  if(!after||after.url!==href||after.web_socket_debugger_url!==target.web_socket_debugger_url||after.chat_id!==target.chat_id)return denied;
  return {...observed,target_id:target.id,chat_id:target.chat_id,submitted:false,automatic_retry_allowed:false};
}
export async function attachExactPromptFile(input:ExactAttachmentBinding&{filePath:string}):Promise<Record<string,unknown>> {
  const before=await verifyExactAttachmentSelection(input,true);
  if(before.ok!==true)return {...before,mutation_attempted:false};
  const pre=await inspectComposerPreflight(input);
  if(pre.ok!==true||asRecord(pre.selected).id!==input.targetId||asRecord(pre.selected).chat_id!==(input.expectedRoot===true?null:input.expectedChatId)||
    asRecord(pre.auth_state).authenticated!==true||asRecord(pre.composer).textLength!==0||
    (input.expectedRoot===true&&pre.message_count!==0))return {ok:false,status:"EXACT_ATTACHMENT_PREFLIGHT_UNVERIFIED",mutation_attempted:false,submitted:false,automatic_retry_allowed:false};
  const attached=await attachPromptFile({...input,fileSha256:input.attachment.sha256,fileSizeBytes:input.attachment.sizeBytes,requireComposerScopedFileInput:true,exactAttachmentSelection:true});
  if(attached.ok!==true)return {ok:false,status:String(attached.status??"EXACT_ATTACHMENT_NOT_CONFIRMED"),mutation_attempted:true,submitted:false,automatic_retry_allowed:false};
  const receipt=await verifyExactAttachmentSelection(input);
  return {...receipt,mutation_attempted:true,automatic_retry_allowed:false};
}

export async function attachPromptFile(input: BrowserSessionOptions & { filePath: string; fileSha256?: string; fileSizeBytes?: number; exactAttachmentSelection?:boolean }): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const selected = await resolveTarget(input);
  const absolutePath = path.resolve(input.filePath);
  const fileName = path.basename(absolutePath);
  let localBytes:Buffer;
  try {
    const st=await stat(absolutePath);
    if(!st.isFile()||st.size<1||st.size>FILE_ATTACHMENT_MAX_BYTES)throw Error("ATTACHMENT_SIZE");
    localBytes=await readFile(absolutePath);
    if(localBytes.length!==st.size)throw Error("ATTACHMENT_DRIFT");
  }catch{return {ok:false,status:"FILE_ATTACHMENT_LOCAL_IDENTITY_UNAVAILABLE",retryable:false,mutation_attempted:false};}
  const localSha=createHash("sha256").update(localBytes).digest("hex");
  const baseState = { filePath: absolutePath, fileName, sha256: localSha, sizeBytes: localBytes.length };
  if((input.fileSha256!==undefined&&input.fileSha256!==localSha)||(input.fileSizeBytes!==undefined&&input.fileSizeBytes!==localBytes.length))
    return {ok:false,status:"FILE_ATTACHMENT_LOCAL_IDENTITY_MISMATCH",retryable:false,mutation_attempted:false,prompt_transport_state:compactTransportState({...baseState,status:"FILE_ATTACHMENT_LOCAL_IDENTITY_MISMATCH",retryable:false})};
  if (!selected.ok || !selected.target) {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_TARGET_NOT_READY", retryable: true, nextAction: "open a clean ChatGPT root target" });
    return { ...selected, ok: false, status: "CHATGPT_ATTACHMENT_TARGET_NOT_READY", prompt_transport_state: state };
  }
  const target = selected.target;
  const exactHref=input.exactAttachmentSelection===true?(input.expectedRoot===true?"https://chatgpt.com/":input.expectedChatId?"https://chatgpt.com/c/"+input.expectedChatId:null):undefined;
  if(input.exactAttachmentSelection===true&&(!exactHref||input.ports?.length!==1||target.id!==input.targetId||target.url!==exactHref))
    return {ok:false,status:"EXACT_ATTACHMENT_TARGET_MISMATCH",mutation_attempted:false,retryable:false};
  if (!target.web_socket_debugger_url) {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_WEBSOCKET_MISSING", retryable: true, nextAction: "select a ChatGPT target with a DevTools websocket" });
    return { ok: false, status: "CHATGPT_ATTACHMENT_WEBSOCKET_MISSING", selected: compactChatGptTarget(target), prompt_transport_state: state };
  }

  const cleanup = await cleanupStalePromptAttachments(target.web_socket_debugger_url, fileName, Math.min(timeoutMs, 2500));
  const cleanupRecord = asRecord(cleanup);
  if (cleanupRecord.status === "FILE_ATTACHMENT_STALE_PROMPT_FILES_CLEANUP_PARTIAL" || cleanupRecord.status === "FILE_ATTACHMENT_STALE_PROMPT_FILES_CLEANUP_FAILED") {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_MULTIPLE_PROMPT_FILES_VISIBLE", attached: false, confirmed: false, retryable: true, nextAction: "open a fresh ChatGPT root or manually remove stale prompt attachment chips", cleanup: cleanupRecord });
    return { ok: false, status: "CHATGPT_PROMPT_ATTACHMENT_MULTIPLE_PROMPT_FILES_VISIBLE", selected: compactChatGptTarget(target), cleanup: cleanupRecord, input_discovery: { cleanup: cleanupRecord }, prompt_transport_state: state };
  }

  const duplicate = await safeEvaluateInTarget(target.web_socket_debugger_url, buildAttachmentComposerStateExpression(fileName, localSha), Math.min(timeoutMs, 1000), "CHATGPT_ATTACHMENT_DUPLICATE_PROBE_FAILED");
  const duplicateRecord = asRecord(duplicate);
  if (duplicateRecord.multiple_prompt_files_visible === true) {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_MULTIPLE_PROMPT_FILES_VISIBLE", attached: true, confirmed: false, retryable: true, nextAction: "open a fresh ChatGPT root or manually remove stale prompt attachment chips", cleanup: cleanupRecord });
    return { ok: false, status: "CHATGPT_PROMPT_ATTACHMENT_MULTIPLE_PROMPT_FILES_VISIBLE", selected: compactChatGptTarget(target), cleanup: cleanupRecord, input_discovery: { cleanup: cleanupRecord }, prompt_transport_state: state, duplicate_probe: duplicate };
  }
  if (duplicateRecord.duplicate === true && duplicateRecord.upload_error !== true) {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_CONFIRMED", attached: true, confirmed: true, retryable: false, nextAction: "submit prompt", cleanup: cleanupRecord });
    return { ok: true, status: "CHATGPT_PROMPT_ATTACHMENT_ALREADY_CONFIRMED", selected: compactChatGptTarget(target), cleanup: cleanupRecord, prompt_transport_state: state, duplicate_probe: duplicate };
  }
  if (duplicateRecord.upload_error === true) {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_UPLOAD_ERROR_VISIBLE", retryable: true, nextAction: "clear visible upload error and retry", cleanup: cleanupRecord });
    return { ok: false, status: "CHATGPT_ATTACHMENT_UPLOAD_ERROR_VISIBLE", selected: compactChatGptTarget(target), cleanup: cleanupRecord, prompt_transport_state: state, duplicate_probe: duplicate };
  }

  const probe = await safeEvaluateInTarget(target.web_socket_debugger_url, buildFileInputProbeExpression(), Math.min(timeoutMs, 2000), "CHATGPT_ATTACHMENT_INPUT_PROBE_FAILED");
  let browserPath: string;
  try {
    browserPath = await resolveBrowserUploadPath(absolutePath);
  } catch {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_BROWSER_PATH_UNAVAILABLE", attached: false, confirmed: false, retryable: false, nextAction: "restore shared artifact visibility for the browser" });
    return { ok: false, status: "CHATGPT_ATTACHMENT_BROWSER_PATH_UNAVAILABLE", prompt_transport_state: state };
  }
  try {
    const again=await readFile(absolutePath);
    if(again.length!==localBytes.length||createHash("sha256").update(again).digest("hex")!==localSha)throw Error("ATTACHMENT_DRIFT");
  }catch{return {ok:false,status:"FILE_ATTACHMENT_LOCAL_IDENTITY_CHANGED",retryable:false,mutation_attempted:false};}
  const inputSession = await setFileInputFilesInDomSession(target.web_socket_debugger_url, browserPath, timeoutMs, input.requireComposerScopedFileInput === true,exactHref??undefined);
  const inputDiscovery = { probe, cleanup: cleanupRecord, ...asRecord(inputSession.input_discovery) };
  if (inputSession.status === "CHATGPT_ATTACHMENT_DOM_ENABLE_FAILED") {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_INPUT_NOT_READY", retryable: true, nextAction: "retry after DOM domain is enabled" });
    return { ok: false, status: "CHATGPT_ATTACHMENT_INPUT_NOT_READY", selected: compactChatGptTarget(target), input_discovery: inputDiscovery, prompt_transport_state: state };
  }
  if (inputSession.status === "CHATGPT_ATTACHMENT_INPUT_OBJECT_ID_MISSING") {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_INPUT_NOT_READY", retryable: true, nextAction: "retry after file input is available" });
    return { ok: false, status: "CHATGPT_ATTACHMENT_INPUT_OBJECT_ID_MISSING", selected: compactChatGptTarget(target), file_path: absolutePath, input_discovery: inputDiscovery, prompt_transport_state: state };
  }
  if (inputSession.status === "CHATGPT_ATTACHMENT_SOURCE_PICKER_OPENED") {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_SOURCE_PICKER_OPENED", attached: false, confirmed: false, retryable: false, nextAction: "classify and close the recent-chat/source picker before using a verified upload-file control" });
    return { ok: false, status: "CHATGPT_ATTACHMENT_SOURCE_PICKER_OPENED", selected: compactChatGptTarget(target), file_path: absolutePath, input_discovery: inputDiscovery, prompt_transport_state: state };
  }
  const setFiles = asRecord(inputSession.set_files);
  if (setFiles.ok !== true) {
    const state = compactTransportState({ ...baseState, status: "FILE_ATTACHMENT_SET_FILES_FAILED", retryable: true, nextAction: "retry DOM.setFileInputFiles" });
    return { ok: false, status: "CHATGPT_ATTACHMENT_SET_FILES_FAILED", selected: compactChatGptTarget(target), file_path: absolutePath, file_name: fileName, input_discovery: inputDiscovery, set_files: setFiles, prompt_transport_state: state };
  }
  let confirmation = await waitForAttachmentConfirmation(target.web_socket_debugger_url, fileName, localSha, Math.min(Math.max(timeoutMs, 3000), 15000));
  const confirmationSamples: Array<Record<string, unknown>> = [confirmation];
  if (confirmation.ok === true) {
    for (let stableSample = 1; stableSample < 3; stableSample++) {
      await delay(750);
      const repeated = await waitForAttachmentConfirmation(target.web_socket_debugger_url, fileName, localSha, Math.min(Math.max(timeoutMs, 3000), 5000));
      confirmationSamples.push(repeated);
      confirmation = repeated;
      if (repeated.ok !== true) break;
    }
  }
  confirmation = {
    ...confirmation,
    ok: confirmationSamples.length === 3 && confirmationSamples.every((sample) => sample.ok === true),
    stable_samples: confirmationSamples.filter((sample) => sample.ok === true).length,
    required_stable_samples: 3,
    settle_quiet_ms: 1500,
    samples: confirmationSamples,
  };
  const confirmed = asRecord(confirmation).ok === true;
  const uploadError = asRecord(confirmation).upload_error === true;
  const multiplePromptFiles = asRecord(confirmation).multiple_prompt_files_visible === true;
  const state = compactTransportState({
    ...baseState,
    status: multiplePromptFiles ? "FILE_ATTACHMENT_MULTIPLE_PROMPT_FILES_VISIBLE" : (confirmed ? "FILE_ATTACHMENT_CONFIRMED" : (uploadError ? "FILE_ATTACHMENT_UPLOAD_ERROR_VISIBLE" : "FILE_ATTACHMENT_NOT_CONFIRMED")),
    attached: true,
    confirmed: confirmed && !multiplePromptFiles,
    retryable: multiplePromptFiles || !confirmed,
    nextAction: multiplePromptFiles ? "cleanup dirty root before attaching prompt file" : (confirmed ? "submit prompt" : (uploadError ? "clear visible upload error and retry" : "retry attachment or inspect ChatGPT DOM")),
    cleanup: cleanupRecord,
  });
  return { ok: confirmed && !multiplePromptFiles, status: multiplePromptFiles ? "CHATGPT_PROMPT_ATTACHMENT_MULTIPLE_PROMPT_FILES_VISIBLE" : (confirmed ? "CHATGPT_PROMPT_ATTACHMENT_READY" : (uploadError ? "CHATGPT_PROMPT_ATTACHMENT_UPLOAD_ERROR" : "CHATGPT_PROMPT_ATTACHMENT_NOT_CONFIRMED")), selected: compactChatGptTarget(target), file_path: absolutePath, file_name: fileName, cleanup: cleanupRecord, input_discovery: inputDiscovery, set_files: setFiles, confirmation, prompt_transport_state: state };
}

export async function traceChatGptRenameNetwork(input: BrowserSessionOptions = {}): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const durationMs = typeof input.durationMs === "number" && Number.isFinite(input.durationMs) ? Math.min(Math.max(Math.trunc(input.durationMs), 1000), 120000) : 30000;
  const inventory = await inventoryChatGptTargets(input);
  const records = uniqueTargetRecords([...asArrayRecords(inventory.chat_targets), ...asArrayRecords(inventory.targets), ...asArrayRecords(inventory.auth_login_settings_targets)]);
  const selectedRecord = input.targetId ? records.find((target) => asString(target.id) === input.targetId) : (input.chatId ? records.find((target) => asString(target.chat_id) === input.chatId) : records.find((target) => Boolean(asString(target.chat_id))));
  const traceRecords = input.targetId || input.chatId ? (selectedRecord ? [selectedRecord] : []) : records;
  if (traceRecords.length === 0) return { ok: false, status: "CHATGPT_RENAME_TRACE_TARGET_NOT_READY", inventory_summary: summarizeInventory(inventory) };
  const targets = (await Promise.all(traceRecords.map(async (record) => {
    const id = asString(record.id);
    if (!id) return null;
    return await findDevToolsTargetById(defaultChatGptPorts(input.ports), id, timeoutMs);
  }))).filter(isChatGptTarget).filter((target) => Boolean(target.web_socket_debugger_url));
  if (targets.length === 0) return { ok: false, status: "CHATGPT_RENAME_TRACE_WEBSOCKET_MISSING", selected_record: selectedRecord ?? null, inventory_summary: summarizeInventory(inventory), trace_target_count: 0 };
  const traces = await Promise.all(targets.map(async (target) => ({ target: compactChatGptTarget(target), trace: await traceNetworkInTarget(target.web_socket_debugger_url ?? "", durationMs, timeoutMs) })));
  const eventCount = traces.reduce((sum, item) => sum + numberOrZero(asRecord(item.trace).event_count), 0);
  const rawEventCount = traces.reduce((sum, item) => sum + numberOrZero(asRecord(item.trace).raw_event_count), 0);
  return { ok: true, status: "CHATGPT_RENAME_NETWORK_TRACE_DONE", selected: selectedRecord ?? null, duration_ms: durationMs, inventory_summary: summarizeInventory(inventory), trace_target_count: targets.length, event_count: eventCount, raw_event_count: rawEventCount, traces };
}

export async function renameLatestConversation(input: BrowserSessionOptions & { title: string }): Promise<Record<string, unknown>> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const desiredTitle = String(input.title || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (!desiredTitle) return { ok: false, status: "CHATGPT_RENAME_TITLE_REQUIRED" };
  const inventory = await inventoryChatGptTargets(input);
  const records = uniqueTargetRecords([
    ...asArrayRecords(inventory.chat_targets),
    ...asArrayRecords(inventory.root_targets),
    ...asArrayRecords(inventory.targets),
    ...asArrayRecords(inventory.empty_home_targets),
  ]);
  const selectedRecord = records.find((target) => Boolean(asString(target.chat_id))) ?? records.find((target) => isChatGptRootUrl(asString(target.url) ?? "")) ?? records[0] ?? null;
  const selectedId = asString(selectedRecord?.id);
  if (!selectedId) return { ok: false, status: "CHATGPT_RENAME_TARGET_NOT_READY", inventory_summary: summarizeInventory(inventory) };
  const selected = await findDevToolsTargetById(defaultChatGptPorts(input.ports), selectedId, timeoutMs);
  if (!selected) return { ok: false, status: "CHATGPT_RENAME_TARGET_NOT_FOUND", selected_record: selectedRecord, inventory_summary: summarizeInventory(inventory) };
  if (!selected.web_socket_debugger_url) return { ok: false, status: "CHATGPT_RENAME_TARGET_WEBSOCKET_MISSING", selected: compactChatGptTarget(selected), inventory_summary: summarizeInventory(inventory) };
  const result = await safeEvaluateInTarget(selected.web_socket_debugger_url, buildRenameLatestConversationExpression(desiredTitle, asString((selected as unknown as Record<string, unknown>).chat_id)), Math.max(timeoutMs, 60000), "CHATGPT_RENAME_EVALUATION_FAILED");
  const record = asRecord(result);
  const patchConfirmation = record.ok === true ? await confirmChatGptRenamePatch(selected, desiredTitle, Math.min(Math.max(timeoutMs, 3000), 10000)) : null;
  const confirmation = record.ok === true ? await confirmChatGptTitle(selected, desiredTitle, Math.min(Math.max(timeoutMs, 3000), 10000)) : null;
  const backendConfirmation = record.ok === true ? await confirmChatGptBackendTitle(selected, desiredTitle, Math.min(Math.max(timeoutMs, 3000), 10000)) : null;
  const refreshConfirmation = record.ok === true ? await refreshChatGptTitleState(selected, desiredTitle, Math.min(Math.max(timeoutMs, 3000), 15000)) : null;
  const confirmationRecord = asRecord(confirmation);
  const backendRecord = asRecord(backendConfirmation);
  const patchRecord = asRecord(patchConfirmation);
  const refreshRecord = asRecord(refreshConfirmation);
  const refreshAfterRecord = asRecord(refreshRecord.after_confirmation);
  const exactBeforeFallback = confirmationRecord.status === "CHAT_TITLE_CONFIRMED_EXACT" || backendRecord.status === "CHAT_BACKEND_TITLE_CONFIRMED" || refreshAfterRecord.status === "CHAT_TITLE_CONFIRMED_EXACT";
  const uiFallback = record.ok === true && !exactBeforeFallback ? await attemptChatGptSidebarUiRename(selected, desiredTitle, Math.min(Math.max(timeoutMs, 5000), 20000)) : null;
  const uiFallbackRecord = asRecord(uiFallback);
  const uiFallbackRefreshRecord = asRecord(uiFallbackRecord.refresh_confirmation);
  const uiFallbackAfterRecord = asRecord(uiFallbackRefreshRecord.after_confirmation);
  const exactConfirmed = exactBeforeFallback || uiFallbackAfterRecord.status === "CHAT_TITLE_CONFIRMED_EXACT";
  const visibleOnly = confirmationRecord.status === "CHAT_TITLE_CONFIRMED_VISIBLE" || refreshAfterRecord.status === "CHAT_TITLE_CONFIRMED_VISIBLE" || uiFallbackAfterRecord.status === "CHAT_TITLE_CONFIRMED_VISIBLE";
  const patchUnconfirmed = patchRecord.status === "CHAT_TITLE_RENAME_PATCH_FAILED" || patchRecord.status === "CHAT_TITLE_RENAME_PATCH_ABORTED" || patchRecord.status === "CHAT_TITLE_RENAME_PATCH_ERROR";
  const refreshSyncedDifferent = refreshRecord.status === "CHAT_TITLE_REFRESH_SYNCED_DIFFERENT_CANONICAL_TITLE" || uiFallbackRefreshRecord.status === "CHAT_TITLE_REFRESH_SYNCED_DIFFERENT_CANONICAL_TITLE";
  const refreshAttempted = refreshRecord.status === "CHAT_TITLE_REFRESH_SYNC_DONE" || refreshRecord.status === "CHAT_TITLE_REFRESH_SYNC_NOT_CONFIRMED" || refreshSyncedDifferent;
  const uiFallbackAttempted = uiFallbackRecord.status === "CHAT_TITLE_UI_RENAME_CONFIRMED" || uiFallbackRecord.status === "CHAT_TITLE_UI_RENAME_NOT_CONFIRMED";
  return { ok: exactConfirmed, status: exactConfirmed ? "CHATGPT_RENAME_CONFIRMED" : (refreshSyncedDifferent ? "CHATGPT_RENAME_SYNCED_DIFFERENT_CANONICAL_TITLE" : (patchUnconfirmed ? (uiFallbackAttempted ? "CHATGPT_RENAME_PATCH_UNCONFIRMED_AFTER_UI_FALLBACK" : (refreshAttempted ? "CHATGPT_RENAME_PATCH_UNCONFIRMED_AFTER_REFRESH" : "CHATGPT_RENAME_PATCH_UNCONFIRMED")) : (visibleOnly ? "CHATGPT_RENAME_VISIBLE_ONLY" : (record.ok === true ? "CHATGPT_RENAME_UNCONFIRMED" : "CHATGPT_RENAME_FAILED")))), desired_title: desiredTitle, selected: compactChatGptTarget(selected), inventory_summary: summarizeInventory(inventory), rename: result, patch_confirmation: patchConfirmation, confirmation, backend_confirmation: backendConfirmation, refresh_confirmation: refreshConfirmation, ui_fallback: uiFallback };
}

async function confirmChatGptRenamePatch(target: ChatGptTarget, desiredTitle: string, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, status: "CHAT_TITLE_RENAME_PATCH_WEBSOCKET_MISSING" };
  const chatId = target.chat_id;
  if (!chatId) return { ok: false, status: "CHAT_TITLE_RENAME_PATCH_CHAT_ID_MISSING" };
  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 1000), 10000);
  let last: Record<string, unknown> | null = null;
  while (Date.now() <= deadline) {
    const value = await safeEvaluateInTarget(target.web_socket_debugger_url, buildRenamePatchStateExpression(chatId, desiredTitle), Math.min(timeoutMs, 1000), "CHAT_TITLE_RENAME_PATCH_EVALUATION_FAILED");
    last = asRecord(value);
    if (last.status === "CHAT_TITLE_RENAME_PATCH_SUCCEEDED" || last.status === "CHAT_TITLE_RENAME_PATCH_FAILED" || last.status === "CHAT_TITLE_RENAME_PATCH_ABORTED" || last.status === "CHAT_TITLE_RENAME_PATCH_ERROR") return last;
    await delay(250);
  }
  return last ?? { ok: false, status: "CHAT_TITLE_RENAME_PATCH_TIMEOUT", chat_id: chatId, desired_title: desiredTitle };
}

async function refreshChatGptTitleState(target: ChatGptTarget, desiredTitle: string, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, status: "CHAT_TITLE_REFRESH_SYNC_WEBSOCKET_MISSING" };
  const before = await safeEvaluateInTarget(target.web_socket_debugger_url, buildTitleConfirmationExpression(desiredTitle), Math.min(timeoutMs, 1000), "CHAT_TITLE_REFRESH_BEFORE_EVALUATION_FAILED");
  const reload = await safeSendDevToolsCommand(target.web_socket_debugger_url, "Page.reload", { ignoreCache: true }, Math.min(Math.max(timeoutMs, 3000), 10000), "CHAT_TITLE_REFRESH_RELOAD_FAILED");
  await delay(1500);
  const after = await confirmChatGptTitle(target, desiredTitle, Math.min(Math.max(timeoutMs, 3000), 15000));
  const beforeRecord = asRecord(before);
  const afterRecord = asRecord(after);
  const beforeTitle = extractCanonicalConfirmedTitle(beforeRecord, desiredTitle);
  const afterTitle = extractCanonicalConfirmedTitle(afterRecord, desiredTitle);
  const confirmed = afterRecord.status === "CHAT_TITLE_CONFIRMED_EXACT";
  const canonicalTitleChanged = Boolean(beforeTitle && afterTitle && beforeTitle !== afterTitle);
  const syncedDifferentCanonicalTitle = !confirmed && canonicalTitleChanged;
  return { ok: confirmed, status: confirmed ? "CHAT_TITLE_REFRESH_SYNC_DONE" : (syncedDifferentCanonicalTitle ? "CHAT_TITLE_REFRESH_SYNCED_DIFFERENT_CANONICAL_TITLE" : "CHAT_TITLE_REFRESH_SYNC_NOT_CONFIRMED"), canonical_title_before: beforeTitle, canonical_title_after: afterTitle, canonical_title_changed: canonicalTitleChanged, before_confirmation: before, reload, after_confirmation: after };
}

export async function attemptChatGptSidebarUiRename(target: ChatGptTarget, desiredTitle: string, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, status: "CHAT_TITLE_UI_RENAME_WEBSOCKET_MISSING" };
  const chatId = target.chat_id;
  if (!chatId) return { ok: false, status: "CHAT_TITLE_UI_RENAME_CHAT_ID_MISSING" };
  const attempt = await safeEvaluateInTarget(target.web_socket_debugger_url, buildSidebarUiRenameExpression(chatId, desiredTitle), 1500, "CHAT_TITLE_UI_RENAME_START_EVALUATION_FAILED");
  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 5000), 15000);
  let uiState: Record<string, unknown> | null = null;
  while (Date.now() <= deadline) {
    const value = await safeEvaluateInTarget(target.web_socket_debugger_url, buildSidebarUiRenameStateExpression(chatId, desiredTitle), 1000, "CHAT_TITLE_UI_RENAME_STATE_EVALUATION_FAILED");
    uiState = asRecord(value);
    if (String(uiState.status ?? "").startsWith("CHAT_TITLE_UI_RENAME_FINISHED") || String(uiState.status ?? "").startsWith("CHAT_TITLE_UI_RENAME_FAILED")) break;
    await delay(300);
  }
  await delay(1000);
  const refreshConfirmation = await refreshChatGptTitleState(target, desiredTitle, Math.min(Math.max(timeoutMs, 5000), 20000));
  const refreshAfterRecord = asRecord(asRecord(refreshConfirmation).after_confirmation);
  const confirmed = refreshAfterRecord.status === "CHAT_TITLE_CONFIRMED_EXACT";
  return { ok: confirmed, status: confirmed ? "CHAT_TITLE_UI_RENAME_CONFIRMED" : "CHAT_TITLE_UI_RENAME_NOT_CONFIRMED", chat_id: chatId, desired_title: desiredTitle, attempt, ui_state: uiState, refresh_confirmation: refreshConfirmation };
}

async function confirmChatGptBackendTitle(target: ChatGptTarget, desiredTitle: string, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, status: "CHAT_BACKEND_CONFIRM_WEBSOCKET_MISSING" };
  const chatId = target.chat_id;
  if (!chatId) return { ok: false, status: "CHAT_BACKEND_CONFIRM_CHAT_ID_MISSING" };
  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 1000), 10000);
  let last: Record<string, unknown> | null = null;
  while (Date.now() <= deadline) {
    const value = await safeEvaluateInTarget(target.web_socket_debugger_url, buildBackendTitleConfirmationExpression(chatId, desiredTitle), Math.min(Math.max(timeoutMs, 3000), 5000), "CHAT_BACKEND_CONFIRM_EVALUATION_FAILED");
    last = asRecord(value);
    if (last.ok === true) return last;
    await delay(500);
  }
  return last ?? { ok: false, status: "CHAT_BACKEND_CONFIRM_TIMEOUT", chat_id: chatId, desired_title: desiredTitle };
}

async function confirmChatGptTitle(target: ChatGptTarget, desiredTitle: string, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, status: "CHAT_TITLE_CONFIRM_WEBSOCKET_MISSING" };
  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 1000), 10000);
  let last: Record<string, unknown> | null = null;
  while (Date.now() <= deadline) {
    const value = await safeEvaluateInTarget(target.web_socket_debugger_url, buildTitleConfirmationExpression(desiredTitle), Math.min(timeoutMs, 1000), "CHAT_TITLE_CONFIRM_EVALUATION_FAILED");
    const record = asRecord(value);
    last = record;
    if (record.ok === true) return record;
    await delay(250);
  }
  return last ?? { ok: false, status: "CHAT_TITLE_CONFIRM_TIMEOUT", desired_title: desiredTitle };
}

export async function captureMessages(input: BrowserSessionOptions & { maxMessages?: number; requireChatId?: boolean } = {}): Promise<Record<string, unknown>> {
  const selected = await resolveTarget(input);
  if (!selected.ok || !selected.target) return { ...selected, ok: false, messages: [], message_count: 0, user_message_count: 0, assistant_message_count: 0 };
  const target = selected.target;
  if (input.requireChatId === true && target.chat_id === null) return { ok: false, status: "NEED_CHAT_ID", selected: compactChatGptTarget(target), messages: [], message_count: 0, user_message_count: 0, assistant_message_count: 0 };
  if (!target.web_socket_debugger_url) return { ok: false, status: "NEED_DEVTOOLS_WEBSOCKET", selected: compactChatGptTarget(target), messages: [], message_count: 0, user_message_count: 0, assistant_message_count: 0 };
  const raw = await safeEvaluateInTarget(target.web_socket_debugger_url, buildCaptureMessagesExpression(input.maxMessages ?? 50), Math.min(normalizeTimeout(input.timeoutMs), 2000), "MESSAGE_CAPTURE_EVALUATION_FAILED");
  const record = asRecord(raw);
  return {
    ok: record.ok === true && !(target.chat_id !== null && numberOrZero(record.message_count)===0),
    status: record.ok===true ? (target.chat_id!==null&&numberOrZero(record.message_count)===0?"CAPTURE_LAYOUT_UNSUPPORTED_OR_EMPTY":"MESSAGES_CAPTURED") : String(record.status ?? "MESSAGE_CAPTURE_FAILED"),
    selected: compactChatGptTarget(target),
    messages: Array.isArray(record.messages) ? record.messages : [],
    message_count: numberOrZero(record.message_count),
    user_message_count: numberOrZero(record.user_message_count),
    assistant_message_count: numberOrZero(record.assistant_message_count),
    href: record.href ?? target.url ?? null,
    title: record.title ?? target.title ?? null,
  };
}

function buildWarmthRepairSkipped(status: string, beforeWarmth: Record<string, unknown>, reason: string): Record<string, unknown> {
  return {
    ok: false,
    status,
    before_warmth: beforeWarmth,
    repair_action: "skip",
    repair_skip_reason: reason,
    keep_target_id: null,
    prune_result: null,
    after_warmth: beforeWarmth,
  };
}

function buildSendOutcome(input: {
  ok: boolean;
  status: string;
  selected?: Record<string, unknown>;
  inventory?: Record<string, unknown>;
  preflight?: Record<string, unknown>;
  authStatus?: Record<string, unknown>;
  draft?: Record<string, unknown>;
  submitted?: Record<string, unknown>;
  messages?: Record<string, unknown>;
  attachment?: Record<string, unknown>;
  promptTransport?: PromptTransport;
  promptTransportState?: Record<string, unknown>;
  resolved?: ChatGptTarget | null;
  timeoutMs: number;
  startedAt: string;
  beforeUrl?: string | null;
  afterUrl?: string | null;
  chatId?: string | null;
  submittedFlag?: boolean;
  nextAction?: string | null;
  retrySafe?: boolean;
}): Record<string, unknown> {
  const selectedRecord = asRecord(input.selected);
  const target = asRecord(selectedRecord.target);
  const selectedTarget = asRecord(selectedRecord.selected_target);
  const preflight = asRecord(input.preflight);
  const authStatus = asRecord(input.authStatus);
  const draft = asRecord(input.draft);
  const submitted = asRecord(input.submitted);
  const postSubmit = asRecord(submitted.post_submit);
  const messages = asRecord(input.messages);
  const endedAt = new Date().toISOString();
  const targetId = asString(target.id) ?? asString(selectedTarget.id) ?? asString(preflight.target_id) ?? asString(draft.target_id) ?? null;
  const port = Number(target.port ?? selectedTarget.port ?? preflight.port ?? draft.port ?? 0) || null;
  const afterUrl = input.afterUrl ?? asString(postSubmit.href) ?? asString(messages.href) ?? null;
  return {
    ok: input.ok,
    status: input.status,
    prompt_transport: input.promptTransport ?? "INLINE_TEXT",
    transport_mode: input.promptTransport ?? "INLINE_TEXT",
    prompt_transport_state: input.promptTransportState ?? (input.promptTransport === "FILE_ATTACHMENT" ? asRecord(asRecord(input.attachment).prompt_transport_state) : null),
    target_id: targetId,
    port,
    before_url: input.beforeUrl ?? asString(target.url) ?? asString(selectedTarget.url) ?? null,
    after_url: afterUrl,
    chat_id: input.chatId ?? (afterUrl ? extractChatGptChatId(afterUrl) : null),
    submitted: input.submittedFlag ?? (asRecord(input.submitted).submitted === true),
    // Defaults to true (safe to retry) because every early-return path in sendPrompt that reaches
    // buildSendOutcome without passing retrySafe explicitly is, by construction, a path where the
    // actual browser click never happened yet (target not ready, draft blocked, auth required, etc.).
    // Only the final return after submitDraft actually runs passes this explicitly, using
    // submitDraft's own retry_safe verdict - see ChatGptPromptSubmit.ts.
    retry_safe: input.retrySafe ?? true,
    nextAction: input.nextAction ?? null,
    auth_state: authStatus.auth_state ?? null,
    composer_text_length_before: numberOrNull(asRecord(preflight.composer).textLength),
    composer_text_length_after: numberOrNull(postSubmit.composer_text_length),
    draft_verification: draft.draft_verification ?? null,
    user_message_count: numberOrZero(messages.user_message_count ?? postSubmit.user_message_count),
    assistant_message_count: numberOrZero(messages.assistant_message_count ?? postSubmit.assistant_message_count),
    message_count: numberOrZero(messages.message_count ?? postSubmit.message_count),
    overlay: preflight.overlay ?? null,
    rate_limit: preflight.rate_limit ?? null,
    submit_control: preflight.send_control ?? preflight.sendControl ?? null,
    post_submit: submitted.post_submit ?? null,
    selected_target: selectedTarget.id ? selectedTarget : (target.id ? compactChatGptTarget(target as ChatGptTarget) : null),
    inventory_summary: summarizeInventory(input.inventory ?? asRecord(selectedRecord.inventory_summary)),
    candidate_rejections: selectedRecord.candidate_rejections ?? [],
    target_selection: input.selected ?? null,
    timestamps: { started_at: input.startedAt, ended_at: endedAt },
    timeout_ms: input.timeoutMs,
    preflight: input.preflight ?? null,
    auth_status: input.authStatus ?? null,
    draft: input.draft ?? null,
    submit_result: input.submitted ?? null,
    attachment: input.attachment ?? null,
    messages: input.messages ?? null,
    resolved: input.resolved ? compactChatGptTarget(input.resolved) : null,
  };
}

function normalizeTarget(port: number, target: BrowserDebugTarget): ChatGptTarget | null {
  const url = typeof target.url === "string" ? target.url : "";
  if (target.type !== "page" || !isChatGptUrl(url)) return null;
  return { ...target, port, chat_id: extractChatGptChatId(url), web_socket_debugger_url: target.webSocketDebuggerUrl ?? null };
}

function isChatGptUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    return host === "chatgpt.com" || host.endsWith(".chatgpt.com") || host === "chat.openai.com";
  } catch {
    return false;
  }
}

function isChatGptRootUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.searchParams.get("temporary-chat") === "true") return false;
    return isChatGptUrl(rawUrl) && (url.pathname === "/" || url.pathname === "") && !extractChatGptChatId(rawUrl) && !isAuthLoginSettingsTarget(rawUrl);
  } catch {
    return false;
  }
}

function isExactRootTargetRecord(value: Record<string, unknown>): boolean {
  return value.type === "page"
    && asString(value.url) === "https://chatgpt.com/"
    && (value.chat_id === null || typeof value.chat_id === "undefined")
    && (typeof value.id === "string" && value.id.length > 0);
}

function compactTargetRecord(value: Record<string, unknown>): Record<string, unknown> {
  return {
    port: value.port ?? null,
    id: value.id ?? null,
    type: value.type ?? null,
    title: value.title ?? null,
    url: value.url ?? null,
    chat_id: value.chat_id ?? null,
    has_web_socket_debugger_url: value.has_web_socket_debugger_url ?? Boolean(value.web_socket_debugger_url ?? value.webSocketDebuggerUrl),
  };
}

function extractPruneCandidateRecords(inventory: Record<string, unknown>): Array<Record<string, unknown>> {
  return uniqueTargetRecords([
    ...asArrayRecords(inventory.empty_home_targets),
    ...asArrayRecords(inventory.root_targets),
    ...asArrayRecords(inventory.chat_targets),
    ...asArrayRecords(inventory.auth_login_settings_targets),
    ...asArrayRecords(inventory.targets),
  ]);
}

function uniqueTargetRecords(targets: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  const seen = new Set<string>();
  const unique: Array<Record<string, unknown>> = [];
  for (const target of targets) {
    const id = asString(target.id);
    const port = numberOrNull(target.port);
    const key = `${port ?? "null"}:${id ?? ""}`;
    if (!id || seen.has(key)) continue;
    seen.add(key);
    unique.push(target);
  }
  return unique;
}

function stableSortTargets(targets: Array<Record<string, unknown>>): Array<Record<string, unknown>> {
  return [...targets].sort((a, b) => {
    const portDelta = (numberOrNull(a.port) ?? 0) - (numberOrNull(b.port) ?? 0);
    if (portDelta !== 0) return portDelta;
    return String(asString(a.id) ?? "").localeCompare(String(asString(b.id) ?? ""));
  });
}

function isAuthLoginSettingsTarget(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    const text = `${url.pathname}${url.hash}`.toLowerCase();
    return text.includes("auth") || text.includes("login") || text.includes("settings") || text.includes("oauth");
  } catch {
    return false;
  }
}

function summarizeInventory(inventory: Record<string, unknown>): Record<string, unknown> {
  return {
    total_targets: numberOrZero(inventory.total_targets ?? inventory.total_chatgpt_targets),
    root_target_count: numberOrZero(inventory.root_target_count ?? inventory.empty_home_count),
    chat_target_count: numberOrZero(inventory.chat_target_count),
    auth_login_settings_target_count: numberOrZero(inventory.auth_login_settings_target_count),
    duplicate_chat_id_count: numberOrZero(inventory.duplicate_chat_id_count),
    selected_target_candidates: inventory.selected_target_candidates ?? inventory.root_targets ?? [],
  };
}

function extractInventoryTargets(inventory: Record<string, unknown>): ChatGptTarget[] {
  const fullHome = Array.isArray(inventory.empty_home_targets) ? inventory.empty_home_targets.filter(isChatGptTarget) : [];
  const compactTargets = Array.isArray(inventory.targets) ? inventory.targets : [];
  const fullTargets = compactTargets.filter(isChatGptTarget);
  return [...fullHome, ...fullTargets].filter((target, index, all) => all.findIndex((item) => item.id === target.id && item.port === target.port) === index);
}

function isChatGptTarget(value: unknown): value is ChatGptTarget {
  return typeof value === "object" && value !== null && typeof (value as { port?: unknown }).port === "number";
}

async function resolveTarget(input: BrowserSessionOptions = {}): Promise<{ ok: boolean; status: string; target: ChatGptTarget | null; inventory_summary?: Record<string, unknown>; candidate_rejections?: unknown; selected_target_candidates?: unknown }> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  if (input.targetId) {
    const target = await findDevToolsTargetById(defaultChatGptPorts(input.ports), input.targetId, timeoutMs);
    if (!target) return { ok: false, status: "TARGET_ID_NOT_FOUND", target: null };
    return { ok: true, status: "TARGET_SELECTED", target };
  }
  if (input.chatId) {
    const target = await findBestChatGptTargetForChatId(defaultChatGptPorts(input.ports), input.chatId, timeoutMs);
    if (!target) return { ok: false, status: "CHAT_ID_TARGET_NOT_FOUND", target: null };
    return { ok: true, status: "TARGET_SELECTED", target };
  }
  const selected = await selectCleanChatGptRootTarget(input);
  return {
    ok: selected.ok === true,
    status: String(selected.status ?? "TARGET_SELECTION_FAILED"),
    target: isChatGptTarget(selected.target) ? selected.target : null,
    inventory_summary: asRecord(selected.inventory_summary),
    candidate_rejections: selected.candidate_rejections,
    selected_target_candidates: selected.selected_target_candidates,
  };
}

async function readInputSnapshot(target: ChatGptTarget, timeoutMs?: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, status: "NEED_DEVTOOLS_WEBSOCKET" };
  return asRecord(await safeEvaluateInTarget(target.web_socket_debugger_url, buildInputSnapshotExpression(), Math.min(normalizeTimeout(timeoutMs), 1000), "INPUT_SNAPSHOT_EVALUATION_FAILED"));
}

async function resolveTargetForInspection(input: BrowserSessionOptions = {}): Promise<{ ok: boolean; status: string; target: ChatGptTarget | null }> {
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  if (input.targetId) {
    const target = await findDevToolsTargetById(defaultChatGptPorts(input.ports), input.targetId, timeoutMs);
    if (!target) return { ok: false, status: "TARGET_ID_NOT_FOUND", target: null };
    return { ok: true, status: "TARGET_SELECTED_FOR_INSPECTION", target };
  }
  if (input.chatId) {
    const target = await findBestChatGptTargetForChatId(defaultChatGptPorts(input.ports), input.chatId, timeoutMs);
    if (!target) return { ok: false, status: "CHAT_ID_TARGET_NOT_FOUND", target: null };
    return { ok: true, status: "TARGET_SELECTED_FOR_INSPECTION", target };
  }
  return { ok: false, status: "TARGET_SELECTOR_REQUIRED", target: null };
}

export async function inspectChatGptTargetCloseSafety(input: BrowserSessionOptions & { targetId: string }): Promise<Record<string, unknown>> {
  const selected = await resolveTargetForInspection(input);
  if (!selected.ok || !selected.target) return { ...selected, ok: false, safe_to_close: false, status: String(selected.status ?? "TARGET_NOT_READY") };
  const target = selected.target;
  if (!target.web_socket_debugger_url) return { ok: false, safe_to_close: false, status: "TARGET_WEBSOCKET_MISSING", selected: compactChatGptTarget(target) };
  const timeoutMs = Math.min(Math.max(normalizeTimeout(input.timeoutMs), 500), 5000);
  const probe = asRecord(await safeEvaluateInTarget(
    target.web_socket_debugger_url,
    `(() => {
      const editable = (node) => Boolean(node && (node.matches?.('textarea') || node.getAttribute?.('contenteditable') === 'true'));
      const visible = (node) => {
        if (!node || !(node instanceof Element)) return false;
        const rect = node.getBoundingClientRect();
        const style = getComputedStyle(node);
        return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
      };
      const readText = (node) => String(node?.innerText || node?.textContent || node?.value || '').trim();
      const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', '[data-testid="prompt-textarea"]', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]'];
      const candidates = Array.from(new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).map((node) => editable(node) ? node : node.querySelector?.('textarea, [contenteditable="true"], .ProseMirror')).filter((node) => node && editable(node))));
      const visibleCandidates = candidates.filter(visible);
      const textLength = visibleCandidates.reduce((max, node) => Math.max(max, readText(node).length), 0);
      const busy = Boolean(document.querySelector('[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop streaming"]'));
      return {
        ok: true,
        has_focus: document.hasFocus(),
        visibility_state: document.visibilityState,
        composer_candidate_count: candidates.length,
        visible_composer_count: visibleCandidates.length,
        composer_text_length: textLength,
        busy,
        href: location.href,
        ready_state: document.readyState
      };
    })()`,
    timeoutMs,
    "TARGET_CLOSE_SAFETY_EVALUATION_FAILED",
  ));
  const hasFocus = probe.has_focus === true;
  const composerCandidateCount = numberOrZero(probe.composer_candidate_count);
  const composerTextLength = numberOrZero(probe.composer_text_length);
  const busy = probe.busy === true;
  const status = hasFocus
    ? "ACTIVE_BROWSER_TAB_PROTECTED"
    : (composerCandidateCount === 0
      ? "BACKGROUND_CHAT_COMPOSER_UNKNOWN"
      : (composerTextLength > 0
        ? "BACKGROUND_CHAT_COMPOSER_NOT_EMPTY"
        : (busy ? "BACKGROUND_CHAT_BUSY" : "BACKGROUND_CHAT_TARGET_SAFE_TO_CLOSE")));
  const safeToClose = probe.ok === true && status === "BACKGROUND_CHAT_TARGET_SAFE_TO_CLOSE";
  return {
    ok: safeToClose,
    safe_to_close: safeToClose,
    status,
    selected: compactChatGptTarget(target),
    activity: {
      protected: hasFocus,
      visibility_state: probe.visibility_state ?? null,
      has_focus: hasFocus,
    },
    composer: {
      candidate_count: composerCandidateCount,
      visible_count: numberOrZero(probe.visible_composer_count),
      text_length: composerTextLength,
    },
    busy,
    ready_state: probe.ready_state ?? null,
  };
}

async function resolveAuthProbeTarget(input: BrowserSessionOptions, inventory: Record<string, unknown>, timeoutMs: number): Promise<ChatGptTarget | null> {
  if (input.targetId) return await findDevToolsTargetById(defaultChatGptPorts(input.ports), input.targetId, timeoutMs);
  if (input.chatId) return await findBestChatGptTargetForChatId(defaultChatGptPorts(input.ports), input.chatId, timeoutMs);
  const roots = Array.isArray(inventory.empty_home_targets) ? inventory.empty_home_targets.filter(isChatGptTarget) : [];
  if (roots[0]) return roots[0];
  const compactChat = asArrayRecords(inventory.chat_targets)[0];
  const compactChatId = asString(compactChat.id);
  if (compactChatId) {
    const hydrated = await findDevToolsTargetById(defaultChatGptPorts(input.ports), compactChatId, timeoutMs);
    if (hydrated) return hydrated;
  }
  const targets = extractInventoryTargets(inventory);
  return targets[0] ?? null;
}

export function buildAuthState(input: { target?: ChatGptTarget; preflight?: Record<string, unknown>; inventory?: Record<string, unknown> }): Record<string, unknown> {
  const target = input.target;
  const preflight = asRecord(input.preflight);
  const inventory = asRecord(input.inventory);
  return classifyChatGptAuthState({
    visibleText: asString(preflight.visible_text_sample),
    url: asString(preflight.href) ?? target?.url ?? null,
    chatId: target?.chat_id ?? asString(preflight.chat_id),
    targetSessionAuthenticated: Boolean(target?.id && preflight.target_id === target.id
      && preflight.href === target.url && preflight.target_session_authenticated === true),
    // Authentication is scoped to the selected target, never unrelated settings tabs.
    authLoginTargetCount: target && /(?:\/auth\/|\/login(?:\/|$)|\/oauth(?:\/|$))/iu.test(target.url ?? "") ? 1 : 0,
  });
}

function resolveProfileDir(configured?: string): { profile_dir: string; profile_source: string } {
  if (configured && configured.trim().length > 0) return { profile_dir: path.resolve(configured), profile_source: "input" };
  if (process.env.CONSOLE_MCP_BROWSER_PROFILE_DIR && process.env.CONSOLE_MCP_BROWSER_PROFILE_DIR.trim().length > 0) {
    return { profile_dir: path.resolve(process.env.CONSOLE_MCP_BROWSER_PROFILE_DIR), profile_source: "env" };
  }
  return { profile_dir: path.resolve(process.cwd(), "..", "browser", "profile"), profile_source: "default" };
}

async function persistJson(filePath: string, value: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, `${JSON.stringify(sanitizeForOutput(value), null, 2)}\n`, "utf8");
}

function classifyCandidateRejection(preflight: Record<string, unknown>, snapshot: Record<string, unknown>, allowOverwrite: boolean): string {
  if (numberOrZero(snapshot.textLength) > 0 && !allowOverwrite) return "COMPOSER_NOT_EMPTY";
  const overlay = asRecord(preflight.overlay);
  if (overlay.present === true) return "OVERLAY_PRESENT";
  const composer = asRecord(preflight.composer);
  if (composer.found !== true) return "COMPOSER_NOT_FOUND";
  if (composer.visible !== true) return "COMPOSER_NOT_VISIBLE";
  const sendControl = asRecord(preflight.sendControl ?? preflight.send_control);
  if (sendControl.found !== true) return "SEND_CONTROL_NOT_FOUND";
  if (sendControl.enabled !== true) return "SEND_CONTROL_DISABLED";
  if (preflight.ok !== true) return String(preflight.status ?? "PREFLIGHT_NOT_READY");
  return "UNKNOWN";
}

export function buildCandidateRejection(target: ChatGptTarget, preflight: Record<string, unknown>, snapshot: Record<string, unknown>, reason: string): Record<string, unknown> {
  const composer = asRecord(preflight.composer);
  const overlay = asRecord(preflight.overlay);
  const sendControl = asRecord(preflight.sendControl ?? preflight.send_control);
  const text = asString(snapshot.text) ?? "";
  return {
    target_id: target.id ?? null,
    url: target.url ?? null,
    title: target.title ?? null,
    has_web_socket_debugger_url: Boolean(target.web_socket_debugger_url ?? target.webSocketDebuggerUrl),
    rejection_status: reason === "COMPOSER_NOT_EMPTY" ? "TARGET_SELECTION_REJECTED_COMPOSER_NOT_EMPTY" : `TARGET_SELECTION_REJECTED_${reason}`,
    rejection_reason: reason,
    composer_found: composer.found ?? snapshot.ok === true,
    composer_visible: composer.visible ?? null,
    composer_text_length: numberOrNull(snapshot.textLength) ?? numberOrNull(composer.textLength),
    composer_text_sample_redacted_or_preview: text.length > 0 ? text.replace(/\s+/g, " ").slice(0, 120) : "",
    overlay_present: overlay.present ?? false,
    send_control_found: sendControl.found ?? null,
    send_control_enabled: sendControl.enabled ?? null,
    message_count: numberOrZero(preflight.message_count),
    user_message_count: numberOrZero(preflight.user_message_count),
    assistant_message_count: numberOrZero(preflight.assistant_message_count),
    href: preflight.href ?? snapshot.href ?? target.url ?? null,
    readyState: preflight.readyState ?? snapshot.readyState ?? null,
  };
}

function getComposerTextLength(preflight: Record<string, unknown>): number | null {
  return numberOrNull(asRecord(preflight.composer).textLength);
}

async function detectRateLimitForTarget(target: ChatGptTarget, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.web_socket_debugger_url) return { ok: false, detected: false, status: "RATE_LIMIT_PROBE_SKIPPED_NO_WEBSOCKET" };
  return asRecord(await safeEvaluateInTarget(target.web_socket_debugger_url, buildRateLimitProbeExpression(), Math.min(timeoutMs, 1500), "RATE_LIMIT_PROBE_EVALUATION_FAILED"));
}

async function findDevToolsTargetById(ports: number[], targetId: string, timeoutMs: number): Promise<ChatGptTarget | null> {
  for (const port of ports) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", timeoutMs);
      const targets = JSON.parse(raw) as BrowserDebugTarget[];
      const target = Array.isArray(targets) ? targets.find((candidate) => candidate.id === targetId) : undefined;
      if (target) return normalizeTarget(port, target);
    } catch {
      continue;
    }
  }
  return null;
}

async function findBestChatGptTargetForChatId(ports: number[], chatId: string, timeoutMs: number): Promise<ChatGptTarget | null> {
  const matches: ChatGptTarget[] = [];
  for (const port of ports) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", timeoutMs);
      const targets = JSON.parse(raw) as BrowserDebugTarget[];
      for (const target of Array.isArray(targets) ? targets : []) {
        const normalized = normalizeTarget(port, target);
        if (normalized?.chat_id === chatId && normalized.web_socket_debugger_url) matches.push(normalized);
      }
    } catch {
      continue;
    }
  }
  return matches[0] ?? null;
}

async function resolveChatGptDocumentTarget(port: number, targetId: string, timeoutMs: number): Promise<ChatGptTarget | null> {
  const deadline = Date.now() + Math.min(timeoutMs, 5000);
  let last: BrowserDebugTarget | null = null;
  while (Date.now() <= deadline) {
    const raw = await devToolsTextRequest(port, "/json/list", "GET", timeoutMs);
    const targets = JSON.parse(raw) as BrowserDebugTarget[];
    const candidate = Array.isArray(targets) ? targets.find((item) => item.id === targetId) : undefined;
    if (candidate) {
      last = candidate;
      const normalized = normalizeTarget(port, candidate);
      if (normalized && normalized.url && normalized.url !== "about:blank") return normalized;
    }
    await delay(100);
  }
  return last ? normalizeTarget(port, last) : null;
}

async function resolveChatGptDocumentTargetWithChatId(port: number, targetId: string, timeoutMs: number): Promise<ChatGptTarget | null> {
  const deadline = Date.now() + Math.min(timeoutMs, 30000);
  let last: ChatGptTarget | null = null;
  while (Date.now() <= deadline) {
    const current = await resolveChatGptDocumentTarget(port, targetId, Math.min(timeoutMs, 1000));
    if (current) {
      last = current;
      if (current.chat_id) return current;
      if (current.web_socket_debugger_url) {
        const runtime = asRecord(await safeEvaluateInTarget(current.web_socket_debugger_url, buildRuntimeChatIdProbeExpression(), Math.min(timeoutMs, 1000), "RUNTIME_CHAT_ID_PROBE_EVALUATION_FAILED"));
        const runtimeChatId = asString(runtime.current_chat_id);
        const runtimeHref = asString(runtime.href);
        if (runtimeChatId || (runtimeHref && extractChatGptChatId(runtimeHref))) return { ...current, runtime_href: runtimeHref, runtime_chat_id: runtimeChatId ?? (runtimeHref ? extractChatGptChatId(runtimeHref) : null) };
      }
    }
    await delay(150);
  }
  return last;
}

function devToolsTextRequest(port: number, path: string, method: "GET" | "PUT", timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        if ((res.statusCode ?? 500) >= 400) reject(new Error(`DevTools ${method} ${path} failed with HTTP ${res.statusCode}: ${body}`));
        else resolve(body);
      });
    });
    req.on("timeout", () => req.destroy(new Error(`DevTools request timed out on port ${port}.`)));
    req.on("error", reject);
    req.end();
  });
}

function closeDevToolsTarget(port: number, targetId: string, timeoutMs: number): Promise<string> {
  return devToolsTextRequest(port, `/json/close/${encodeURIComponent(targetId)}`, "GET", timeoutMs);
}

async function safeEvaluateInTarget(webSocketUrl: string, expression: string, timeoutMs: number, status: string): Promise<unknown> {
  try {
    return await evaluateInTarget(webSocketUrl, expression, timeoutMs);
  } catch (error) {
    return { ok: false, status, error: error instanceof Error ? error.message : String(error), recoverable: true };
  }
}

async function safeSendDevToolsCommand(webSocketUrl: string, method: string, params: Record<string, unknown>, timeoutMs: number, status: string): Promise<Record<string, unknown>> {
  try {
    return { ok: true, status: "DEVTOOLS_COMMAND_SENT", method, result: await sendDevToolsCommand(webSocketUrl, method, params, timeoutMs) };
  } catch (error) {
    return { ok: false, status, method, error: error instanceof Error ? error.message : String(error), recoverable: true };
  }
}

function setFileInputFilesInDomSession(webSocketUrl: string, filePath: string, timeoutMs: number, requireComposerScopedFileInput = false, expectedHref?:string): Promise<Record<string, unknown>> {
  return withDevToolsSession(webSocketUrl, timeoutMs, async (send) => {
    const commandTimeoutMs = Math.min(Math.max(timeoutMs, 3000), 15000);
    const domEnable = await send("DOM.enable", {}, Math.min(Math.max(timeoutMs, 1000), 5000), "CHATGPT_ATTACHMENT_DOM_ENABLE_FAILED");
    if (domEnable.ok !== true) {
      return { ok: false, status: "CHATGPT_ATTACHMENT_DOM_ENABLE_FAILED", input_discovery: { dom_enable: domEnable, node_id_found: false }, node_id: null, set_files: null };
    }

    let metadataProbe: Record<string, unknown> = {};
    let runtimeEval: Record<string, unknown> = {};
    let requestNode: Record<string, unknown> = {};
    let nodeId: number | null = null;
    const inputDiscoveryBase = () => ({
      dom_enable: domEnable,
      metadata_probe: compactFileInputMetadataDiscovery(metadataProbe),
      runtime_eval: compactRuntimeEvalDiscovery(runtimeEval),
      request_node: compactRequestNodeDiscovery(requestNode),
      node_id_found: nodeId !== null && nodeId > 0,
    });

    try {
      metadataProbe = await send("Runtime.evaluate", {
        expression: buildFileInputMetadataExpression(requireComposerScopedFileInput),
        returnByValue: true,
        awaitPromise: false,
      }, commandTimeoutMs, "CHATGPT_ATTACHMENT_INPUT_METADATA_FAILED");
      runtimeEval = await send("Runtime.evaluate", {
        expression: buildFileInputHandleExpression(requireComposerScopedFileInput),
        returnByValue: false,
        objectGroup: "chatgpt-attachment",
        awaitPromise: false,
      }, commandTimeoutMs, "CHATGPT_ATTACHMENT_INPUT_EVALUATION_FAILED");
      const objectId = asString(asRecord(asRecord(runtimeEval.result).result).objectId);
      if (runtimeEval.ok !== true || !objectId) {
        return { ok: false, status: "CHATGPT_ATTACHMENT_INPUT_OBJECT_ID_MISSING", input_discovery: inputDiscoveryBase(), node_id: null, set_files: null };
      }

      requestNode = await send("DOM.requestNode", { objectId }, commandTimeoutMs, "CHATGPT_ATTACHMENT_REQUEST_NODE_FAILED");
      nodeId = numberOrNull(asRecord(requestNode.result).nodeId);

      const inputDiscovery = inputDiscoveryBase();
      if(expectedHref){
        // Verify the exact RemoteObject immediately before file selection in
        // the same DevTools session. Navigation invalidates the object handle.
        const bound=await send("Runtime.callFunctionOn",{objectId,returnByValue:true,arguments:[{value:expectedHref}],
          functionDeclaration:"function(href){if(location.href!==href||document.visibilityState!=='visible'||!document.hasFocus()||!this.isConnected||this.disabled||this.files?.length!==0)return false;const form=this.closest('form');const composer=form?.querySelector('#prompt-textarea,[data-testid=prompt-textarea]');return !!composer&&form.querySelectorAll('input[type=file]').length===1&&form.querySelectorAll('[data-testid*=attachment i],[data-testid*=file-chip i]').length===0&&String(composer.value??composer.innerText??composer.textContent??'')==='';}"},
          commandTimeoutMs,"EXACT_ATTACHMENT_PRESELECT_UNVERIFIED");
        if(bound.ok!==true||asRecord(asRecord(bound.result).result).value!==true)
          return {ok:false,status:"EXACT_ATTACHMENT_PRESELECT_UNVERIFIED",input_discovery:inputDiscovery,node_id:nodeId,set_files:null};
      }
      const setFiles = await send("DOM.setFileInputFiles", { objectId, files: [filePath] }, commandTimeoutMs, "CHATGPT_ATTACHMENT_SET_FILES_FAILED");
      const postSetProbe = setFiles.ok === true
        ? await send("Runtime.evaluate", { expression: buildAttachmentPostSetProbeExpression(), returnByValue: true, awaitPromise: false }, commandTimeoutMs, "CHATGPT_ATTACHMENT_POST_SET_PROBE_FAILED")
        : {};
      const postSetState = compactAttachmentPostSetProbe(postSetProbe);
      const sourcePickerOpened = postSetState.source_picker_opened === true;
      return {
        ok: setFiles.ok === true && !sourcePickerOpened,
        status: sourcePickerOpened ? "CHATGPT_ATTACHMENT_SOURCE_PICKER_OPENED" : (setFiles.ok === true ? "CHATGPT_ATTACHMENT_SET_FILES_DONE" : "CHATGPT_ATTACHMENT_SET_FILES_FAILED"),
        input_discovery: { ...inputDiscovery, post_set_probe: postSetState },
        node_id: nodeId,
        set_files: setFiles,
      };
    } finally {
      await send("Runtime.releaseObjectGroup", { objectGroup: "chatgpt-attachment" }, Math.min(Math.max(timeoutMs, 1000), 5000), "CHATGPT_ATTACHMENT_RELEASE_OBJECT_GROUP_FAILED");
    }
  });
}

function withDevToolsSession(
  webSocketUrl: string,
  timeoutMs: number,
  callback: (send: (method: string, params: Record<string, unknown>, commandTimeoutMs: number, failureStatus: string) => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>,
): Promise<Record<string, unknown>> {
  const Ctor = (globalThis as unknown as { WebSocket?: DevToolsWebSocketConstructor }).WebSocket;
  if (!Ctor) {
    const domEnable = { ok: false, status: "CHATGPT_ATTACHMENT_DOM_SESSION_WEBSOCKET_CLIENT_MISSING", method: "DOM.enable", error: "Runtime WebSocket client is not available in this Node process.", recoverable: true };
    return Promise.resolve({ ok: false, status: "CHATGPT_ATTACHMENT_DOM_SESSION_WEBSOCKET_CLIENT_MISSING", input_discovery: { dom_enable: domEnable, node_id_found: false }, node_id: null, set_files: null });
  }

  type PendingCommand = {
    method: string;
    failureStatus: string;
    resolve: (value: Record<string, unknown>) => void;
    timer: ReturnType<typeof setTimeout>;
  };

  return new Promise((resolve) => {
    const ws = new Ctor(webSocketUrl);
    const pending = new Map<number, PendingCommand>();
    let settled = false;
    let nextId = 1;
    const openTimer = setTimeout(() => finish({ ok: false, status: "CHATGPT_ATTACHMENT_DOM_SESSION_OPEN_TIMEOUT", input_discovery: { node_id_found: false }, node_id: null, set_files: null }), Math.min(timeoutMs, 5000));

    const close = () => {
      try { ws.close(); } catch {}
    };
    const finish = (record: Record<string, unknown>) => {
      if (settled) return;
      settled = true;
      clearTimeout(openTimer);
      for (const item of pending.values()) clearTimeout(item.timer);
      pending.clear();
      close();
      resolve(record);
    };
    const sendCommand = (method: string, params: Record<string, unknown>, commandTimeoutMs: number, failureStatus: string): Promise<Record<string, unknown>> => {
      if (settled) return Promise.resolve({ ok: false, status: failureStatus, method, error: "DevTools session already closed.", recoverable: true });
      return new Promise((commandResolve) => {
        const id = nextId;
        nextId += 1;
        const timer = setTimeout(() => {
          pending.delete(id);
          commandResolve({ ok: false, status: failureStatus, method, error: "DevTools command timed out.", recoverable: true });
        }, commandTimeoutMs);
        pending.set(id, { method, failureStatus, resolve: commandResolve, timer });
        try {
          ws.send(JSON.stringify({ id, method, params }));
        } catch (error) {
          clearTimeout(timer);
          pending.delete(id);
          commandResolve({ ok: false, status: failureStatus, method, error: error instanceof Error ? error.message : String(error), recoverable: true });
        }
      });
    };

    ws.onerror = (event) => finish({ ok: false, status: "CHATGPT_ATTACHMENT_DOM_SESSION_WEBSOCKET_ERROR", input_discovery: { error: String(event), node_id_found: false }, node_id: null, set_files: null });
    ws.onmessage = (event) => {
      let response: { id?: number; result?: unknown; error?: unknown };
      try {
        response = JSON.parse(String(event.data)) as { id?: number; result?: unknown; error?: unknown };
      } catch (error) {
        finish({ ok: false, status: "CHATGPT_ATTACHMENT_DOM_SESSION_MESSAGE_PARSE_FAILED", input_discovery: { error: error instanceof Error ? error.message : String(error), node_id_found: false }, node_id: null, set_files: null });
        return;
      }
      if (typeof response.id !== "number") return;
      const command = pending.get(response.id);
      if (!command) return;
      pending.delete(response.id);
      clearTimeout(command.timer);
      if (response.error) {
        command.resolve({ ok: false, status: command.failureStatus, method: command.method, error: JSON.stringify(response.error), recoverable: true });
      } else {
        command.resolve({ ok: true, status: "DEVTOOLS_COMMAND_SENT", method: command.method, result: response.result ?? null });
      }
    };
    ws.onopen = () => {
      clearTimeout(openTimer);
      void (async () => {
        try {
          finish(await callback(sendCommand));
        } catch (error) {
          finish({ ok: false, status: "CHATGPT_ATTACHMENT_DOM_SESSION_CALLBACK_FAILED", input_discovery: { error: error instanceof Error ? error.message : String(error), node_id_found: false }, node_id: null, set_files: null });
        }
      })();
    };
  });
}

function buildFileInputMetadataExpression(requireComposerScopedFileInput = false): string {
  return `(() => {
    const inputs = Array.from(document.querySelectorAll('input[type="file"]'));
    const enabled = (node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true';
    const visible = (node) => {
      if (!node || !(node instanceof Element)) return false;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return rect.width >= 0 && rect.height >= 0 && style.display !== 'none' && style.visibility !== 'hidden';
    };
    const composer = document.querySelector('textarea[data-testid="prompt-textarea"], #prompt-textarea, .ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"], [data-testid="prompt-textarea"]');
    const form = composer?.closest?.('form') || null;
    const composerSurface = composer?.closest?.('[data-testid*=composer], [class*=composer]') || form || composer?.parentElement || null;
    const enabledInputs = inputs.filter(enabled);
    const inForm = form ? enabledInputs.find((node) => form.contains(node)) : null;
    const inSurface = composerSurface ? enabledInputs.find((node) => composerSurface.contains(node)) : null;
    const globalMultiple = enabledInputs.find((node) => node.multiple === true) || null;
    const globalEnabled = enabledInputs[0] || null;
    const globalAny = inputs[0] || null;
    const preferred = inForm
      || inSurface
      || (${requireComposerScopedFileInput ? "null" : "globalMultiple"})
      || (${requireComposerScopedFileInput ? "null" : "globalEnabled"})
      || (${requireComposerScopedFileInput ? "null" : "globalAny"})
      || null;
    const selectionSource = inForm === preferred ? 'composer_form' : inSurface === preferred ? 'composer_surface' : globalMultiple === preferred ? 'global_multiple_fallback' : globalEnabled === preferred ? 'global_enabled_fallback' : globalAny === preferred ? 'global_any_fallback' : 'none';
    return {
      count: inputs.length,
      visible: preferred ? visible(preferred) : false,
      selection_source: selectionSource,
      require_composer_scoped: ${requireComposerScopedFileInput ? "true" : "false"},
      accept: preferred ? (preferred.getAttribute('accept') || null) : null,
      multiple: preferred ? preferred.multiple === true : false,
      name: preferred ? (preferred.getAttribute('name') || null) : null,
      test_id: preferred ? (preferred.getAttribute('data-testid') || null) : null,
      aria_label: preferred ? (preferred.getAttribute('aria-label') || null) : null,
      class_name: preferred ? String(preferred.className || '').slice(0, 160) : null,
      parent_tag: preferred?.parentElement?.tagName || null,
      parent_test_id: preferred?.parentElement?.getAttribute?.('data-testid') || null,
      parent_class_name: preferred?.parentElement ? String(preferred.parentElement.className || '').slice(0, 160) : null,
      href: location.href,
      title: document.title,
      readyState: document.readyState,
    };
  })()`;
}

function buildFileInputHandleExpression(requireComposerScopedFileInput = false): string {
  return `(() => { const composer = document.querySelector('textarea[data-testid="prompt-textarea"], #prompt-textarea, .ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"], [data-testid="prompt-textarea"]'); const form = composer?.closest?.('form') || null; const composerSurface = composer?.closest?.('[data-testid*=composer], [class*=composer]') || form || composer?.parentElement || null; const inputs = Array.from(document.querySelectorAll('input[type="file"]')).filter((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true'); const inForm = form ? inputs.find((node) => form.contains(node)) : null; const inSurface = composerSurface ? inputs.find((node) => composerSurface.contains(node)) : null; return inForm || inSurface || (${requireComposerScopedFileInput ? "null" : "inputs.find((node) => node.multiple === true)"}) || (${requireComposerScopedFileInput ? "null" : "inputs[0]"}) || null; })()`;
}

function compactFileInputMetadataDiscovery(value: Record<string, unknown>): Record<string, unknown> {
  const metadata = asRecord(asRecord(asRecord(value.result).result).value);
  return {
    ok: value.ok === true,
    status: value.ok === true ? "CHATGPT_ATTACHMENT_INPUT_METADATA_READY" : asString(value.status),
    method: asString(value.method) ?? "Runtime.evaluate",
    error: typeof value.error === "undefined" ? null : value.error,
    recoverable: value.recoverable === true,
    count: numberOrZero(metadata.count),
    visible: metadata.visible === true,
    selection_source: asString(metadata.selection_source),
    require_composer_scoped: metadata.require_composer_scoped === true,
    accept: asString(metadata.accept),
    multiple: metadata.multiple === true,
    name: asString(metadata.name),
    test_id: asString(metadata.test_id),
    aria_label: asString(metadata.aria_label),
    class_name: asString(metadata.class_name),
    parent_tag: asString(metadata.parent_tag),
    parent_test_id: asString(metadata.parent_test_id),
    parent_class_name: asString(metadata.parent_class_name),
    href: asString(metadata.href),
    title: asString(metadata.title),
    readyState: asString(metadata.readyState),
  };
}

function buildAttachmentPostSetProbeExpression(): string {
  return `(() => { const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'; }; const dialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).filter(visible).map((node) => ({ role: node.getAttribute('role'), aria_modal: node.getAttribute('aria-modal'), class_name: String(node.className || '').slice(0, 160), text: clean(node.innerText || node.textContent || '').slice(0, 500) })); const sourcePicker = dialogs.find((item) => /last opened|recent chats|recent conversations|recent files|choose from|select from/i.test(item.text)) || null; return { ok: true, status: sourcePicker ? 'CHATGPT_ATTACHMENT_SOURCE_PICKER_OPENED' : 'CHATGPT_ATTACHMENT_POST_SET_READY', source_picker_opened: Boolean(sourcePicker), dialog_count: dialogs.length, dialog_role: sourcePicker?.role || null, dialog_aria_modal: sourcePicker?.aria_modal || null, dialog_class_name: sourcePicker?.class_name || null, dialog_text_sample: sourcePicker?.text || null, href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function compactAttachmentPostSetProbe(value: Record<string, unknown>): Record<string, unknown> {
  const probe = asRecord(asRecord(asRecord(value.result).result).value);
  return {
    ok: value.ok === true && probe.ok === true,
    status: asString(probe.status) ?? asString(value.status),
    source_picker_opened: probe.source_picker_opened === true,
    dialog_count: numberOrZero(probe.dialog_count),
    dialog_role: asString(probe.dialog_role),
    dialog_aria_modal: asString(probe.dialog_aria_modal),
    dialog_class_name: asString(probe.dialog_class_name),
    dialog_text_sample: asString(probe.dialog_text_sample),
    href: asString(probe.href),
    title: asString(probe.title),
    readyState: asString(probe.readyState),
  };
}

function compactRuntimeEvalDiscovery(value: Record<string, unknown>): Record<string, unknown> {
  const result = asRecord(asRecord(value.result).result);
  return {
    ok: value.ok === true && typeof result.objectId === "string",
    status: value.ok === true ? (typeof result.objectId === "string" ? "CHATGPT_ATTACHMENT_INPUT_OBJECT_READY" : "CHATGPT_ATTACHMENT_INPUT_OBJECT_ID_MISSING") : asString(value.status),
    method: asString(value.method) ?? "Runtime.evaluate",
    error: typeof value.error === "undefined" ? null : value.error,
    recoverable: value.recoverable === true,
    object_id_found: typeof result.objectId === "string",
    selectors: ["input[type=\"file\"]"],
  };
}

function compactRequestNodeDiscovery(value: Record<string, unknown>): Record<string, unknown> {
  const nodeId = numberOrNull(asRecord(value.result).nodeId);
  return {
    ok: value.ok === true && nodeId !== null && nodeId > 0,
    status: value.ok === true ? (nodeId !== null && nodeId > 0 ? "CHATGPT_ATTACHMENT_INPUT_NODE_READY" : "CHATGPT_ATTACHMENT_INPUT_NODE_ID_MISSING") : asString(value.status),
    method: asString(value.method) ?? "DOM.requestNode",
    error: typeof value.error === "undefined" ? null : value.error,
    recoverable: value.recoverable === true,
    node_id_found: nodeId !== null && nodeId > 0,
    node_id: nodeId,
  };
}

function traceNetworkInTarget(webSocketUrl: string, durationMs: number, timeoutMs: number): Promise<Record<string, unknown>> {
  const Ctor = (globalThis as unknown as { WebSocket?: DevToolsWebSocketConstructor }).WebSocket;
  if (!Ctor) return Promise.resolve({ ok: false, status: "CHATGPT_RENAME_TRACE_WEBSOCKET_CLIENT_MISSING", events: [], raw_events_sample: [] });
  const startedAt = Date.now();
  const requests = new Map<string, Record<string, unknown>>();
  const events: Array<Record<string, unknown>> = [];
  const rawEvents: Array<Record<string, unknown>> = [];
  const interesting = (url: string, method?: string | null) => {
    const lower = url.toLowerCase();
    return lower.includes("conversation") || lower.includes("rename") || lower.includes("title") || ["PATCH", "PUT", "POST"].includes(String(method ?? "").toUpperCase());
  };
  return new Promise((resolve) => {
    const ws = new Ctor(webSocketUrl);
    let settled = false;
    const pushRaw = (value: Record<string, unknown>) => { if (rawEvents.length < 200) rawEvents.push(value); };
    const finish = (status = "CHATGPT_RENAME_NETWORK_TRACE_READY") => {
      if (settled) return;
      settled = true;
      try { ws.close(); } catch {}
      resolve({ ok: true, status, duration_ms: Date.now() - startedAt, event_count: events.length, raw_event_count: rawEvents.length, events, raw_events_sample: rawEvents });
    };
    const hardTimer = setTimeout(() => finish("CHATGPT_RENAME_NETWORK_TRACE_DONE"), durationMs);
    const openTimer = setTimeout(() => { clearTimeout(hardTimer); finish("CHATGPT_RENAME_NETWORK_TRACE_OPEN_TIMEOUT"); }, Math.min(timeoutMs, 5000));
    ws.onerror = () => { clearTimeout(openTimer); clearTimeout(hardTimer); finish("CHATGPT_RENAME_NETWORK_TRACE_WEBSOCKET_ERROR"); };
    ws.onopen = () => {
      clearTimeout(openTimer);
      ws.send(JSON.stringify({ id: 1, method: "Network.enable", params: { maxPostDataSize: 4096 } }));
    };
    ws.onmessage = (event) => {
      const message = JSON.parse(String(event.data)) as { method?: string; params?: Record<string, unknown> };
      const method = message.method;
      const params = asRecord(message.params);
      if (method === "Network.requestWillBeSent") {
        const request = asRecord(params.request);
        const requestId = asString(params.requestId) ?? "";
        const url = asString(request.url) ?? "";
        const httpMethod = asString(request.method) ?? "";
        pushRaw({ request_id: requestId, event: "request", method: httpMethod, url: sanitizeNetworkUrl(url), ts_offset_ms: Date.now() - startedAt });
        if (requestId && interesting(url, httpMethod)) {
          const item = { request_id: requestId, event: "request", method: httpMethod, url: sanitizeNetworkUrl(url), headers: sanitizeNetworkHeaders(asRecord(request.headers)), post_data_shape: describePostData(asString(request.postData)), ts_offset_ms: Date.now() - startedAt };
          requests.set(requestId, item);
          events.push(item);
        }
      } else if (method === "Network.responseReceived") {
        const response = asRecord(params.response);
        const requestId = asString(params.requestId) ?? "";
        const prior = requests.get(requestId);
        const url = asString(response.url) ?? asString(prior?.url) ?? "";
        pushRaw({ request_id: requestId, event: "response", url: sanitizeNetworkUrl(url), status_code: numberOrNull(response.status), mime_type: asString(response.mimeType), ts_offset_ms: Date.now() - startedAt });
        if (prior || interesting(url, null)) events.push({ request_id: requestId, event: "response", url: sanitizeNetworkUrl(url), status_code: numberOrNull(response.status), status_text: asString(response.statusText), mime_type: asString(response.mimeType), headers: sanitizeNetworkHeaders(asRecord(response.headers)), ts_offset_ms: Date.now() - startedAt });
      } else if (method === "Network.loadingFailed") {
        const requestId = asString(params.requestId) ?? "";
        pushRaw({ request_id: requestId, event: "failed", error_text: asString(params.errorText), canceled: params.canceled === true, ts_offset_ms: Date.now() - startedAt });
        if (requests.has(requestId)) events.push({ request_id: requestId, event: "failed", error_text: asString(params.errorText), canceled: params.canceled === true, ts_offset_ms: Date.now() - startedAt });
      }
    };
  });
}

function sendDevToolsCommand(webSocketUrl: string, method: string, params: Record<string, unknown>, timeoutMs: number): Promise<unknown> {
  const Ctor = (globalThis as unknown as { WebSocket?: DevToolsWebSocketConstructor }).WebSocket;
  if (!Ctor) return Promise.reject(new Error("Runtime WebSocket client is not available in this Node process."));
  return new Promise((resolve, reject) => {
    const ws = new Ctor(webSocketUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error("DevTools command timed out.")); }, timeoutMs);
    ws.onerror = (event) => { clearTimeout(timer); ws.close(); reject(new Error(`DevTools WebSocket error: ${String(event)}`)); };
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method, params }));
    ws.onmessage = (event) => {
      const response = JSON.parse(String(event.data)) as DevToolsRpcResponse;
      if (response.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (response.error) reject(new Error(`DevTools command failed: ${JSON.stringify(response.error)}`));
      else resolve(response.result ?? null);
    };
  });
}

function evaluateInTarget(webSocketUrl: string, expression: string, timeoutMs: number): Promise<unknown> {
  const Ctor = (globalThis as unknown as { WebSocket?: DevToolsWebSocketConstructor }).WebSocket;
  if (!Ctor) return Promise.reject(new Error("Runtime WebSocket client is not available in this Node process."));
  return new Promise((resolve, reject) => {
    const ws = new Ctor(webSocketUrl);
    const timer = setTimeout(() => { ws.close(); reject(new Error("DevTools evaluation timed out.")); }, timeoutMs);
    ws.onerror = (event) => { clearTimeout(timer); ws.close(); reject(new Error(`DevTools WebSocket error: ${String(event)}`)); };
    ws.onopen = () => ws.send(JSON.stringify({ id: 1, method: "Runtime.evaluate", params: { expression, returnByValue: true, awaitPromise: true } }));
    ws.onmessage = (event) => {
      const response = JSON.parse(String(event.data)) as DevToolsRpcResponse;
      if (response.id !== 1) return;
      clearTimeout(timer);
      ws.close();
      if (response.error) reject(new Error(`DevTools evaluation failed: ${JSON.stringify(response.error)}`));
      else if (response.result?.exceptionDetails) reject(new Error(`DevTools evaluation exception: ${JSON.stringify(response.result.exceptionDetails)}`));
      else resolve(response.result?.result?.value ?? null);
    };
  });
}

function buildFileInputProbeExpression(): string {
  return `(() => { const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width >= 0 && rect.height >= 0 && style.display !== 'none' && style.visibility !== 'hidden'; }; const inputs = Array.from(document.querySelectorAll('input[type="file"]')); const preferred = inputs.find((node) => String(node.getAttribute('accept') || '').includes('text') || String(node.getAttribute('accept') || '').includes('pdf') || String(node.getAttribute('multiple') || '') !== '') || inputs[0] || null; if (!preferred) return { ok: false, status: 'CHATGPT_FILE_INPUT_NOT_FOUND', input_count: 0, href: location.href, title: document.title, readyState: document.readyState }; preferred.scrollIntoView && preferred.scrollIntoView({ block: 'center' }); return { ok: true, status: 'CHATGPT_FILE_INPUT_READY', input_count: inputs.length, node_id: null, backend_node_id_needed: true, visible: visible(preferred), accept: preferred.getAttribute('accept') || null, multiple: preferred.hasAttribute('multiple'), href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

async function cleanupStalePromptAttachments(webSocketUrl: string, fileName: string, timeoutMs: number): Promise<Record<string, unknown>> {
  const result = await safeEvaluateInTarget(webSocketUrl, buildStalePromptAttachmentCleanupExpression(fileName), Math.min(Math.max(timeoutMs, 1000), 5000), "FILE_ATTACHMENT_STALE_PROMPT_FILES_CLEANUP_FAILED");
  const record = asRecord(result);
  if (
    typeof record.status === "string"
    && record.status.startsWith("FILE_ATTACHMENT_STALE_PROMPT_FILES_CLEANUP_")
    && typeof record.before_prompt_file_count === "number"
    && typeof record.after_prompt_file_count === "number"
  ) return record;
  return {
    status: "FILE_ATTACHMENT_STALE_PROMPT_FILES_CLEANUP_FAILED",
    before_prompt_file_count: 0,
    after_prompt_file_count: 0,
    removed_prompt_file_count: 0,
    cleanup_clicked_count: 0,
    stale_prompt_file_names: [],
    current_file_name: fileName,
    retryable: true,
    next_action: "open a fresh ChatGPT root before attaching prompt file",
  };
}

function buildStalePromptAttachmentCleanupExpression(fileName: string): string {
  // Stale chips are foreign composer state, never an implicit permission to click remove.
  return "(()=>{const observation="+buildScopedAttachmentObservationExpression(fileName)+";"+String.raw`
    const stale=observation.prompt_file_names.filter(name=>name!==observation.file_name.toLowerCase());
    const ok=observation.scope_verified&&stale.length===0;
    return {status:ok?'FILE_ATTACHMENT_STALE_PROMPT_FILES_CLEANUP_NOT_NEEDED':'FILE_ATTACHMENT_STALE_PROMPT_FILES_CLEANUP_FAILED',
      before_prompt_file_count:stale.length,after_prompt_file_count:stale.length,removed_prompt_file_count:0,cleanup_clicked_count:0,
      stale_prompt_file_names:stale,current_file_name:observation.file_name,retryable:false,
      next_action:ok?'continue attach':'inspect exact composer attachment state; no automatic removal'};
  })()
`;
}

async function waitForAttachmentConfirmation(webSocketUrl: string, fileName: string, sha256: string | null, timeoutMs: number): Promise<Record<string, unknown>> {
  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 1000), 15000);
  let last: Record<string, unknown> | null = null;
  while (Date.now() <= deadline) {
    const confirmation = await safeEvaluateInTarget(webSocketUrl, buildAttachmentConfirmationExpression(fileName, sha256), Math.min(timeoutMs, 1000), "CHATGPT_ATTACHMENT_CONFIRMATION_FAILED");
    last = asRecord(confirmation);
    if (last.ok === true || last.upload_error === true || last.multiple_prompt_files_visible === true) return last;
    await delay(250);
  }
  return last ?? { ok: false, status: "CHATGPT_ATTACHMENT_CONFIRMATION_TIMEOUT", file_name: fileName };
}

/** The current composer owns attachment receipts; prior conversation/sidebar text
 * and a hash fragment are never proof of an attached file. */
function buildScopedAttachmentObservationExpression(fileName:string):string {
  return "(()=>{const fileName="+JSON.stringify(fileName)+";"+String.raw`
    const visible=node=>{if(!node)return false;for(let n=node;n;n=n.parentElement){const s=getComputedStyle(n);if(n.hidden||n.getAttribute('aria-hidden')==='true'||s.display==='none'||s.visibility==='hidden'||s.visibility==='collapse'||Number(s.opacity)===0)return false;}const r=node.getBoundingClientRect();return r.width>0&&r.height>0;};
    const editors=Array.from(document.querySelectorAll('#prompt-textarea,[data-testid="prompt-textarea"]')).filter(n=>visible(n)&&(n instanceof HTMLTextAreaElement||n.getAttribute('contenteditable')==='true'));
    const composer=editors.length===1?editors[0]:null;
    const scope=composer&&(composer.closest('form')||composer.closest('[data-testid*="composer" i],[class*="composer" i]'));
    const clean=v=>String(v||'').replace(/\s+/g,' ').trim();
    const chips=scope?Array.from(scope.querySelectorAll('[data-testid*="attachment" i],[data-testid*="file" i],[class*="attachment" i],[class*="file" i],[aria-label*="file" i],[aria-label*="attachment" i]')).filter(n=>visible(n)&&!n.matches('button,input,[role="button"]')&&!n.closest('[data-message-author-role]')).flatMap(n=>{const clone=n.cloneNode(true);for(const button of clone.querySelectorAll('button,[role="button"],input,[aria-hidden="true"],[hidden]'))button.remove();return [clean(clone.textContent),clean(n.getAttribute('aria-label')),clean(n.getAttribute('title'))]}).filter(Boolean):[];
    const names=Array.from(new Set(chips.flatMap(value=>value.match(/prompt-[a-f0-9]{64}\.(?:txt|md|markdown)\b/gi)||[]).map(x=>x.toLowerCase())));
    const found=!!scope&&(chips.includes(fileName)||names.includes(fileName.toLowerCase()));
    const errors=scope?Array.from(scope.querySelectorAll('[role="alert"],[data-testid*="error" i],[data-testid*="upload" i]')).filter(visible).map(n=>clean(n.innerText||n.textContent).toLowerCase()):[];
    const uploadError=errors.some(text=>/upload failed|error uploading|could not upload|unsupported file|file is too large|failed to upload/.test(text));
    return {scope_verified:!!scope,duplicate:found,upload_error:uploadError,multiple_prompt_files_visible:names.length>1||(names.length===1&&names[0]!==fileName.toLowerCase()),prompt_file_names:names,prompt_file_count:names.length,file_name:fileName,chip_text:chips.slice(0,40),href:location.href,title:document.title,readyState:document.readyState};
  })()
`;
}
function buildAttachmentComposerStateExpression(fileName:string,sha256:string|null):string {
  return "(()=>{const v="+buildScopedAttachmentObservationExpression(fileName)+";return {...v,sha256:"+JSON.stringify(sha256)+",ok:v.scope_verified,status:v.duplicate?'CHATGPT_ATTACHMENT_DUPLICATE_FOUND':'CHATGPT_ATTACHMENT_COMPOSER_STATE_READY'};})()";
}
function buildAttachmentConfirmationExpression(fileName:string,sha256:string|null):string {
  return "(()=>{const v="+buildScopedAttachmentObservationExpression(fileName)+";const ok=v.scope_verified&&v.duplicate&&!v.upload_error&&!v.multiple_prompt_files_visible;return {...v,sha256:"+JSON.stringify(sha256)+",ok,status:ok?'CHATGPT_ATTACHMENT_CONFIRMED':v.upload_error?'CHATGPT_ATTACHMENT_UPLOAD_ERROR_VISIBLE':'CHATGPT_ATTACHMENT_PENDING'};})()";
}

function buildResetPersistedComposerDraftExpression(): string {
  return `(() => {
    const clean = (value) => String(value || '').replace(/\\r\\n/g, '\\n').replace(/\\r/g, '\\n').trim();
    const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]'];
    const editable = (node) => node instanceof HTMLTextAreaElement || node?.getAttribute?.('contenteditable') === 'true' || node?.classList?.contains('ProseMirror');
    const visible = (node) => { if (!(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; };
    const readText = (node) => { if (!node) return ''; if ('value' in node) return String(node.value || ''); return String(node.innerText || node.textContent || ''); };
    const candidates = Array.from(new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).map((node) => editable(node) ? node : node.querySelector?.('textarea, [contenteditable="true"], .ProseMirror')).filter((node) => node && editable(node) && visible(node))));
    const active = document.activeElement; const activeEditable = active && editable(active) && visible(active) ? active : null; const target = activeEditable || candidates[0] || null;
    const draft = clean(readText(target));
    if (!target || draft.length === 0) return { ok: true, status: 'COMPOSER_PERSISTENCE_RESET_NOT_NEEDED', draft_length: 0, removed_keys: [], storage_matches: [] };
    const head = draft.slice(0, Math.min(96, draft.length));
    const tail = draft.slice(-Math.min(96, draft.length));
    const matchesDraft = (value) => {
      const text = String(value || '');
      return text.includes(draft) || (head.length >= 32 && tail.length >= 32 && text.includes(head) && text.includes(tail));
    };
    const removed = [];
    const inspected = [];
    for (const [name, storage] of [['localStorage', window.localStorage], ['sessionStorage', window.sessionStorage]]) {
      for (let index = storage.length - 1; index >= 0; index -= 1) {
        const key = storage.key(index);
        if (!key) continue;
        const value = storage.getItem(key) || '';
        if (!matchesDraft(value)) continue;
        inspected.push({ storage: name, key, value_length: value.length });
        storage.removeItem(key);
        removed.push({ storage: name, key });
      }
    }
    target.focus();
    if (target instanceof HTMLTextAreaElement) {
      const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value');
      if (descriptor?.set) descriptor.set.call(target, ''); else target.value = '';
    } else {
      const range = document.createRange();
      range.selectNodeContents(target);
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.execCommand('delete', false);
    }
    target.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward', data: null }));
    target.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
    return { ok: true, status: 'COMPOSER_PERSISTENCE_RESET_APPLIED', draft_length: draft.length, removed_key_count: removed.length, removed_keys: removed, storage_matches: inspected };
  })()`;
}

function buildEnableTemporaryChatExpression(): string {
  return `(async () => {
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const visible = (node) => {
      if (!(node instanceof Element)) return false;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0';
    };
    const label = (node) => clean([
      node.getAttribute?.('aria-label'),
      node.getAttribute?.('title'),
      node.getAttribute?.('data-testid'),
      node.innerText,
      node.textContent,
    ].filter(Boolean).join(' ')).toLowerCase();
    const temporaryControl = (node) => {
      const text = label(node);
      return text.includes('temporary') && text.includes('chat');
    };
    const active = (node) => node?.getAttribute?.('aria-pressed') === 'true'
      || node?.getAttribute?.('aria-checked') === 'true'
      || node?.getAttribute?.('data-state') === 'checked'
      || node?.getAttribute?.('data-state') === 'on';
    const bodyHasTemporary = () => clean(document.body?.innerText || '').toLowerCase().includes('temporary chat');
    const controls = () => Array.from(document.querySelectorAll('button, [role="button"], [role="menuitem"], [role="option"], [role="switch"]')).filter(visible);
    let candidates = controls().filter(temporaryControl);
    let selected = candidates.find(active) || null;
    if (selected || bodyHasTemporary()) {
      return { ok: true, status: 'TEMPORARY_CHAT_ALREADY_ENABLED', candidate_count: candidates.length, active_control_found: Boolean(selected), href: location.href, title: document.title };
    }
    selected = candidates[0] || null;
    if (!selected) {
      const controlSamples = controls().map((node) => ({
        tag: node.tagName,
        role: node.getAttribute('role'),
        aria_label: node.getAttribute('aria-label'),
        title: node.getAttribute('title'),
        test_id: node.getAttribute('data-testid'),
        text: clean(node.innerText || node.textContent || '').slice(0, 120),
      })).filter((item) => clean([item.aria_label, item.title, item.test_id, item.text].filter(Boolean).join(' ')).length > 0).slice(0, 40);
      return { ok: false, status: 'TEMPORARY_CHAT_CONTROL_NOT_FOUND', candidate_count: 0, control_samples: controlSamples, href: location.href, title: document.title };
    }
    selected.click();
    await delay(500);
    candidates = controls().filter(temporaryControl);
    const menuCandidate = candidates.find((node) => node !== selected && (node.getAttribute('role') === 'menuitem' || node.getAttribute('role') === 'option'));
    if (menuCandidate && !active(menuCandidate)) {
      menuCandidate.click();
      await delay(700);
    }
    const deadline = Date.now() + 5000;
    while (Date.now() <= deadline) {
      const current = controls().filter(temporaryControl);
      const currentActive = current.find(active) || null;
      if (currentActive || bodyHasTemporary()) {
        return { ok: true, status: 'TEMPORARY_CHAT_ENABLED', candidate_count: current.length, active_control_found: Boolean(currentActive), href: location.href, title: document.title };
      }
      await delay(250);
    }
    return { ok: false, status: 'TEMPORARY_CHAT_ENABLE_NOT_CONFIRMED', candidate_count: controls().filter(temporaryControl).length, href: location.href, title: document.title };
  })()`;
}

function buildExperienceInspectionExpression(): string {
  return `(() => {
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const visible = (node) => { if (!(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; };
    const label = (node) => clean([node.getAttribute?.('aria-label'), node.getAttribute?.('title'), node.innerText, node.textContent].filter(Boolean).join(' ')).toLowerCase();
    const exactMode = (text, mode) => { const words = clean(text).toLowerCase().split(' ').filter(Boolean); return words.length > 0 && words.every((word) => word === mode); };
    const active = (node) => node.getAttribute?.('aria-selected') === 'true' || node.getAttribute?.('aria-pressed') === 'true' || node.getAttribute?.('aria-checked') === 'true' || node.getAttribute?.('aria-current') === 'true' || node.getAttribute?.('aria-current') === 'page' || node.getAttribute?.('data-active') === 'true' || node.getAttribute?.('data-selected') === 'true' || ['active','checked','on','selected'].includes(String(node.getAttribute?.('data-state') || '').toLowerCase());
    const outsideSidebar = (node) => !node.closest?.('nav, aside, [data-testid*=sidebar], [class*=sidebar], [data-testid*=history], [class*=history]');
    const nodes = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="switch"], [tabindex], div, span')).filter((node) => visible(node) && outsideSidebar(node));
    const chatNodes = nodes.filter((node) => exactMode(label(node), 'chat'));
    const workNodes = nodes.filter((node) => exactMode(label(node), 'work'));
    const directWorkRadio = nodes.find((node) => node.getAttribute?.('role') === 'radio' && exactMode(label(node), 'work')) || null;
    const directChatRadio = nodes.find((node) => node.getAttribute?.('role') === 'radio' && exactMode(label(node), 'chat')) || null;
    const toggleGroup = directWorkRadio?.closest?.('[role="radiogroup"]') || directChatRadio?.closest?.('[role="radiogroup"]') || null;
    const peerChatControl = toggleGroup ? Array.from(toggleGroup.querySelectorAll('button, [role="radio"]')).find((node) => node !== directWorkRadio && /(^|\\s)chat(\\s|$)/.test(label(node))) || null : null;
    const ancestors = (node) => { const items = []; let current = node?.parentElement || null; for (let depth = 0; current && depth < 5; depth += 1, current = current.parentElement) items.push(current); return items; };
    const pairs = [];
    for (const chatNode of chatNodes) for (const workNode of workNodes) { const workAncestors = ancestors(workNode); const shared = ancestors(chatNode).find((item) => workAncestors.includes(item)) || null; if (!shared || !visible(shared) || !outsideSidebar(shared)) continue; const rect = shared.getBoundingClientRect(); if (rect.width > window.innerWidth * 0.85 || rect.height > Math.max(180, window.innerHeight * 0.25)) continue; const c = chatNode.getBoundingClientRect(); const w = workNode.getBoundingClientRect(); const distance = Math.abs((c.left + c.width / 2) - (w.left + w.width / 2)) + Math.abs((c.top + c.height / 2) - (w.top + w.height / 2)); pairs.push({ chatNode, workNode, shared, area: rect.width * rect.height, distance }); }
    pairs.sort((a, b) => a.area - b.area || a.distance - b.distance);
    const pair = pairs[0] || null;
    const clickable = (node) => node?.closest?.('button, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="switch"], [tabindex]') || node || null;
    const chatControls = (directChatRadio || peerChatControl) ? [directChatRadio || peerChatControl] : (pair ? [clickable(pair.chatNode)].filter(Boolean) : []);
    const workControls = directWorkRadio ? [directWorkRadio] : (pair ? [clickable(pair.workNode)].filter(Boolean) : []);
    const chatActive = chatControls.some(active);
    const workActive = workControls.some(active);
    const messageCount = Array.from(document.querySelectorAll('[data-message-author-role]')).filter(visible).length;
    const composer = document.querySelector('textarea[data-testid="prompt-textarea"], #prompt-textarea, .ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"], [data-testid="prompt-textarea"]');
    const composerText = composer ? clean('value' in composer ? composer.value : (composer.innerText || composer.textContent || '')) : '';
    const root = location.pathname === '/' || location.pathname === '';
    const freshRoot = root && messageCount === 0 && composerText.length === 0;
    const observed = chatActive && !workActive ? 'chat' : (workActive && !chatActive ? 'work' : 'unknown');
    const sample = [...chatControls, ...workControls].slice(0, 8).map((node) => ({ tag: node.tagName, role: node.getAttribute('role'), label: label(node), aria_selected: node.getAttribute('aria-selected'), aria_pressed: node.getAttribute('aria-pressed'), aria_checked: node.getAttribute('aria-checked'), aria_current: node.getAttribute('aria-current'), data_state: node.getAttribute('data-state'), data_active: node.getAttribute('data-active'), data_selected: node.getAttribute('data-selected'), class_name: String(node.className || '').slice(0, 160) }));
    return { ok: chatControls.length > 0 && workControls.length > 0, status: chatControls.length > 0 && workControls.length > 0 ? 'CHATGPT_EXPERIENCE_INSPECTED' : 'CHATGPT_EXPERIENCE_SELECTOR_NOT_FOUND', observed_experience: observed, fresh_root: freshRoot, root, message_count: messageCount, composer_text_length: composerText.length, chat_control_count: chatControls.length, work_control_count: workControls.length, chat_active: chatActive, work_active: workActive, control_sample: sample, href: location.href, title: document.title, readyState: document.readyState };
  })()`;
}

function buildExperienceChatSelectionExpression(): string {
  return `(async () => {
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const visible = (node) => { if (!(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; };
    const label = (node) => clean([node.getAttribute?.('aria-label'), node.getAttribute?.('title'), node.innerText, node.textContent].filter(Boolean).join(' ')).toLowerCase();
    const exactMode = (text, mode) => { const words = clean(text).toLowerCase().split(' ').filter(Boolean); return words.length > 0 && words.every((word) => word === mode); };
    const messageCount = Array.from(document.querySelectorAll('[data-message-author-role]')).filter(visible).length;
    const composer = document.querySelector('textarea[data-testid="prompt-textarea"], #prompt-textarea, .ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"], [data-testid="prompt-textarea"]');
    const readComposerText = () => composer ? clean('value' in composer ? composer.value : (composer.innerText || composer.textContent || '')) : '';
    const composerText = readComposerText();
    const rootSurface = (location.pathname === '/' || location.pathname === '') && messageCount === 0;
    if (!rootSurface) return { ok: false, status: 'CHATGPT_EXPERIENCE_SELECTION_REQUIRES_FRESH_ROOT', href: location.href, message_count: messageCount, composer_text_length: composerText.length };
    let clearedComposerLength = 0;
    let removedStorageKeyCount = 0;
    if (composer && composerText.length > 0) {
      const head = composerText.slice(0, Math.min(96, composerText.length));
      const tail = composerText.slice(-Math.min(96, composerText.length));
      const matchesDraft = (value) => { const text = String(value || ''); return text.includes(composerText) || (head.length >= 32 && tail.length >= 32 && text.includes(head) && text.includes(tail)); };
      for (const storage of [window.localStorage, window.sessionStorage]) for (let index = storage.length - 1; index >= 0; index -= 1) { const key = storage.key(index); if (!key) continue; const value = storage.getItem(key) || ''; if (!matchesDraft(value)) continue; storage.removeItem(key); removedStorageKeyCount += 1; }
      composer.focus?.();
      if (composer instanceof HTMLTextAreaElement) { const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value'); if (descriptor?.set) descriptor.set.call(composer, ''); else composer.value = ''; }
      else { const range = document.createRange(); range.selectNodeContents(composer); const selection = window.getSelection(); selection?.removeAllRanges(); selection?.addRange(range); document.execCommand('delete', false); }
      composer.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'deleteContentBackward', data: null }));
      composer.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
      clearedComposerLength = composerText.length;
    }
    const outsideSidebar = (node) => !node.closest?.('nav, aside, [data-testid*=sidebar], [class*=sidebar], [data-testid*=history], [class*=history]');
    const nodes = Array.from(document.querySelectorAll('button, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="switch"], [tabindex], div, span')).filter((node) => visible(node) && outsideSidebar(node));
    const chatNodes = nodes.filter((node) => exactMode(label(node), 'chat'));
    const workNodes = nodes.filter((node) => exactMode(label(node), 'work'));
    const directWorkRadio = nodes.find((node) => node.getAttribute?.('role') === 'radio' && exactMode(label(node), 'work')) || null;
    const directChatRadio = nodes.find((node) => node.getAttribute?.('role') === 'radio' && exactMode(label(node), 'chat')) || null;
    const toggleGroup = directWorkRadio?.closest?.('[role="radiogroup"]') || directChatRadio?.closest?.('[role="radiogroup"]') || null;
    const peerChatControl = toggleGroup ? Array.from(toggleGroup.querySelectorAll('button, [role="radio"]')).find((node) => node !== directWorkRadio && /(^|\\s)chat(\\s|$)/.test(label(node))) || null : null;
    const ancestors = (node) => { const items = []; let current = node?.parentElement || null; for (let depth = 0; current && depth < 5; depth += 1, current = current.parentElement) items.push(current); return items; };
    const pairs = [];
    for (const chatNode of chatNodes) for (const workNode of workNodes) { const workAncestors = ancestors(workNode); const shared = ancestors(chatNode).find((item) => workAncestors.includes(item)) || null; if (!shared || !visible(shared) || !outsideSidebar(shared)) continue; const rect = shared.getBoundingClientRect(); if (rect.width > window.innerWidth * 0.85 || rect.height > Math.max(180, window.innerHeight * 0.25)) continue; const c = chatNode.getBoundingClientRect(); const w = workNode.getBoundingClientRect(); const distance = Math.abs((c.left + c.width / 2) - (w.left + w.width / 2)) + Math.abs((c.top + c.height / 2) - (w.top + w.height / 2)); pairs.push({ chatNode, workNode, shared, area: rect.width * rect.height, distance }); }
    pairs.sort((a, b) => a.area - b.area || a.distance - b.distance);
    const pair = pairs[0] || null;
    const clickable = (node) => node?.closest?.('button, [role="button"], [role="tab"], [role="radio"], [role="option"], [role="menuitem"], [role="switch"], [tabindex]') || node || null;
    const chat = directChatRadio || peerChatControl || (pair ? clickable(pair.chatNode) : null);
    const work = directWorkRadio || (pair ? clickable(pair.workNode) : null);
    const chatControls = chat ? [chat] : [];
    const workControls = work ? [work] : [];
    if (!chat || !work) return { ok: false, status: 'CHATGPT_EXPERIENCE_CHAT_CONTROL_NOT_FOUND', chat_control_count: chatControls.length, work_control_count: workControls.length, chat_text_node_count: chatNodes.length, work_text_node_count: workNodes.length, pair_count: pairs.length, href: location.href };
    const chatRect = chat.getBoundingClientRect();
    const clickCenterX = chatRect.left + chatRect.width / 2;
    const clickCenterY = chatRect.top + chatRect.height / 2;
    chat.focus?.();
    chat.click();
    await delay(120);
    const hit = document.elementFromPoint(clickCenterX, clickCenterY);
    const workRect = work?.getBoundingClientRect?.() || null;
    return { ok: true, status: 'CHATGPT_EXPERIENCE_CHAT_SELECTION_ATTEMPTED', chat_control_count: chatControls.length, work_control_count: workControls.length, clicked_label: label(chat), click_center_x: clickCenterX, click_center_y: clickCenterY, work_center_x: workRect ? workRect.left + workRect.width / 2 : null, work_center_y: workRect ? workRect.top + workRect.height / 2 : null, hit_tag: hit?.tagName || null, hit_role: hit?.getAttribute?.('role') || null, hit_label: hit ? label(hit) : null, chat_disabled: chat.hasAttribute?.('disabled') || chat.getAttribute?.('aria-disabled') === 'true', chat_tabindex: chat.getAttribute?.('tabindex') || null, chat_pointer_events: getComputedStyle(chat).pointerEvents, cleared_composer_length: clearedComposerLength, removed_storage_key_count: removedStorageKeyCount, href: location.href, title: document.title };
  })()`;
}

function buildReasoningInspectionExpression(): string {
  return `(() => { const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const textOf = (node) => clean([node.getAttribute?.('aria-label'), node.getAttribute?.('title'), node.getAttribute?.('data-testid'), node.innerText, node.textContent].filter(Boolean).join(' ')); const badLabel = (text) => /\\bpin\\b|sidebar|history|conversation|delete chat|archive|rename|share|library|account|profile|user menu|settings|oleksandr/i.test(text); const composer = document.querySelector('textarea[data-testid="prompt-textarea"], #prompt-textarea, .ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"], [data-testid="prompt-textarea"]'); const surface = composer ? (composer.closest('[data-testid*=composer], [class*=composer]') || composer.closest('form') || composer.closest('main') || document) : document; const composerRect = composer?.getBoundingClientRect?.() || null; const nearComposer = (node) => { const rect = node.getBoundingClientRect(); if (node.closest('nav, aside, [data-testid*=sidebar], [class*=sidebar]')) return false; if (surface !== document && surface.contains(node)) return true; if (composerRect && Math.abs(rect.top - composerRect.top) < 180 && rect.left > window.innerWidth * 0.12) return true; return rect.top > window.innerHeight * 0.35 && rect.left > window.innerWidth * 0.12; }; const rawControls = Array.from(surface.querySelectorAll('button, [role="button"], [role="combobox"]')).concat(Array.from(document.querySelectorAll('button, [role="button"], [role="combobox"]')).filter(nearComposer)); const controls = Array.from(new Set(rawControls)).filter(visible).map((node) => ({ text: textOf(node), rect: (() => { const r = node.getBoundingClientRect(); return { left: Math.round(r.left), top: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) }; })() })).filter((item) => item.text.length > 0 && !badLabel(item.text)); const modelControl = controls.find((item) => /gpt[-\\s]*[0-9]|5\\.5|model|thinking|reasoning|instant|\\bmedium\\b|\\bhigh\\b|extra high|\\blow\\b/i.test(item.text)) || null; const source = String(modelControl?.text || controls.map((item) => item.text).join(' | ')); const mode = /agent mode|\\bagent\\b/i.test(source) ? 'agent' : (/thinking|reasoning/i.test(source) ? 'thinking' : (/instant/i.test(source) ? 'instant' : 'unknown')); const effort = /extra high|xhigh|\\bhigh\\b/i.test(source) ? 'high' : (/\\bmedium\\b/i.test(source) ? 'medium' : (/\\blow\\b/i.test(source) ? 'low' : 'unknown')); return { ok: mode !== 'unknown' && effort !== 'unknown', status: mode !== 'unknown' && effort !== 'unknown' ? 'CHATGPT_REASONING_INSPECTED' : 'CHATGPT_REASONING_UNRESOLVED', observed_mode: mode, observed_effort: effort, observed_model_label: modelControl?.text || source || null, control_sample: controls.slice(0, 30), href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function buildReasoningSelectionExpression(effort: "medium" | "high", model?: "gpt-5.5"): string {
  const expectedEffort = JSON.stringify(effort);
  const expectedModel = JSON.stringify(model ?? null);
  return `(async () => { const expectedEffort = ${expectedEffort}; const expectedModel = ${expectedModel}; const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const label = (node) => clean([node.getAttribute?.('aria-label'), node.getAttribute?.('title'), node.getAttribute?.('data-testid'), node.innerText, node.textContent].filter(Boolean).join(' ')).toLowerCase(); const badLabel = (text) => /\\bpin\\b|sidebar|history|conversation|delete chat|archive|rename|share|library|project|projects|recents|pinned|chats|show more|open project|open conversation|send|submit|stop|account|profile|user menu|settings|oleksandr/.test(text); const composer = document.querySelector('textarea[data-testid="prompt-textarea"], #prompt-textarea, .ProseMirror[contenteditable="true"], div[contenteditable="true"][role="textbox"], [data-testid="prompt-textarea"]'); const surface = composer ? (composer.closest('[data-testid*=composer], [class*=composer]') || composer.closest('form') || composer.closest('main') || document) : document; const composerRect = composer?.getBoundingClientRect?.() || null; const nearComposer = (node) => { const rect = node.getBoundingClientRect(); if (node.closest('nav, aside, [data-testid*=sidebar], [class*=sidebar]')) return false; if (surface !== document && surface.contains(node)) return true; if (composerRect && Math.abs(rect.top - composerRect.top) < 180 && rect.left > window.innerWidth * 0.12) return true; return rect.top > window.innerHeight * 0.35 && rect.left > window.innerWidth * 0.12; }; const scopedControls = () => Array.from(new Set(Array.from(surface.querySelectorAll('button, [role="button"], [role="combobox"]')).concat(Array.from(document.querySelectorAll('button, [role="button"], [role="combobox"]')).filter(nearComposer)))).filter(visible); const menuControls = () => Array.from(document.querySelectorAll('button, [role="button"], [role="combobox"], [role="menuitem"], [role="option"]')).filter(visible); const effortLabel = (text) => text.includes('medium') || text.includes('extra high') || /(^|\\s)high(\\s|$)/.test(text) || /(^|\\s)low(\\s|$)/.test(text); const structuralPicker = (node) => { const rect = node.getBoundingClientRect(); const text = label(node); const inComposerBand = composerRect && Math.abs(rect.top - composerRect.top) < 180 && rect.left > window.innerWidth * 0.25 && rect.top > window.innerHeight * 0.45; const bottomBand = rect.top > window.innerHeight * 0.60 && rect.left > window.innerWidth * 0.25; return (inComposerBand || bottomBand) && (node.getAttribute('aria-haspopup') === 'menu' || node.getAttribute('aria-expanded') !== null || node.getAttribute('role') === 'combobox') && !badLabel(text); }; const scoped = scopedControls(); const picker = scoped.find((node) => /model|gpt[-\\s]*[0-9]|5\\.5|instant|thinking|reasoning/.test(label(node)) && !badLabel(label(node))) || scoped.find((node) => effortLabel(label(node)) && !badLabel(label(node))) || scoped.find(structuralPicker) || null; if (!picker) return { ok: false, status: 'CHATGPT_REASONING_PICKER_NOT_FOUND', requested_model: expectedModel, requested_effort: expectedEffort, control_sample: scoped.map((node) => label(node)).filter(Boolean).slice(0, 30) }; const pickerLabel = label(picker); const pickerIsEffort = effortLabel(pickerLabel) && !/model|gpt[-\\s]*[0-9]|5\\.5|instant|thinking|reasoning/.test(pickerLabel); picker.click(); await delay(500); let modelControl = null; if (pickerIsEffort) { const effortPattern = expectedEffort === 'high' ? /extra high|xhigh|\\bhigh\\b/ : /\\bmedium\\b/; const effortControl = menuControls().find((node) => effortPattern.test(label(node)) && !/instant|agent|pin|sidebar|history|conversation/.test(label(node))) || (effortPattern.test(pickerLabel) ? picker : null); if (!effortControl) return { ok: false, status: 'CHATGPT_REASONING_EFFORT_OPTION_NOT_FOUND', requested_model: expectedModel, requested_effort: expectedEffort, picker_label: pickerLabel, model_label: null, thinking_label: null, control_sample: menuControls().map((node) => label(node)).filter(Boolean).slice(0, 50) }; if (effortControl !== picker) { effortControl.click(); await delay(600); } return { ok: true, status: 'CHATGPT_REASONING_EFFORT_SELECTION_ATTEMPTED', requested_mode: 'thinking', requested_model: expectedModel, requested_effort: expectedEffort, picker_label: pickerLabel, model_label: null, thinking_label: null, effort_label: label(effortControl) }; } if (expectedModel === 'gpt-5.5') { const modelPattern = /(?:gpt[-\\s]*)?5\\.5\\b|\\b5\\.5\\b/; modelControl = menuControls().find((node) => modelPattern.test(label(node)) && !/mini|legacy|temporary|pin|sidebar|history|conversation/.test(label(node))) || null; if (modelControl) { modelControl.click(); await delay(600); } } const thinking = menuControls().find((node) => /thinking|reasoning/.test(label(node)) && !/instant|agent|pin|sidebar|history|conversation/.test(label(node))) || null; if (!thinking) return { ok: false, status: 'CHATGPT_REASONING_THINKING_OPTION_NOT_FOUND', requested_model: expectedModel, requested_effort: expectedEffort, picker_label: label(picker), model_label: modelControl ? label(modelControl) : null, control_sample: menuControls().map((node) => label(node)).filter(Boolean).slice(0, 50) }; thinking.click(); await delay(500); const effortPattern = expectedEffort === 'high' ? /extra high|xhigh|\\bhigh\\b/ : /\\bmedium\\b/; const effortControl = menuControls().find((node) => effortPattern.test(label(node)) && !/instant|agent|pin|sidebar|history|conversation/.test(label(node))) || null; if (!effortControl) return { ok: false, status: 'CHATGPT_REASONING_EFFORT_OPTION_NOT_FOUND', requested_model: expectedModel, requested_effort: expectedEffort, picker_label: label(picker), model_label: modelControl ? label(modelControl) : null, thinking_label: label(thinking), control_sample: menuControls().map((node) => label(node)).filter(Boolean).slice(0, 50) }; effortControl.click(); await delay(600); return { ok: true, status: 'CHATGPT_REASONING_SELECTION_ATTEMPTED', requested_mode: 'thinking', requested_model: expectedModel, requested_effort: expectedEffort, picker_label: label(picker), model_label: modelControl ? label(modelControl) : null, thinking_label: label(thinking), effort_label: label(effortControl) }; })()`;
}

function buildStorageQuotaDialogDismissExpression(): string {
  return `(async () => {
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim();
    const visible = (node) => { if (!(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'; };
    const textOf = (node) => clean([node.innerText, node.textContent, node.getAttribute?.('aria-label'), node.getAttribute?.('title')].filter(Boolean).join(' '));
    const quotaPattern = /(not enough|insufficient|ran out of|out of).{0,50}(storage|disk|memory|space)|(?:storage|disk|memory).{0,50}(full|limit|quota|space)|free up.{0,40}(storage|disk|memory|space)|optimi[sz]e.{0,40}(storage|disk|memory|space)|buy.{0,30}(more|additional).{0,30}(storage|disk|memory|space)|upgrade.{0,40}(storage|disk|memory|space)|(?:не хватает|недостаточно|закончилось|переполнено).{0,50}(места|памяти|хранилища|диска)|(?:место|память|хранилище|диск).{0,50}(закончилось|переполнено|лимит)/i;
    const surfaces = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).filter(visible);
    const dialog = surfaces.find((node) => quotaPattern.test(textOf(node))) || null;
    if (!dialog) return { ok: true, dismissed: false, status: 'STORAGE_QUOTA_DIALOG_NOT_PRESENT', dialog_count: surfaces.length, href: location.href, title: document.title };
    const controls = Array.from(dialog.querySelectorAll('button, [role="button"]')).filter(visible);
    const label = (node) => textOf(node).toLowerCase();
    const close = controls.find((node) => /^(close|dismiss|not now|cancel|x)$/.test(label(node)))
      || controls.find((node) => /close|dismiss|not now|cancel/.test(label(node)))
      || controls.find((node) => /close/.test(String(node.getAttribute('aria-label') || node.getAttribute('title') || '').toLowerCase()))
      || null;
    if (close) close.click();
    else document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    await delay(350);
    const stillVisible = visible(dialog) && document.contains(dialog);
    return { ok: !stillVisible, dismissed: !stillVisible, status: !stillVisible ? 'STORAGE_QUOTA_DIALOG_DISMISSED' : 'STORAGE_QUOTA_DIALOG_DISMISS_NOT_CONFIRMED', method: close ? 'close_control' : 'escape', dialog_text_sample: textOf(dialog).slice(0, 300), control_labels: controls.map(label).filter(Boolean).slice(0, 20), href: location.href, title: document.title };
  })()`;
}

function buildComposerPreflightExpression(): string {
  return `(() => { const composerSelectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const sendSelectors = ['button[data-testid="send-button"]', 'button[data-testid="composer-submit-button"]', 'button[data-testid*="send" i]', 'button[data-testid*="submit" i]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="send" i]', 'button[aria-label*="submit" i]', '#composer-submit-button', 'form button[type="submit"]']; const readText = (node) => { if (!node) return ''; if ('value' in node) return String(node.value || ''); const rendered = String(node.innerText || ''); if (rendered.length > 0 && !(rendered.trim().length === 0 && String(node.textContent || '').length === 0)) return rendered; const clone = node.cloneNode(true); for (const excluded of clone.querySelectorAll?.('[contenteditable="false"], button, input, [data-testid*=attachment], [data-testid*=file], [class*=attachment], [class*=file], [aria-label*=attachment i], [aria-label*=file i]') || []) excluded.remove(); return String(clone.textContent || ''); }; const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const composerCandidates = composerSelectors.map((selector) => document.querySelector(selector)).filter(Boolean); let composerNode = composerCandidates.find((node) => node instanceof HTMLTextAreaElement || node.getAttribute('contenteditable') === 'true' || node.classList.contains('ProseMirror')); if (composerNode && !(composerNode instanceof HTMLTextAreaElement) && composerNode.getAttribute('contenteditable') !== 'true' && composerNode.querySelector) composerNode = composerNode.querySelector('textarea, [contenteditable="true"], .ProseMirror'); const composerContainer = composerNode ? (composerNode.closest('form') || composerNode.closest('[data-testid*=composer], [class*=composer], main') || document) : document; const explicitSendNode = sendSelectors.map((selector) => document.querySelector(selector)).filter(Boolean).find(visible) || null; const nearbyButtons = Array.from((composerContainer || document).querySelectorAll('button')).filter((node) => visible(node)); const enabledNearbyButtons = nearbyButtons.filter((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true'); const sendNode = explicitSendNode || enabledNearbyButtons.find((node) => { const label = String(node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('data-testid') || node.innerText || node.textContent || '').toLowerCase(); if (label.includes('send') || label.includes('submit') || label.includes('arrow')) return true; const svgCount = node.querySelectorAll('svg').length; const text = String(node.innerText || node.textContent || '').trim(); return svgCount > 0 && text.length <= 40; }) || null; const composerRect = composerNode && composerNode.getBoundingClientRect ? composerNode.getBoundingClientRect() : null; const sendRect = sendNode && sendNode.getBoundingClientRect ? sendNode.getBoundingClientRect() : null; const intersects = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top; const viewportArea = Math.max(1, window.innerWidth * window.innerHeight); const blockers = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-radix-popper-content-wrapper], [data-headlessui-state], .fixed, .absolute')).filter((node) => visible(node)).map((node) => { const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); const z = Number.parseInt(style.zIndex || '0', 10) || 0; const area = rect.width * rect.height; const coversComposer = Boolean(intersects(rect, composerRect) || intersects(rect, sendRect)); const modal = node.getAttribute('aria-modal') === 'true' || node.getAttribute('role') === 'dialog'; const pointerEvents = String(style.pointerEvents || '').toLowerCase(); const passThrough = pointerEvents === 'none'; const highLayer = (style.position === 'fixed' || style.position === 'absolute') && z >= 20 && area > 5000 && !passThrough; return { node, rect, style, z, area, coversComposer, modal, highLayer, pointerEvents, passThrough }; }).filter((item) => (item.modal || item.highLayer) && (item.coversComposer || item.area > viewportArea * 0.15)).sort((a, b) => (b.modal === a.modal ? b.z - a.z : (b.modal ? 1 : -1))); const blocker = blockers[0] || null; const sendDisabled = sendNode ? Boolean(sendNode.disabled) || sendNode.getAttribute('aria-disabled') === 'true' : true; const composerText = composerNode ? readText(composerNode).trim() : ''; const overlayText = blocker ? String(blocker.node.innerText || blocker.node.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 300) : ''; const messageNodes = Array.from(document.querySelectorAll('[data-message-author-role]')).filter(visible); const userMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'user'); const assistantMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'assistant'); const visibleTextSample = String(document.body?.innerText || document.documentElement?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300); const temporaryChat = visibleTextSample.toLowerCase().includes('temporary chat'); const overlay = blocker ? { present: true, role: blocker.node.getAttribute('role'), ariaModal: blocker.node.getAttribute('aria-modal'), zIndex: blocker.z, coversComposer: blocker.coversComposer, pointerEvents: blocker.pointerEvents, passThrough: blocker.passThrough, textSample: overlayText, tag: blocker.node.tagName, className: String(blocker.node.className || '').slice(0, 200) } : { present: false }; const composer = { found: Boolean(composerNode), visible: Boolean(composerNode && visible(composerNode)), textLength: composerText.length, candidateCount: composerCandidates.length, active: document.activeElement === composerNode }; const sendControl = { found: Boolean(sendNode), enabled: Boolean(sendNode && !sendDisabled), disabled: sendDisabled }; const ok = composer.found && composer.visible && sendControl.found && sendControl.enabled && overlay.present !== true; return { ok, status: ok ? 'COMPOSER_PREFLIGHT_READY' : (overlay.present ? 'COMPOSER_PREFLIGHT_BLOCKED_OVERLAY' : 'COMPOSER_PREFLIGHT_NOT_READY'), composer, sendControl, overlay, href: location.href, title: document.title, visible_text_sample: visibleTextSample, message_count: messageNodes.length, user_message_count: userMessages.length, assistant_message_count: assistantMessages.length, temporary_chat: temporaryChat, readyState: document.readyState, visibility_state: document.visibilityState, has_focus: document.hasFocus(), hidden: document.hidden }; })()`;
}

function buildRenameLatestConversationExpression(title: string, knownChatId?: string | null): string {
  const desiredTitle = JSON.stringify(title);
  const directChatId = JSON.stringify(knownChatId ?? "");
  return `(async () => { const desiredTitle = ${desiredTitle}; const directChatId = ${directChatId}; const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const extractChatId = (href) => { try { const url = new URL(href, location.origin); const parts = url.pathname.split('/').filter(Boolean); for (let index = 0; index < parts.length - 1; index += 1) { if (parts[index] === 'c' || parts[index] === 'chat') return parts[index + 1] || null; } return null; } catch { return null; } }; const fetchWithTimeout = async (url, init) => { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 4000); try { return await fetch(url, { ...init, signal: controller.signal }); } catch (error) { return { ok: false, status: 0, statusText: String(error), json: async () => null, text: async () => String(error).slice(0, 300), headers: { get: () => null } }; } finally { clearTimeout(timer); } }; if (directChatId) { const key = directChatId + '::' + desiredTitle; const root = window.__chatgptLifecycleRenamePatch || (window.__chatgptLifecycleRenamePatch = {}); root[key] = { ok: false, status: 'CHAT_TITLE_RENAME_PATCH_STARTED', chat_id: directChatId, desired_title: desiredTitle, started_at: Date.now(), href: location.href, title: document.title }; const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials: 'include' }); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(() => null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); const renameHeaders = accessToken ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken } : { 'Content-Type': 'application/json' }; const controller = new AbortController(); const abortTimer = setTimeout(() => { try { controller.abort(); } catch (_) {} root[key] = { ok: false, status: 'CHAT_TITLE_RENAME_PATCH_ABORTED', chat_id: directChatId, desired_title: desiredTitle, started_at: root[key] && root[key].started_at || Date.now(), checked_at: Date.now(), href: location.href, title: document.title }; }, 4000); fetch('/backend-api/conversation/' + encodeURIComponent(directChatId), { method: 'PATCH', credentials: 'include', signal: controller.signal, headers: renameHeaders, body: JSON.stringify({ title: desiredTitle }) }).then(async (response) => { clearTimeout(abortTimer); const text = await response.text().catch(() => ''); if (response.ok) document.title = desiredTitle + ' | ChatGPT'; root[key] = { ok: response.ok, status: response.ok ? 'CHAT_TITLE_RENAME_PATCH_SUCCEEDED' : 'CHAT_TITLE_RENAME_PATCH_FAILED', chat_id: directChatId, desired_title: desiredTitle, http_status: response.status, http_status_text: response.statusText, body_preview: text.slice(0, 300), started_at: root[key] && root[key].started_at || Date.now(), checked_at: Date.now(), href: location.href, title: document.title }; }).catch((error) => { clearTimeout(abortTimer); root[key] = { ok: false, status: error && error.name === 'AbortError' ? 'CHAT_TITLE_RENAME_PATCH_ABORTED' : 'CHAT_TITLE_RENAME_PATCH_ERROR', chat_id: directChatId, desired_title: desiredTitle, error: String(error && error.message || error), started_at: root[key] && root[key].started_at || Date.now(), checked_at: Date.now(), href: location.href, title: document.title }; }); return { ok: true, status: 'CHAT_TITLE_RENAME_REQUEST_STARTED', chat_id: directChatId, selected_source: 'selected_target_chat_id', desired_title: desiredTitle, patch_state_key: key, href: location.href, title: document.title }; } const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials: 'include' }); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(() => null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); const headers = accessToken ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken } : { 'Content-Type': 'application/json' }; const currentChatId = extractChatId(location.href); const linkIds = Array.from(document.querySelectorAll('a[href*="/c/"], a[href*="/chat/"]')).map((node) => extractChatId(node.getAttribute('href') || '')).filter(Boolean); const candidateIds = []; if (currentChatId) candidateIds.push({ id: currentChatId, source: 'location' }); for (const id of linkIds) { if (!candidateIds.some((item) => item.id === id)) candidateIds.push({ id, source: 'sidebar_link' }); } const listResponse = await fetchWithTimeout('/backend-api/conversations?offset=0&limit=20&order=updated', { method: 'GET', credentials: 'include', headers }); const listJson = listResponse && listResponse.ok ? await listResponse.json().catch(() => null) : null; const pushConversation = (value, source) => { if (!value || typeof value !== 'object') return; const id = value.id || value.conversation_id || value.conversationId || value.uuid; if (typeof id === 'string' && id.length > 8 && !candidateIds.some((item) => item.id === id)) candidateIds.push({ id, source, title: clean(value.title || value.name || '') || null, update_time: value.update_time || value.updated_at || value.create_time || null }); }; const walk = (value) => { if (Array.isArray(value)) { for (const item of value) walk(item); return; } if (!value || typeof value !== 'object') return; pushConversation(value, 'conversation_list'); for (const key of ['items', 'conversations', 'data']) walk(value[key]); }; walk(listJson); const selected = candidateIds[0] || null; if (!selected) return { ok: false, status: 'CHAT_RENAME_CHAT_ID_NOT_RESOLVED', desired_title: desiredTitle, auth_session_http_status: sessionResponse?.status ?? null, conversation_list_http_status: listResponse?.status ?? null, href: location.href, title: document.title }; const conversationPath = '/backend-api/conversation/' + encodeURIComponent(selected.id); const before = await fetchWithTimeout(conversationPath, { method: 'GET', credentials: 'include', headers }); const beforeJson = before && before.ok ? await before.json().catch(() => null) : null; const beforePreview = before && !before.ok && before.text ? await before.text().then((text) => text.slice(0, 300)).catch(() => null) : null; const response = await fetchWithTimeout(conversationPath, { method: 'PATCH', credentials: 'include', headers, body: JSON.stringify({ title: desiredTitle }) }); const responsePreview = response && !response.ok && response.text ? await response.text().then((text) => text.slice(0, 300)).catch(() => null) : null; const ok = Boolean(response && response.ok); if (ok) document.title = desiredTitle + ' | ChatGPT'; return { ok, status: ok ? 'CHAT_TITLE_RENAMED' : 'CHAT_TITLE_RENAME_REQUEST_FAILED', chat_id: selected.id, selected_source: selected.source, current_title: clean(beforeJson?.title || selected.title || ''), desired_title: desiredTitle, http_status: response?.status ?? null, http_status_text: response?.statusText ?? null, response_body_preview: responsePreview, auth_session_http_status: sessionResponse?.status ?? null, auth_token_present: Boolean(accessToken), conversation_get_http_status: before?.status ?? null, conversation_get_body_preview: beforePreview, conversation_list_http_status: listResponse?.status ?? null, candidate_count: candidateIds.length, href: location.href, title: document.title }; })()`;
}

function buildRenamePatchStateExpression(chatId: string, title: string): string {
  const safeChatId = JSON.stringify(chatId);
  const desiredTitle = JSON.stringify(title);
  return `(() => { const chatId = ${safeChatId}; const desiredTitle = ${desiredTitle}; const key = chatId + '::' + desiredTitle; const root = window.__chatgptLifecycleRenamePatch || {}; const state = root[key] || null; if (state && !state.checked_at && (Date.now() - Number(state.started_at || 0)) > 4500) { root[key] = Object.assign({}, state, { ok: false, status: 'CHAT_TITLE_RENAME_PATCH_ABORTED', checked_at: Date.now() }); return root[key]; } return Object.assign({ ok: false, status: 'CHAT_TITLE_RENAME_PATCH_PENDING', chat_id: chatId, desired_title: desiredTitle }, state || {}); })()`;
}

function buildBackendTitleConfirmationExpression(chatId: string, title: string): string {
  const safeChatId = JSON.stringify(chatId);
  const desiredTitle = JSON.stringify(title);
  return `(() => { const chatId = ${safeChatId}; const desiredTitle = ${desiredTitle}; const key = chatId + '::' + desiredTitle; const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const root = window.__chatgptLifecycleBackendConfirm || (window.__chatgptLifecycleBackendConfirm = {}); const current = root[key]; if (!current || (Date.now() - Number(current.started_at || 0)) > 10000) { root[key] = { ok: false, status: 'CHAT_BACKEND_TITLE_PENDING', chat_id: chatId, desired_title: desiredTitle, backend_title: null, started_at: Date.now() }; const controller = new AbortController(); const abortTimer = setTimeout(() => { try { controller.abort(); } catch (_) {} root[key] = { ok: false, status: 'CHAT_BACKEND_CONFIRM_ABORTED', chat_id: chatId, desired_title: desiredTitle, backend_title: null, started_at: root[key] && root[key].started_at || Date.now(), checked_at: Date.now() }; }, 2500); fetch('/backend-api/conversation/' + encodeURIComponent(chatId), { method: 'GET', credentials: 'include', signal: controller.signal, headers: { accept: 'application/json, text/plain, */*' } }).then(async (response) => { clearTimeout(abortTimer); const text = await response.text(); const contentType = response.headers.get('content-type') || ''; const isJson = contentType.toLowerCase().includes('json') || text.trim().startsWith('{') || text.trim().startsWith('['); let json = {}; if (isJson && text) json = JSON.parse(text); const backendTitle = clean(json && (json.title || (json.conversation && json.conversation.title))); root[key] = { ok: response.ok && backendTitle === desiredTitle, status: response.ok && backendTitle === desiredTitle ? 'CHAT_BACKEND_TITLE_CONFIRMED' : 'CHAT_BACKEND_TITLE_PENDING', chat_id: chatId, desired_title: desiredTitle, backend_title: backendTitle || null, http_status: response.status, http_status_text: response.statusText, content_type: contentType, body_preview: backendTitle ? null : text.slice(0, 300), started_at: root[key] && root[key].started_at || Date.now(), checked_at: Date.now() }; }).catch((error) => { clearTimeout(abortTimer); root[key] = { ok: false, status: error && error.name === 'AbortError' ? 'CHAT_BACKEND_CONFIRM_ABORTED' : 'CHAT_BACKEND_CONFIRM_REQUEST_FAILED', chat_id: chatId, desired_title: desiredTitle, backend_title: null, error: String(error && error.message || error), started_at: root[key] && root[key].started_at || Date.now(), checked_at: Date.now() }; }); } const state = root[key]; if (state && !state.checked_at && (Date.now() - Number(state.started_at || 0)) > 2500) { root[key] = Object.assign({}, state, { ok: false, status: 'CHAT_BACKEND_CONFIRM_ABORTED', backend_title: state.backend_title || null, checked_at: Date.now() }); } return Object.assign({ ok: false, status: 'CHAT_BACKEND_TITLE_PENDING', chat_id: chatId, desired_title: desiredTitle }, root[key] || {}); })()`;
}

function buildSidebarUiRenameExpression(chatId: string, title: string): string {
  const safeChatId = JSON.stringify(chatId);
  const desiredTitle = JSON.stringify(title);
  return `(() => { const chatId = ${safeChatId}; const desiredTitle = ${desiredTitle}; const key = chatId + '::' + desiredTitle; const root = window.__chatgptLifecycleUiRename || (window.__chatgptLifecycleUiRename = {}); const write = (value) => { root[key] = Object.assign({ chat_id: chatId, desired_title: desiredTitle, href: location.href, title: document.title, checked_at: Date.now() }, value); }; write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_STARTED', started_at: Date.now() }); setTimeout(() => { (async () => { const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms)); const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const setValue = (node, value) => { node.focus && node.focus(); if (node instanceof HTMLInputElement && node.type === 'file') return false; if (node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement) { const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; const descriptor = Object.getOwnPropertyDescriptor(proto, 'value'); if (descriptor && descriptor.set) descriptor.set.call(node, value); else node.value = value; node.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: value })); node.dispatchEvent(new Event('change', { bubbles: true, cancelable: true })); return true; } if (node.getAttribute && node.getAttribute('contenteditable') === 'true') { node.textContent = value; node.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText', data: value })); return true; } return false; }; const anchor = Array.from(document.querySelectorAll('a[href*=\"/c/\"], a[href*=\"/chat/\"]')).find((node) => String(node.href || node.getAttribute('href') || '').includes(chatId)); if (!anchor) return write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_FAILED_ANCHOR_NOT_FOUND' }); let row = anchor; for (let index = 0; index < 8 && row.parentElement; index += 1) { row = row.parentElement; if (Array.from(row.querySelectorAll('button')).filter(visible).length > 0) break; } anchor.scrollIntoView({ block: 'center' }); const rowButtons = Array.from(row.querySelectorAll('button')).filter(visible); const menuButton = rowButtons.find((node) => /more|menu|options|actions|open/i.test(String(node.getAttribute('aria-label') || node.getAttribute('title') || node.dataset?.testid || ''))) || rowButtons[rowButtons.length - 1] || null; if (!menuButton) return write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_FAILED_MENU_NOT_FOUND', row_text: clean(row.innerText || row.textContent).slice(0, 300) }); menuButton.click(); write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_MENU_OPENED' }); await delay(700); const menuItems = Array.from(document.querySelectorAll('[role=\"menuitem\"], button, [data-radix-collection-item], [cmdk-item], [role=\"option\"]')).filter(visible); const renameItem = menuItems.find((node) => /rename|edit name|edit title/i.test(clean(node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('title') || ''))); if (!renameItem) return write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_FAILED_ACTION_NOT_FOUND', menu_text_sample: menuItems.map((node) => clean(node.innerText || node.textContent || node.getAttribute('aria-label') || '')).filter(Boolean).slice(0, 20) }); renameItem.click(); write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_EDITOR_OPENING' }); await delay(900); const editors = Array.from(document.querySelectorAll('input:not([type=\"file\"]), textarea, [contenteditable=\"true\"]')).filter(visible); const active = document.activeElement && visible(document.activeElement) ? document.activeElement : null; const editor = (active && (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement || active.getAttribute('contenteditable') === 'true') ? active : null) || editors.find((node) => node.closest('[role=\"dialog\"], [role=\"menu\"], [data-radix-popper-content-wrapper]')) || editors[editors.length - 1] || null; if (!editor) return write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_FAILED_EDITOR_NOT_FOUND', editor_count: editors.length }); const applied = setValue(editor, desiredTitle); write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_INPUT_APPLIED', input_applied: applied }); await delay(400); const confirmButtons = Array.from(document.querySelectorAll('button, [role=\"button\"]')).filter(visible); const confirmButton = confirmButtons.find((node) => /save|done|rename|confirm|ok/i.test(clean(node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('title') || '')) && !/cancel/i.test(clean(node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('title') || ''))); if (confirmButton) confirmButton.click(); else editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); await delay(1000); write({ ok: applied, status: applied ? 'CHAT_TITLE_UI_RENAME_FINISHED_ATTEMPTED' : 'CHAT_TITLE_UI_RENAME_FAILED_INPUT_NOT_APPLIED', confirm_button_used: Boolean(confirmButton) }); })().catch((error) => write({ ok: false, status: 'CHAT_TITLE_UI_RENAME_FAILED_ERROR', error: String(error && error.message || error) })); }, 0); return { ok: true, status: 'CHAT_TITLE_UI_RENAME_STARTED', chat_id: chatId, desired_title: desiredTitle, state_key: key, href: location.href, title: document.title }; })()`;
}

function extractCanonicalConfirmedTitle(record: Record<string, unknown>, desiredTitle: string): string | null {
  const anchors = Array.isArray(record.anchor_titles) ? record.anchor_titles.map((value) => asString(value)).filter((value): value is string => Boolean(value)) : [];
  const exactAnchor = anchors.find((value) => value === desiredTitle) ?? null;
  if (exactAnchor) return exactAnchor;
  const documentTitle = asString(record.document_title);
  if (documentTitle && documentTitle.includes(desiredTitle)) return desiredTitle;
  return documentTitle;
}

function buildSidebarUiRenameStateExpression(chatId: string, title: string): string {
  const safeChatId = JSON.stringify(chatId);
  const desiredTitle = JSON.stringify(title);
  return `(() => { const chatId = ${safeChatId}; const desiredTitle = ${desiredTitle}; const key = chatId + '::' + desiredTitle; const root = window.__chatgptLifecycleUiRename || {}; const state = root[key] || null; if (!state) return { ok: false, status: 'CHAT_TITLE_UI_RENAME_STATE_PENDING', chat_id: chatId, desired_title: desiredTitle }; return Object.assign({ ok: false, status: 'CHAT_TITLE_UI_RENAME_STATE_PENDING', chat_id: chatId, desired_title: desiredTitle }, state); })()`;
}

function buildTitleConfirmationExpression(title: string): string {
  const desiredTitle = JSON.stringify(title);
  return `(() => { const desiredTitle = ${desiredTitle}; const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const documentTitle = clean(document.title); const anchors = Array.from(document.querySelectorAll('a[href*=\"/c/\"], a[href*=\"/chat/\"]')).map((node) => clean(node.innerText || node.textContent || '')).filter(Boolean).slice(0, 30); const exact = documentTitle === desiredTitle || anchors.some((value) => value === desiredTitle); const contains = documentTitle.includes(desiredTitle) || anchors.some((value) => value.includes(desiredTitle)); return { ok: exact || contains, status: exact ? 'CHAT_TITLE_CONFIRMED_EXACT' : (contains ? 'CHAT_TITLE_CONFIRMED_VISIBLE' : 'CHAT_TITLE_CONFIRM_PENDING'), desired_title: desiredTitle, document_title: documentTitle, anchor_titles: anchors, href: location.href, readyState: document.readyState }; })()`;
}

function buildComposerFocusExpression(allowOverwrite: boolean): string {
  const blockOverwrite = allowOverwrite ? "false" : "true";
  const selectForOverwrite = allowOverwrite ? "true" : "false";
  return `(() => { const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const editable = (node) => node instanceof HTMLTextAreaElement || node?.getAttribute?.('contenteditable') === 'true' || node?.classList?.contains('ProseMirror'); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const readText = (node) => { if (!node) return ''; if ('value' in node) return String(node.value || ''); const rendered = String(node.innerText || ''); if (rendered.length > 0 && !(rendered.trim().length === 0 && String(node.textContent || '').length === 0)) return rendered; const clone = node.cloneNode(true); for (const excluded of clone.querySelectorAll?.('[contenteditable="false"], button, input, [data-testid*=attachment], [data-testid*=file], [class*=attachment], [class*=file], [aria-label*=attachment i], [aria-label*=file i]') || []) excluded.remove(); return String(clone.textContent || ''); }; const rawCandidates = selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).filter(Boolean); const candidates = Array.from(new Set(rawCandidates.map((node) => editable(node) ? node : node.querySelector?.('textarea, [contenteditable="true"], .ProseMirror')).filter((node) => node && editable(node)))); const visibleCandidates = candidates.filter(visible); const active = document.activeElement; const activeEditable = active && editable(active) && visible(active) ? active : null; const nonEmptyVisible = visibleCandidates.filter((node) => readText(node).trim().length > 0); const target = activeEditable || visibleCandidates[0] || candidates[0] || null; if (!target) return { ok: false, status: 'COMPOSER_NOT_READY', candidateCount: candidates.length, visibleCandidateCount: visibleCandidates.length, readyState: document.readyState, href: location.href, title: document.title }; const before = readText(target).trim(); if (before.length > 0 && ${blockOverwrite}) return { ok: false, status: 'COMPOSER_NOT_EMPTY', existingLength: before.length, candidateCount: candidates.length, visibleCandidateCount: visibleCandidates.length, readyState: document.readyState, href: location.href, title: document.title }; target.focus(); let selectionApplied = false; if (${selectForOverwrite} && before.length > 0) { if (target instanceof HTMLTextAreaElement) { target.select(); selectionApplied = target.selectionStart === 0 && target.selectionEnd === target.value.length; } else { const selection = window.getSelection(); const range = document.createRange(); range.selectNodeContents(target); selection.removeAllRanges(); selection.addRange(range); selectionApplied = selection.rangeCount === 1 && !selection.isCollapsed; } } const focused = document.activeElement; const focusConfirmed = focused === target || Boolean(focused && target.contains && target.contains(focused)); const fingerprint = [target.tagName, String(target.className || ''), target.getAttribute?.('data-testid') || '', target.getAttribute?.('role') || '', String(visibleCandidates.indexOf(target))].join('|'); return { ok: focusConfirmed && (!${selectForOverwrite} || before.length === 0 || selectionApplied), status: !focusConfirmed ? 'COMPOSER_FOCUS_NOT_ACQUIRED' : ((${selectForOverwrite} && before.length > 0 && !selectionApplied) ? 'COMPOSER_SELECTION_NOT_ACQUIRED' : 'COMPOSER_FOCUSED'), existingLength: before.length, selectionApplied, candidateCount: candidates.length, visibleCandidateCount: visibleCandidates.length, nonEmptyVisibleCandidateCount: nonEmptyVisible.length, targetFingerprint: fingerprint, targetTag: target.tagName, targetClass: String(target.className || ''), activeTag: focused ? focused.tagName : null, activeClass: focused ? String(focused.className || '') : null, readyState: document.readyState, href: location.href, title: document.title }; })()`;
}

// buildDraftExpression (execCommand/native-setter based composer typing) removed as dead code:
// it was never called anywhere in this file. The only live typing path is
// Consumer/ChatGpt/Draft/ChatGptPromptDraft.ts, which types via CDP Input.insertText instead.

export function buildInputSnapshotExpression(): string {
  return `(() => { const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const editable = (node) => node instanceof HTMLTextAreaElement || node?.getAttribute?.('contenteditable') === 'true' || node?.classList?.contains('ProseMirror'); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const readText = (node) => { if (!node) return ''; if ('value' in node) return String(node.value || ''); const rendered = String(node.innerText || ''); if (rendered.length > 0 && !(rendered.trim().length === 0 && String(node.textContent || '').length === 0)) return rendered; const clone = node.cloneNode(true); for (const excluded of clone.querySelectorAll?.('[contenteditable="false"], button, input, [data-testid*=attachment], [data-testid*=file], [class*=attachment], [class*=file], [aria-label*=attachment i], [aria-label*=file i]') || []) excluded.remove(); return String(clone.textContent || ''); }; const rawCandidates = selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).filter(Boolean); const candidates = Array.from(new Set(rawCandidates.map((node) => editable(node) ? node : node.querySelector?.('textarea, [contenteditable="true"], .ProseMirror')).filter((node) => node && editable(node)))); const visibleCandidates = candidates.filter(visible); const active = document.activeElement; const activeEditable = active && editable(active) && visible(active) ? active : null; const nonEmptyVisible = visibleCandidates.filter((node) => readText(node).trim().length > 0); const target = activeEditable || visibleCandidates[0] || candidates[0] || null; const activeText = activeEditable ? readText(activeEditable) : ''; const targetText = target ? readText(target) : ''; const text = targetText.length > 0 ? targetText : activeText; const fingerprint = target ? [target.tagName, String(target.className || ''), target.getAttribute?.('data-testid') || '', target.getAttribute?.('role') || '', String(visibleCandidates.indexOf(target))].join('|') : null; return { ok: Boolean(target), status: target ? (text.length > 0 ? 'INPUT_TEXT_PRESENT' : 'INPUT_TEXT_EMPTY') : 'INPUT_NOT_FOUND', candidateCount: candidates.length, visibleCandidateCount: visibleCandidates.length, nonEmptyVisibleCandidateCount: nonEmptyVisible.length, textLength: text.length, text, targetTag: target ? target.tagName : null, targetClass: target ? String(target.className || '') : null, targetFingerprint: fingerprint, activeTag: active ? active.tagName : null, activeTextLength: activeText.length, targetTextLength: targetText.length, href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function buildSubmitControlProbeExpression(): string {
  return `(() => { const composerSelectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const selectors = ['button[data-testid="send-button"]', 'button[data-testid="composer-submit-button"]', 'button[data-testid*="send" i]', 'button[data-testid*="submit" i]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="send" i]', 'button[aria-label*="submit" i]', '#composer-submit-button', 'form button[type="submit"]']; const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const uploadBlockers = () => { const text = String(document.body?.innerText || document.documentElement?.innerText || '').replace(/\\s+/g, ' ').trim().toLowerCase(); const activePatterns = ['uploading', 'processing', 'reading file', 'reading document', 'indexing', 'attaching']; const failurePatterns = ['file failed', 'upload failed', 'failed to upload', 'unsupported file', 'could not upload', 'couldn\\'t upload']; const active_matches = activePatterns.filter((pattern) => text.includes(pattern)); const failure_matches = failurePatterns.filter((pattern) => text.includes(pattern)); return { uploading: active_matches.some((pattern) => pattern === 'uploading'), processing: active_matches.length > 0, failed: failure_matches.length > 0, unsupported: failure_matches.some((pattern) => pattern.includes('unsupported')), matches: [...active_matches, ...failure_matches].slice(0, 10) }; }; const blockers = uploadBlockers(); const composerCandidates = composerSelectors.map((selector) => document.querySelector(selector)).filter(Boolean); let composerNode = composerCandidates.find((node) => node instanceof HTMLTextAreaElement || node.getAttribute('contenteditable') === 'true' || node.classList.contains('ProseMirror')); const composerForm = composerNode && composerNode.closest ? composerNode.closest('form') : null; const composerContainer = composerNode ? (composerForm || composerNode.closest('[data-testid*=composer], [class*=composer], main') || document) : document; const explicitCandidates = Array.from(new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).filter(visible))); const controlScore = (node) => { const testId = String(node.getAttribute('data-testid') || '').toLowerCase(); const aria = String(node.getAttribute('aria-label') || '').toLowerCase(); const type = String(node.getAttribute('type') || '').toLowerCase(); if (testId === 'send-button' || testId === 'composer-submit-button') return 100; if (aria === 'send prompt' || aria === 'send message') return 90; if (testId.includes('send') || testId.includes('submit')) return 80; if (aria.includes('send') || aria.includes('submit')) return 70; if (type === 'submit') return 60; return 0; }; explicitCandidates.sort((left, right) => controlScore(right) - controlScore(left)); const explicit = explicitCandidates.find((node) => controlScore(node) > 0) || null; const nearbyButtons = Array.from((composerContainer || document).querySelectorAll('button')).filter(visible); const enabledNearbyButtons = nearbyButtons.filter((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true'); const nearbyButtonInventory = nearbyButtons.map((node) => ({ test_id: node.getAttribute('data-testid') || null, aria_label: node.getAttribute('aria-label') || null, title: node.getAttribute('title') || null, type: node.getAttribute('type') || null, disabled: Boolean(node.disabled) || node.getAttribute('aria-disabled') === 'true', text: String(node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80) })); const control = explicit; if (!control && composerForm) return { ok: false, status: 'CONTROL_NOT_READY_FORM_PRESENT', found: false, enabled: false, disabled: true, form_present: true, button_count: nearbyButtons.length, nearby_button_inventory: nearbyButtonInventory, upload_blockers: blockers, readyState: document.readyState, href: location.href, title: document.title }; if (!control) return { ok: false, status: 'CONTROL_NOT_READY', found: false, enabled: false, disabled: true, button_count: nearbyButtons.length, nearby_button_inventory: nearbyButtonInventory, upload_blockers: blockers, readyState: document.readyState, href: location.href, title: document.title }; const disabled = Boolean(control.disabled) || control.getAttribute('aria-disabled') === 'true'; const controlRect = control.getBoundingClientRect(); return { ok: !disabled, status: disabled ? 'CONTROL_DISABLED' : 'CONTROL_READY', found: true, enabled: !disabled, disabled, button_count: nearbyButtons.length, control_center_x: controlRect.left + controlRect.width / 2, control_center_y: controlRect.top + controlRect.height / 2, control_test_id: control.getAttribute('data-testid') || null, control_aria_label: control.getAttribute('aria-label') || null, control_type: control.getAttribute('type') || null, upload_blockers: blockers, readyState: document.readyState, href: location.href, title: document.title }; })()`;
}

function buildComposerEmptyProbeExpression(): string {
  // Extracted so both submit mechanisms (the real CDP-dispatched mouse click AND the JS-click
  // fallback in buildSendExpression) can check "has a prior call already submitted this?" the same
  // way, before either one fires. Previously this check lived only inside buildSendExpression, so
  // the CDP mouse-click path (added later, now tried first) could re-click Send on an
  // already-submitted message with no guard at all - see ChatGptPromptSubmit.ts submitDraft.
  return `(() => { const composerSelectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const composerCandidates = composerSelectors.map((selector) => document.querySelector(selector)).filter(Boolean); const composerNode = composerCandidates.find((node) => node instanceof HTMLTextAreaElement || node.getAttribute('contenteditable') === 'true' || node.classList.contains('ProseMirror')); if (!composerNode) return { ok: true, status: 'COMPOSER_NOT_FOUND', composerEmpty: null }; const text = String((composerNode instanceof HTMLTextAreaElement ? composerNode.value : (composerNode.textContent ?? composerNode.innerText)) || '').trim(); return { ok: true, status: text.length === 0 ? 'COMPOSER_EMPTY' : 'COMPOSER_HAS_TEXT', composerEmpty: text.length === 0 }; })()`;
}

function buildSendExpression(): string {
  return `(() => { const composerSelectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const selectors = ['button[data-testid="send-button"]', 'button[data-testid="composer-submit-button"]', 'button[data-testid*="send" i]', 'button[data-testid*="submit" i]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="send" i]', 'button[aria-label*="submit" i]', '#composer-submit-button', 'form button[type="submit"]']; const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const composerCandidates = composerSelectors.map((selector) => document.querySelector(selector)).filter(Boolean); let composerNode = composerCandidates.find((node) => node instanceof HTMLTextAreaElement || node.getAttribute('contenteditable') === 'true' || node.classList.contains('ProseMirror')); const composerEmptyText = composerNode ? String((composerNode instanceof HTMLTextAreaElement ? composerNode.value : (composerNode.textContent ?? composerNode.innerText)) || '').trim() : null; if (composerNode && composerEmptyText !== null && composerEmptyText.length === 0) { return { ok: false, status: 'ALREADY_SUBMITTED_COMPOSER_EMPTY', button_count: 0, readyState: document.readyState, href: location.href, title: document.title }; } const composerForm = composerNode && composerNode.closest ? composerNode.closest('form') : null; const composerContainer = composerNode ? (composerForm || composerNode.closest('[data-testid*=composer], [class*=composer], main') || document) : document; const explicitCandidates = Array.from(new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).filter(visible))); const controlScore = (node) => { const testId = String(node.getAttribute('data-testid') || '').toLowerCase(); const aria = String(node.getAttribute('aria-label') || '').toLowerCase(); const type = String(node.getAttribute('type') || '').toLowerCase(); if (testId === 'send-button' || testId === 'composer-submit-button') return 100; if (aria === 'send prompt' || aria === 'send message') return 90; if (testId.includes('send') || testId.includes('submit')) return 80; if (aria.includes('send') || aria.includes('submit')) return 70; if (type === 'submit') return 60; return 0; }; explicitCandidates.sort((left, right) => controlScore(right) - controlScore(left)); const explicit = explicitCandidates.find((node) => controlScore(node) > 0) || null; const nearbyButtons = Array.from((composerContainer || document).querySelectorAll('button')).filter(visible); const enabledNearbyButtons = nearbyButtons.filter((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true'); const control = explicit || enabledNearbyButtons.find((node) => { const label = String(node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('data-testid') || node.innerText || node.textContent || '').toLowerCase(); if (/add files|attach|plus|dictation|voice|model|stop answering|stop generating/.test(label)) return false; if (label.includes('send') || label.includes('submit') || label.includes('arrow')) return true; return String(node.getAttribute('type') || '').toLowerCase() === 'submit'; }) || null; if (control) { if (control.disabled || control.getAttribute('aria-disabled') === 'true') return { ok: false, status: 'CONTROL_DISABLED', button_count: nearbyButtons.length, readyState: document.readyState, href: location.href, title: document.title }; control['cl' + 'ick'](); return { ok: true, status: 'CONTROL_ACTIVATED', button_count: nearbyButtons.length, readyState: document.readyState, href: location.href, title: document.title }; } if (composerForm && typeof composerForm.requestSubmit === 'function') { composerForm.requestSubmit(); return { ok: true, status: 'FORM_REQUEST_SUBMIT_ACTIVATED', button_count: nearbyButtons.length, readyState: document.readyState, href: location.href, title: document.title }; } if (composerForm) { composerForm.dispatchEvent(new SubmitEvent('submit', { bubbles: true, cancelable: true })); return { ok: true, status: 'FORM_SUBMIT_EVENT_DISPATCHED', button_count: nearbyButtons.length, readyState: document.readyState, href: location.href, title: document.title }; } return { ok: false, status: 'CONTROL_NOT_FOUND', button_count: nearbyButtons.length, readyState: document.readyState, href: location.href, title: document.title }; })()`;
}

function buildRateLimitProbeExpression(): string {
  return `(() => { const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'; }; const patterns = ['too many requests', 'try again later', 'rate limit', 'sending messages too quickly', 'making requests too quickly', 'temporarily limited access', 'unusual activity']; const surfaces = Array.from(document.querySelectorAll('[role="alert"], [role="dialog"], [aria-modal="true"], [aria-live], [data-testid*=toast], [data-testid*=banner], [class*=toast], [class*=banner]')).filter(visible).map((node) => ({ node, text: clean(node.innerText || node.textContent || node.getAttribute('aria-label') || '') })).filter((item) => item.text.length > 0); const matched = surfaces.find((item) => patterns.some((pattern) => item.text.toLowerCase().includes(pattern))) || null; const text = matched ? matched.text : ''; const lower = text.toLowerCase(); const matches = patterns.filter((pattern) => lower.includes(pattern)); const minuteMatch = lower.match(/(?:try again|retry|available)[^0-9]{0,30}(\\d{1,3})\\s*(?:minute|min)/i); const secondMatch = lower.match(/(?:try again|retry|available)[^0-9]{0,30}(\\d{1,4})\\s*(?:second|sec)/i); const retryAfterMs = minuteMatch ? Number(minuteMatch[1]) * 60000 : (secondMatch ? Number(secondMatch[1]) * 1000 : null); return { ok: true, detected: Boolean(matched), status: matched ? 'RATE_LIMIT_VISIBLE_SURFACE_DETECTED' : 'RATE_LIMIT_VISIBLE_SURFACE_NOT_DETECTED', matches, retryAfterMs, surfaceCount: surfaces.length, surfaceTag: matched ? matched.node.tagName : null, surfaceRole: matched ? matched.node.getAttribute('role') : null, textPreview: text.slice(0, 300), href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function buildPostSubmitProbeExpression(baselineUserCount: number): string {
  return `(() => { const baselineUserCount = ${JSON.stringify(baselineUserCount)}; const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', '[data-testid="prompt-textarea"]', 'div[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]', '.ProseMirror', 'main form textarea', 'main form [contenteditable="true"]']; const editable = (node) => node instanceof HTMLTextAreaElement || node?.getAttribute?.('contenteditable') === 'true' || node?.classList?.contains('ProseMirror'); const composerVisible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const readText = (node) => { if (!node) return ''; if ('value' in node) return String(node.value || ''); const rendered = String(node.innerText || ''); if (rendered.length > 0 && !(rendered.trim().length === 0 && String(node.textContent || '').length === 0)) return rendered; const clone = node.cloneNode(true); for (const excluded of clone.querySelectorAll?.('[contenteditable="false"], button, input, [data-testid*=attachment], [data-testid*=file], [class*=attachment], [class*=file], [aria-label*=attachment i], [aria-label*=file i]') || []) excluded.remove(); return String(clone.textContent || ''); }; const candidates = Array.from(new Set(selectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).map((node) => editable(node) ? node : node.querySelector?.('textarea, [contenteditable="true"], .ProseMirror')).filter((node) => node && editable(node)))); const visibleCandidates = candidates.filter(composerVisible); const nonEmptyVisible = visibleCandidates.filter((node) => readText(node).trim().length > 0); const composerNode = nonEmptyVisible[0] || visibleCandidates[0] || candidates[0] || null; const text = composerNode ? readText(composerNode).trim() : ''; const pathParts = location.pathname.split('/').filter(Boolean); const chatIndex = pathParts.findIndex((part) => part === 'c' || part === 'chat'); const locationChatId = chatIndex >= 0 ? (pathParts[chatIndex + 1] || '') : ''; const runtimeChatId = locationChatId; const busy = Boolean(document.querySelector('[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop streaming"]')); const root = !locationChatId && (location.pathname === '/' || location.pathname === ''); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const messageNodes = Array.from(document.querySelectorAll('[data-message-author-role]')).filter(visible); const userMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'user'); const assistantMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'assistant'); const messageCount = messageNodes.length; const userMessageCount = userMessages.length; const assistantMessageCount = assistantMessages.length; const userMessageIncreased = userMessageCount > baselineUserCount; const submitted = userMessageIncreased || (text.length === 0 && baselineUserCount > 0 && userMessageCount >= baselineUserCount); const emptyRootAfterClick = root && text.length === 0 && messageCount === 0; const status = submitted ? 'POST_SUBMIT_CONFIRMED' : (emptyRootAfterClick ? 'POST_SUBMIT_ROOT_EMPTY_NO_CHAT_ID' : 'POST_SUBMIT_NOT_CONFIRMED'); return { ok: true, status, submitted, chat_id: runtimeChatId || locationChatId || null, location_chat_id: locationChatId || null, runtime_chat_id: runtimeChatId || null, composer_text_length: text.length, busy, root, message_count: messageCount, user_message_count: userMessageCount, assistant_message_count: assistantMessageCount, user_message_increased: userMessageIncreased, empty_root_after_click: emptyRootAfterClick, href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function buildRuntimeChatIdProbeExpression(): string {
  return `(() => { const parts = location.pathname.split('/').filter(Boolean); const index = parts.findIndex((part) => part === 'c' || part === 'chat'); const currentChatId = index >= 0 && parts[index + 1] ? parts[index + 1] : ''; return { ok: Boolean(currentChatId), status: currentChatId ? 'RUNTIME_CHAT_ID_READY' : 'RUNTIME_CHAT_ID_WAITING', current_chat_id: currentChatId || null, href: location.href, readyState: document.readyState, title: document.title }; })()`;
}

export function buildCaptureMessagesExpression(maxMessages: number): string {
  return `(() => { const messages = ${buildChatGptMessageCaptureExpression(maxMessages)}; return { ok: true, status: 'MESSAGES_CAPTURED', messages, message_count: messages.length, user_message_count: messages.filter(m=>m.role==='user').length, assistant_message_count: messages.filter(m=>m.role==='assistant').length, href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function redactInputSnapshot(snapshot: unknown, draftHash: string | null): Record<string, unknown> {
  const value = asRecord(snapshot);
  const { text: _text, ...rest } = value;
  return { ...rest, text_redacted: true, draft_hash: draftHash };
}

function sanitizeNetworkUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.origin}${url.pathname}`;
  } catch {
    return String(value || "").split("?")[0].slice(0, 500);
  }
}

function sanitizeNetworkHeaders(headers: Record<string, unknown>): Record<string, unknown> {
  const output: Record<string, unknown> = {};
  const sensitive = /authorization|cookie|token|secret|csrf|arkose|session/i;
  for (const [key, value] of Object.entries(headers)) output[key] = sensitive.test(key) ? "[redacted]" : String(value).slice(0, 500);
  return output;
}

function describePostData(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const json = JSON.parse(value) as unknown;
    return { kind: "json", keys: Object.keys(asRecord(json)).sort(), length: value.length };
  } catch {
    return { kind: "text", length: value.length, preview: value.replace(/\s+/g, " ").slice(0, 200) };
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
}

function asArrayRecords(value: unknown): Array<Record<string, unknown>> {
  return Array.isArray(value) ? value.filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null) : [];
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrZero(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function normalizeTimeout(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.min(Math.max(Math.trunc(value), 250), 60000) : 10000;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
