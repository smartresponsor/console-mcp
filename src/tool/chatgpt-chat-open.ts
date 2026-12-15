import { request } from "node:http";
import path from "node:path";
import { readdir, lstat, realpath } from "node:fs/promises";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { authorizeEngineTaskExecution, bindEngineChatSession, createEnginePaths, enqueueTask, findActiveEngineTaskByChatBinding, findActiveEngineTaskByComponentWorkspace, isEngineTaskPreSubmitReconfigurable, isPreparedEngineAdoptionPromotable, promotePreparedEngineAdoption, getEngineTaskStatus, hashEngineExecutionSpecification, recordEngineExecutionSpecification, resetEngineTaskForPreSubmitReconfiguration, runWorkerLoop, type EnginePaths } from "../engine/engine-core.js";
import { runEngineCycleRounds } from "../engine/engine-cycle-browser.js";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { extractChatGptChatId, hashChatGptArtifactText } from "../Consumer/ChatGpt/ArtifactGuard/ChatGptArtifactGuard.js";
import { buildPrefixedChatTitle, normalizeChatGptLocation, recordChatGptComponentChatToken, resolveChatGptComponentLabel, resolveRegisteredChatGptLocation, shouldRecordChatGptComponentChatToken } from "../Consumer/ChatGpt/ComponentLabel/ChatGptComponentLabel.js";
import { buildChatGptEntrypointPlan, stripExecutorControlSyntax } from "../Consumer/ChatGpt/Entrypoint/ChatGptEntrypointPreset.js";
import { buildChatGptConversationExistenceProbeExpression, classifyChatGptConversationExistence } from "../service/chatgpt-conversation-existence.js";
import { attachExactPromptFile, verifyExactAttachmentSelection, attemptChatGptSidebarUiRename, dismissChatGptStorageQuotaDialog as executorDismissChatGptStorageQuotaDialog, draftInput as executorDraftInput, enforceChatGptReasoning, ensureChatGptChatExperience, inspectChatGptExperience, inspectComposerPreflight as executorInspectComposerPreflight, inventoryChatGptTargets as executorInventoryChatGptTargets, sendPrompt as executorSendPrompt, submitDraft as executorSubmitDraft, waitForComposerReady as executorWaitForComposerReady } from "../service/browser-session-executor.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";
import { runSupervisedCommand } from "../Infrastructure/Process/SupervisedCommand.js";
import { recordCmcpGoTrace } from "../Infrastructure/Diagnostics/RuntimeDiagnostics.js";
import { assertAllowedRoot, assertReadablePath } from "../Policy/PathGuard.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult } from "./common.js";
import { submitExactBoundDraft } from "./chatgpt-message-capture.js";
import {legacyOrchestrationHeld,legacyOrchestrationDenied} from "../engine/legacy-orchestration-admission.js";
import { startChatGptRunLoopDaemon } from "./implementation-run-capture.js";
import { assertConsoleToolCatalogContains } from "./catalog.js";
import { spawn } from "node:child_process";

type BrowserDebugTarget = { id?: string; type?: string; title?: string; url?: string; webSocketDebuggerUrl?: string };
type OpenedChatGptTarget = BrowserDebugTarget & { port: number; chat_id: string | null; web_socket_debugger_url: string | null; runtime_href?: string | null; runtime_chat_id?: string | null };
type ChatTitleMode = "off" | "auto" | "prefix";
type ChatGptReuseOptions = {
  requireEmptyHomeComposer?: boolean;
  skippedTargets?: Array<Record<string, unknown>>;
  forceNewTarget?: boolean;
};

const CHATGPT_EMPTY_HOME_WARNING_THRESHOLD = 4;
const CHATGPT_EMPTY_HOME_BLOCK_THRESHOLD = 10;

function normalizeDraftText(value: string): string {
  return value.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
}

function hashChatGptDraftText(value: string): string {
  return hashChatGptArtifactText(normalizeDraftText(value));
}

const chatTitleModeSchema = z.enum(["off", "auto", "prefix"]).default("off");

const chatOpenInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  url: z.string().min(1).max(500).default("https://chatgpt.com/"),
  activate: z.boolean().default(true),
  confirmOpen: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatGptConversationHistorySchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  titlePrefix: z.string().max(200).optional(),
  titleContains: z.string().max(200).optional(),
  maxConversations: z.number().int().min(1).max(5000).default(1000),
  pageSize: z.number().int().min(1).max(100).default(100),
  timeoutMs: z.number().int().min(250).max(30000).default(10000),
}).strict();

const chatTabInventoryInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatGptRateLimitDetectInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1).optional(),
  maxInspect: z.number().int().min(1).max(20).default(5),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatGptRateLimitDismissInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  confirmDismiss: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatGptComposerPreflightInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatGptOverlayDismissInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  confirmDismiss: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatTabCleanupPreviewInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  maxClose: z.number().int().min(1).max(50).default(10),
  keepTargetId: z.string().min(1).optional(),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatTabCleanupInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  dryRun: z.boolean().default(false),
  confirmCleanup: z.boolean().default(false),
  maxClose: z.number().int().min(1).max(50).default(10),
  keepTargetId: z.string().min(1).optional(),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const missingConversationPreviewInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  maxProbe: z.number().int().min(1).max(50).default(10),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const missingConversationCleanupInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  dryRun: z.boolean().default(false),
  confirmCleanup: z.boolean().default(false),
  maxProbe: z.number().int().min(1).max(50).default(10),
  maxClose: z.number().int().min(1).max(50).default(10),
  keepTargetId: z.string().min(1).optional(),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatDeletePlanInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  preferredChatId: z.string().min(1).optional(),
  requireChatId: z.boolean().default(true),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatDeleteExecuteInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedChatId: z.string().min(1),
  confirmDelete: z.boolean().default(false),
  authorizationMode: z.enum(["explicit_confirmation", "lifecycle_ready_to_delete"]).default("explicit_confirmation"),
  readyToDelete: z.boolean().optional(),
  closeTarget: z.boolean().default(true),
  timeoutMs: z.number().int().min(250).max(30000).default(10000),
}).strict();

const browserConnectorRefreshPlanInputSchema = z.object({
  timeoutMs: z.number().int().min(5000).max(120000).default(90000),
}).strict();

const chatGptConnectorRefreshInputSchema = z.object({
  confirmRefresh: z.boolean().default(false),
  timeoutMs: z.number().int().min(5000).max(120000).default(90000),
}).strict();

const browserSessionInputDraftSchema = z.object({
  attachment: z.object({filePath:z.string().min(1).max(2000),sha256:z.string().regex(/^[a-f0-9]{64}$/),sizeBytes:z.number().int().min(1).max(20*1024*1024)}).strict().optional(),
  expectedRoot: z.literal(true).optional(),
  expectedChatId: z.string().regex(/^[A-Za-z0-9-]{1,160}$/).optional(),
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  draftText: z.string().min(1).max(12000),
  allowOverwrite: z.boolean().default(false),
  expectedExistingHash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  confirmDraft: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const browserSessionSubmitSchema = z.object({
  expectedRoot: z.literal(true).optional(),
  expectedChatId: z.string().regex(/^[A-Za-z0-9-]{1,160}$/).optional(),
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  expectedDraftHash: z.string().min(1).optional(),
  expectedDraftLength: z.number().int().min(1).optional(),
  confirmSubmit: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatGptPluginCreateSettingsInspectSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  expectedName: z.string().min(1).max(120).optional(),
  expectedServerUrl: z.string().url().max(1000).optional(),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const chatGptPluginCreateSettingsSubmitSchema = chatGptPluginCreateSettingsInspectSchema.extend({
  expectedName: z.string().min(1).max(120),
  expectedServerUrl: z.string().url().max(1000),
  confirmSubmit: z.boolean().default(false),
}).strict();

const auth0TenantAdvancedSettingsInspectSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const auth0ApiCreateFillSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1),
  expectedName: z.string().min(1).max(120),
  expectedIdentifier: z.string().url().max(1000),
  expectedUserPolicy: z.literal("allow_all"),
  expectedClientPolicy: z.literal("deny_all"),
  confirmFill: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(10000).default(5000),
}).strict();

const auth0ApiCreateSubmitSchema = auth0ApiCreateFillSchema.extend({
  confirmSubmit: z.boolean().default(false),
}).omit({ confirmFill: true }).strict();

const chatCreateSendInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  prompt: z.string().min(1).max(12000),
  component: z.string().min(1).max(120).optional(),
  taskId: z.string().min(1).max(160).optional(),
  promptId: z.string().min(1).max(160).optional(),
  url: z.string().min(1).max(500).default("https://chatgpt.com/"),
  allowOverwrite: z.boolean().default(false),
  allowGuestRootSession: z.boolean().default(false),
  activate: z.boolean().default(true),
  confirmSend: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(30000).default(10000),
}).strict();

const browserSessionCmcpGoSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  rawCommand: z.string().min(1).max(6000),
  workspacePath: z.string().min(1).optional(),
  componentName: z.string().min(1).optional(),
  taskPreset: z.literal("repo_rc_implementation").default("repo_rc_implementation"),
  maxAutoIterations: z.number().int().min(1).max(100).default(5),
  url: z.string().min(1).max(500).default("https://chatgpt.com/"),
  allowOverwrite: z.boolean().default(false),
  activate: z.boolean().default(true),
  confirmGo: z.boolean().default(false),
  promptMode: z.enum(["enriched", "raw"]).default("enriched"),
  executorMode: z.enum(["engine", "browser"]).default("engine"),
  manageLoop: z.boolean().default(true),
  initialReasoningModel: z.literal("gpt-5.5").default("gpt-5.5"),
  continuationReasoningModel: z.literal("gpt-5.5").default("gpt-5.5"),
  initialReasoningEffort: z.enum(["medium", "high"]).default("medium"),
  continuationReasoningEffort: z.enum(["medium", "high"]).default("medium"),
  reasoningEnforcement: z.enum(["observe", "require", "set_if_needed", "set_and_require"]).default("observe"),
  timeoutMs: z.number().int().min(250).max(30000).default(10000),
}).strict();

const chatAdoptIntoTaskBankSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  componentName: z.string().min(1).max(120),
  workspacePath: z.string().min(1).optional(),
  preferredChatId: z.string().min(1).optional(),
  locator: z.string().min(1).max(500).optional(),
  requireSingleChat: z.boolean().default(true),
  taskPreset: z.literal("repo_rc_implementation").default("repo_rc_implementation"),
  maxAutoIterations: z.number().int().min(1).max(100).default(5),
  recoverComposer: z.boolean().default(false),
  executionAuthority: z.enum(["read_only", "write_allowed"]).default("write_allowed"),
  manageLoop: z.boolean().default(true),
  initialReasoningModel: z.literal("gpt-5.5").default("gpt-5.5"),
  continuationReasoningModel: z.literal("gpt-5.5").default("gpt-5.5"),
  initialReasoningEffort: z.enum(["medium", "high"]).default("medium"),
  continuationReasoningEffort: z.enum(["medium", "high"]).default("medium"),
  reasoningEnforcement: z.enum(["observe", "require", "set_if_needed", "set_and_require"]).default("observe"),
  autoStart: z.boolean().default(false),
  dryRun: z.boolean().default(true),
  activate: z.boolean().default(true),
  confirmAdopt: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(30000).default(10000),
}).strict();

const chatAdoptGoSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  componentName: z.string().min(1).max(120),
  workspacePath: z.string().min(1).optional(),
  preferredChatId: z.string().min(1).optional(),
  locator: z.string().min(1).max(500).optional(),
  requireSingleChat: z.boolean().default(true),
  taskPreset: z.literal("repo_rc_implementation").default("repo_rc_implementation"),
  maxAutoIterations: z.number().int().min(1).max(100).default(5),
  recoverComposer: z.boolean().default(false),
  executionAuthority: z.enum(["read_only", "write_allowed"]).default("write_allowed"),
  manageLoop: z.boolean().default(true),
  initialReasoningModel: z.literal("gpt-5.5").default("gpt-5.5"),
  continuationReasoningModel: z.literal("gpt-5.5").default("gpt-5.5"),
  initialReasoningEffort: z.enum(["medium", "high"]).default("medium"),
  continuationReasoningEffort: z.enum(["medium", "high"]).default("medium"),
  reasoningEnforcement: z.enum(["observe", "require", "set_if_needed", "set_and_require"]).default("observe"),
  activate: z.boolean().default(true),
  confirmGo: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(30000).default(10000),
}).strict();

const browserSessionTitlePrefixSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  expectedTargetId: z.string().min(1).optional(),
  expectedChatId: z.string().min(1).optional(),
  workspacePath: z.string().min(1),
  chatTitleMode: z.enum(["auto", "prefix"]).default("auto"),
  waitForChatId: z.boolean().default(true),
  confirmTitlePrefix: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(30000).default(10000),
}).strict();

const chatGptChatOpenToolNames = [
  "read_.browser.chatgpt.tab.inventory",
  "read_.browser.chatgpt.conversation.history",
  "read_.browser.session.target.inventory",
  "read_.browser.empty.page.summary",
  "read_.browser.chatgpt.rate.limit.detect",
  "write.browser.chatgpt.rate.limit.dismiss",
  "read_.browser.chatgpt.composer.preflight",
  "write.browser.chatgpt.overlay.dismiss",
  "read_.browser.empty.page.cleanup.preview",
  "read_.browser.chatgpt.duplicate.tab.cleanup.preview",
  "read_.browser.chatgpt.background.tab.cleanup.preview",
  "read_.browser.chatgpt.missing.conversation.cleanup.preview",
  "read_.browser.chatgpt.plugin.settings.cleanup.preview",
  "read_.browser.chatgpt.blank.target.preview",
  "write.browser.session.target.cleanup",
  "write.browser.empty.page.cleanup",
  "write.browser.chatgpt.duplicate.tab.cleanup",
  "write.browser.chatgpt.background.tab.cleanup",
  "write.browser.chatgpt.missing.conversation.cleanup",
  "write.browser.chatgpt.plugin.settings.cleanup",
  "read_.browser.chatgpt.settings.plugin.create.inspect",
  "write.browser.chatgpt.settings.plugin.create.submit",
  "read_.browser.auth0.tenant.advanced.inspect",
  "write.browser.auth0.api.create.fill",
  "write.browser.auth0.api.create.submit",
  "write.browser.chatgpt.blank.target.prune",
  "read_.browser.chatgpt.chat.delete.plan",
  "write.browser.chatgpt.chat.delete.execute",
  "read_.browser.schema.refresh.plan",
  "write.browser.schema.refresh.execute",
  "write.browser.session.open",
  "write.browser.session.input.draft",
  "write.browser.session.submit",
  "write.browser.chatgpt.chat.create.send",
  "write.browser.session.cmcp.go",
  "write.browser.chatgpt.chat.adopt_go",
  "write.browser.session.title.prefix",
] as const;

export function registerChatGptChatOpenTool(server: McpServer, policy: ConsolePolicy, baseDir: string, authConfig: ConsoleAuthConfig): void {
  assertConsoleToolCatalogContains(chatGptChatOpenToolNames);
  server.registerTool("read_.browser.chatgpt.tab.inventory", {
    description: "Read-only inventory of supervised ChatGPT DevTools page targets, including empty home tabs and duplicate chat ids.",
    inputSchema: chatTabInventoryInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await inventoryChatGptTabs(input)));

  server.registerTool("read_.browser.chatgpt.conversation.history", {
    description: "Read authenticated ChatGPT conversation history independently of open browser targets, with optional title prefix/substring filtering and exact matched counts.",
    inputSchema: chatGptConversationHistorySchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await inventoryChatGptConversationHistory(input)));

  server.registerTool("read_.browser.session.target.inventory", {
    description: "Read-only inventory of supervised browser page targets, including empty root targets and duplicate session ids.",
    inputSchema: chatTabInventoryInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await inventoryBrowserSessionTargets(input)));

  server.registerTool("read_.browser.empty.page.summary", {
    description: "Read-only count summary of supervised empty browser pages. It returns counts only and omits urls, titles, target ids, session ids, and debugger endpoints.",
    inputSchema: chatTabInventoryInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await summarizeBrowserEmptyPages(input)));

  server.registerTool("read_.browser.chatgpt.rate.limit.detect", {
    description: "Read-only detection of visible ChatGPT rate-limit or too-many-requests blocking state across supervised ChatGPT tabs. It never submits, clicks, closes, or writes input.",
    inputSchema: chatGptRateLimitDetectInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await detectChatGptRateLimit(input)));

  server.registerTool("write.browser.chatgpt.rate.limit.dismiss", {
    description: "Dismiss one visible persistent ChatGPT rate-limit banner on an explicitly selected target after confirmation. It does not submit or retry a prompt.",
    inputSchema: chatGptRateLimitDismissInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await dismissChatGptRateLimit(input)));

  server.registerTool("read_.browser.chatgpt.composer.preflight", {
    description: "Read-only ChatGPT composer preflight diagnostics for visible overlays, composer readiness, and send control state. It never clicks, submits, closes, or writes input.",
    inputSchema: chatGptComposerPreflightInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await inspectChatGptComposerPreflight(input)));

  server.registerTool("write.browser.chatgpt.overlay.dismiss", {
    description: "Dismiss one visible allowlisted non-destructive ChatGPT modal, including the file-storage warning, on an explicitly selected target after confirmation.",
    inputSchema: chatGptOverlayDismissInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await dismissChatGptOverlay(input)));

  server.registerTool("read_.browser.empty.page.cleanup.preview", {
    description: "Read-only preview of supervised empty browser pages eligible for cleanup. It never changes browser state and returns counts only.",
    inputSchema: chatTabCleanupPreviewInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await previewBrowserEmptyPageCleanup(input)));

  server.registerTool("read_.browser.chatgpt.duplicate.tab.cleanup.preview", {
    description: "Read-only preview of duplicate supervised ChatGPT chat tabs eligible for cleanup. It never changes browser state and returns counts only.",
    inputSchema: chatTabCleanupPreviewInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await previewDuplicateChatGptTabCleanup(input)));

  server.registerTool("read_.browser.chatgpt.background.tab.cleanup.preview", {
    description: "Read-only preview of idle background ChatGPT conversation tabs eligible for target-only cleanup. It never deletes conversations.",
    inputSchema: chatTabCleanupPreviewInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await previewBackgroundChatGptTabCleanup(input)));

  server.registerTool("read_.browser.chatgpt.missing.conversation.cleanup.preview", {
    description: "Read-only DevTools probe for supervised ChatGPT tabs whose conversation is confirmed deleted by the authenticated conversation endpoint.",
    inputSchema: missingConversationPreviewInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await previewMissingChatGptConversationCleanup(input)));

  server.registerTool("read_.browser.chatgpt.plugin.settings.cleanup.preview", {
    description: "Read-only preview of supervised ChatGPT plugin settings tabs eligible for cleanup. It matches only /#settings/Plugins/plugin_* pages and never changes browser state.",
    inputSchema: chatTabCleanupPreviewInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await previewChatGptPluginSettingsCleanup(input)));

  server.registerTool("read_.browser.chatgpt.blank.target.preview", {
    description: "Read-only preview for blank supervised ChatGPT page targets. It returns counts only.",
    inputSchema: chatTabCleanupPreviewInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await previewNoIdChatGptTab(input)));

  server.registerTool("write.browser.session.target.cleanup", {
    description: "Execute confirmed empty supervised browser root target cleanup. Preview first with a read-only inventory or preview tool.",
    inputSchema: chatTabCleanupInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await cleanupBrowserSessionTargets(input)));

  server.registerTool("write.browser.empty.page.cleanup", {
    description: "Execute confirmed empty browser page cleanup. Requires dryRun=false and confirmCleanup=true; use the read-only preview tool for planning.",
    inputSchema: chatTabCleanupInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await cleanupBrowserEmptyPages(input)));

  server.registerTool("write.browser.chatgpt.duplicate.tab.cleanup", {
    description: "Execute confirmed duplicate ChatGPT tab cleanup. Keeps one supervised target per chat id and closes only extra duplicate targets.",
    inputSchema: chatTabCleanupInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await cleanupDuplicateChatGptTabs(input)));

  server.registerTool("write.browser.chatgpt.background.tab.cleanup", {
    description: "Close only idle background ChatGPT conversation browser targets after confirmation. Conversations remain in ChatGPT history; focused, drafted, streaming, or uncertain targets are preserved.",
    inputSchema: chatTabCleanupInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await cleanupBackgroundChatGptTabs(input)));

  server.registerTool("write.browser.chatgpt.missing.conversation.cleanup", {
    description: "Close background supervised ChatGPT tabs only after immediate authenticated confirmation that their conversation was deleted.",
    inputSchema: missingConversationCleanupInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await cleanupMissingChatGptConversations(input)));

  server.registerTool("write.browser.chatgpt.plugin.settings.cleanup", {
    description: "Execute confirmed cleanup of ChatGPT plugin settings tabs. It closes only /#settings/Plugins/plugin_* targets and preserves the active browser tab.",
    inputSchema: chatTabCleanupInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await cleanupChatGptPluginSettingsTabs(input)));

  server.registerTool("read_.browser.chatgpt.settings.plugin.create.inspect", {
    description: "Inspect the exact ChatGPT custom-plugin creation dialog on an explicitly selected supervised target. It verifies route, name, server URL, OAuth selection, consent checkbox, and final submit readiness without mutating browser state.",
    inputSchema: chatGptPluginCreateSettingsInspectSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await inspectChatGptPluginCreateSettings(input)));

  server.registerTool("write.browser.chatgpt.settings.plugin.create.submit", {
    description: "Submit only the ChatGPT custom-plugin creation dialog on an explicitly selected supervised target after exact name/server URL verification and confirmSubmit=true. It cannot submit arbitrary forms or buttons.",
    inputSchema: chatGptPluginCreateSettingsSubmitSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await submitChatGptPluginCreateSettings(input)));

  server.registerTool("read_.browser.auth0.tenant.advanced.inspect", {
    description: "Inspect Auth0 Tenant Settings > Advanced on an explicitly selected supervised target. Read-only: returns visible toggle labels, checked states, disabled states, and nearby explanatory text without clicking or entering credentials.",
    inputSchema: auth0TenantAdvancedSettingsInspectSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await inspectAuth0TenantAdvancedSettings(input)));

  server.registerTool("write.browser.auth0.api.create.fill", {
    description: "Fill only the Auth0 Custom API form on the exact /apis/new page with exact name, identifier, Auth0 token profile, RS256, user-delegated allow_all, and client deny_all. It never submits.",
    inputSchema: auth0ApiCreateFillSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await fillAuth0ApiCreate(input)));

  server.registerTool("write.browser.auth0.api.create.submit", {
    description: "Create only an Auth0 Custom API from the exact /apis/new page after validating exact name, identifier, Auth0 token profile, RS256, user-delegated allow_all, client deny_all, and confirmSubmit=true.",
    inputSchema: auth0ApiCreateSubmitSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await submitAuth0ApiCreate(input)));

  server.registerTool("write.browser.chatgpt.blank.target.prune", {
    description: "Apply confirmed pruning for blank supervised ChatGPT page targets.",
    inputSchema: chatTabCleanupInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await closeNoIdChatGptTabs(input)));

  server.registerTool("read_.browser.chatgpt.chat.delete.plan", {
    description: "Read-only plan for deleting a supervised ChatGPT conversation by chat id. It never deletes or closes anything.",
    inputSchema: chatDeletePlanInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await planChatGptChatDelete(input)));

  server.registerTool("write.browser.chatgpt.chat.delete.execute", {
    description: "Delete a supervised ChatGPT conversation by exact chat id. Ordinary/manual deletion requires explicit confirmation; deterministic lifecycle cleanup may instead use lifecycle_ready_to_delete authorization with readyToDelete=true.",
    inputSchema: chatDeleteExecuteInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await executeChatGptChatDelete(input)));

  server.registerTool("read_.browser.schema.refresh.plan", {
    description: "Read-only plan for refreshing the ChatGPT connector schema after this MCP runtime has been rebuilt and restarted. It never clicks, reconnects, refreshes, or changes browser state.",
    inputSchema: browserConnectorRefreshPlanInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(planBrowserConnectorSchemaRefresh(input)));

  server.registerTool("write.browser.schema.refresh.execute", {
    description: "Compatibility executor for the existing ChatGPT connector schema refresh flow after explicit confirmation.",
    inputSchema: chatGptConnectorRefreshInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await refreshChatGptConnectorSchema(input)));

  server.registerTool("write.browser.session.open", {
    description: "Open a supported URL in the existing supervised browser session. It does not write page input or submit anything.",
    inputSchema: chatOpenInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await openChatGptChat(policy, input)));

  server.registerTool("write.browser.session.input.draft", {
    description: "Write exact text into the bound page input; optional admitted content-addressed prompt file selection with browser byte receipt. Draft-only, never submits or claims server upload.",
    inputSchema: browserSessionInputDraftSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await draftBrowserSessionInput(input,policy)));

  server.registerTool("write.browser.session.submit", {
    description: "Submit the current bound page state after explicit user confirmation. This tool does not accept text.",
    inputSchema: browserSessionSubmitSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await submitBrowserSession(input)));

  server.registerTool("write.browser.chatgpt.chat.create.send", {
    description: "Create or reuse a ChatGPT chat, write the provided prompt, submit it after explicit confirmation, and return chat id, URL, and target id.",
    inputSchema: chatCreateSendInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await createSubmitChatGptChat(policy, input)));

  server.registerTool("write.browser.session.cmcp.go", {
    description: "Use this tool whenever the user issues an imperative command matching 'cmcp go <component> [M<number>]'. The word 'go' is explicit confirmation to start now: call this tool in the same turn instead of acknowledging, describing, simulating, or predicting a launch. Map M<number> to maxAutoIterations and set confirmGo=true. The default engine executor prepares the task-scoped phase plan and dispatches the bounded run_n browser cycle. Browser mode remains an explicit one-shot compatibility path. Do not claim execution started unless the returned engine run_n or explicit browser submission status confirms it.",
    inputSchema: browserSessionCmcpGoSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await runBrowserSessionCmcpGo(policy, baseDir, input)));

  const chatAdoptConfig = {
    description: "Adopt an existing supervised ChatGPT conversation into engine task orchestration without starting execution. An optional locator such as @token may discover a mobile-originated chat through authenticated conversation history and open its desktop target when absent.",
    inputSchema: chatAdoptIntoTaskBankSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  };
  const chatAdoptHandler = async (input: z.infer<typeof chatAdoptIntoTaskBankSchema>) => textResult(await adoptChatGptChatIntoTaskBank(policy, baseDir, input));
  server.registerTool("write.engine.chat.adopt", chatAdoptConfig, chatAdoptHandler);

  server.registerTool("write.browser.chatgpt.chat.adopt_go", {
    description: "Use this tool whenever the user issues ADOPT GO or ADOPT GO M<n>. GO is explicit confirmation to execute now. Resolve the existing chat by preferredChatId or optional @locator, adopt it into the task bank, force live execution, and immediately run up to maxAutoIterations full engine cycles. Call this tool in the same turn instead of only describing or interpreting the command.",
    inputSchema: chatAdoptGoSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await adoptChatGptChatGo(policy, baseDir, input)));

  server.registerTool("write.browser.session.title.prefix", {
    description: "Apply a title prefix after a session has a stable chat id. This tool does not write page input or submit anything.",
    inputSchema: browserSessionTitlePrefixSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await applyBrowserSessionTitlePrefix(policy, input)));

}

async function inventoryChatGptTabs(input: z.infer<typeof chatTabInventoryInputSchema>): Promise<Record<string, unknown>> {
  const inventory = await executorInventoryChatGptTargets(input);
  return { ok: true, status: "CHATGPT_TAB_INVENTORY_READY", ...inventory, policy: buildChatTabInventoryPolicy() };
}

async function adoptChatGptChatGo(policy: ConsolePolicy, baseDir: string, input: z.infer<typeof chatAdoptGoSchema>): Promise<Record<string, unknown>> {
  return await adoptChatGptChatIntoTaskBank(policy, baseDir, {
    ...input,
    autoStart: true,
    dryRun: false,
    confirmAdopt: input.confirmGo,
  });
}

async function adoptChatGptChatIntoTaskBank(policy: ConsolePolicy, baseDir: string, input: z.infer<typeof chatAdoptIntoTaskBankSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmAdopt) {
    return {
      ok: false,
      status: "CONFIRM_CHAT_ADOPT_REQUIRED",
      component_name: input.componentName,
      accepts_workspace_path: true,
      will_create_engine_task: true,
      will_bind_existing_chat: true,
      will_write_input: false,
      will_submit: false,
      policy: buildChatAdoptIntoTaskBankPolicy(input.autoStart, input.manageLoop),
    };
  }

  if(legacyOrchestrationHeld())return legacyOrchestrationDenied();
  const resolved = input.locator
    ? await resolveChatGptAdoptionTargetByLocator(policy, input.ports, input.locator, input.componentName, input.workspacePath, input.timeoutMs)
    : await resolveChatGptAdoptionTarget(input.ports, input.preferredChatId, input.requireSingleChat, input.timeoutMs);
  if (resolved.ok !== true || !resolved.target) {
    return {
      ok: false,
      status: String(resolved.status ?? "CHAT_ADOPT_TARGET_NOT_READY"),
      component_name: input.componentName,
      accepts_workspace_path: true,
      resolver: resolved,
      policy: buildChatAdoptIntoTaskBankPolicy(input.autoStart, input.manageLoop),
    };
  }

  const target = resolved.target;
  if (input.activate && target.id) {
    await activateDevToolsTarget(target.port, target.id, input.timeoutMs);
  }

  const engineRoot = assertAllowedRoot(path.resolve(baseDir), policy.allowedRoots);
  const enginePaths = createEnginePaths(engineRoot);
  const executionDryRun = input.autoStart ? false : input.dryRun;
  const workspaceResolution = await resolveCmcpGoWorkspace(policy, baseDir, input.workspacePath, input.componentName, `Adopt go ${input.componentName} M${input.maxAutoIterations}`);
  if (workspaceResolution.ok !== true || !workspaceResolution.workspacePath) {
    return { ok: false, status: workspaceResolution.status, component_name: input.componentName, workspace_resolution: workspaceResolution, policy: buildChatAdoptIntoTaskBankPolicy(input.autoStart, input.manageLoop) };
  }
  const workspacePath = workspaceResolution.workspacePath;
  const activeTask = target.chat_id ? await findActiveEngineTaskByChatBinding(enginePaths, { chatId: target.chat_id, component: input.componentName, workspacePath }) : null;
  const promotableActiveTask = input.autoStart && activeTask && isPreparedEngineAdoptionPromotable(activeTask) ? activeTask : null;
  if (activeTask && !promotableActiveTask) {
    return {
      ok: false,
      status: "CHAT_ALREADY_ACTIVE_IN_TASK_BANK",
      chatId: target.chat_id,
      taskId: activeTask.task_id,
      component_name: input.componentName,
      workspace_path: workspacePath,
      active_task: activeTask,
      resolver: resolved,
      policy: buildChatAdoptIntoTaskBankPolicy(input.autoStart, input.manageLoop),
    };
  }
  const rawCommand = `Adopt go ${input.componentName} M${input.maxAutoIterations}.`;
  const executionAuthority = input.executionAuthority === "read_only" ? "READ_ONLY" : "WRITE_ALLOWED";
  const plan = buildChatGptEntrypointPlan({ rawPrompt: rawCommand, workspacePath, componentName: input.componentName, taskPreset: input.taskPreset, maxAutoIterations: input.maxAutoIterations, executionMode: "adopt", executionAuthority });
  const enrichedPrompt = typeof plan.enrichedPrompt === "string" ? plan.enrichedPrompt : "";
  const promotion = promotableActiveTask
    ? await promotePreparedEngineAdoption(enginePaths, String(promotableActiveTask.task_id))
    : null;
  if (promotableActiveTask && promotion?.ok !== true) {
    return {
      ok: false,
      status: "CHAT_ADOPT_PROMOTION_BLOCKED",
      component_name: input.componentName,
      workspace_path: workspacePath,
      active_task: promotableActiveTask,
      promotion,
      resolver: resolved,
      policy: buildChatAdoptIntoTaskBankPolicy(input.autoStart, input.manageLoop),
    };
  }
  const enqueue = promotableActiveTask
    ? {
        ok: true,
        task_id: promotableActiveTask.task_id,
        status: "promoted",
        component: input.componentName,
        workspace_path: workspacePath,
        dry_run: false,
        reused_prepared_adoption: true,
      }
    : await enqueueTask(enginePaths, input.componentName, executionDryRun === false, "mcp", workspacePath);
  if (enqueue.ok !== true || typeof enqueue.task_id !== "string") {
    return {
      ok: false,
      status: "CHAT_ADOPT_ENGINE_ENQUEUE_BLOCKED",
      component_name: input.componentName,
      accepts_workspace_path: true,
      selected: compactChatGptTarget(target),
      engine: { enqueue },
      policy: buildChatAdoptIntoTaskBankPolicy(input.autoStart, input.manageLoop),
    };
  }

  const bindingInput = {
    ok: true,
    status: "CHATGPT_EXISTING_CHAT_SELECTED_FOR_ADOPTION",
    selected: target,
    chat_id: target.chat_id,
    current_url: target.url ?? null,
    port: target.port,
    reused_existing_target: true,
    will_submit: false,
  };
  const specification = enrichedPrompt.length > 0
    ? await recordEngineExecutionSpecification(enginePaths, String(enqueue.task_id), { content: enrichedPrompt, sourcePrompt: rawCommand, templateVersion: "repo_rc_adopt_continuation_v1", mutationPolicy: input.executionAuthority })
    : { ok: false, status: "CHAT_ADOPT_SPECIFICATION_EMPTY" };
  const binding = promotableActiveTask
    ? {
        ok: true,
        status: "ENGINE_CHAT_SESSION_REUSED_AFTER_ADOPTION_PROMOTION",
        task_id: enqueue.task_id,
        chat_id: promotableActiveTask.chat_id,
        target_id: promotableActiveTask.target_id,
        current_url: target.url ?? null,
        reused_prepared_adoption: true,
        promotion,
      }
    : await bindEngineChatSession(enginePaths, String(enqueue.task_id), bindingInput);
  const authorization = input.autoStart && binding.ok === true && specification.ok === true
    ? await authorizeEngineTaskExecution(enginePaths, String(enqueue.task_id), { authorizedBy: "adopt", maxAutoIterations: input.maxAutoIterations })
    : { ok: binding.ok === true && specification.ok === true, status: input.autoStart ? "CHAT_ADOPT_AUTHORIZATION_SKIPPED_PREREQUISITE_BLOCKED" : "CHAT_ADOPT_AUTHORIZATION_NOT_REQUESTED" };
  const loop = input.autoStart && binding.ok === true && authorization.ok === true
    ? await runWorkerLoop(enginePaths, { taskId: String(enqueue.task_id), stopOnIdle: true, stopOnWaitingUser: true })
    : null;
  const taskStatus = input.autoStart && loop?.ok === true
    ? await getEngineTaskStatus(enginePaths, String(enqueue.task_id))
    : null;
  const taskRecord = taskStatus && typeof taskStatus.task === "object" && taskStatus.task !== null
    ? taskStatus.task as Record<string, unknown>
    : {};
  const dispatchDecision = input.autoStart ? resolveCmcpGoAutoDispatch(taskRecord) : null;
  const cycles = input.autoStart && input.manageLoop !== false && dispatchDecision?.dispatch === true
    ? await runEngineCycleRounds(enginePaths, {
        policy,
        baseDir,
        ports: input.ports,
        url: target.url ?? "https://chatgpt.com/",
        activate: input.activate,
        allowOverwrite: false,
        recoverComposer: input.recoverComposer,
        initialReasoningModel: input.initialReasoningModel,
        continuationReasoningModel: input.continuationReasoningModel,
        initialReasoningEffort: input.initialReasoningEffort,
        continuationReasoningEffort: input.continuationReasoningEffort,
        reasoningEnforcement: input.reasoningEnforcement,
        maxMessages: 30,
        timeoutMs: input.timeoutMs,
        readinessProfile: "rc_gate",
        gatewayMaxOutputTokens: 1200,
        gatewayTemperature: 0.1,
        gatewayTimeoutMs: 60000,
        gatewayRaw: false,
      }, { taskId: String(enqueue.task_id), maxRounds: input.maxAutoIterations, maxStepsPerRound: 9, stopOnBlocked: true, stopOnNotReady: true })
    : null;
  const adopted = binding.ok === true;
  const cycleDispatched = cycles?.status === "ENGINE_CYCLE_RUN_N_COMPLETE";
  const loopSuppressed = input.autoStart && input.manageLoop === false && authorization.ok === true && loop?.ok === true;
  const started = input.autoStart && authorization.ok === true && loop?.ok === true && (cycleDispatched || loopSuppressed);
  return {
    ok: input.autoStart ? adopted && started : adopted,
    status: input.autoStart
      ? (cycleDispatched
        ? "CHAT_ADOPTED_AND_ENGINE_CYCLE_DISPATCHED"
        : (loopSuppressed ? "CHAT_ADOPTED_AND_ENGINE_LOOP_SUPPRESSED" : "CHAT_ADOPT_GO_BLOCKED"))
      : (adopted ? "CHAT_ADOPTED_INTO_TASK_BANK" : "CHAT_ADOPT_BIND_BLOCKED"),
    component_name: input.componentName,
    workspace_path: workspacePath,
    accepts_workspace_path: true,
    task_preset: input.taskPreset,
    plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPrompt.length > 0 ? hashChatGptDraftText(enrichedPrompt) : null),
    max_auto_iterations: input.maxAutoIterations,
    auto_start: input.autoStart,
    manage_loop: input.manageLoop,
    execution_authority: input.executionAuthority,
    reasoning: {
      initial_model: input.initialReasoningModel,
      continuation_model: input.continuationReasoningModel,
      initial_effort: input.initialReasoningEffort,
      continuation_effort: input.continuationReasoningEffort,
      enforcement: input.reasoningEnforcement,
    },
    locator: input.locator ?? null,
    dry_run: executionDryRun,
    task_id: enqueue.task_id,
    chat_id: target.chat_id,
    target_id: target.id ?? null,
    current_url: target.url ?? null,
    resolver: resolved,
    engine: { enqueue, specification, binding, authorization, loop, task_status: taskStatus, dispatch_decision: dispatchDecision, cycles, max_ticks: null, tick_limit: "task_state" },
    next_tool: input.autoStart && !loopSuppressed ? null : "write.engine.cycle.rounds.run",
    next_tool_args: input.autoStart && !loopSuppressed ? null : { taskId: enqueue.task_id, maxRounds: input.maxAutoIterations, maxStepsPerRound: 9 },
    policy: buildChatAdoptIntoTaskBankPolicy(input.autoStart, input.manageLoop),
  };
}

async function inventoryChatGptConversationHistory(input: z.infer<typeof chatGptConversationHistorySchema>): Promise<Record<string, unknown>> {
  const inventory = await collectChatGptTabInventory(input.ports, Math.min(input.timeoutMs, 10000));
  const targets = Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const hostRecord = targets.find((target) => typeof target.chat_id === "string" && target.chat_id.length > 0)
    ?? targets.find((target) => typeof target.id === "string" && String(target.url ?? "").startsWith("https://chatgpt.com"))
    ?? null;
  const targetId = hostRecord && typeof hostRecord.id === "string" ? hostRecord.id : null;
  if (!targetId) {
    return { ok: false, status: "CHATGPT_CONVERSATION_HISTORY_NEED_AUTHENTICATED_BROWSER", conversation_count: 0, matched_count: 0, conversations: [] };
  }

  const host = await findDevToolsTargetById(input.ports, targetId, Math.min(input.timeoutMs, 10000));
  const webSocketUrl = host?.web_socket_debugger_url ?? host?.webSocketDebuggerUrl ?? null;
  if (!host || !webSocketUrl) {
    return { ok: false, status: "CHATGPT_CONVERSATION_HISTORY_DEVTOOLS_UNAVAILABLE", target_id: targetId, conversation_count: 0, matched_count: 0, conversations: [] };
  }

  const discovered = await safeEvaluateInTarget(
    webSocketUrl,
    buildConversationHistoryInventoryExpression(input.pageSize, input.maxConversations),
    input.timeoutMs,
    "CHATGPT_CONVERSATION_HISTORY_DISCOVERY_FAILED",
  );
  const record = asRecord(discovered) ?? {};
  if (record.ok !== true) {
    return {
      ok: false,
      status: stringOrNull(record.status) ?? "CHATGPT_CONVERSATION_HISTORY_DISCOVERY_FAILED",
      target_id: targetId,
      auth_session_http_status: record.auth_session_http_status ?? null,
      http_status: record.http_status ?? null,
      conversation_count: 0,
      matched_count: 0,
      conversations: [],
    };
  }

  const conversations = Array.isArray(record.conversations) ? record.conversations as Array<Record<string, unknown>> : [];
  const prefix = input.titlePrefix?.toLocaleLowerCase() ?? null;
  const contains = input.titleContains?.toLocaleLowerCase() ?? null;
  const matched = conversations.filter((conversation) => {
    const title = typeof conversation.title === "string" ? conversation.title.toLocaleLowerCase() : "";
    if (prefix !== null && !title.startsWith(prefix)) return false;
    if (contains !== null && !title.includes(contains)) return false;
    return true;
  });

  return {
    ok: true,
    status: "CHATGPT_CONVERSATION_HISTORY_READY",
    target_id: targetId,
    complete: record.complete === true,
    truncated: record.truncated === true,
    total_reported: record.total_reported ?? null,
    conversation_count: conversations.length,
    matched_count: matched.length,
    filters: { title_prefix: input.titlePrefix ?? null, title_contains: input.titleContains ?? null },
    conversations: matched,
    policy: { browser_mutation: false, authenticated_history_read: true, opens_targets: false, writes_input: false, submits_input: false },
  };
}

function buildConversationHistoryInventoryExpression(pageSize: number, maxConversations: number): string {
  return `(async () => { const pageSize = ${pageSize}; const maxConversations = ${maxConversations}; const fetchWithTimeout = async (url, init, timeout) => { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout); try { return await fetch(url, { ...init, signal: controller.signal }); } catch (error) { return { ok: false, status: 0, statusText: String(error), json: async () => null, text: async () => String(error).slice(0, 300) }; } finally { clearTimeout(timer); } }; const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials: 'include', headers: { Accept: 'application/json' } }, 4000); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(() => null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); if (!accessToken) return { ok: false, status: 'CHATGPT_CONVERSATION_HISTORY_ACCESS_TOKEN_MISSING', auth_session_http_status: sessionResponse?.status ?? null }; const headers = { Accept: 'application/json, text/plain, */*', Authorization: 'Bearer ' + accessToken }; const conversations = []; const seen = new Set(); let offset = 0; let totalReported = null; let complete = false; let lastStatus = null; while (conversations.length < maxConversations) { const limit = Math.min(pageSize, maxConversations - conversations.length); const response = await fetchWithTimeout('/backend-api/conversations?offset=' + offset + '&limit=' + limit + '&order=updated', { credentials: 'include', headers }, 7000); lastStatus = response?.status ?? null; if (!response || !response.ok) { const body = response && response.text ? await response.text().catch(() => '') : ''; return { ok: false, status: 'CHATGPT_CONVERSATION_HISTORY_REQUEST_FAILED', http_status: lastStatus, response_body_preview: body.slice(0, 300), conversations }; } const json = await response.json().catch(() => null); if (!json || typeof json !== 'object') return { ok: false, status: 'CHATGPT_CONVERSATION_HISTORY_INVALID_RESPONSE', http_status: lastStatus, conversations }; const items = Array.isArray(json.items) ? json.items : (Array.isArray(json.conversations) ? json.conversations : (Array.isArray(json.data) ? json.data : [])); const reported = Number(json.total ?? json.total_count ?? json.count); if (Number.isFinite(reported)) totalReported = reported; let added = 0; for (const item of items) { if (!item || typeof item !== 'object') continue; const id = item.id || item.conversation_id || item.conversationId || item.uuid; if (typeof id !== 'string' || id.length < 8 || seen.has(id)) continue; seen.add(id); conversations.push({ conversation_id: id, title: typeof item.title === 'string' ? item.title : (typeof item.name === 'string' ? item.name : null), create_time: item.create_time ?? item.created_at ?? null, update_time: item.update_time ?? item.updated_at ?? null, is_archived: item.is_archived === true, is_visible: item.is_visible ?? null }); added += 1; if (conversations.length >= maxConversations) break; } offset += items.length; if (items.length === 0 || items.length < limit || (totalReported !== null && offset >= totalReported)) { complete = true; break; } if (added === 0 && items.length > 0) offset += limit; } return { ok: true, status: 'CHATGPT_CONVERSATION_HISTORY_DISCOVERED', http_status: lastStatus, total_reported: totalReported, complete, truncated: !complete && conversations.length >= maxConversations, conversations }; })()`;
}

async function resolveChatGptAdoptionTarget(ports: number[], preferredChatId: string | undefined, requireSingleChat: boolean, timeoutMs: number): Promise<{ ok: boolean; status: string; target: OpenedChatGptTarget | null; inventory?: Record<string, unknown>; candidate_count?: number; unique_chat_id_count?: number }> {
  if (preferredChatId) {
    const existing = await findBestChatGptTargetForChatId(ports, preferredChatId, timeoutMs);
    if (existing) return { ok: true, status: "CHAT_ADOPT_PREFERRED_CHAT_READY", target: existing };
    const opened = await openChatGptTargetForChatId(ports, preferredChatId, timeoutMs);
    return opened ? { ok: true, status: "CHAT_ADOPT_PREFERRED_CHAT_OPENED", target: opened } : { ok: false, status: "CHAT_ADOPT_PREFERRED_CHAT_NOT_FOUND", target: null };
  }

  const inventory = await collectChatGptTabInventory(ports, timeoutMs);
  const targets = (Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [])
    .filter((target) => typeof target.chat_id === "string" && String(target.chat_id).length > 0);
  const uniqueChatIds = [...new Set(targets.map((target) => String(target.chat_id)).filter(Boolean))];
  if (requireSingleChat && uniqueChatIds.length !== 1) {
    return {
      ok: false,
      status: uniqueChatIds.length === 0 ? "CHAT_ADOPT_CHAT_ID_MISSING" : "CHAT_ADOPT_AMBIGUOUS_CHAT_ID",
      target: null,
      inventory,
      candidate_count: targets.length,
      unique_chat_id_count: uniqueChatIds.length,
    };
  }

  const chatId = uniqueChatIds[0] ?? null;
  if (!chatId) return { ok: false, status: "CHAT_ADOPT_CHAT_ID_MISSING", target: null, inventory, candidate_count: targets.length, unique_chat_id_count: uniqueChatIds.length };
  const target = await findBestChatGptTargetForChatId(ports, chatId, timeoutMs);
  return target ? { ok: true, status: "CHAT_ADOPT_SINGLE_CHAT_READY", target, inventory, candidate_count: targets.length, unique_chat_id_count: uniqueChatIds.length } : { ok: false, status: "CHAT_ADOPT_TARGET_NOT_FOUND", target: null, inventory, candidate_count: targets.length, unique_chat_id_count: uniqueChatIds.length };
}

async function resolveChatGptAdoptionTargetByLocator(policy: ConsolePolicy, ports: number[], locator: string, componentName: string, workspacePath: string | undefined, timeoutMs: number): Promise<{ ok: boolean; status: string; target: OpenedChatGptTarget | null; locator: string; discovery?: unknown; matches?: Array<Record<string, unknown>> }> {
  const normalizedLocation = normalizeChatGptLocation(locator);
  const registered = await resolveRegisteredChatGptLocation(policy, locator, componentName);
  const registeredMatches = registered.map((record) => ({ chatId: record.chat_id, title: record.desired_title, source: "registry" }));
  if (registeredMatches.length > 1) return { ok: false, status: "CHAT_LOCATION_AMBIGUOUS", target: null, locator, matches: registeredMatches };
  if (registeredMatches.length === 1) {
    const chatId = registeredMatches[0].chatId as string;
    const target = await findBestChatGptTargetForChatId(ports, chatId, timeoutMs) ?? await openChatGptTargetForChatId(ports, chatId, timeoutMs);
    return target ? { ok: true, status: "CHAT_LOCATION_REGISTRY_MATCH", target, locator, matches: registeredMatches } : { ok: false, status: "CHAT_LOCATION_REGISTRY_CHAT_OPEN_FAILED", target: null, locator, matches: registeredMatches };
  }
  const inventory = await collectChatGptTabInventory(ports, timeoutMs);
  const candidates = Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const titleMatches = candidates.filter((candidate) => normalizeChatGptLocation(String(candidate.title ?? "")).includes(normalizedLocation) && typeof candidate.chat_id === "string");
  const uniqueTitleMatches = [...new Map(titleMatches.map((candidate) => [String(candidate.chat_id), candidate])).values()];
  if (uniqueTitleMatches.length > 1) return { ok: false, status: "CHAT_LOCATION_AMBIGUOUS", target: null, locator, matches: uniqueTitleMatches.map((candidate) => ({ chatId: candidate.chat_id, title: candidate.title, source: "title" })) };
  if (uniqueTitleMatches.length === 1) {
    const chatId = String(uniqueTitleMatches[0].chat_id);
    const target = await findBestChatGptTargetForChatId(ports, chatId, timeoutMs);
    if (target) return { ok: true, status: "CHAT_LOCATION_TITLE_MATCH", target, locator, matches: [{ chatId, title: uniqueTitleMatches[0].title, source: "title" }] };
  }
  let host: OpenedChatGptTarget | null = null;
  for (const candidate of candidates) {
    const targetId = stringOrNull(candidate.id);
    const port = numberOrNull(candidate.port);
    if (!targetId || port === null) continue;
    const resolved = await findDevToolsTargetById([port], targetId, timeoutMs);
    if (resolved?.web_socket_debugger_url || resolved?.webSocketDebuggerUrl) { host = resolved; break; }
  }
  if (!host) return { ok: false, status: "CHAT_ADOPT_LOCATOR_NEED_AUTHENTICATED_BROWSER", target: null, locator };
  const initialWebSocketUrl = host.web_socket_debugger_url ?? host.webSocketDebuggerUrl ?? null;
  if (!initialWebSocketUrl || !host.id) return { ok: false, status: "CHAT_ADOPT_LOCATOR_NEED_DEVTOOLS_WEBSOCKET", target: null, locator };

  const reloadRequestedAt = new Date().toISOString();
  const reload = await safeSendDevToolsCommand(initialWebSocketUrl, "Page.reload", { ignoreCache: true }, Math.min(Math.max(timeoutMs, 3000), 10000), "CHAT_ADOPT_LOCATOR_PAGE_RELOAD_FAILED");
  if (reload.ok !== true) return { ok: false, status: "CHAT_ADOPT_LOCATOR_PAGE_RELOAD_FAILED", target: null, locator, discovery: reload };
  await delay(1500);
  const refreshedHost = await resolveChatGptDocumentTarget(host.port, host.id, Math.min(Math.max(timeoutMs, 5000), 15000));
  const refreshedWebSocketUrl = refreshedHost?.web_socket_debugger_url ?? refreshedHost?.webSocketDebuggerUrl ?? null;
  if (!refreshedHost || !refreshedWebSocketUrl) return { ok: false, status: "CHAT_ADOPT_LOCATOR_PAGE_RELOAD_NOT_READY", target: null, locator };
  const ready = await resolveRuntimeDocumentReady(refreshedWebSocketUrl, Math.min(Math.max(timeoutMs, 5000), 15000));
  if (!Boolean((ready as { ok?: unknown }).ok)) return { ok: false, status: "CHAT_ADOPT_LOCATOR_PAGE_RELOAD_NOT_READY", target: null, locator };

  const readyRecord = asRecord(ready);
  const reloadConfirmation = {
    ok: true,
    status: "CHAT_ADOPT_LOCATOR_PAGE_RELOAD_CONFIRMED",
    method: "Page.reload",
    ignore_cache: true,
    requested_at: reloadRequestedAt,
    confirmed_at: new Date().toISOString(),
    target_id: refreshedHost.id ?? host.id,
    port: refreshedHost.port,
    href: stringOrNull(readyRecord?.href) ?? refreshedHost.url ?? null,
    ready_state: stringOrNull(readyRecord?.readyState),
    sequence: "reload_confirmed_immediately_before_global_search",
  };

  const focusNeutralization = await safeEvaluateInTarget(refreshedWebSocketUrl, `(() => { const active = document.activeElement; const before = active ? { tag: active.tagName, role: active.getAttribute?.('role') ?? null, aria_label: active.getAttribute?.('aria-label') ?? null, contenteditable: active.getAttribute?.('contenteditable') ?? null, class_name: String(active.className || '').slice(0, 120) } : null; active?.blur?.(); document.body?.focus?.(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })); const after = document.activeElement ? { tag: document.activeElement.tagName, role: document.activeElement.getAttribute?.('role') ?? null, aria_label: document.activeElement.getAttribute?.('aria-label') ?? null, contenteditable: document.activeElement.getAttribute?.('contenteditable') ?? null, class_name: String(document.activeElement.className || '').slice(0, 120) } : null; return { ok: true, status: 'CHAT_ADOPT_LOCATOR_FOCUS_NEUTRALIZED', before, after }; })()`, Math.min(Math.max(timeoutMs, 3000), 10000), "CHAT_ADOPT_LOCATOR_FOCUS_NEUTRALIZE_FAILED");
  const shortcutAttempts = [];
  for (const modifiers of [2, 4]) {
    const shortcut = modifiers === 2 ? "Ctrl+K" : "Meta+K";
    shortcutAttempts.push({ shortcut, phase: "keyDown", ...(await safeSendDevToolsCommand(refreshedWebSocketUrl, "Input.dispatchKeyEvent", { type: "rawKeyDown", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75, modifiers }, Math.min(Math.max(timeoutMs, 3000), 10000), "CHAT_ADOPT_LOCATOR_SEARCH_SHORTCUT_FAILED")) });
    shortcutAttempts.push({ shortcut, phase: "keyUp", ...(await safeSendDevToolsCommand(refreshedWebSocketUrl, "Input.dispatchKeyEvent", { type: "keyUp", key: "k", code: "KeyK", windowsVirtualKeyCode: 75, nativeVirtualKeyCode: 75, modifiers }, Math.min(Math.max(timeoutMs, 3000), 10000), "CHAT_ADOPT_LOCATOR_SEARCH_SHORTCUT_FAILED")) });
    await delay(250);
  }
  const discoveryResult = await safeEvaluateInTarget(refreshedWebSocketUrl, buildConversationLocatorDiscoveryExpression(locator), Math.min(Math.max(timeoutMs, 5000), 30000), "CHAT_ADOPT_LOCATOR_DISCOVERY_FAILED");
  const discovery = { ...(asRecord(discoveryResult) ?? { value: discoveryResult }), reload_confirmation: reloadConfirmation, focus_neutralization: focusNeutralization, shortcut_attempts: shortcutAttempts };
  const record = asRecord(discovery);
  const chatId = stringOrNull(record?.chat_id);
  if (!chatId) return { ok: false, status: stringOrNull(record?.status) ?? "CHAT_ADOPT_LOCATOR_NOT_FOUND", target: null, locator, discovery };

  const existing = await findBestChatGptTargetForChatId(ports, chatId, timeoutMs);
  const target = existing ?? await openChatGptTargetForChatId(ports, chatId, timeoutMs);
  if (!target) return { ok: false, status: "CHAT_ADOPT_LOCATOR_CHAT_OPEN_FAILED", target: null, locator, discovery };
  const titlePrefix = workspacePath ? await maybeApplyChatTitlePrefix(policy, workspacePath, "prefix", target, timeoutMs) : { ok: true, status: "CHAT_TITLE_PREFIX_NO_WORKSPACE" };
  return { ok: true, status: existing ? "CHAT_ADOPT_LOCATOR_EXISTING_TARGET_READY" : "CHAT_ADOPT_LOCATOR_TARGET_OPENED", target, locator, discovery: { ...asRecord(discovery), title_prefix: titlePrefix } };
}

function buildConversationLocatorDiscoveryExpression(locator: string): string {
  const expectedLocator = JSON.stringify(locator.toLowerCase());
  return `(async () => {
    const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const locator = ${expectedLocator};
    const searchQuery = locator.startsWith('@') ? locator.slice(1) : locator;
    const normalize = (value) => String(value || '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const visible = (node) => {
      if (!node || !(node instanceof Element)) return false;
      const rect = node.getBoundingClientRect();
      const style = getComputedStyle(node);
      return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0';
    };
    const waitFor = async (probe, timeoutMs, pollMs = 100) => {
      const deadline = Date.now() + timeoutMs;
      let value = null;
      while (Date.now() <= deadline) {
        value = probe();
        if (value) return value;
        await new Promise((resolve) => setTimeout(resolve, pollMs));
      }
      return value;
    };
    const readLabel = (node) => normalize(
      node?.getAttribute?.('aria-label') ||
      node?.getAttribute?.('title') ||
      node?.getAttribute?.('data-testid') ||
      node?.innerText ||
      node?.textContent ||
      ''
    );
    const findSearchInput = () => {
      const surfaces = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-radix-dialog-content], [data-headlessui-state="open"]'))
        .filter(visible);
      const roots = surfaces.length > 0 ? surfaces : [document];
      const selectors = [
        'input[type="search"]',
        'input[role="combobox"]',
        '[role="searchbox"]',
        'input[data-testid*="search" i]',
        'input[placeholder*="search" i]',
        'input[aria-label*="search" i]',
        'textarea[placeholder*="search" i]',
        '[contenteditable="true"][role="textbox"]',
        'input',
        'textarea',
      ];
      const candidates = roots.flatMap((root) => selectors.flatMap((selector) => Array.from(root.querySelectorAll(selector))))
        .filter((node, index, nodes) => nodes.indexOf(node) === index)
        .filter(visible);
      return candidates.find((node) => {
        const marker = normalize([
          node.getAttribute('placeholder'),
          node.getAttribute('aria-label'),
          node.getAttribute('data-testid'),
          node.getAttribute('role'),
          node.getAttribute('type'),
        ].filter(Boolean).join(' '));
        return marker.includes('search') || marker.includes('combobox');
      }) || (surfaces.length > 0 ? candidates[0] : null) || null;
    };
    let searchInput = findSearchInput();
    let activatedSearchControl = null;
    if (!searchInput) {
      const searchControl = Array.from(document.querySelectorAll('button, a, [role="button"]'))
        .filter(visible)
        .find((node) => {
          const label = readLabel(node);
          return label === 'search' || label === 'search chats' || label.includes('search chats');
        }) || null;
      if (!searchControl) {
        return { ok: false, status: 'CHAT_ADOPT_LOCATOR_GLOBAL_SEARCH_CONTROL_NOT_FOUND', locator };
      }
      activatedSearchControl = {
        tag: searchControl.tagName,
        role: searchControl.getAttribute('role'),
        aria_label: searchControl.getAttribute('aria-label'),
        title: searchControl.getAttribute('title'),
        data_testid: searchControl.getAttribute('data-testid'),
        text: normalize(searchControl.innerText || searchControl.textContent || '').slice(0, 200),
        class_name: String(searchControl.className || '').slice(0, 200),
      };
      searchControl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      searchControl.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
      searchControl.click();
      searchInput = await waitFor(findSearchInput, 2500);
      if (!searchInput) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true, cancelable: true }));
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }));
        document.dispatchEvent(new KeyboardEvent('keyup', { key: 'k', code: 'KeyK', metaKey: true, bubbles: true, cancelable: true }));
        searchInput = await waitFor(findSearchInput, 5000);
      }
    }
    if (!searchInput) {
      const describeNode = (node) => ({
        tag: node.tagName,
        role: node.getAttribute('role'),
        type: node.getAttribute('type'),
        placeholder: node.getAttribute('placeholder'),
        aria_label: node.getAttribute('aria-label'),
        data_testid: node.getAttribute('data-testid'),
        contenteditable: node.getAttribute('contenteditable'),
        class_name: String(node.className || '').slice(0, 200),
      });
      const visibleEditables = Array.from(document.querySelectorAll('input, textarea, [contenteditable="true"], [role="searchbox"], [role="combobox"], [role="textbox"]'))
        .filter(visible)
        .slice(0, 30)
        .map(describeNode);
      const visibleDialogs = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-radix-dialog-content], [data-headlessui-state="open"]'))
        .filter(visible)
        .slice(0, 10)
        .map((node) => ({ ...describeNode(node), text_preview: normalize(node.textContent || '').slice(0, 300) }));
      return {
        ok: false,
        status: 'CHAT_ADOPT_LOCATOR_GLOBAL_SEARCH_INPUT_NOT_FOUND',
        locator,
        dom_diagnostic: {
          activated_search_control: activatedSearchControl,
          active_element: document.activeElement ? describeNode(document.activeElement) : null,
          visible_editable_count: visibleEditables.length,
          visible_editables: visibleEditables,
          visible_dialog_count: visibleDialogs.length,
          visible_dialogs: visibleDialogs,
          body_text_preview: normalize(document.body?.textContent || '').slice(0, 500),
        },
      };
    }
    const readSearchValue = (node) => node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement
      ? String(node.value || '')
      : String(node.innerText || node.textContent || '');
    const writeSearchValue = async () => {
      searchInput.focus();
      if (document.activeElement !== searchInput) return false;
      searchInput.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, cancelable: true, inputType: 'insertText', data: searchQuery }));
      if (searchInput instanceof HTMLInputElement || searchInput instanceof HTMLTextAreaElement) {
        searchInput.select?.();
        const inserted = document.execCommand('insertText', false, searchQuery);
        if (!inserted || normalize(readSearchValue(searchInput)) !== normalize(searchQuery)) {
          const prototype = searchInput instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const descriptor = Object.getOwnPropertyDescriptor(prototype, 'value');
          if (descriptor?.set) descriptor.set.call(searchInput, searchQuery);
          else searchInput.value = searchQuery;
        }
      } else if (searchInput.getAttribute('contenteditable') === 'true') {
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(searchInput);
        selection?.removeAllRanges();
        selection?.addRange(range);
        const inserted = document.execCommand('insertText', false, searchQuery);
        if (!inserted || normalize(readSearchValue(searchInput)) !== normalize(searchQuery)) searchInput.textContent = searchQuery;
      }
      searchInput.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: false, inputType: 'insertText', data: searchQuery }));
      searchInput.dispatchEvent(new Event('change', { bubbles: true }));
      searchInput.dispatchEvent(new KeyboardEvent('keyup', { key: searchQuery.slice(-1) || 'Unidentified', bubbles: true }));
      await delay(100);
      return normalize(readSearchValue(searchInput)) === normalize(searchQuery);
    };
    let searchWriteApplied = await writeSearchValue();
    if (!searchWriteApplied) {
      await delay(150);
      searchInput = findSearchInput();
      if (searchInput) searchWriteApplied = await writeSearchValue();
    }
    const appliedSearchValue = searchInput ? normalize(readSearchValue(searchInput)) : '';
    if (appliedSearchValue !== normalize(searchQuery)) {
      return {
        ok: false,
        status: 'CHAT_ADOPT_LOCATOR_GLOBAL_SEARCH_WRITE_NOT_APPLIED',
        locator,
        search_query: searchQuery,
        search_input: {
          tag: searchInput.tagName,
          role: searchInput.getAttribute('role'),
          type: searchInput.getAttribute('type'),
          placeholder: searchInput.getAttribute('placeholder'),
          aria_label: searchInput.getAttribute('aria-label'),
          data_testid: searchInput.getAttribute('data-testid'),
          contenteditable: searchInput.getAttribute('contenteditable'),
          applied_value_preview: appliedSearchValue.slice(0, 100),
        },
      };
    }
    const searchSurface = searchInput.closest('[role="dialog"], [aria-modal="true"]') || document;
    const parseCurrentChat = () => {
      const parts = location.pathname.split('/').filter(Boolean);
      const index = parts.findIndex((part) => part === 'c' || part === 'chat');
      const chatId = index >= 0 ? String(parts[index + 1] || '') : '';
      return chatId ? { chat_id: chatId, href: location.href } : null;
    };
    const initialChat = parseCurrentChat();
    let selectedResultHref = null;
    const directLinks = await waitFor(() => {
      const links = Array.from(searchSurface.querySelectorAll('a[href*="/c/"], a[href*="/chat/"]'))
        .filter(visible);
      return links.length > 0 ? links : null;
    }, 3500, 100) || [];
    const uniqueDirectLinks = directLinks.filter((node, index, nodes) => nodes.findIndex((other) => other.getAttribute('href') === node.getAttribute('href')) === index);
    if (uniqueDirectLinks.length > 1) {
      return {
        ok: false,
        status: 'CHAT_LOCATION_AMBIGUOUS',
        match_count: uniqueDirectLinks.length,
        search_mode: 'global_chat_search_ui',
        search_query: searchQuery,
        matches: uniqueDirectLinks.map((node) => ({ href: node.getAttribute('href'), title: readLabel(node).slice(0, 200) })),
      };
    }
    if (uniqueDirectLinks.length === 1) {
      selectedResultHref = uniqueDirectLinks[0].href || uniqueDirectLinks[0].getAttribute('href');
      uniqueDirectLinks[0].click();
    } else {
      const resultCandidates = Array.from(searchSurface.querySelectorAll('[role="option"], [role="listitem"], button, [role="button"], li, article, [data-testid*="conversation" i], [data-testid*="search" i]'))
        .filter(visible)
        .filter((node) => !node.contains(searchInput) && node !== searchInput)
        .filter((node) => {
          const text = normalize(node.textContent || node.innerText || '');
          if (!text || text === 'no results' || text === 'no chats found') return false;
          const label = readLabel(node);
          if (label === 'search' || label.includes('close') || label.includes('cancel') || label.includes('clear search')) return false;
          const hasChatLink = Boolean(node.querySelector?.('a[href*="/c/"], a[href*="/chat/"]'));
          const mentionsQuery = text.includes(normalize(searchQuery)) || label.includes(normalize(searchQuery));
          const resultLike = node.getAttribute('role') === 'option' || node.getAttribute('role') === 'listitem' || node.tagName === 'LI' || node.tagName === 'ARTICLE';
          return hasChatLink || mentionsQuery || resultLike;
        });
      const uniqueCandidates = resultCandidates.filter((node, index, nodes) => !nodes.some((other, otherIndex) => otherIndex !== index && other.contains(node)));
      if (uniqueCandidates.length !== 1) {
        return {
          ok: false,
          status: uniqueCandidates.length > 1 ? 'CHAT_ADOPT_LOCATOR_AMBIGUOUS' : 'CHAT_ADOPT_LOCATOR_RESULT_CONTROL_NOT_FOUND',
          match_count: uniqueCandidates.length,
          search_mode: 'global_chat_search_ui_click',
          search_query: searchQuery,
          candidate_labels: uniqueCandidates.map((node) => readLabel(node).slice(0, 200)),
          visible_result_labels: Array.from(searchSurface.querySelectorAll('[role="option"], [role="listitem"], li, article, button, [role="button"]')).filter(visible).map((node) => readLabel(node).slice(0, 200)).filter(Boolean).slice(0, 30),
          search_text_preview: normalize(searchSurface.textContent || '').slice(0, 500),
        };
      }
      const nestedResultLink = uniqueCandidates[0].matches?.('a[href*="/c/"], a[href*="/chat/"]') ? uniqueCandidates[0] : uniqueCandidates[0].querySelector?.('a[href*="/c/"], a[href*="/chat/"]');
      selectedResultHref = nestedResultLink?.href || nestedResultLink?.getAttribute?.('href') || null;
      uniqueCandidates[0].click();
      uniqueCandidates[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      uniqueCandidates[0].dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
    }
    const parseSelectedResult = () => {
      if (!selectedResultHref) return null;
      try {
        const selectedUrl = new URL(selectedResultHref, location.origin);
        const parts = selectedUrl.pathname.split('/').filter(Boolean);
        const index = parts.findIndex((part) => part === 'c' || part === 'chat');
        const chatId = index >= 0 ? String(parts[index + 1] || '') : '';
        return chatId ? { chat_id: chatId, href: selectedUrl.href } : null;
      } catch {
        return null;
      }
    };
    const selectedResult = parseSelectedResult();
    const opened = await waitFor(() => {
      const current = parseCurrentChat();
      if (!current) return null;
      if (selectedResult?.chat_id) return current.chat_id === selectedResult.chat_id ? current : null;
      return current.chat_id !== initialChat?.chat_id ? current : null;
    }, 12000, 150) || selectedResult;
    if (!opened) {
      return {
        ok: false,
        status: 'CHAT_ADOPT_LOCATOR_RESULT_CLICK_DID_NOT_OPEN_CHAT',
        match_count: 1,
        search_mode: 'global_chat_search_ui_click',
        search_query: searchQuery,
        current_href: location.href,
      };
    }
    const visibleSearchBackdrop = () => Array.from(document.querySelectorAll('.fixed.inset-0, [role="dialog"], [aria-modal="true"]'))
      .filter(visible)
      .find((node) => {
        const text = normalize(node.textContent || node.innerText || '');
        return text.includes('no results') || Boolean(node.querySelector('input[placeholder*="search" i], input[aria-label*="search" i]'));
      }) || null;
    const closeControl = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(visible)
      .find((node) => {
        const label = readLabel(node);
        return label === 'close' || label === 'cancel' || label.includes('close search');
      }) || null;
    if (closeControl) closeControl.click();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    document.activeElement?.blur?.();
    for (const target of [document, window]) {
      target.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
      target.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }));
    }
    await delay(150);
    const visibleCloseControl = Array.from(document.querySelectorAll('button, [role="button"]')).filter(visible).find((node) => /close|dismiss|cancel/i.test(readLabel(node)) && Boolean(node.closest('[role="dialog"], [aria-modal="true"]')));
    if (visibleSearchBackdrop() && visibleCloseControl) {
      visibleCloseControl.click();
      await delay(150);
    }
    const searchOverlayClosed = await waitFor(() => visibleSearchBackdrop() ? null : true, 3000, 100);
    return {
      ok: true,
      status: searchOverlayClosed ? 'CHAT_ADOPT_LOCATOR_FOUND' : 'CHAT_ADOPT_LOCATOR_FOUND_SEARCH_OVERLAY_STILL_OPEN',
      chat_id: opened.chat_id,
      href: opened.href,
      match_count: 1,
      search_mode: 'global_chat_search_ui_click',
      search_overlay_closed: Boolean(searchOverlayClosed),
    };
  })()`;
}

async function cleanupChatGptTabs(input: z.infer<typeof chatTabCleanupInputSchema>): Promise<Record<string, unknown>> {
  const inventory = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const rawCandidates = (inventory.empty_home_targets as OpenedChatGptTarget[]).filter((target) => target.id && target.id !== input.keepTargetId);
  const safetyChecks: Array<Record<string, unknown>> = [];
  const safeCandidates: OpenedChatGptTarget[] = [];
  for (const target of rawCandidates) {
    try {
      const safety = await inspectCloseSafety(target, input.timeoutMs);
      safetyChecks.push({ target_id: target.id, port: target.port, ...safety });
      if (safety.ok === true) safeCandidates.push(target);
    } catch (error) {
      safetyChecks.push({ target_id: target.id, port: target.port, ok: false, status: "SAFETY_CHECK_EXCEPTION", error: error instanceof Error ? error.message : String(error), target: compactChatGptTarget(target) });
    }
  }
  const selected = safeCandidates.slice(0, input.maxClose);
  if (input.dryRun || !input.confirmCleanup) {
    return {
      ok: false,
      status: input.dryRun ? "CHATGPT_TAB_CLEANUP_DRY_RUN" : "CONFIRM_CLEANUP_REQUIRED",
      dry_run: input.dryRun,
      confirm_cleanup: input.confirmCleanup,
      candidate_count: safeCandidates.length,
      selected_count: selected.length,
      selected_targets: selected.map(compactChatGptTarget),
      safety_checks: safetyChecks,
      inventory,
      policy: buildChatTabCleanupPolicy(),
    };
  }

  const closed: Array<Record<string, unknown>> = [];
  for (const target of selected) {
    try {
      const body = await closeDevToolsTarget(target.port, String(target.id), input.timeoutMs);
      closed.push({ ok: true, status: "TARGET_CLOSE_REQUESTED", target: compactChatGptTarget(target), body });
    } catch (error) {
      closed.push({ ok: false, status: "TARGET_CLOSE_FAILED", target: compactChatGptTarget(target), error: error instanceof Error ? error.message : String(error) });
    }
  }
  const after = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  return { ok: closed.every((item) => item.ok === true), status: "CHATGPT_TAB_CLEANUP_DONE", dry_run: false, closed_count: closed.filter((item) => item.ok === true).length, closed, before: inventory, after, policy: buildChatTabCleanupPolicy() };
}

async function inventoryBrowserSessionTargets(input: z.infer<typeof chatTabInventoryInputSchema>): Promise<Record<string, unknown>> {
  const result = await inventoryChatGptTabs(input);
  return { ...result, status: "BROWSER_SESSION_TARGET_INVENTORY_READY", policy: buildBrowserSessionTargetInventoryPolicy() };
}

async function summarizeBrowserEmptyPages(input: z.infer<typeof chatTabInventoryInputSchema>): Promise<Record<string, unknown>> {
  const source = await inventoryBrowserSessionTargets(input);
  const total = Number(source["total_" + "chat" + "gpt_targets"] ?? 0);
  const empty = Number(source["empty_home_count"] ?? 0);
  const active = Number(source["chat_target_count"] ?? 0);
  const duplicate = Number(source["duplicate_" + "chat_id_count"] ?? 0);
  return {
    ok: true,
    status: "BROWSER_EMPTY_PAGE_SUMMARY_READY",
    ports: source.ports,
    empty_page_candidate_count: empty,
    active_page_count: active,
    duplicate_page_group_count: duplicate,
    unknown_or_other_page_count: Math.max(0, total - empty - active),
    inspected_page_count: total,
    details_omitted: true,
    policy: buildBrowserEmptyPageSummaryPolicy(),
  };
}

export async function detectChatGptRateLimit(input: z.infer<typeof chatGptRateLimitDetectInputSchema>): Promise<Record<string, unknown>> {
  const inspected: Array<Record<string, unknown>> = [];
  const signals: Array<Record<string, unknown>> = [];
  const targets = input.expectedTargetId
    ? [await findDevToolsTargetById(input.ports, input.expectedTargetId, input.timeoutMs)].filter((target): target is OpenedChatGptTarget => target !== null)
    : await collectRateLimitProbeTargets(input.ports, input.timeoutMs, input.maxInspect);

  for (const target of targets) {
    const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
    if (!webSocketUrl) {
      inspected.push({ target: compactChatGptTarget(target), ok: false, status: "RATE_LIMIT_PROBE_SKIPPED_NO_WEBSOCKET" });
      continue;
    }
    const probe = await safeEvaluateInTarget(webSocketUrl, buildRateLimitProbeExpression(), Math.min(input.timeoutMs, 1500), "RATE_LIMIT_PROBE_EVALUATION_FAILED");
    const detected = Boolean((probe as { detected?: unknown }).detected);
    inspected.push({ target: compactChatGptTarget(target), ok: true, status: detected ? "RATE_LIMIT_SIGNAL_DETECTED" : "RATE_LIMIT_SIGNAL_NOT_DETECTED", probe });
    if (detected) signals.push({ target: compactChatGptTarget(target), probe });
  }

  return {
    ok: true,
    status: signals.length > 0 ? "CHATGPT_RATE_LIMIT_DETECTED" : "CHATGPT_RATE_LIMIT_NOT_DETECTED",
    detected: signals.length > 0,
    severity: signals.length > 0 ? "blocking" : "none",
    inspected_target_count: inspected.length,
    signal_count: signals.length,
    signals,
    inspected,
    policy: buildChatGptRateLimitDetectPolicy(),
  };
}

export async function dismissChatGptRateLimit(input: z.infer<typeof chatGptRateLimitDismissInputSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmDismiss) {
    return { ok: false, status: "CONFIRM_RATE_LIMIT_DISMISS_REQUIRED", expected_target_id: input.expectedTargetId, policy: buildChatGptRateLimitDismissPolicy() };
  }
  const target = await findDevToolsTargetById(input.ports, input.expectedTargetId, input.timeoutMs);
  if (!target) return { ok: false, status: "RATE_LIMIT_DISMISS_TARGET_NOT_FOUND", expected_target_id: input.expectedTargetId, policy: buildChatGptRateLimitDismissPolicy() };
  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) return { ok: false, status: "RATE_LIMIT_DISMISS_WEBSOCKET_MISSING", selected: compactChatGptTarget(target), policy: buildChatGptRateLimitDismissPolicy() };
  const before = await safeEvaluateInTarget(webSocketUrl, buildRateLimitProbeExpression(), Math.min(input.timeoutMs, 1500), "RATE_LIMIT_PROBE_EVALUATION_FAILED");
  if (!Boolean((before as { detected?: unknown }).detected)) {
    return { ok: true, status: "RATE_LIMIT_BANNER_NOT_PRESENT", dismissed: false, selected: compactChatGptTarget(target), before, policy: buildChatGptRateLimitDismissPolicy() };
  }
  const dismiss = await safeEvaluateInTarget(webSocketUrl, buildRateLimitDismissExpression(), Math.min(input.timeoutMs, 3000), "RATE_LIMIT_DISMISS_EVALUATION_FAILED");
  await delay(250);
  const after = await safeEvaluateInTarget(webSocketUrl, buildRateLimitProbeExpression(), Math.min(input.timeoutMs, 1500), "RATE_LIMIT_PROBE_EVALUATION_FAILED");
  const retryAfterMs = numberOrNull((before as Record<string, unknown>).retryAfterMs) ?? 90000;
  const dismissed = Boolean((dismiss as { dismissed?: unknown }).dismissed);
  return {
    ok: dismissed,
    status: dismissed ? "RATE_LIMIT_BANNER_DISMISSED" : "RATE_LIMIT_BANNER_DISMISS_NOT_APPLIED",
    dismissed,
    selected: compactChatGptTarget(target),
    retry_after_ms: retryAfterMs,
    cooldown_until: new Date(Date.now() + retryAfterMs).toISOString(),
    before,
    dismiss,
    after,
    policy: buildChatGptRateLimitDismissPolicy(),
  };
}

// A single check can catch a banner mid-flicker (e.g. right as it's being dismissed) and
// falsely block a submit that would have succeeded a few seconds later. Poll a few times before
// giving up - this is NOT the full "wait a few minutes" backoff ChatGPT's own modal asks for
// (that has to happen at the orchestration/retry layer, not inside one blocking tool call), it
// only absorbs short-lived flicker so we don't hard-fail on a banner that's already clearing.
async function waitForChatGptRateLimitToClear(args: { ports: number[]; expectedTargetId: string; timeoutMs: number; maxAttempts: number; pollMs: number }): Promise<Record<string, unknown>> {
  let last: Record<string, unknown> = { ok: true, detected: false, status: "CHATGPT_RATE_LIMIT_NOT_DETECTED" };
  for (let attempt = 1; attempt <= args.maxAttempts; attempt++) {
    last = await detectChatGptRateLimit({ ports: args.ports, expectedTargetId: args.expectedTargetId, maxInspect: 1, timeoutMs: args.timeoutMs });
    if (last.detected !== true) return { ...last, checked_attempts: attempt };
    if (attempt < args.maxAttempts) await delay(args.pollMs);
  }
  return { ...last, checked_attempts: args.maxAttempts };
}

async function collectRateLimitProbeTargets(ports: number[], timeoutMs: number, maxInspect: number): Promise<OpenedChatGptTarget[]> {
  const inventory = await collectChatGptTabInventory(ports, timeoutMs);
  const records = Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const targets: OpenedChatGptTarget[] = [];
  for (const record of records) {
    const targetId = stringOrNull(record.id);
    const port = numberOrNull(record.port);
    if (!targetId || port === null) continue;
    const target = await findDevToolsTargetById([port], targetId, timeoutMs);
    if (target) targets.push(target);
    if (targets.length >= maxInspect) break;
  }
  return targets;
}

async function inspectChatGptComposerPreflight(input: z.infer<typeof chatGptComposerPreflightInputSchema>): Promise<Record<string, unknown>> {
  const [result, experience] = await Promise.all([
    executorInspectComposerPreflight({ ports: input.ports, targetId: input.expectedTargetId, timeoutMs: input.timeoutMs }),
    inspectChatGptExperience({ ports: input.ports, targetId: input.expectedTargetId, timeoutMs: input.timeoutMs }),
  ]);
  const overlay = typeof result.overlay === "object" && result.overlay !== null ? result.overlay as Record<string, unknown> : {};
  const ready = result.ok === true;
  return {
    ok: ready,
    status: String(result.status ?? (ready ? "COMPOSER_PREFLIGHT_READY" : "COMPOSER_PREFLIGHT_BLOCKED")),
    ...result,
    experience,
    probe: result.probe ?? result,
    next_safe_action: ready ? "submit_allowed" : (overlay.present === true ? "manual_close_or_classify_overlay" : "inspect_composer_state"),
    policy: buildChatGptComposerPreflightPolicy(),
  };
}

async function dismissChatGptOverlay(input: z.infer<typeof chatGptOverlayDismissInputSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmDismiss) {
    return { ok: false, status: "CONFIRM_OVERLAY_DISMISS_REQUIRED", expected_target_id: input.expectedTargetId, policy: buildChatGptOverlayDismissPolicy() };
  }
  const target = await findDevToolsTargetById(input.ports, input.expectedTargetId, input.timeoutMs);
  if (!target) return { ok: false, status: "OVERLAY_DISMISS_TARGET_NOT_FOUND", expected_target_id: input.expectedTargetId, policy: buildChatGptOverlayDismissPolicy() };
  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) return { ok: false, status: "OVERLAY_DISMISS_WEBSOCKET_MISSING", selected: compactChatGptTarget(target), policy: buildChatGptOverlayDismissPolicy() };
  const dismiss = await executorDismissChatGptStorageQuotaDialog({ ports: input.ports, targetId: input.expectedTargetId, timeoutMs: input.timeoutMs });
  await delay(200);
  const after = await executorInspectComposerPreflight({ ports: input.ports, targetId: input.expectedTargetId, timeoutMs: input.timeoutMs });
  const dismissed = Boolean((dismiss as { dismissed?: unknown }).dismissed);
  const afterOverlay = asRecord(after.overlay);
  const closed = dismissed && afterOverlay?.present !== true;
  return {
    ok: closed || (dismiss as { status?: unknown }).status === "STORAGE_QUOTA_DIALOG_NOT_PRESENT",
    status: closed ? "CHATGPT_FILE_STORAGE_MODAL_DISMISSED" : String((dismiss as { status?: unknown }).status ?? "CHATGPT_OVERLAY_DISMISS_NOT_APPLIED"),
    dismissed: closed,
    selected: compactChatGptTarget(target),
    dismiss,
    after,
    policy: buildChatGptOverlayDismissPolicy(),
  };
}

async function previewBrowserEmptyPageCleanup(input: z.infer<typeof chatTabCleanupPreviewInputSchema>): Promise<Record<string, unknown>> {
  const result = await cleanupChatGptTabs({
    ports: input.ports,
    dryRun: true,
    confirmCleanup: false,
    maxClose: input.maxClose,
    keepTargetId: input.keepTargetId,
    timeoutMs: input.timeoutMs,
  });
  const candidateCount = Number(result.candidate_count ?? 0);
  const selectedCount = Number(result.selected_count ?? 0);
  return {
    ok: true,
    status: "BROWSER_EMPTY_PAGE_CLEANUP_PREVIEW_READY",
    ports: input.ports,
    empty_page_candidate_count: candidateCount,
    selected_count: selectedCount,
    requested_action_count: selectedCount,
    max_selected_count: input.maxClose,
    executor_tool: "write.browser.empty.page.cleanup",
    executor_requires: { dryRun: false, confirmCleanup: true, maxClose: input.maxClose },
    closed_count: 0,
    details_omitted: true,
    policy: buildBrowserEmptyPageCleanupPreviewPolicy(),
  };
}

async function previewDuplicateChatGptTabCleanup(input: z.infer<typeof chatTabCleanupPreviewInputSchema>): Promise<Record<string, unknown>> {
  const inventory = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectDuplicateChatGptTabTargets(inventory, input.maxClose, input.keepTargetId);
  return {
    ok: true,
    status: "CHATGPT_DUPLICATE_TAB_CLEANUP_PREVIEW_READY",
    ports: input.ports,
    duplicate_chat_id_group_count: Number(inventory.duplicate_chat_id_count ?? 0),
    duplicate_tab_candidate_count: selected.candidateCount,
    selected_count: selected.targets.length,
    requested_action_count: selected.targets.length,
    max_selected_count: input.maxClose,
    executor_tool: "write.browser.chatgpt.duplicate.tab.cleanup",
    executor_requires: { dryRun: false, confirmCleanup: true, maxClose: input.maxClose },
    closed_count: 0,
    details_omitted: true,
    policy: buildDuplicateChatGptTabCleanupPreviewPolicy(),
  };
}

async function previewBackgroundChatGptTabCleanup(input: z.infer<typeof chatTabCleanupPreviewInputSchema>): Promise<Record<string, unknown>> {
  const before = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectBackgroundChatGptTargets(before, input.maxClose, input.keepTargetId);
  const safetyChecks: Array<Record<string, unknown>> = [];
  let closableCount = 0;
  for (const candidate of selected.targets) {
    const targetId = getCompactTargetId(candidate);
    const port = Number(candidate.port ?? 0);
    const expectedChatId = stringOrNull(candidate.chat_id);
    if (!targetId || !expectedChatId || !Number.isInteger(port) || port < 1024) {
      safetyChecks.push({ ok: false, status: "BACKGROUND_CHAT_TARGET_INVALID" });
      continue;
    }
    const liveTarget = await findDevToolsTargetById([port], targetId, input.timeoutMs);
    const safety = liveTarget
      ? await inspectBackgroundChatGptTargetCloseSafety(liveTarget, expectedChatId, input.timeoutMs)
      : { ok: false, status: "BACKGROUND_CHAT_TARGET_NOT_RESOLVED" };
    safetyChecks.push({ target_id: targetId, chat_id: expectedChatId, ...safety });
    if (safety.ok === true) closableCount++;
  }
  return {
    ok: true,
    status: "CHATGPT_BACKGROUND_TAB_CLEANUP_PREVIEW_READY",
    ports: input.ports,
    background_chat_candidate_count: selected.candidateCount,
    inspected_count: selected.targets.length,
    closable_count: closableCount,
    preserved_count: selected.targets.length - closableCount,
    max_selected_count: input.maxClose,
    safety_checks: safetyChecks,
    executor_tool: "write.browser.chatgpt.background.tab.cleanup",
    executor_requires: { dryRun: false, confirmCleanup: true, maxClose: input.maxClose },
    closed_count: 0,
    policy: buildBackgroundChatGptTabCleanupPreviewPolicy(),
  };
}

async function previewMissingChatGptConversationCleanup(input: z.infer<typeof missingConversationPreviewInputSchema>): Promise<Record<string, unknown>> {
  const result = await probeMissingChatGptConversations(input.ports, input.maxProbe, input.timeoutMs);
  return { ok: true, status: "CHATGPT_MISSING_CONVERSATION_CLEANUP_PREVIEW_READY", ports: input.ports, probed_chat_id_count: result.probes.length, deleted_confirmed_chat_id_count: result.deletedChatIds.length, deleted_confirmed_target_count: result.deletedTargets.length, classifications: result.classificationCounts, probes: result.probes, executor_tool: "write.browser.chatgpt.missing.conversation.cleanup", executor_requires: { dryRun: false, confirmCleanup: true, maxProbe: input.maxProbe }, closed_count: 0, policy: buildMissingChatGptConversationCleanupPreviewPolicy() };
}

async function cleanupMissingChatGptConversations(input: z.infer<typeof missingConversationCleanupInputSchema>): Promise<Record<string, unknown>> {
  const before = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const probed = await probeMissingChatGptConversations(input.ports, input.maxProbe, input.timeoutMs, before);
  const candidates = probed.deletedTargets.filter((target) => getCompactTargetId(target) !== input.keepTargetId).slice(0, input.maxClose);
  if (input.dryRun || !input.confirmCleanup) return { ok: false, status: input.dryRun ? "CHATGPT_MISSING_CONVERSATION_CLEANUP_DRY_RUN" : "CONFIRM_CLEANUP_REQUIRED", dry_run: input.dryRun, confirm_cleanup: input.confirmCleanup, selected_count: candidates.length, selected_targets: candidates, probes: probed.probes, closed_count: 0, before, policy: buildMissingChatGptConversationCleanupPolicy() };
  const closed: Array<Record<string, unknown>> = [];
  for (const candidate of candidates) {
    const targetId = getCompactTargetId(candidate);
    const port = Number(candidate.port ?? 0);
    const chatId = stringOrNull(candidate.chat_id);
    if (!targetId || !chatId || !Number.isInteger(port) || port < 1024) { closed.push({ ok: false, status: "TARGET_CLOSE_SKIPPED_INVALID_TARGET", target: candidate }); continue; }
    const liveTarget = await findDevToolsTargetById([port], targetId, input.timeoutMs);
    if (!liveTarget || liveTarget.chat_id !== chatId) { closed.push({ ok: false, status: "MISSING_CONVERSATION_TARGET_CHANGED", target: candidate, protected: true }); continue; }
    const activity = await inspectTargetActivity(liveTarget, input.timeoutMs);
    if (activity.protected === true) { closed.push({ ok: true, status: "ACTIVE_BROWSER_TAB_PRESERVED", target: candidate, activity, closed: false }); continue; }
    const webSocketUrl = liveTarget.web_socket_debugger_url ?? liveTarget.webSocketDebuggerUrl ?? null;
    if (!webSocketUrl) { closed.push({ ok: false, status: "MISSING_CONVERSATION_REVALIDATION_WEBSOCKET_MISSING", target: candidate, protected: true }); continue; }
    const composer = await safeEvaluateInTarget(webSocketUrl, buildComposerTextProbeExpression(), Math.min(input.timeoutMs, 1000), "COMPOSER_TEXT_PROBE_FAILED");
    const composerRecord = asRecord(composer);
    const composerCandidateCount = numberOrNull(composerRecord?.candidateCount);
    const composerTextLength = numberOrNull(composerRecord?.textLength);
    if (composerCandidateCount === null || composerCandidateCount < 1 || composerTextLength !== 0) { closed.push({ ok: true, status: "MISSING_CONVERSATION_DRAFT_OR_UNKNOWN_PRESERVED", target: candidate, composer, closed: false }); continue; }
    const revalidation = normalizeConversationExistenceProbe(chatId, await safeEvaluateInTarget(webSocketUrl, buildChatGptConversationExistenceProbeExpression(chatId), input.timeoutMs, "MISSING_CONVERSATION_REVALIDATION_FAILED"));
    if (revalidation.status !== "DELETED_CONFIRMED") { closed.push({ ok: false, status: "MISSING_CONVERSATION_REVALIDATION_NOT_DELETED", target: candidate, revalidation, protected: true }); continue; }
    try { const body = await closeDevToolsTarget(port, targetId, input.timeoutMs); closed.push({ ok: true, status: "TARGET_CLOSE_REQUESTED", target: candidate, revalidation, body, closed: true }); }
    catch (error) { closed.push({ ok: false, status: "TARGET_CLOSE_FAILED", target: candidate, error: error instanceof Error ? error.message : String(error) }); }
  }
  const after = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  return { ok: closed.every((item) => item.ok === true), status: "CHATGPT_MISSING_CONVERSATION_CLEANUP_DONE", dry_run: false, confirm_cleanup: true, requested_close_count: candidates.length, closed_count: closed.filter((item) => item.closed === true).length, preserved_count: closed.filter((item) => item.closed === false).length, probes: probed.probes, closed, before, after, policy: buildMissingChatGptConversationCleanupPolicy() };
}

async function probeMissingChatGptConversations(ports: number[], maxProbe: number, timeoutMs: number, suppliedInventory?: Record<string, unknown>): Promise<{ probes: Array<Record<string, unknown>>; deletedChatIds: string[]; deletedTargets: Array<Record<string, unknown>>; classificationCounts: Record<string, number> }> {
  const inventory = suppliedInventory ?? await collectChatGptTabInventory(ports, timeoutMs);
  const targets = Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const firstByChatId = new Map<string, Record<string, unknown>>();
  for (const target of targets) { const chatId = stringOrNull(target.chat_id); if (chatId && !firstByChatId.has(chatId)) firstByChatId.set(chatId, target); }
  const probes: Array<Record<string, unknown>> = [];
  const deletedChatIds: string[] = [];
  const classificationCounts: Record<string, number> = {};
  for (const [chatId, targetRecord] of [...firstByChatId.entries()].slice(0, maxProbe)) {
    const targetId = getCompactTargetId(targetRecord);
    const port = Number(targetRecord.port ?? 0);
    const target = targetId && Number.isInteger(port) ? await findDevToolsTargetById([port], targetId, timeoutMs) : null;
    const webSocketUrl = target?.web_socket_debugger_url ?? target?.webSocketDebuggerUrl ?? null;
    const normalized = webSocketUrl ? normalizeConversationExistenceProbe(chatId, await safeEvaluateInTarget(webSocketUrl, buildChatGptConversationExistenceProbeExpression(chatId), timeoutMs, "MISSING_CONVERSATION_PROBE_FAILED")) : classifyChatGptConversationExistence({ chatId, httpStatus: null, error: "DevTools target WebSocket unavailable." });
    probes.push({ ...normalized, target: targetRecord });
    classificationCounts[normalized.status] = (classificationCounts[normalized.status] ?? 0) + 1;
    if (normalized.status === "DELETED_CONFIRMED") deletedChatIds.push(chatId);
  }
  const deletedSet = new Set(deletedChatIds);
  return { probes, deletedChatIds, deletedTargets: targets.filter((target) => deletedSet.has(String(target.chat_id ?? ""))), classificationCounts };
}

function normalizeConversationExistenceProbe(chatId: string, raw: unknown): ReturnType<typeof classifyChatGptConversationExistence> {
  const record = asRecord(raw);
  return classifyChatGptConversationExistence({ chatId, httpStatus: numberOrNull(record?.http_status), bodyPreview: stringOrNull(record?.body_preview), authSessionHttpStatus: numberOrNull(record?.auth_session_http_status), authTokenPresent: record?.auth_token_present === true, error: stringOrNull(record?.error) ?? (record?.ok === false ? stringOrNull(record?.status) : null) });
}

async function cleanupBackgroundChatGptTabs(input: z.infer<typeof chatTabCleanupInputSchema>): Promise<Record<string, unknown>> {
  const before = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectBackgroundChatGptTargets(before, input.maxClose, input.keepTargetId);
  if (input.dryRun || !input.confirmCleanup) {
    return {
      ok: false,
      status: input.dryRun ? "CHATGPT_BACKGROUND_TAB_CLEANUP_DRY_RUN" : "CONFIRM_CLEANUP_REQUIRED",
      dry_run: input.dryRun,
      confirm_cleanup: input.confirmCleanup,
      background_chat_candidate_count: selected.candidateCount,
      selected_count: selected.targets.length,
      closed_count: 0,
      policy: buildBackgroundChatGptTabCleanupPolicy(),
    };
  }
  const closed: Array<Record<string, unknown>> = [];
  for (const candidate of selected.targets) {
    const targetId = getCompactTargetId(candidate);
    const port = Number(candidate.port ?? 0);
    const expectedChatId = stringOrNull(candidate.chat_id);
    if (!targetId || !expectedChatId || !Number.isInteger(port) || port < 1024) {
      closed.push({ ok: false, status: "BACKGROUND_CHAT_TARGET_INVALID", target: candidate, closed: false });
      continue;
    }
    const liveTarget = await findDevToolsTargetById([port], targetId, input.timeoutMs);
    if (!liveTarget) {
      closed.push({ ok: true, status: "BACKGROUND_CHAT_TARGET_ALREADY_GONE", target: candidate, closed: false });
      continue;
    }
    const safety = await inspectBackgroundChatGptTargetCloseSafety(liveTarget, expectedChatId, input.timeoutMs);
    if (safety.ok !== true) {
      closed.push({ ok: true, status: String(safety.status ?? "BACKGROUND_CHAT_TARGET_PRESERVED"), target: candidate, safety, closed: false });
      continue;
    }
    try {
      const body = await closeDevToolsTarget(port, targetId, input.timeoutMs);
      closed.push({ ok: true, status: "TARGET_CLOSE_REQUESTED", target: candidate, safety, body, closed: true });
    } catch (error) {
      closed.push({ ok: false, status: "TARGET_CLOSE_FAILED", target: candidate, safety, error: error instanceof Error ? error.message : String(error), closed: false });
    }
  }
  const after = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  return {
    ok: closed.every((item) => item.ok === true),
    status: "CHATGPT_BACKGROUND_TAB_CLEANUP_DONE",
    dry_run: false,
    confirm_cleanup: true,
    background_chat_candidate_count_before: selected.candidateCount,
    requested_close_count: selected.targets.length,
    closed_count: closed.filter((item) => item.closed === true).length,
    preserved_count: closed.filter((item) => item.closed === false).length,
    chat_target_count_after: Number(after.chat_target_count ?? 0),
    closed,
    policy: buildBackgroundChatGptTabCleanupPolicy(),
  };
}

function selectBackgroundChatGptTargets(inventory: Record<string, unknown>, maxClose: number, keepTargetId: string | undefined): { candidateCount: number; targets: Array<Record<string, unknown>> } {
  const targets = Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const candidates = targets.filter((target) => {
    const targetId = getCompactTargetId(target);
    const chatId = stringOrNull(target.chat_id);
    const url = typeof target.url === "string" ? target.url : "";
    return Boolean(targetId) && targetId !== keepTargetId && Boolean(chatId) && isChatGptUrl(url);
  });
  return { candidateCount: candidates.length, targets: candidates.slice(0, maxClose) };
}

async function inspectBackgroundChatGptTargetCloseSafety(target: OpenedChatGptTarget, expectedChatId: string, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.id) return { ok: false, status: "BACKGROUND_CHAT_TARGET_ID_MISSING" };
  if (target.chat_id !== expectedChatId) return { ok: false, status: "BACKGROUND_CHAT_ID_CHANGED", expected_chat_id: expectedChatId, actual_chat_id: target.chat_id ?? null };
  const activity = await inspectTargetActivity(target, timeoutMs);
  if (activity.protected === true) return { ok: false, status: "ACTIVE_BROWSER_TAB_PROTECTED", activity };
  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) return { ok: false, status: "BACKGROUND_CHAT_WEBSOCKET_MISSING" };
  const composer = await safeEvaluateInTarget(webSocketUrl, buildComposerTextProbeExpression(), Math.min(timeoutMs, 1500), "BACKGROUND_CHAT_COMPOSER_PROBE_FAILED");
  const composerRecord = asRecord(composer);
  const candidateCount = numberOrNull(composerRecord?.candidateCount);
  const textLength = numberOrNull(composerRecord?.textLength);
  if (candidateCount === null || candidateCount < 1 || textLength === null) return { ok: false, status: "BACKGROUND_CHAT_COMPOSER_UNKNOWN", activity, composer };
  if (textLength > 0) return { ok: false, status: "BACKGROUND_CHAT_DRAFT_PRESERVED", activity, composer };
  const busy = await safeEvaluateInTarget(
    webSocketUrl,
    `(() => ({ ok: true, busy: Boolean(document.querySelector('[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop streaming"]')), href: location.href }))()`,
    Math.min(timeoutMs, 1500),
    "BACKGROUND_CHAT_BUSY_PROBE_FAILED",
  );
  const busyRecord = asRecord(busy);
  if (!busyRecord || busyRecord.ok !== true) return { ok: false, status: "BACKGROUND_CHAT_BUSY_STATE_UNKNOWN", activity, composer, busy };
  if (busyRecord.busy === true) return { ok: false, status: "BACKGROUND_CHAT_STREAMING_PRESERVED", activity, composer, busy };
  return { ok: true, status: "BACKGROUND_CHAT_TARGET_SAFE_TO_CLOSE", activity, composer, busy };
}

async function cleanupDuplicateChatGptTabs(input: z.infer<typeof chatTabCleanupInputSchema>): Promise<Record<string, unknown>> {
  const before = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectDuplicateChatGptTabTargets(before, input.maxClose, input.keepTargetId);
  if (input.dryRun || !input.confirmCleanup) {
    return {
      ok: false,
      status: input.dryRun ? "CHATGPT_DUPLICATE_TAB_CLEANUP_DRY_RUN" : "CONFIRM_CLEANUP_REQUIRED",
      dry_run: input.dryRun,
      confirm_cleanup: input.confirmCleanup,
      duplicate_chat_id_group_count: Number(before.duplicate_chat_id_count ?? 0),
      duplicate_tab_candidate_count: selected.candidateCount,
      selected_count: selected.targets.length,
      selected_targets: selected.targets,
      closed_count: 0,
      before,
      policy: buildDuplicateChatGptTabCleanupPolicy(),
    };
  }

  const closed: Array<Record<string, unknown>> = [];
  for (const target of selected.targets) {
    const targetId = getCompactTargetId(target);
    const port = Number(target.port ?? 0);
    if (!targetId || !Number.isInteger(port) || port < 1024) {
      closed.push({ ok: false, status: "TARGET_CLOSE_SKIPPED_INVALID_TARGET", target });
      continue;
    }
    try {
      const liveTarget = await findDevToolsTargetById([port], targetId, input.timeoutMs);
      if (!liveTarget) {
        closed.push({ ok: false, status: "ACTIVE_TAB_GUARD_TARGET_NOT_RESOLVED", target, protected: true });
        continue;
      }
      const activity = await inspectTargetActivity(liveTarget, input.timeoutMs);
      if (activity.protected === true) {
        closed.push({ ok: true, status: "ACTIVE_BROWSER_TAB_PRESERVED", target, activity, closed: false });
        continue;
      }
      const body = await closeDevToolsTarget(port, targetId, input.timeoutMs);
      closed.push({ ok: true, status: "TARGET_CLOSE_REQUESTED", target, body });
    } catch (error) {
      closed.push({ ok: false, status: "TARGET_CLOSE_FAILED", target, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const after = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  return {
    ok: closed.every((item) => item.ok === true),
    status: "CHATGPT_DUPLICATE_TAB_CLEANUP_DONE",
    dry_run: false,
    confirm_cleanup: true,
    duplicate_chat_id_group_count_before: Number(before.duplicate_chat_id_count ?? 0),
    duplicate_tab_candidate_count_before: selected.candidateCount,
    requested_close_count: selected.targets.length,
    closed_count: closed.filter((item) => item.closed === true || item.status === "TARGET_CLOSE_REQUESTED").length,
    duplicate_chat_id_group_count_after: Number(after.duplicate_chat_id_count ?? 0),
    closed,
    before,
    after,
    policy: buildDuplicateChatGptTabCleanupPolicy(),
  };
}

function selectDuplicateChatGptTabTargets(inventory: Record<string, unknown>, maxClose: number, keepTargetId: string | undefined): { candidateCount: number; targets: Array<Record<string, unknown>> } {
  const groups = Array.isArray(inventory.duplicate_chat_ids) ? inventory.duplicate_chat_ids as Array<Record<string, unknown>> : [];
  const candidates: Array<Record<string, unknown>> = [];
  for (const group of groups) {
    const targets = Array.isArray(group.targets) ? group.targets as Array<Record<string, unknown>> : [];
    const closable = targets.filter((target) => {
      const targetId = getCompactTargetId(target);
      return Boolean(targetId) && targetId !== keepTargetId;
    });
    if (closable.length === 0) continue;
    const hasExplicitKeeper = targets.some((target) => getCompactTargetId(target) === keepTargetId);
    candidates.push(...(hasExplicitKeeper ? closable : closable.slice(1)));
  }
  return { candidateCount: candidates.length, targets: candidates.slice(0, maxClose) };
}

function getCompactTargetId(target: Record<string, unknown>): string | null {
  const value = target.target_id ?? target.id;
  return typeof value === "string" && value.length > 0 ? value : null;
}

async function fillAuth0ApiCreate(input: z.infer<typeof auth0ApiCreateFillSchema>): Promise<Record<string, unknown>> {
  if (input.confirmFill !== true) {
    return { ok: false, status: "AUTH0_API_CREATE_FILL_CONFIRMATION_REQUIRED", filled: false, retry_safe: true };
  }
  let target: BrowserDebugTarget | null = null;
  for (const port of input.ports) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", input.timeoutMs);
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      target = (Array.isArray(list) ? list : []).find((candidate) => candidate.id === input.expectedTargetId && candidate.type === "page") ?? null;
      if (target) break;
    } catch {
      continue;
    }
  }
  if (!target?.webSocketDebuggerUrl) {
    return { ok: false, status: "AUTH0_API_CREATE_TARGET_UNAVAILABLE", filled: false, retry_safe: true };
  }
  const expectedName = JSON.stringify(input.expectedName);
  const expectedIdentifier = JSON.stringify(input.expectedIdentifier);
  const expectedUserPolicy = JSON.stringify(input.expectedUserPolicy);
  const expectedClientPolicy = JSON.stringify(input.expectedClientPolicy);
  const result = await safeEvaluateInTarget(target.webSocketDebuggerUrl, `(() => {
    const routeAllowed = location.origin === "https://manage.auth0.com" && /\\/apis\\/new\\/?$/.test(location.pathname);
    if (!routeAllowed) return { filled: false, status: "ROUTE_MISMATCH", href: location.href };
    const setValue = (element, value) => {
      if (!element) return false;
      const proto = element.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
      descriptor?.set?.call(element, value);
      element.dispatchEvent(new Event("input", { bubbles: true }));
      element.dispatchEvent(new Event("change", { bubbles: true }));
      element.dispatchEvent(new Event("blur", { bubbles: true }));
      return element.value === value;
    };
    const name = document.querySelector('input[name="name"]');
    const identifier = document.querySelector('input[name="identifier"]');
    const tokenProfile = document.querySelector('select[name="tokenProfile"]');
    const signingAlgorithm = document.querySelector('select[name="signingAlgorithm"]');
    const userPolicy = document.querySelector('select[name="subject_type_authorization.user.policy"]');
    const clientPolicy = document.querySelector('select[name="subject_type_authorization.client.policy"]');
    const controlsPresent = Boolean(name && identifier && tokenProfile && signingAlgorithm && userPolicy && clientPolicy);
    if (!controlsPresent) return { filled: false, status: "CONTROLS_MISSING", href: location.href };
    const applied = [
      setValue(name, ${expectedName}),
      setValue(identifier, ${expectedIdentifier}),
      setValue(tokenProfile, "access_token"),
      setValue(signingAlgorithm, "RS256"),
      setValue(userPolicy, ${expectedUserPolicy}),
      setValue(clientPolicy, ${expectedClientPolicy}),
    ];
    const verified = name.value === ${expectedName}
      && identifier.value === ${expectedIdentifier}
      && tokenProfile.value === "access_token"
      && signingAlgorithm.value === "RS256"
      && userPolicy.value === ${expectedUserPolicy}
      && clientPolicy.value === ${expectedClientPolicy};
    return {
      filled: applied.every(Boolean) && verified,
      status: verified ? "FILLED_AND_VERIFIED" : "POSTCONDITION_FAILED",
      href: location.href,
      values: {
        name: name.value,
        identifier: identifier.value,
        tokenProfile: tokenProfile.value,
        signingAlgorithm: signingAlgorithm.value,
        userPolicy: userPolicy.value,
        clientPolicy: clientPolicy.value,
      },
    };
  })()`, input.timeoutMs, "AUTH0_API_CREATE_FILL_FAILED");
  const record = asRecord(result) ?? {};
  return {
    ok: record.filled === true,
    status: record.filled === true ? "AUTH0_API_CREATE_FILLED" : "AUTH0_API_CREATE_FILL_BLOCKED",
    filled: record.filled === true,
    submitted: false,
    retry_safe: true,
    target_id: input.expectedTargetId,
    expected_name: input.expectedName,
    expected_identifier: input.expectedIdentifier,
    values: record.values ?? null,
  };
}

async function submitAuth0ApiCreate(input: z.infer<typeof auth0ApiCreateSubmitSchema>): Promise<Record<string, unknown>> {
  if (input.confirmSubmit !== true) {
    return { ok: false, status: "AUTH0_API_CREATE_CONFIRMATION_REQUIRED", submitted: false, retry_safe: true };
  }
  let target: BrowserDebugTarget | null = null;
  for (const port of input.ports) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", input.timeoutMs);
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      target = (Array.isArray(list) ? list : []).find((candidate) => candidate.id === input.expectedTargetId && candidate.type === "page") ?? null;
      if (target) break;
    } catch {
      continue;
    }
  }
  if (!target?.webSocketDebuggerUrl) {
    return { ok: false, status: "AUTH0_API_CREATE_TARGET_UNAVAILABLE", submitted: false, retry_safe: true };
  }
  const expectedName = JSON.stringify(input.expectedName);
  const expectedIdentifier = JSON.stringify(input.expectedIdentifier);
  const expectedUserPolicy = JSON.stringify(input.expectedUserPolicy);
  const expectedClientPolicy = JSON.stringify(input.expectedClientPolicy);
  const result = await safeEvaluateInTarget(target.webSocketDebuggerUrl, `(() => {
    const visible = (element) => Boolean(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const routeAllowed = location.origin === "https://manage.auth0.com" && /\\/apis\\/new\\/?$/.test(location.pathname);
    const name = document.querySelector('input[name="name"]');
    const identifier = document.querySelector('input[name="identifier"]');
    const tokenProfile = document.querySelector('select[name="tokenProfile"]');
    const signingAlgorithm = document.querySelector('select[name="signingAlgorithm"]');
    const userPolicy = document.querySelector('select[name="subject_type_authorization.user.policy"]');
    const clientPolicy = document.querySelector('select[name="subject_type_authorization.client.policy"]');
    const submit = [...document.querySelectorAll('button[type="submit"], button')].find((element) => visible(element) && (element.textContent || "").trim() === "Create");
    const ready = routeAllowed
      && name?.value === ${expectedName}
      && identifier?.value === ${expectedIdentifier}
      && tokenProfile?.value === "access_token"
      && signingAlgorithm?.value === "RS256"
      && userPolicy?.value === ${expectedUserPolicy}
      && clientPolicy?.value === ${expectedClientPolicy}
      && Boolean(submit && !submit.disabled && submit.getAttribute("aria-disabled") !== "true");
    if (!ready || !submit) {
      return { dispatched: false, status: "PRECONDITION_FAILED", href: location.href };
    }
    const form = submit.form ?? submit.closest("form");
    if (!form || typeof form.requestSubmit !== "function") {
      return { dispatched: false, status: "FORM_SUBMIT_UNAVAILABLE", href: location.href };
    }
    form.requestSubmit(submit);
    return { dispatched: true, status: "REQUEST_SUBMIT_DISPATCHED", href: location.href };
  })()`, input.timeoutMs, "AUTH0_API_CREATE_SUBMIT_FAILED");
  const record = asRecord(result) ?? {};
  return {
    ok: record.dispatched === true,
    status: record.dispatched === true ? "AUTH0_API_CREATE_SUBMIT_DISPATCHED" : "AUTH0_API_CREATE_SUBMIT_BLOCKED",
    submitted: false,
    submit_action_dispatched: record.dispatched === true,
    retry_safe: record.dispatched !== true,
    target_id: input.expectedTargetId,
    expected_name: input.expectedName,
    expected_identifier: input.expectedIdentifier,
  };
}

async function inspectAuth0TenantAdvancedSettings(input: z.infer<typeof auth0TenantAdvancedSettingsInspectSchema>): Promise<Record<string, unknown>> {
  const target = await findDevToolsTargetById(input.ports, input.expectedTargetId, input.timeoutMs);
  if (!target) {
    return { ok: false, status: "AUTH0_TENANT_ADVANCED_TARGET_NOT_FOUND", target_id: input.expectedTargetId };
  }
  const webSocketUrl = target.webSocketDebuggerUrl;
  if (!webSocketUrl) {
    return { ok: false, status: "AUTH0_TENANT_ADVANCED_DEVTOOLS_UNAVAILABLE", target_id: input.expectedTargetId };
  }

  const inspected = await safeEvaluateInTarget(webSocketUrl, `(() => {
    const routeAllowed = location.origin === "https://manage.auth0.com" && /\\/tenant\\/advanced\\/?$/.test(location.pathname);
    const normalize = (value) => (value || "").replace(/\\s+/g, " ").trim();
    const switches = [...document.querySelectorAll('input[type="checkbox"], [role="switch"]')]
      .map((element) => {
        const id = element.getAttribute("id");
        const explicit = id ? document.querySelector('label[for="' + CSS.escape(id) + '"]') : null;
        const wrapping = element.closest("label");
        const labelledBy = element.getAttribute("aria-labelledby");
        const ariaLabelled = labelledBy ? labelledBy.split(/\\s+/).map((part) => document.getElementById(part)?.textContent || "").join(" ") : "";
        const label = normalize(explicit?.textContent || wrapping?.textContent || element.getAttribute("aria-label") || ariaLabelled);
        const container = element.closest('[data-testid], li, section, article, div');
        const context = normalize(container?.innerText || "").slice(0, 1200);
        return {
          id,
          name: element.getAttribute("name"),
          role: element.getAttribute("role"),
          label,
          checked: "checked" in element ? element.checked === true : element.getAttribute("aria-checked") === "true",
          disabled: "disabled" in element ? element.disabled === true : element.getAttribute("aria-disabled") === "true",
          visible: Boolean(element.offsetWidth || element.offsetHeight || element.getClientRects().length),
          context,
        };
      })
      .filter((item) => item.label || item.context);
    return {
      href: location.href,
      title: document.title,
      route_allowed: routeAllowed,
      switches,
      body_text: normalize(document.body?.innerText || "").slice(0, 20000),
    };
  })()`, input.timeoutMs, "AUTH0_TENANT_ADVANCED_INSPECT_FAILED");

  const record = asRecord(inspected) ?? {};
  return {
    ok: record.route_allowed === true,
    status: record.route_allowed === true ? "AUTH0_TENANT_ADVANCED_READY" : "AUTH0_TENANT_ADVANCED_ROUTE_MISMATCH",
    target_id: input.expectedTargetId,
    href: record.href ?? null,
    title: record.title ?? null,
    switches: Array.isArray(record.switches) ? record.switches : [],
    body_text: typeof record.body_text === "string" ? record.body_text : "",
  };
}

async function inspectChatGptPluginCreateSettings(input: z.infer<typeof chatGptPluginCreateSettingsInspectSchema>): Promise<Record<string, unknown>> {
  const target = await findDevToolsTargetById(input.ports, input.expectedTargetId, input.timeoutMs);
  if (!target) {
    return { ok: false, status: "CHATGPT_SETTINGS_PLUGIN_CREATE_TARGET_NOT_FOUND", expected_target_id: input.expectedTargetId };
  }

  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) {
    return { ok: false, status: "CHATGPT_SETTINGS_PLUGIN_CREATE_DEVTOOLS_UNAVAILABLE", expected_target_id: input.expectedTargetId };
  }

  const inspection = await safeEvaluateInTarget(webSocketUrl, `(() => {
    const visible = (element) => Boolean(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const routeAllowed = location.origin === "https://chatgpt.com"
      && location.pathname === "/plugins"
      && new URLSearchParams(location.search).get("category") === "developer-tools";
    const name = [...document.querySelectorAll("input")].find((element) => element.placeholder === "Custom Tool");
    const serverUrl = [...document.querySelectorAll('input[type="url"]')].find((element) => element.getAttribute("aria-label") === "Server URL");
    const authentication = [...document.querySelectorAll("select")].find((element) => [...element.options].some((option) => option.value === "OAUTH"));
    const consent = [...document.querySelectorAll('input[type="checkbox"]')].find((element) => {
      const text = element.closest("label")?.innerText || element.parentElement?.innerText || "";
      return text.includes("I understand and want to continue");
    });
    const submit = [...document.querySelectorAll('button[type="submit"]')].find((element) => visible(element) && (element.textContent || "").trim() === "Create as a plugin");
    const alerts = [...document.querySelectorAll('[role="alert"], [aria-live="assertive"], [aria-live="polite"]')]
      .map((element) => (element.textContent || "").trim())
      .filter(Boolean)
      .slice(0, 20);
    const invalidControls = [...document.querySelectorAll('[aria-invalid="true"], :invalid')]
      .map((element) => ({
        tag: element.tagName,
        name: element.getAttribute("name"),
        aria_label: element.getAttribute("aria-label"),
        placeholder: element.getAttribute("placeholder"),
        validation_message: "validationMessage" in element ? element.validationMessage : null,
      }))
      .slice(0, 20);
    const dialogText = [...document.querySelectorAll('[role="dialog"]')]
      .map((element) => (element.innerText || "").trim())
      .filter(Boolean)
      .slice(0, 5);
    const dialogRoot = submit?.closest('[role="dialog"]') ?? document;
    const controls = [...dialogRoot.querySelectorAll('input, select, textarea, button')]
      .map((element) => {
        const id = element.getAttribute("id");
        const explicitLabel = id ? document.querySelector('label[for="' + CSS.escape(id) + '"]') : null;
        const wrappingLabel = element.closest("label");
        const label = (explicitLabel?.textContent || wrappingLabel?.textContent || element.getAttribute("aria-label") || element.getAttribute("placeholder") || "").trim();
        const key = (element.getAttribute("name") || "") + " " + (element.getAttribute("aria-label") || "") + " " + label;
        const sensitive = /(secret|password|token|credential|authorization|client secret)/i.test(key);
        const rawValue = "value" in element ? String(element.value ?? "") : "";
        return {
          tag: element.tagName,
          type: element.getAttribute("type"),
          name: element.getAttribute("name"),
          aria_label: element.getAttribute("aria-label"),
          placeholder: element.getAttribute("placeholder"),
          label,
          value: sensitive && rawValue ? "[redacted]" : rawValue,
          checked: "checked" in element ? element.checked === true : null,
          disabled: "disabled" in element ? element.disabled === true : null,
        };
      })
      .slice(0, 100);
    return {
      href: location.href,
      route_allowed: routeAllowed,
      name: name?.value ?? null,
      server_url: serverUrl?.value ?? null,
      authentication: authentication?.value ?? null,
      consent_checked: consent?.checked === true,
      submit_found: Boolean(submit),
      submit_enabled: Boolean(submit && !submit.disabled && submit.getAttribute("aria-disabled") !== "true"),
      submit_text: submit ? (submit.textContent || "").trim() : null,
      submit_has_form: Boolean(submit?.form || submit?.closest("form")),
      alerts,
      invalid_controls: invalidControls,
      dialog_text: dialogText,
      controls,
    };
  })()`, input.timeoutMs, "CHATGPT_SETTINGS_PLUGIN_CREATE_INSPECT_FAILED");

  const record = asRecord(inspection) ?? {};
  const nameMatches = input.expectedName === undefined || record.name === input.expectedName;
  const serverUrlMatches = input.expectedServerUrl === undefined || record.server_url === input.expectedServerUrl;
  const ready = record.route_allowed === true
    && record.authentication === "OAUTH"
    && record.consent_checked === true
    && record.submit_found === true
    && record.submit_enabled === true
    && nameMatches
    && serverUrlMatches;

  return {
    ok: ready,
    status: ready ? "CHATGPT_SETTINGS_PLUGIN_CREATE_READY" : "CHATGPT_SETTINGS_PLUGIN_CREATE_NOT_READY",
    target_id: input.expectedTargetId,
    href: record.href ?? null,
    route_allowed: record.route_allowed === true,
    name: record.name ?? null,
    server_url: record.server_url ?? null,
    authentication: record.authentication ?? null,
    consent_checked: record.consent_checked === true,
    submit_found: record.submit_found === true,
    submit_enabled: record.submit_enabled === true,
    submit_has_form: record.submit_has_form === true,
    name_matches: nameMatches,
    server_url_matches: serverUrlMatches,
    alerts: Array.isArray(record.alerts) ? record.alerts : [],
    invalid_controls: Array.isArray(record.invalid_controls) ? record.invalid_controls : [],
    dialog_text: Array.isArray(record.dialog_text) ? record.dialog_text : [],
    controls: Array.isArray(record.controls) ? record.controls : [],
  };
}

async function submitChatGptPluginCreateSettings(input: z.infer<typeof chatGptPluginCreateSettingsSubmitSchema>): Promise<Record<string, unknown>> {
  if (input.confirmSubmit !== true) {
    return { ok: false, status: "CHATGPT_SETTINGS_PLUGIN_CREATE_CONFIRMATION_REQUIRED", submitted: false, retry_safe: true };
  }

  const inspection = await inspectChatGptPluginCreateSettings(input);
  if (inspection.ok !== true) {
    return { ...inspection, submitted: false, retry_safe: true };
  }

  const target = await findDevToolsTargetById(input.ports, input.expectedTargetId, input.timeoutMs);
  const webSocketUrl = target?.web_socket_debugger_url ?? target?.webSocketDebuggerUrl ?? null;
  if (!target || !webSocketUrl) {
    return { ok: false, status: "CHATGPT_SETTINGS_PLUGIN_CREATE_TARGET_CHANGED", submitted: false, retry_safe: true };
  }

  const expectedName = JSON.stringify(input.expectedName);
  const expectedServerUrl = JSON.stringify(input.expectedServerUrl);
  const geometry = await safeEvaluateInTarget(webSocketUrl, `(() => {
    const visible = (element) => Boolean(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const routeAllowed = location.origin === "https://chatgpt.com"
      && location.pathname === "/plugins"
      && new URLSearchParams(location.search).get("category") === "developer-tools";
    const name = [...document.querySelectorAll("input")].find((element) => element.placeholder === "Custom Tool");
    const serverUrl = [...document.querySelectorAll('input[type="url"]')].find((element) => element.getAttribute("aria-label") === "Server URL");
    const authentication = [...document.querySelectorAll("select")].find((element) => [...element.options].some((option) => option.value === "OAUTH"));
    const consent = [...document.querySelectorAll('input[type="checkbox"]')].find((element) => {
      const text = element.closest("label")?.innerText || element.parentElement?.innerText || "";
      return text.includes("I understand and want to continue");
    });
    const submit = [...document.querySelectorAll('button[type="submit"]')].find((element) => visible(element) && (element.textContent || "").trim() === "Create as a plugin");
    const ready = routeAllowed
      && name?.value === ${expectedName}
      && serverUrl?.value === ${expectedServerUrl}
      && authentication?.value === "OAUTH"
      && consent?.checked === true
      && Boolean(submit && !submit.disabled && submit.getAttribute("aria-disabled") !== "true");
    if (!ready || !submit) return { ready: false };
    const rect = submit.getBoundingClientRect();
    return {
      ready: true,
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
      width: rect.width,
      height: rect.height,
      href: location.href,
    };
  })()`, input.timeoutMs, "CHATGPT_SETTINGS_PLUGIN_CREATE_SUBMIT_GEOMETRY_FAILED");

  const geometryRecord = asRecord(geometry) ?? {};
  const x = typeof geometryRecord.x === "number" ? geometryRecord.x : null;
  const y = typeof geometryRecord.y === "number" ? geometryRecord.y : null;
  if (geometryRecord.ready !== true || x === null || y === null) {
    return { ok: false, status: "CHATGPT_SETTINGS_PLUGIN_CREATE_SUBMIT_PRECONDITION_CHANGED", submitted: false, retry_safe: true };
  }

  const formSubmit = await safeEvaluateInTarget(webSocketUrl, `(() => {
    const visible = (element) => Boolean(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const submit = [...document.querySelectorAll('button[type="submit"]')].find((element) => visible(element) && (element.textContent || "").trim() === "Create as a plugin");
    const form = submit?.form ?? submit?.closest("form") ?? null;
    if (!submit || !form || typeof form.requestSubmit !== "function") {
      return { submitted: false, status: "FORM_SUBMIT_UNAVAILABLE" };
    }
    form.requestSubmit(submit);
    return { submitted: true, status: "FORM_REQUEST_SUBMIT_DISPATCHED" };
  })()`, input.timeoutMs, "CHATGPT_SETTINGS_PLUGIN_CREATE_REQUEST_SUBMIT_FAILED");
  const formSubmitRecord = asRecord(formSubmit) ?? {};
  if (formSubmitRecord.submitted !== true) {
    return { ok: false, status: "CHATGPT_SETTINGS_PLUGIN_CREATE_SUBMIT_DISPATCH_FAILED", submitted: false, retry_safe: true, form_submit: formSubmitRecord };
  }

  const post = await safeEvaluateInTarget(webSocketUrl, `(() => {
    const visible = (element) => Boolean(element && (element.offsetWidth || element.offsetHeight || element.getClientRects().length));
    const submit = [...document.querySelectorAll('button[type="submit"]')].find((element) => visible(element) && (element.textContent || "").trim() === "Create as a plugin");
    const name = [...document.querySelectorAll("input")].find((element) => element.placeholder === "Custom Tool");
    const serverUrl = [...document.querySelectorAll('input[type="url"]')].find((element) => element.getAttribute("aria-label") === "Server URL");
    return {
      href: location.href,
      form_still_present: Boolean(name && serverUrl && submit),
      submit_enabled: Boolean(submit && !submit.disabled && submit.getAttribute("aria-disabled") !== "true"),
      name: name?.value ?? null,
      server_url: serverUrl?.value ?? null,
      body_text: (document.body?.innerText || "").slice(0, 4000),
    };
  })()`, Math.min(Math.max(input.timeoutMs, 1500), 10000), "CHATGPT_SETTINGS_PLUGIN_CREATE_POSTCONDITION_FAILED");

  const postRecord = asRecord(post) ?? {};
  const transitioned = postRecord.form_still_present === false
    || postRecord.href !== inspection.href
    || postRecord.name !== input.expectedName
    || postRecord.server_url !== input.expectedServerUrl;

  return {
    ok: transitioned,
    status: transitioned ? "CHATGPT_SETTINGS_PLUGIN_CREATE_SUBMITTED" : "CHATGPT_SETTINGS_PLUGIN_CREATE_SUBMIT_UNCONFIRMED",
    submitted: transitioned,
    submit_action_dispatched: true,
    retry_safe: false,
    target_id: input.expectedTargetId,
    expected_name: input.expectedName,
    expected_server_url: input.expectedServerUrl,
    post_href: postRecord.href ?? null,
    post_form_still_present: postRecord.form_still_present ?? null,
  };
}

async function previewChatGptPluginSettingsCleanup(input: z.infer<typeof chatTabCleanupPreviewInputSchema>): Promise<Record<string, unknown>> {
  const inventory = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectChatGptPluginSettingsTargets(inventory, input.maxClose, input.keepTargetId);
  return {
    ok: true,
    status: "CHATGPT_PLUGIN_SETTINGS_CLEANUP_PREVIEW_READY",
    ports: input.ports,
    plugin_settings_candidate_count: selected.candidateCount,
    selected_count: selected.targets.length,
    requested_action_count: selected.targets.length,
    max_selected_count: input.maxClose,
    executor_tool: "write.browser.chatgpt.plugin.settings.cleanup",
    executor_requires: { dryRun: false, confirmCleanup: true, maxClose: input.maxClose },
    closed_count: 0,
    details_omitted: true,
    policy: buildChatGptPluginSettingsCleanupPreviewPolicy(),
  };
}

async function cleanupChatGptPluginSettingsTabs(input: z.infer<typeof chatTabCleanupInputSchema>): Promise<Record<string, unknown>> {
  const before = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectChatGptPluginSettingsTargets(before, input.maxClose, input.keepTargetId);
  if (input.dryRun || !input.confirmCleanup) {
    return { ok: false, status: input.dryRun ? "CHATGPT_PLUGIN_SETTINGS_CLEANUP_DRY_RUN" : "CONFIRM_CLEANUP_REQUIRED", dry_run: input.dryRun, confirm_cleanup: input.confirmCleanup, plugin_settings_candidate_count: selected.candidateCount, selected_count: selected.targets.length, selected_targets: selected.targets, closed_count: 0, before, policy: buildChatGptPluginSettingsCleanupPolicy() };
  }
  const closed: Array<Record<string, unknown>> = [];
  for (const target of selected.targets) {
    const targetId = getCompactTargetId(target);
    const port = Number(target.port ?? 0);
    if (!targetId || !Number.isInteger(port) || port < 1024) { closed.push({ ok: false, status: "TARGET_CLOSE_SKIPPED_INVALID_TARGET", target }); continue; }
    try {
      const liveTarget = await findDevToolsTargetById([port], targetId, input.timeoutMs);
      if (!liveTarget) { closed.push({ ok: false, status: "ACTIVE_TAB_GUARD_TARGET_NOT_RESOLVED", target, protected: true }); continue; }
      if (!isChatGptPluginSettingsUrl(liveTarget.url ?? "")) { closed.push({ ok: false, status: "PLUGIN_SETTINGS_TARGET_URL_CHANGED", target: compactChatGptTarget(liveTarget), protected: true }); continue; }
      const activity = await inspectTargetActivity(liveTarget, input.timeoutMs);
      if (activity.protected === true) { closed.push({ ok: true, status: "ACTIVE_BROWSER_TAB_PRESERVED", target, activity, closed: false }); continue; }
      const body = await closeDevToolsTarget(port, targetId, input.timeoutMs);
      closed.push({ ok: true, status: "TARGET_CLOSE_REQUESTED", target, body, closed: true });
    } catch (error) {
      closed.push({ ok: false, status: "TARGET_CLOSE_FAILED", target, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const after = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const remaining = selectChatGptPluginSettingsTargets(after, 50, input.keepTargetId);
  return { ok: closed.every((item) => item.ok === true), status: "CHATGPT_PLUGIN_SETTINGS_CLEANUP_DONE", dry_run: false, confirm_cleanup: true, plugin_settings_candidate_count_before: selected.candidateCount, requested_close_count: selected.targets.length, closed_count: closed.filter((item) => item.closed === true || item.status === "TARGET_CLOSE_REQUESTED").length, preserved_active_count: closed.filter((item) => item.status === "ACTIVE_BROWSER_TAB_PRESERVED").length, plugin_settings_candidate_count_after: remaining.candidateCount, closed, before, after, policy: buildChatGptPluginSettingsCleanupPolicy() };
}

function selectChatGptPluginSettingsTargets(inventory: Record<string, unknown>, maxClose: number, keepTargetId: string | undefined): { candidateCount: number; targets: Array<Record<string, unknown>> } {
  const targets = Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const candidates = targets.filter((target) => {
    const targetId = getCompactTargetId(target);
    const url = typeof target.url === "string" ? target.url : "";
    return Boolean(targetId) && targetId !== keepTargetId && isChatGptPluginSettingsUrl(url);
  });
  return { candidateCount: candidates.length, targets: candidates.slice(0, maxClose) };
}

async function previewNoIdChatGptTab(input: z.infer<typeof chatTabCleanupPreviewInputSchema>): Promise<Record<string, unknown>> {
  const inventory = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectNoIdChatGptTabTargets(inventory, input.maxClose, input.keepTargetId);
  return {
    ok: true,
    status: "CHATGPT_NO_ID_TAB_PREVIEW_READY",
    ports: input.ports,
    no_id_tab_candidate_count: selected.candidateCount,
    selected_count: selected.targets.length,
    requested_action_count: selected.targets.length,
    max_selected_count: input.maxClose,
    executor_tool: "write.browser.chatgpt.blank.target.prune",
    executor_requires: { dryRun: false, confirmCleanup: true, maxClose: input.maxClose },
    closed_count: 0,
    details_omitted: true,
    policy: buildNoIdChatGptTabPreviewPolicy(),
  };
}

async function closeNoIdChatGptTabs(input: z.infer<typeof chatTabCleanupInputSchema>): Promise<Record<string, unknown>> {
  const before = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const selected = selectNoIdChatGptTabTargets(before, input.maxClose, input.keepTargetId);
  if (input.dryRun || !input.confirmCleanup) {
    return {
      ok: false,
      status: input.dryRun ? "CHATGPT_NO_ID_TAB_CLOSE_DRY_RUN" : "CONFIRM_CLOSE_REQUIRED",
      dry_run: input.dryRun,
      confirm_cleanup: input.confirmCleanup,
      no_id_tab_candidate_count: selected.candidateCount,
      selected_count: selected.targets.length,
      selected_targets: selected.targets,
      closed_count: 0,
      before,
      policy: buildNoIdChatGptTabClosePolicy(),
    };
  }

  const closed: Array<Record<string, unknown>> = [];
  for (const target of selected.targets) {
    const targetId = getCompactTargetId(target);
    const port = Number(target.port ?? 0);
    if (!targetId || !Number.isInteger(port) || port < 1024) {
      closed.push({ ok: false, status: "TARGET_CLOSE_SKIPPED_INVALID_TARGET", target });
      continue;
    }
    try {
      const liveTarget = await findDevToolsTargetById([port], targetId, input.timeoutMs);
      if (!liveTarget) {
        closed.push({ ok: false, status: "ACTIVE_TAB_GUARD_TARGET_NOT_RESOLVED", target, protected: true });
        continue;
      }
      const activity = await inspectTargetActivity(liveTarget, input.timeoutMs);
      if (activity.protected === true) {
        closed.push({ ok: true, status: "ACTIVE_BROWSER_TAB_PRESERVED", target, activity, closed: false });
        continue;
      }
      const body = await closeDevToolsTarget(port, targetId, input.timeoutMs);
      closed.push({ ok: true, status: "TARGET_CLOSE_REQUESTED", target, body });
    } catch (error) {
      closed.push({ ok: false, status: "TARGET_CLOSE_FAILED", target, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const after = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const afterSelected = selectNoIdChatGptTabTargets(after, input.maxClose, input.keepTargetId);
  return {
    ok: closed.every((item) => item.ok === true),
    status: "CHATGPT_NO_ID_TAB_CLOSE_DONE",
    dry_run: false,
    confirm_cleanup: true,
    no_id_tab_candidate_count_before: selected.candidateCount,
    requested_close_count: selected.targets.length,
    closed_count: closed.filter((item) => item.closed === true || item.status === "TARGET_CLOSE_REQUESTED").length,
    no_id_tab_candidate_count_after: afterSelected.candidateCount,
    closed,
    before,
    after,
    policy: buildNoIdChatGptTabClosePolicy(),
  };
}

function selectNoIdChatGptTabTargets(inventory: Record<string, unknown>, maxClose: number, keepTargetId: string | undefined): { candidateCount: number; targets: Array<Record<string, unknown>> } {
  const targets = Array.isArray(inventory.targets) ? inventory.targets as Array<Record<string, unknown>> : [];
  const candidates = targets.filter((target) => {
    const targetId = getCompactTargetId(target);
    const chatId = target.chat_id;
    const url = typeof target.url === "string" ? target.url : "";
    return Boolean(targetId)
      && targetId !== keepTargetId
      && (chatId === null || chatId === undefined || chatId === "")
      && isSafeChatGptNoIdTabUrl(url);
  });
  return { candidateCount: candidates.length, targets: candidates.slice(0, maxClose) };
}

function isSafeChatGptNoIdTabUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:"
      && parsed.hostname === "chatgpt.com"
      && parsed.pathname === "/"
      && parsed.search === ""
      && parsed.hash === "";
  } catch {
    return false;
  }
}

async function cleanupBrowserSessionTargets(input: z.infer<typeof chatTabCleanupInputSchema>): Promise<Record<string, unknown>> {
  try {
    const result = await cleanupChatGptTabs(input);
    return { ...result, status: result.status === "CHATGPT_TAB_CLEANUP_DRY_RUN" ? "BROWSER_SESSION_TARGET_CLEANUP_DRY_RUN" : (result.status === "CHATGPT_TAB_CLEANUP_DONE" ? "BROWSER_SESSION_TARGET_CLEANUP_DONE" : String(result.status ?? "BROWSER_SESSION_TARGET_CLEANUP_BLOCKED")), policy: buildBrowserSessionTargetCleanupPolicy() };
  } catch (error) {
    return { ok: false, status: "BROWSER_SESSION_TARGET_CLEANUP_EXCEPTION", dry_run: input.dryRun, confirm_cleanup: input.confirmCleanup, error: error instanceof Error ? error.message : String(error), policy: buildBrowserSessionTargetCleanupPolicy() };
  }
}

async function cleanupBrowserEmptyPages(input: z.infer<typeof chatTabCleanupInputSchema>): Promise<Record<string, unknown>> {
  const before = await summarizeBrowserEmptyPages(input);
  const requested = Number(before.empty_page_candidate_count ?? 0);
  if (input.dryRun || !input.confirmCleanup) {
    return {
      ok: false,
      status: "CONFIRM_CLEANUP_REQUIRED",
      dry_run: input.dryRun,
      confirm_cleanup: input.confirmCleanup,
      before_empty_count: requested,
      requested_close_count: Math.min(requested, input.maxClose),
      closed_count: 0,
      after_empty_count: requested,
      details_omitted: true,
      policy: buildBrowserEmptyPageCleanupPolicy(),
    };
  }
  const result = await cleanupChatGptTabs(input);
  const after = await summarizeBrowserEmptyPages({ ports: input.ports, timeoutMs: input.timeoutMs });
  return {
    ok: result.ok === true,
    status: result.status === "CHATGPT_TAB_CLEANUP_DONE" ? "BROWSER_EMPTY_PAGE_CLEANUP_DONE" : "BROWSER_EMPTY_PAGE_CLEANUP_REVIEW",
    dry_run: false,
    confirm_cleanup: true,
    before_empty_count: requested,
    requested_close_count: Math.min(requested, input.maxClose),
    closed_count: Number(result["closed_count"] ?? 0),
    after_empty_count: Number(after.empty_page_candidate_count ?? 0),
    details_omitted: true,
    policy: buildBrowserEmptyPageCleanupPolicy(),
  };
}

async function planChatGptChatDelete(input: z.infer<typeof chatDeletePlanInputSchema>): Promise<Record<string, unknown>> {
  const resolved = await resolveChatGptDeleteTarget(input.ports, input.preferredChatId, input.requireChatId, input.timeoutMs);
  return {
    ok: resolved.ok,
    status: resolved.ok ? "CHATGPT_CHAT_DELETE_PLAN_READY" : resolved.status,
    selected: resolved.selected ?? null,
    candidate_count: resolved.candidate_count,
    duplicate_chat_id_count: resolved.duplicate_chat_id_count,
    execute_tool: "write.browser.chatgpt.chat.delete.execute",
    execute_requires: resolved.selected?.chat_id
      ? { expectedChatId: resolved.selected.chat_id, authorization: "confirmDelete=true OR authorizationMode=lifecycle_ready_to_delete + readyToDelete=true" }
      : { expectedChatId: "<chat-id>", authorization: "confirmDelete=true OR authorizationMode=lifecycle_ready_to_delete + readyToDelete=true" },
    inventory: resolved.inventory,
    policy: buildChatGptChatDeletePlanPolicy(),
  };
}

export async function executeChatGptChatDelete(input: z.infer<typeof chatDeleteExecuteInputSchema>): Promise<Record<string, unknown>> {
  const resolved = await resolveChatGptDeleteTarget(input.ports, input.expectedChatId, true, input.timeoutMs);
  const lifecycleAuthorized = input.authorizationMode === "lifecycle_ready_to_delete" && input.readyToDelete === true;
  const explicitAuthorized = input.authorizationMode === "explicit_confirmation" && input.confirmDelete === true;
  if (!explicitAuthorized && !lifecycleAuthorized) {
    return {
      ok: false,
      status: input.authorizationMode === "lifecycle_ready_to_delete" ? "LIFECYCLE_READY_TO_DELETE_REQUIRED" : "CONFIRM_CHAT_DELETE_REQUIRED",
      expected_chat_id: input.expectedChatId,
      authorization_mode: input.authorizationMode,
      ready_to_delete: input.readyToDelete ?? null,
      selected: resolved.selected ?? null,
      policy: buildChatGptChatDeleteExecutePolicy(),
    };
  }
  if (!resolved.ok || !resolved.selected) {
    const brokerDelete = await tryDeleteConversationViaAuthenticatedTarget(input.ports, null, input.expectedChatId, input.closeTarget, input.timeoutMs);
    if (brokerDelete.ok === true) {
      return {
        ok: true,
        status: "CHATGPT_CHAT_DELETE_DONE",
        expected_chat_id: input.expectedChatId,
        delete: brokerDelete,
        deletion_transport: "authenticated_target_broker",
        conversation_deleted: true,
        resolver: resolved,
        policy: buildChatGptChatDeleteExecutePolicy(),
      };
    }
    return { ok: false, status: resolved.status, expected_chat_id: input.expectedChatId, resolver: resolved, delete: brokerDelete, deletion_transport: "none", conversation_deleted: false, policy: buildChatGptChatDeleteExecutePolicy() };
  }
  if (resolved.selected.chat_id !== input.expectedChatId) {
    return { ok: false, status: "CHAT_DELETE_CHAT_ID_MISMATCH", expected_chat_id: input.expectedChatId, selected: resolved.selected, policy: buildChatGptChatDeleteExecutePolicy() };
  }
  const liveTarget = await findBestChatGptTargetForChatId(input.ports, input.expectedChatId, input.timeoutMs);
  if (!liveTarget) return { ok: false, status: "CHAT_DELETE_TARGET_NOT_FOUND", expected_chat_id: input.expectedChatId, selected: resolved.selected, policy: buildChatGptChatDeleteExecutePolicy() };
  const webSocketUrl = liveTarget.web_socket_debugger_url ?? liveTarget.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) return { ok: false, status: "CHAT_DELETE_NEED_DEVTOOLS_WEBSOCKET", selected: compactChatGptTarget(liveTarget), policy: buildChatGptChatDeleteExecutePolicy() };

  const brokerDelete = await tryDeleteConversationViaAuthenticatedTarget(input.ports, liveTarget, input.expectedChatId, input.closeTarget, input.timeoutMs);
  const deleteResult = brokerDelete.ok === true
    ? brokerDelete
    : await safeEvaluateInTarget(webSocketUrl, buildDeleteConversationExpression(input.expectedChatId, input.closeTarget), input.timeoutMs, "CHAT_DELETE_EVALUATION_FAILED");
  const deleteRecord = deleteResult as { ok?: unknown; before_http_status?: unknown; before_body_preview?: unknown; patch_http_status?: unknown; patch_body_preview?: unknown };
  const alreadyDeleted = (deleteRecord.before_http_status === 404 || deleteRecord.patch_http_status === 404)
    && [deleteRecord.before_body_preview, deleteRecord.patch_body_preview].some((value) => typeof value === "string" && value.includes("conversation_deleted"));
  const deleteOk = Boolean(deleteRecord.ok) || alreadyDeleted;
  let targetClose: Record<string, unknown> | null = null;
  if (deleteOk && input.closeTarget && liveTarget.id) {
    try {
      const body = await closeDevToolsTarget(liveTarget.port, liveTarget.id, input.timeoutMs);
      targetClose = { ok: true, status: "TARGET_CLOSE_REQUESTED", target_id: liveTarget.id, port: liveTarget.port, body };
    } catch (error) {
      targetClose = { ok: false, status: "TARGET_CLOSE_FAILED", target_id: liveTarget.id, port: liveTarget.port, error: error instanceof Error ? error.message : String(error) };
    }
  }
  const after = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const stillVisible = (after.targets as Array<Record<string, unknown>>).some((target) => target.chat_id === input.expectedChatId);
  const closeOk = input.closeTarget !== true || targetClose?.ok === true;
  return {
    ok: deleteOk && closeOk && !stillVisible,
    status: deleteOk && closeOk && !stillVisible ? "CHATGPT_CHAT_DELETE_DONE" : "CHATGPT_CHAT_DELETE_NEEDS_REVIEW",
    expected_chat_id: input.expectedChatId,
    selected: resolved.selected,
    delete: deleteResult,
    target_close: targetClose,
    after,
    still_visible: stillVisible,
    policy: buildChatGptChatDeleteExecutePolicy(),
  };
}

function planBrowserConnectorSchemaRefresh(input: z.infer<typeof browserConnectorRefreshPlanInputSchema>): Record<string, unknown> {
  return {
    ok: true,
    status: "BROWSER_SCHEMA_REFRESH_PLAN_READY",
    plan: {
      stage: "refresh_connector_schema",
      browser_target: "ChatGPT connector settings",
      connector_name: "console-mcp",
      refresh_script: "tool/chatgpt-connector-refresh.mjs",
      execute_tool: "write.browser.schema.refresh.execute",
      execute_requires: { confirmRefresh: true, timeoutMs: input.timeoutMs },
      will_click: ["Refresh"],
      will_reconnect: false,
      will_disconnect: false,
      will_restart_runtime: false,
    },
    policy: buildBrowserConnectorSchemaRefreshPlanPolicy(),
  };
}

async function refreshChatGptConnectorSchema(input: z.infer<typeof chatGptConnectorRefreshInputSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmRefresh) {
    return { ok: false, status: "CONFIRM_CONNECTOR_REFRESH_REQUIRED", requires_user_action: true, next_action: "confirm connector refresh after runtime rebuild/restart", policy: buildChatGptConnectorRefreshPolicy() };
  }
  const script = path.resolve(process.cwd(), "tool", "chatgpt-connector-refresh.mjs");
  return await new Promise((resolve) => {
    const child = spawn(process.execPath, [script, "--timeout-sec", String(Math.max(5, Math.ceil(input.timeoutMs / 1000)))], {
      cwd: process.cwd(),
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk) => stdout.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    child.stderr.on("data", (chunk) => stderr.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
    const timer = setTimeout(() => {
      child.kill();
      resolve({ ok: false, status: "CONNECTOR_REFRESH_TIMEOUT", error: `Connector refresh exceeded ${input.timeoutMs} ms.`, policy: buildChatGptConnectorRefreshPolicy() });
    }, input.timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ ok: false, status: "CONNECTOR_REFRESH_LAUNCH_FAILED", error: error.message, policy: buildChatGptConnectorRefreshPolicy() });
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      const output = Buffer.concat(stdout).toString("utf8").trim();
      const errorText = Buffer.concat(stderr).toString("utf8").trim();
      let parsed: Record<string, unknown> | null = null;
      try { parsed = output ? JSON.parse(output) as Record<string, unknown> : null; } catch {}
      resolve({
        ok: code === 0 && parsed?.ok === true,
        status: code === 0 ? String(parsed?.status ?? "CONNECTOR_REFRESHED") : "CONNECTOR_REFRESH_FAILED",
        exit_code: code,
        refresh: parsed ?? { raw_output: output.slice(0, 12000) },
        stderr: errorText ? errorText.slice(0, 4000) : null,
        policy: buildChatGptConnectorRefreshPolicy(),
      });
    });
  });
}

async function resolveChatGptDeleteTarget(ports: number[], preferredChatId: string | undefined, requireChatId: boolean, timeoutMs: number): Promise<Record<string, any>> {
  const inventory = await collectChatGptTabInventory(ports, timeoutMs);
  const targets = (inventory.targets as Array<Record<string, unknown>>).filter((target) => typeof target.chat_id === "string" && target.chat_id.length > 0);
  const duplicateCount = Number(inventory.duplicate_chat_id_count ?? 0);
  if (preferredChatId) {
    const selected = await findBestChatGptTargetForChatId(ports, preferredChatId, timeoutMs);
    if (!selected) return { ok: false, status: "CHAT_DELETE_TARGET_NOT_FOUND", candidate_count: targets.length, duplicate_chat_id_count: duplicateCount, inventory };
    return { ok: true, status: "CHAT_DELETE_TARGET_READY", selected: compactChatGptTarget(selected), candidate_count: targets.length, duplicate_chat_id_count: duplicateCount, inventory };
  }
  const uniqueChatIds = [...new Set(targets.map((target) => String(target.chat_id)).filter(Boolean))];
  if (requireChatId && uniqueChatIds.length !== 1) {
    return { ok: false, status: uniqueChatIds.length === 0 ? "CHAT_DELETE_CHAT_ID_MISSING" : "CHAT_DELETE_AMBIGUOUS_CHAT_ID", candidate_count: targets.length, unique_chat_id_count: uniqueChatIds.length, duplicate_chat_id_count: duplicateCount, inventory };
  }
  const chatId = uniqueChatIds[0] ?? null;
  if (!chatId) return { ok: false, status: "CHAT_DELETE_CHAT_ID_MISSING", candidate_count: targets.length, duplicate_chat_id_count: duplicateCount, inventory };
  const selected = await findBestChatGptTargetForChatId(ports, chatId, timeoutMs);
  if (!selected) return { ok: false, status: "CHAT_DELETE_TARGET_NOT_FOUND", candidate_count: targets.length, duplicate_chat_id_count: duplicateCount, inventory };
  return { ok: true, status: "CHAT_DELETE_TARGET_READY", selected: compactChatGptTarget(selected), candidate_count: targets.length, duplicate_chat_id_count: duplicateCount, inventory };
}

export async function openChatGptChat(policy: ConsolePolicy, input: z.infer<typeof chatOpenInputSchema>, reuseOptions: ChatGptReuseOptions = {}): Promise<Record<string, unknown>> {
  const targetUrl = normalizeChatGptUrl(input.url);
  if (!input.confirmOpen) {
    return { ok: false, status: "CONFIRM_OPEN_REQUIRED", target_url: targetUrl, will_submit: false, policy: buildChatOpenPolicy() };
  }

  const attempts: Array<Record<string, unknown>> = [];
  const inventory = await collectChatGptTabInventory(input.ports, input.timeoutMs);
  const emptyHomeCount = Number(inventory.empty_home_count ?? 0);
  const chatTargetCount = Number(inventory.chat_target_count ?? 0);
  if (isChatGptHomeUrl(targetUrl) && emptyHomeCount > CHATGPT_EMPTY_HOME_BLOCK_THRESHOLD && chatTargetCount < 1) {
    return {
      ok: false,
      status: "CHATGPT_BROWSER_POOL_NOT_READY",
      target_url: targetUrl,
      empty_home_count: emptyHomeCount,
      chat_target_count: chatTargetCount,
      empty_home_block_threshold: CHATGPT_EMPTY_HOME_BLOCK_THRESHOLD,
      recommended_action: "prune_blank_targets_or_restart_visible_browser",
      inventory,
      attempts,
      will_submit: false,
      policy: buildChatOpenPolicy(),
    };
  }
  const reusable = reuseOptions.forceNewTarget === true
    ? null
    : await findReusableChatGptTarget(input.ports, targetUrl, input.timeoutMs, reuseOptions);
  if (reusable) {
    if (input.activate && reusable.id) await activateDevToolsTarget(reusable.port, reusable.id, input.timeoutMs);
    const selected = reusable.chat_id ? await findBestChatGptTargetForChatId(input.ports, reusable.chat_id, input.timeoutMs) ?? reusable : reusable;
    return { ok: true, status: "CHATGPT_DOCUMENT_REUSED", selected, opened_target: reusable, chat_id: selected.chat_id, current_url: selected.url ?? targetUrl, port: selected.port, attempts, will_submit: false, reused_existing_target: true, title_prefix: { ok: true, status: "TITLE_PREFIX_NOT_ATTEMPTED", next_tool: "write.browser.session.title.prefix" }, policy: buildChatOpenPolicy() };
  }

  for (const port of [...new Set(input.ports)]) {
    try {
      const created = await createDevToolsTarget(port, targetUrl, input.timeoutMs);
      if (!created.id) {
        attempts.push({ port, ok: false, status: "TARGET_ID_MISSING", created });
        continue;
      }
      if (input.activate) {
        await activateDevToolsTarget(port, created.id, input.timeoutMs);
      }
      const ready = await resolveChatGptDocumentTarget(port, created.id, input.timeoutMs);
      if (ready === null) {
        attempts.push({ port, ok: false, status: "CHATGPT_DOCUMENT_NOT_READY", target_id: created.id });
        continue;
      }
      const runtimeReady = await ensureChatGptRuntimeDocument(ready, targetUrl, input.timeoutMs);
      if (runtimeReady.ok !== true) {
        attempts.push({ port, ok: false, status: runtimeReady.status, target_id: created.id, runtime_document: runtimeReady });
        continue;
      }
      const stableReady = runtimeReady.target;
      const selected = stableReady.chat_id ? await findBestChatGptTargetForChatId(input.ports, stableReady.chat_id, input.timeoutMs) ?? stableReady : stableReady;
      return { ok: true, status: "CHATGPT_DOCUMENT_READY", selected, opened_target: stableReady, chat_id: selected.chat_id, current_url: selected.url ?? targetUrl, port: selected.port, attempts, runtime_document: runtimeReady, title_prefix: { ok: true, status: "TITLE_PREFIX_NOT_ATTEMPTED", next_tool: "write.browser.session.title.prefix" }, will_submit: false, policy: buildChatOpenPolicy() };
    } catch (error) {
      attempts.push({ port, ok: false, status: "OPEN_FAILED", error: error instanceof Error ? error.message : String(error) });
    }
  }

  return { ok: false, status: "NEED_DEVTOOLS_BROWSER", target_url: targetUrl, attempts, will_submit: false, policy: buildChatOpenPolicy() };
}

export async function draftBrowserSessionInput(input: z.infer<typeof browserSessionInputDraftSchema>, policy?:ConsolePolicy): Promise<Record<string, unknown>> {
  if (!input.confirmDraft) {
    return { ok: false, status: "CONFIRM_INPUT_DRAFT_REQUIRED", policy: buildBrowserSessionInputDraftPolicy() };
  }
  let exactAttachment:Parameters<typeof verifyExactAttachmentSelection>[0]|undefined;
  if(input.attachment){
    const denied={ok:false,status:"EXACT_ATTACHMENT_ADMISSION_REQUIRED",submitted:false,mutation_attempted:false,automatic_retry_allowed:false};
    if(!policy||input.allowOverwrite||input.ports.length!==1||(input.expectedRoot===true)===Boolean(input.expectedChatId))return denied;
    const {filePath,sha256,sizeBytes}=input.attachment;
    try{
      if(!path.isAbsolute(filePath)||path.resolve(filePath)!==filePath||
        assertReadablePath(filePath,policy.deniedPath,policy.allowedRoots)!==filePath||await realpath(filePath)!==filePath)return denied;
      const st=await lstat(filePath),fileName=path.basename(filePath);
      if(!st.isFile()||st.isSymbolicLink()||st.nlink!==1||st.size!==sizeBytes||
        !new RegExp("^prompt-"+sha256+"[.](txt|md|markdown)$").test(fileName))return denied;
      exactAttachment={ports:input.ports,targetId:input.expectedTargetId,expectedRoot:input.expectedRoot,expectedChatId:input.expectedChatId,
        timeoutMs:input.timeoutMs,attachment:{fileName,sha256,sizeBytes}};
    }catch{return denied;}
    const receipt=await attachExactPromptFile({...exactAttachment,filePath});
    if(receipt.ok!==true)return receipt;
  }
  const result = await executorDraftInput({
    ports: input.ports,
    targetId: input.expectedTargetId,
    prompt: input.draftText,
    expectedChatId: input.expectedChatId,
    expectedRoot: input.expectedRoot,
    allowOverwrite: input.allowOverwrite,
    expectedExistingHash: input.expectedExistingHash,
    timeoutMs: input.timeoutMs,
  });
  if(exactAttachment){
    const receipt=await verifyExactAttachmentSelection(exactAttachment);
    if(result.ok!==true||receipt.ok!==true)return {ok:false,status:"EXACT_ATTACHMENT_DRAFT_OUTCOME_UNVERIFIED",submitted:false,mutation_attempted:true,automatic_retry_allowed:false};
    return {...result,attachment_selection_receipt:receipt,server_upload_verified:false,automatic_retry_allowed:false};
  }
  return { ...result, current_url: (result.selected as { url?: unknown } | undefined)?.url ?? null, policy: buildBrowserSessionInputDraftPolicy() };
}

function classifyInputDraftBlocked(value: unknown): { reason: string; detail: string | null } {
  const draft = typeof value === "object" && value !== null ? value as Record<string, unknown> : {};
  const status = typeof draft.status === "string" ? draft.status : "UNKNOWN";
  const detail = typeof draft.error === "string" ? draft.error : (typeof draft.message === "string" ? draft.message : null);
  const focus = asRecord(draft.focus) ?? asRecord(asRecord(draft.draft)?.focus);
  const href = stringOrNull(focus?.href) ?? stringOrNull(draft.href) ?? stringOrNull(asRecord(draft.draft)?.href);
  if (href === "about:blank") return { reason: "draft_blocked_about_blank_dom_not_ready", detail };
  switch (status) {
    case "COMPOSER_NOT_READY": return { reason: "composer_not_ready", detail };
    case "COMPOSER_NOT_EMPTY": return { reason: "overwrite_required", detail };
    case "DRAFT_WRITE_NOT_APPLIED": return { reason: "draft_write_not_applied", detail };
    case "INPUT_DRAFT_EVALUATION_FAILED": return { reason: "draft_evaluation_failed", detail };
    default: return { reason: "draft_blocked_" + status.toLowerCase(), detail };
  }
}

export async function submitBrowserSession(input: z.infer<typeof browserSessionSubmitSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmSubmit) {
    return { ok: false, status: "CONFIRM_SUBMIT_REQUIRED", policy: buildBrowserSessionSubmitPolicy() };
  }
  if(input.expectedRoot===true && input.expectedChatId!==undefined)
    return {ok:false,status:"EXACT_SUBMIT_BINDING_CONFLICT",submitted:false,mutation_attempted:false,automatic_retry_allowed:false};
  if(input.expectedChatId || input.expectedRoot===true) {
    if(!input.expectedDraftHash || !/^[a-f0-9]{64}$/.test(input.expectedDraftHash) ||
       !input.expectedDraftLength || input.expectedDraftLength>12000)
      return {ok:false,status:"EXACT_SUBMIT_HASH_LENGTH_REQUIRED",submitted:false,mutation_attempted:false,automatic_retry_allowed:false};
    return submitExactBoundDraft({ports:input.ports,targetId:input.expectedTargetId,chatId:input.expectedChatId,root:input.expectedRoot,
      hash:input.expectedDraftHash,length:input.expectedDraftLength,timeoutMs:input.timeoutMs});
  }
  const result = await executorSubmitDraft({
    ports: input.ports,
    targetId: input.expectedTargetId,
    expectedDraftHash: input.expectedDraftHash,
    expectedDraftLength: input.expectedDraftLength,
    confirmSubmit: true,
    timeoutMs: input.timeoutMs,
  });
  return { ...result, title_prefix_next_tool: "write.browser.session.title.prefix", policy: buildBrowserSessionSubmitPolicy() };
}

async function createSubmitChatGptChat(policy: ConsolePolicy, input: z.infer<typeof chatCreateSendInputSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmSend) {
    return { ok: false, status: "CONFIRM_CHAT_CREATE_SEND_REQUIRED", will_submit: true, policy: buildPromptSendPolicy() };
  }
  void policy;
  const result = await executorSendPrompt({
    ports: input.ports,
    prompt: input.prompt,
    allowOverwrite: input.allowOverwrite,
    allowGuestRootSession: input.allowGuestRootSession,
    confirmSend: true,
    timeoutMs: Math.min(input.timeoutMs, 30000),
  });
  const chatId = typeof result.chat_id === "string" ? result.chat_id : null;
  const targetId = typeof result.target_id === "string" ? result.target_id : null;
  return {
    ...result,
    taskId: input.taskId ?? null,
    promptId: input.promptId ?? null,
    component: input.component ?? null,
    chatId,
    url: result.after_url ?? result.before_url ?? null,
    targetId,
    sentAt: result.ok === true ? new Date().toISOString() : null,
    submitted: result.ok === true,
    nextAction: result.ok === true ? null : (result.status === "CHATGPT_SEND_SUBMIT_UNCONFIRMED" ? "inspect exact target composer/overlay/network state" : result.status),
    policy: buildPromptSendPolicy(),
  };
}

async function runBrowserSessionCmcpGo(policy: ConsolePolicy, baseDir: string, input: z.infer<typeof browserSessionCmcpGoSchema>): Promise<Record<string, unknown>> {
  const workspaceResolution = await resolveCmcpGoWorkspace(policy, baseDir, input.workspacePath, input.componentName, input.rawCommand);
  if (workspaceResolution.ok !== true || !workspaceResolution.workspacePath || !workspaceResolution.componentName) {
    return await finalizeCmcpGoResult(policy, {
      ok: false,
      status: workspaceResolution.status,
      workspace_resolution: workspaceResolution,
      policy: buildBrowserSessionCmcpGoPolicy(),
    });
  }
  const workspacePath = workspaceResolution.workspacePath;
  const componentName = workspaceResolution.componentName;
  const plan = buildChatGptEntrypointPlan({
    rawPrompt: input.rawCommand,
    workspacePath,
    componentName,
    taskPreset: input.taskPreset,
    maxAutoIterations: input.maxAutoIterations,
  });
  const plannedPrompt = typeof plan.enrichedPrompt === "string" ? plan.enrichedPrompt : "";
  const sanitizedRawPrompt = stripExecutorControlSyntax(input.rawCommand);
  const enrichedPrompt = input.promptMode === "raw" ? sanitizedRawPrompt : plannedPrompt;
  const enrichedPromptHash = enrichedPrompt.length > 0 ? hashChatGptDraftText(enrichedPrompt) : null;
  const enrichmentGate = input.promptMode === "raw" ? { ok: true, status: "CMCP_GO_RAW_PROMPT_SELECTED" } : verifyCmcpGoEnrichment(input.rawCommand, plan, enrichedPrompt);

  if (!input.confirmGo || !enrichmentGate.ok) {
    return {
      ok: false,
      status: input.confirmGo ? enrichmentGate.status : "CONFIRM_CMCP_GO_REQUIRED",
      workspace_path: workspacePath,
      component_name: componentName,
      plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash),
      enrichment_gate: enrichmentGate,
      policy: buildBrowserSessionCmcpGoPolicy(),
    };
  }

  if(legacyOrchestrationHeld())return legacyOrchestrationDenied();
  if (input.executorMode === "browser") {
    return await executeBrowserSessionCmcpGo(policy, baseDir, input, workspacePath, componentName, plan, enrichedPrompt, enrichedPromptHash);
  }
  return await executeEngineBackedCmcpGo(policy, baseDir, input, workspacePath, componentName, plan, enrichedPrompt, enrichedPromptHash);
}

export function resolveCmcpActiveTaskReuse(activeTask: Record<string, unknown> | null, incomingSpecificationHash: string): { reuse: boolean; reason: string; preserve_existing_specification: boolean } {
  if (!activeTask || typeof activeTask.task_id !== "string") return { reuse: false, reason: "no_active_task", preserve_existing_specification: false };
  const hasBinding = typeof activeTask.chat_id === "string" || typeof activeTask.target_id === "string";
  if (!hasBinding) return { reuse: false, reason: "active_task_binding_missing", preserve_existing_specification: false };
  const deadBinding = activeTask.execution_blocked_stage === "answer_capture" && activeTask.execution_blocked_reason === "TASK_BINDING_NOT_FOUND";
  if (deadBinding) return { reuse: false, reason: "active_task_binding_dead", preserve_existing_specification: false };
  if (typeof activeTask?.conversation_deleted_at === "string") return { reuse: false, reason: "backing_conversation_deleted", preserve_existing_specification: false };
  if (activeTask.execution_specification_hash === incomingSpecificationHash) return { reuse: true, reason: "execution_specification_match", preserve_existing_specification: true };

  const recoverableAnswerCaptureReasons = new Set([
    "ANSWER_HUNG_STREAM_CANDIDATE",
    "ANSWER_IDLE_BUT_COMPOSER_STOP_STALE_CANDIDATE",
    "ANSWER_IDLE_BUT_COMPOSER_NOT_SEND",
    "ANSWER_MAX_WAIT_EXPIRED",
  ]);
  const recoverableRuntimeWait = activeTask.status === "waiting_runtime"
    && activeTask.execution_authorized === true
    && activeTask.execution_blocked_stage === "answer_capture"
    && typeof activeTask.execution_blocked_reason === "string"
    && recoverableAnswerCaptureReasons.has(activeTask.execution_blocked_reason);
  if (recoverableRuntimeWait) return { reuse: true, reason: "recoverable_answer_capture_runtime_wait", preserve_existing_specification: true };

  return { reuse: false, reason: "execution_specification_mismatch", preserve_existing_specification: false };
}

async function executeEngineBackedCmcpGo(
  policy: ConsolePolicy,
  baseDir: string,
  input: z.infer<typeof browserSessionCmcpGoSchema>,
  workspacePath: string,
  componentName: string,
  plan: Record<string, unknown>,
  enrichedPrompt: string,
  enrichedPromptHash: string | null,
): Promise<Record<string, unknown>> {
  const engineRoot = assertAllowedRoot(path.resolve(baseDir), policy.allowedRoots);
  const enginePaths = createEnginePaths(engineRoot);
  const activeTask = await findActiveEngineTaskByComponentWorkspace(enginePaths, { component: componentName, workspacePath });
  const incomingSpecificationHash = hashEngineExecutionSpecification(enrichedPrompt);
  const activeTaskReuse = resolveCmcpActiveTaskReuse(activeTask, incomingSpecificationHash);
  const preSubmitReconfiguration = activeTask && activeTaskReuse.reuse !== true && isEngineTaskPreSubmitReconfigurable(activeTask)
    ? activeTask
    : null;
  if (preSubmitReconfiguration && typeof preSubmitReconfiguration.task_id === "string") {
    const taskId = preSubmitReconfiguration.task_id;
    const reset = await resetEngineTaskForPreSubmitReconfiguration(enginePaths, taskId);
    const specification = reset.ok === true
      ? await recordEngineExecutionSpecification(enginePaths, taskId, { content: enrichedPrompt, sourcePrompt: input.rawCommand, templateVersion: "repo_rc_implementation_v1" })
      : { ok: false, status: "CMCP_GO_PRE_SUBMIT_RECONFIGURATION_RESET_BLOCKED" };
    const authorization = specification.ok === true
      ? await authorizeEngineTaskExecution(enginePaths, taskId, { authorizedBy: "go", maxAutoIterations: input.maxAutoIterations })
      : { ok: false, status: "CMCP_GO_PRE_SUBMIT_RECONFIGURATION_AUTHORIZATION_SKIPPED" };
    const cycles = authorization.ok === true
      ? await runEngineCycleRounds(enginePaths, {
          policy, baseDir, ports: input.ports, url: input.url, activate: input.activate, allowOverwrite: false,
          initialReasoningModel: input.initialReasoningModel, continuationReasoningModel: input.continuationReasoningModel,
          initialReasoningEffort: input.initialReasoningEffort, continuationReasoningEffort: input.continuationReasoningEffort,
          reasoningEnforcement: input.reasoningEnforcement, maxMessages: 30, timeoutMs: input.timeoutMs, readinessProfile: "rc_gate",
          gatewayMaxOutputTokens: 1200, gatewayTemperature: 0.1, gatewayTimeoutMs: 60000, gatewayRaw: false,
        }, { taskId, maxRounds: input.maxAutoIterations, maxStepsPerRound: 9, stopOnBlocked: true, stopOnNotReady: true })
      : null;
    return await finalizeCmcpGoResult(policy, {
      ok: cycles?.ok === true,
      status: cycles?.ok === true ? "CMCP_GO_ENGINE_PRE_SUBMIT_TASK_RECONFIGURED_AND_RESUMED" : "CMCP_GO_ENGINE_PRE_SUBMIT_TASK_RECONFIGURATION_BLOCKED",
      workspace_path: workspacePath, component_name: componentName, reused_active_task: true, reconfigured_pre_submit_task: true, task_id: taskId,
      plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash),
      engine: { reset, specification, authorization, run_n: cycles },
      policy: buildBrowserSessionCmcpGoPolicy(),
    });
  }
  const supersededActiveTask = activeTask && typeof activeTask.task_id === "string" && activeTaskReuse.reuse !== true
    ? { task_id: activeTask.task_id, execution_specification_hash: activeTask.execution_specification_hash ?? null, incoming_specification_hash: incomingSpecificationHash, reuse_reason: activeTaskReuse.reason }
    : null;
  if (activeTask && typeof activeTask.task_id === "string" && activeTaskReuse.reuse === true) {
    const cooldownUntil = typeof activeTask.rate_limit_cooldown_until === "string" ? activeTask.rate_limit_cooldown_until : null;
    const cooldownUntilMs = cooldownUntil ? Date.parse(cooldownUntil) : Number.NaN;
    const cooldownRemainingMs = Number.isFinite(cooldownUntilMs) ? Math.max(0, cooldownUntilMs - Date.now()) : 0;
    if (cooldownRemainingMs > 0) {
      return await finalizeCmcpGoResult(policy, {
        ok: false,
        status: "CMCP_GO_ENGINE_RATE_LIMIT_COOLDOWN",
        workspace_path: workspacePath,
        component_name: componentName,
        reused_active_task: true,
        task_id: activeTask.task_id,
        chat_id: activeTask.chat_id ?? null,
        target_id: activeTask.target_id ?? null,
        rate_limit_attempt: activeTask.rate_limit_attempt ?? 0,
        cooldown_until: cooldownUntil,
        cooldown_remaining_ms: cooldownRemainingMs,
        next_action: "wait for cooldown; rerun cmcp go to resume the same task without opening or submitting anything",
        plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash),
        policy: buildBrowserSessionCmcpGoPolicy(),
      });
    }
    const cycles = await runEngineCycleRounds(enginePaths, {
      policy,
      baseDir,
      ports: input.ports,
      url: input.url,
      activate: input.activate,
      allowOverwrite: input.allowOverwrite,
      initialReasoningModel: input.initialReasoningModel,
      continuationReasoningModel: input.continuationReasoningModel,
      initialReasoningEffort: input.initialReasoningEffort,
      continuationReasoningEffort: input.continuationReasoningEffort,
      reasoningEnforcement: input.reasoningEnforcement,
      maxMessages: 30,
      timeoutMs: input.timeoutMs,
      readinessProfile: "rc_gate",
      gatewayMaxOutputTokens: 1200,
      gatewayTemperature: 0.1,
      gatewayTimeoutMs: 60000,
      gatewayRaw: false,
    }, { taskId: activeTask.task_id, maxRounds: input.maxAutoIterations, maxStepsPerRound: 9, stopOnBlocked: true, stopOnNotReady: true });
    return await finalizeCmcpGoResult(policy, {
      ok: cycles.ok === true,
      status: cycles.ok === true ? "CMCP_GO_ENGINE_ACTIVE_TASK_RESUMED" : "CMCP_GO_ENGINE_ACTIVE_TASK_WAITING",
      workspace_path: workspacePath,
      component_name: componentName,
      reused_active_task: true,
      task_id: activeTask.task_id,
      plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash),
      engine: { run_n: cycles },
      policy: buildBrowserSessionCmcpGoPolicy(),
    });
  }
  const enqueue = await enqueueTask(enginePaths, componentName, true, "mcp", workspacePath);
  const taskId = typeof enqueue.task_id === "string" ? enqueue.task_id : null;
  const specification = taskId && enqueue.ok === true
    ? await recordEngineExecutionSpecification(enginePaths, taskId, { content: enrichedPrompt, sourcePrompt: input.rawCommand, templateVersion: "repo_rc_implementation_v1" })
    : null;
  const authorization = taskId && specification?.ok === true
    ? await authorizeEngineTaskExecution(enginePaths, taskId, { authorizedBy: "go", maxAutoIterations: input.maxAutoIterations })
    : { ok: false, status: taskId ? "CMCP_GO_ENGINE_AUTHORIZATION_SKIPPED_SPECIFICATION_BLOCKED" : "CMCP_GO_ENGINE_AUTHORIZATION_SKIPPED_NO_TASK_ID" };

  const loop = enqueue.ok === true && taskId && authorization.ok === true
    ? await runWorkerLoop(enginePaths, { taskId, stopOnIdle: true, stopOnWaitingUser: true })
    : null;
  const dispatch = enqueue.ok === true && taskId ? await maybeDispatchEngineCycleRounds(policy, baseDir, enginePaths, taskId, authorization, input) : null;
  const dispatchRequired = input.manageLoop !== false && authorization.ok === true;
  const dispatchOk = !dispatchRequired || dispatch?.ok === true;
  return await finalizeCmcpGoResult(policy, {
    ok: enqueue.ok === true && specification?.ok === true && dispatchOk,
    status: enqueue.ok !== true
      ? "CMCP_GO_ENGINE_ENQUEUE_BLOCKED"
      : (specification?.ok !== true
        ? "CMCP_GO_ENGINE_SPECIFICATION_BLOCKED"
        : (dispatchRequired && dispatch?.ok !== true ? "CMCP_GO_ENGINE_CYCLE_BLOCKED" : "CMCP_GO_ENGINE_QUEUED")),
    workspace_path: workspacePath,
    component_name: componentName,
    plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash),
    engine: { enqueue, specification, loop, run_n: dispatch, superseded_active_task: supersededActiveTask, max_ticks: null, tick_limit: "task_state" },
    browser_execution: { ok: true, status: "BROWSER_EXECUTION_NOT_USED_ENGINE_MIGRATION", opened: false, drafted: false, submitted: false },
    policy: buildBrowserSessionCmcpGoPolicy(),
  });
}

// Pure gating decision for the automatic post-"go" round dispatch, split out from
// maybeDispatchEngineCycleRounds so it can be unit-tested without a live engine/browser
// executor: given the task record workerTick left behind, decide whether the phase plan has
// actually reached done/dispatch-ready with an authorized max_auto_iterations, and if so what
// maxRounds the round-driving loop should use.
export function resolveCmcpGoAutoDispatch(task: Record<string, unknown>): { dispatch: true; maxRounds: number } | { dispatch: false; status: "ENGINE_CYCLE_RUN_N_DISPATCH_SKIPPED"; task_status: unknown; execution_authorized: boolean; max_auto_iterations: number | null } {
  const maxAutoIterations = typeof task.max_auto_iterations === "number" ? task.max_auto_iterations : null;
  const dispatchReady = task.status === "dispatch_ready" || task.status === "done";
  const backingConversationAvailable = typeof task.conversation_deleted_at !== "string";
  if (!dispatchReady || !backingConversationAvailable || task.execution_authorized !== true || !maxAutoIterations || maxAutoIterations <= 0) {
    return { dispatch: false, status: "ENGINE_CYCLE_RUN_N_DISPATCH_SKIPPED", task_status: task.status ?? null, execution_authorized: task.execution_authorized === true, max_auto_iterations: maxAutoIterations };
  }
  return { dispatch: true, maxRounds: maxAutoIterations };
}

// After "go" authorizes execution and the local phase plan (workerTick's REPO_RC_PHASE_PLAN, no
// browser calls) reaches task_phase_plan_complete_dispatch_ready, this drives the real ChatGPT
// round-trip loop (chat_bind..reply_submit) up to max_auto_iterations rounds automatically —
// the same runEngineCycleRounds implementation write.engine.cycle.rounds.run calls, so
// orphan-detection and stage blocking apply here too. Gated by manageLoop so callers that only
// want the phase plan prepared (e.g. cmcp prepare without go) can opt out.
async function maybeDispatchEngineCycleRounds(
  policy: ConsolePolicy,
  baseDir: string,
  enginePaths: EnginePaths,
  taskId: string,
  authorization: Record<string, unknown>,
  input: z.infer<typeof browserSessionCmcpGoSchema>,
): Promise<Record<string, unknown> | null> {
  if (authorization.ok !== true || input.manageLoop === false) return null;
  const status = await getEngineTaskStatus(enginePaths, taskId);
  const task = typeof status.task === "object" && status.task !== null ? status.task as Record<string, unknown> : {};
  const decision = resolveCmcpGoAutoDispatch(task);
  if (decision.dispatch !== true) {
    return { ok: false, status: decision.status, task_status: decision.task_status, execution_authorized: decision.execution_authorized, max_auto_iterations: decision.max_auto_iterations };
  }
  return await runEngineCycleRounds(enginePaths, {
    policy,
    baseDir,
    ports: input.ports,
    url: input.url,
    activate: input.activate,
    allowOverwrite: input.allowOverwrite,
    initialReasoningModel: input.initialReasoningModel,
    continuationReasoningModel: input.continuationReasoningModel,
    initialReasoningEffort: input.initialReasoningEffort,
    continuationReasoningEffort: input.continuationReasoningEffort,
    reasoningEnforcement: input.reasoningEnforcement,
    maxMessages: 30,
    timeoutMs: input.timeoutMs,
    readinessProfile: "rc_gate",
    gatewayMaxOutputTokens: 1200,
    gatewayTemperature: 0.1,
    gatewayTimeoutMs: 60000,
    gatewayRaw: false,
  }, { taskId, maxRounds: decision.maxRounds, maxStepsPerRound: 9, stopOnBlocked: true, stopOnNotReady: true });
}

async function executeBrowserSessionCmcpGo(
  policy: ConsolePolicy,
  baseDir: string,
  input: z.infer<typeof browserSessionCmcpGoSchema>,
  workspacePath: string,
  componentName: string,
  plan: Record<string, unknown>,
  enrichedPrompt: string,
  enrichedPromptHash: string | null,
): Promise<Record<string, unknown>> {
  const skippedReusableTargets: Array<Record<string, unknown>> = [];
  const preflight = await buildCmcpGoBrowserPreflight(input.ports, input.timeoutMs);
  if (preflight.ok !== true) {
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_PREFLIGHT_BLOCKED", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), preflight, skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }
  const opened = await openChatGptChat(policy, {
    ports: input.ports,
    url: input.url,
    activate: input.activate,
    confirmOpen: true,
    timeoutMs: input.timeoutMs,
  }, { requireEmptyHomeComposer: !input.allowOverwrite, skippedTargets: skippedReusableTargets, forceNewTarget: true });
  const openedTarget = opened.selected as OpenedChatGptTarget | undefined;
  const expectedTargetId = typeof openedTarget?.id === "string" ? openedTarget.id : null;
  if (opened.ok !== true || expectedTargetId === null || enrichedPromptHash === null) {
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_OPEN_BLOCKED", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }

  const draftPreflight = await waitForCmcpGoComposerHydration(input.ports, expectedTargetId, input.timeoutMs);
  if (!isCmcpGoComposerPreflightReady(draftPreflight)) {
    const blocked = buildCmcpGoComposerNotReadyBlocked(opened, draftPreflight, expectedTargetId);
    return await finalizeCmcpGoResult(policy, {
      ok: false,
      status: "CMCP_GO_DRAFT_BLOCKED",
      workspace_path: workspacePath,
      component_name: componentName,
      plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash),
      opened,
      draft_preflight: draftPreflight,
      draft_blocked: blocked,
      skipped_reusable_targets: skippedReusableTargets,
      policy: buildBrowserSessionCmcpGoPolicy(),
    });
  }

  const experience = await ensureChatGptChatExperience({ ports: input.ports, targetId: expectedTargetId, timeoutMs: input.timeoutMs });
  if (experience.ok !== true) {
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_CHAT_EXPERIENCE_BLOCKED", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, draft_preflight: draftPreflight, experience, submitted: { ok: false, status: "SUBMIT_SKIPPED_CHAT_EXPERIENCE", submitted: false }, skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }

  const reasoning = await enforceChatGptReasoning({ ports: input.ports, targetId: expectedTargetId, timeoutMs: input.timeoutMs, requirement: { mode: "thinking", model: input.initialReasoningModel, minimumEffort: input.initialReasoningEffort, enforcement: input.reasoningEnforcement } });
  if (reasoning.ok !== true) {
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_REASONING_BLOCKED", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, draft_preflight: draftPreflight, reasoning, skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }

  let drafted = await draftBrowserSessionInput({ ports: input.ports, expectedTargetId, draftText: enrichedPrompt, allowOverwrite: input.allowOverwrite, confirmDraft: true, timeoutMs: input.timeoutMs });
  let retryDraftPreflight: Record<string, unknown> | null = null;
  if (drafted.ok !== true) {
    retryDraftPreflight = await inspectChatGptComposerPreflight({ ports: input.ports, expectedTargetId, timeoutMs: Math.min(input.timeoutMs, 10000) });
    const composer = asRecord(retryDraftPreflight.composer);
    const canRetry = retryDraftPreflight.ok === true && (composer?.textLength === 0 || composer?.textLength === null || composer?.textLength === undefined);
    if (canRetry) {
      await delay(500);
      drafted = await draftBrowserSessionInput({ ports: input.ports, expectedTargetId, draftText: enrichedPrompt, allowOverwrite: input.allowOverwrite, confirmDraft: true, timeoutMs: Math.min(Math.max(input.timeoutMs, 10000), 30000) });
    }
  }
  if (drafted.ok !== true) {
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_DRAFT_BLOCKED", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, drafted, draft_preflight: retryDraftPreflight ?? draftPreflight, draft_blocked: classifyInputDraftBlocked(drafted), skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }

  const rateLimit = await waitForChatGptRateLimitToClear({ ports: input.ports, expectedTargetId, timeoutMs: input.timeoutMs, maxAttempts: 3, pollMs: 5000 });
  if (rateLimit.detected === true) {
    const dismissal = await dismissChatGptRateLimit({ ports: input.ports, expectedTargetId, confirmDismiss: true, timeoutMs: input.timeoutMs });
    const retryAfterMs = numberOrNull(dismissal.retry_after_ms) ?? numberOrNull(rateLimit.retry_after_ms) ?? 90000;
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_DRAFTED_BUT_BLOCKED_RATE_LIMIT", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, drafted, rate_limit: rateLimit, rate_limit_dismissal: dismissal, submitted: { ok: false, status: "SUBMIT_SKIPPED_RATE_LIMIT", submitted: false }, recommended_retry_after_ms: retryAfterMs, cooldown_until: new Date(Date.now() + retryAfterMs).toISOString(), skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }

  const sent = await submitBrowserSession({ ports: input.ports, expectedTargetId, expectedDraftHash: enrichedPromptHash, expectedDraftLength: enrichedPrompt.length, confirmSubmit: true, timeoutMs: input.timeoutMs });
  if (sent.ok !== true) {
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_SUBMIT_BLOCKED", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, drafted, submitted: sent, skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }

  const submittedTarget = await resolveChatGptDocumentTargetWithChatId(openedTarget!.port, expectedTargetId, input.timeoutMs);
  const chatId = submittedTarget?.chat_id ?? submittedTarget?.runtime_chat_id ?? null;
  if (!chatId) {
    return await finalizeCmcpGoResult(policy, { ok: false, status: "CMCP_GO_SUBMITTED_CHAT_ID_MISSING", workspace_path: workspacePath, component_name: componentName, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, drafted, submitted: sent, selected_after_submit: submittedTarget, skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
  }

  const daemon = await startChatGptRunLoopDaemon(policy, baseDir, {
    workspacePath,
    checkNames: [],
    ports: input.ports,
    preferredChatId: chatId,
    requireChatId: true,
    maxMessages: 30,
    timeoutMs: Math.min(input.timeoutMs, 10000),
    phase: "reply_watch",
    taskClass: "repo_rc_implementation",
    iteration: 0,
    maxIterations: input.maxAutoIterations,
    attempt: 0,
    executePreAsk: true,
    gatewayAskMode: "blocked_only",
    gatewayMaxOutputTokens: 1200,
    gatewayTemperature: 0.1,
    gatewayTimeoutMs: 60000,
    maxAutoIterations: input.maxAutoIterations,
    maxElapsedMs: 7200000,
    pollMs: 15000,
    minWaitMs: 3000,
    maxWaitMs: 30000,
    stopOnReturnToChat: false,
    stopOnPreAskExecuted: false,
    runId: deriveEntrypointRunId(componentName, workspacePath, chatId),
    replaceExisting: true,
  });

  return await finalizeCmcpGoResult(policy, { ok: daemon.ok === true, status: daemon.ok === true ? "CMCP_GO_LOOP_STARTED" : "CMCP_GO_SUBMITTED_DAEMON_BLOCKED", workspace_path: workspacePath, component_name: componentName, chat_id: chatId, plan: summarizeCmcpGoPlan(plan, enrichedPrompt, enrichedPromptHash), opened, drafted, submitted: sent, selected_after_submit: submittedTarget, daemon, skipped_reusable_targets: skippedReusableTargets, policy: buildBrowserSessionCmcpGoPolicy() });
}

async function waitForCmcpGoComposerHydration(ports: number[], expectedTargetId: string, timeoutMs: number): Promise<Record<string, unknown>> {
  return await executorWaitForComposerReady({
    ports,
    targetId: expectedTargetId,
    mode: "draft",
    timeoutMs: Math.min(timeoutMs, 10000),
    maxWaitMs: Math.max(15000, Math.min(timeoutMs, 30000)),
    pollMs: 500,
    minStableSamples: 2,
  });
}

function isCmcpGoComposerPreflightReady(preflight: Record<string, unknown> | null): boolean {
  if (!preflight) return false;
  if (preflight.ok === true && preflight.ready === true && preflight.status === "COMPOSER_READINESS_READY") return true;
  const status = stringOrNull(preflight.status);
  const focus = extractCmcpGoPreflightFocus(preflight);
  const composer = asRecord(preflight.composer) ?? asRecord(asRecord(preflight.probe)?.composer);
  const candidateCount = numberOrNull(composer?.candidateCount) ?? numberOrNull(preflight.candidateCount) ?? numberOrNull(focus.candidateCount);
  if (focus.href === "about:blank") return false;
  if (candidateCount !== null && candidateCount <= 0) return false;
  if (status === "COMPOSER_NOT_READY" || status === "COMPOSER_PREFLIGHT_NOT_READY") return false;
  return preflight.ok === true || status === "COMPOSER_PREFLIGHT_READY" || status === "COMPOSER_READY";
}

function compactCmcpGoComposerPreflight(preflight: Record<string, unknown>): Record<string, unknown> {
  const focus = extractCmcpGoPreflightFocus(preflight);
  return {
    ok: preflight.ok === true,
    status: stringOrNull(preflight.status),
    href: focus.href,
    focus_status: focus.status,
    candidateCount: focus.candidateCount,
  };
}

function extractCmcpGoPreflightFocus(preflight: Record<string, unknown> | null): { href: string | null; status: string | null; candidateCount: number | null } {
  const probe = asRecord(preflight?.probe);
  const focus = asRecord(preflight?.focus) ?? asRecord(probe?.focus);
  const composer = asRecord(preflight?.composer) ?? asRecord(probe?.composer);
  return {
    href: stringOrNull(focus?.href) ?? stringOrNull(preflight?.href) ?? stringOrNull(probe?.href),
    status: stringOrNull(focus?.status) ?? stringOrNull(preflight?.status) ?? stringOrNull(probe?.status),
    candidateCount: numberOrNull(focus?.candidateCount) ?? numberOrNull(composer?.candidateCount) ?? numberOrNull(preflight?.candidateCount) ?? numberOrNull(probe?.candidateCount),
  };
}

function buildCmcpGoComposerNotReadyBlocked(opened: Record<string, unknown>, draftPreflight: Record<string, unknown>, expectedTargetId: string): Record<string, unknown> {
  const selected = asRecord(opened.selected);
  const focus = extractCmcpGoPreflightFocus(draftPreflight);
  return {
    reason: "composer_not_ready_after_open",
    diagnostic: focus.href === "about:blank" ? "about_blank_composer_not_ready_after_open_hydration" : "composer_not_ready_after_open_hydration",
    expectedTargetId,
    selected: { url: stringOrNull(selected?.url) },
    focus: { href: focus.href, status: focus.status },
    selected_url: stringOrNull(selected?.url),
    focus_href: focus.href,
    focus_status: focus.status,
    candidateCount: focus.candidateCount,
  };
}

async function finalizeCmcpGoResult(policy: ConsolePolicy, result: Record<string, unknown>): Promise<Record<string, unknown>> {
  const trace = buildCmcpGoTraceRecord(result);
  await recordCmcpGoTrace(policy.transcriptDir, trace).catch(() => undefined);
  return { ...result, cmcp_go_trace: trace };
}

function buildCmcpGoTraceRecord(result: Record<string, unknown>): ReturnType<typeof buildCmcpGoTraceRecordShape> {
  return buildCmcpGoTraceRecordShape(result);
}

function buildCmcpGoTraceRecordShape(result: Record<string, unknown>) {
  const plan = asRecord(result.plan);
  const opened = asRecord(result.opened);
  const openedSelected = asRecord(opened?.selected);
  const drafted = asRecord(result.drafted);
  const draft = asRecord(drafted?.draft);
  const submittedRecord = asRecord(result.submitted);
  const submit = asRecord(submittedRecord?.submit);
  const rateLimit = asRecord(result.rate_limit);
  const preflight = asRecord(result.preflight);
  const skipped = Array.isArray(result.skipped_reusable_targets) ? result.skipped_reusable_targets : [];
  return {
    timestamp: new Date().toISOString(),
    ok: result.ok === true,
    status: stringOrNull(result.status) ?? "UNKNOWN",
    workspace_path: stringOrNull(result.workspace_path),
    component_name: stringOrNull(result.component_name),
    plan_status: stringOrNull(plan?.status),
    enriched_prompt_hash: stringOrNull(plan?.enriched_prompt_hash),
    enriched_prompt_length: numberOrNull(plan?.enriched_prompt_length),
    preflight_status: stringOrNull(preflight?.status),
    opened_status: stringOrNull(opened?.status),
    opened_target_id: stringOrNull(openedSelected?.id),
    opened_url: stringOrNull(openedSelected?.url ?? opened?.current_url),
    opened_chat_id: stringOrNull(openedSelected?.chat_id ?? opened?.chat_id),
    drafted_status: stringOrNull(drafted?.status),
    draft_inner_status: stringOrNull(draft?.status),
    draft_hash: stringOrNull(drafted?.draft_hash),
    draft_length: numberOrNull(drafted?.draft_length),
    submitted_status: stringOrNull(submittedRecord?.status),
    submitted: submittedRecord?.submitted === true,
    submit_inner_status: stringOrNull(submit?.status),
    current_draft_hash: stringOrNull(submittedRecord?.current_draft_hash),
    current_draft_length: numberOrNull(submittedRecord?.current_draft_length),
    rate_limit_status: stringOrNull(rateLimit?.status),
    skipped_reusable_target_count: skipped.length,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null ? value as Record<string, unknown> : null;
}

function stringOrNull(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function buildCmcpGoBrowserPreflight(ports: number[], timeoutMs: number): Promise<Record<string, unknown>> {
  const inventory = await collectChatGptTabInventory(ports, timeoutMs);
  const emptyHomeCount = Number(inventory.empty_home_count ?? 0);
  const duplicateChatIdCount = Number(inventory.duplicate_chat_id_count ?? 0);
  const blocked = emptyHomeCount > CHATGPT_EMPTY_HOME_BLOCK_THRESHOLD;
  return {
    ok: !blocked,
    status: blocked ? "CMCP_GO_PREFLIGHT_TOO_MANY_EMPTY_HOME_PAGES" : "CMCP_GO_PREFLIGHT_READY",
    empty_home_count: emptyHomeCount,
    empty_home_warning_threshold: CHATGPT_EMPTY_HOME_WARNING_THRESHOLD,
    empty_home_block_threshold: CHATGPT_EMPTY_HOME_BLOCK_THRESHOLD,
    duplicate_chat_id_count: duplicateChatIdCount,
    risk: blocked ? "high" : (emptyHomeCount >= CHATGPT_EMPTY_HOME_WARNING_THRESHOLD ? "elevated" : "normal"),
    recommended_action: blocked ? "run_empty_page_cleanup_preview_then_confirmed_cleanup" : null,
    details_omitted: true,
  };
}

export async function applyBrowserSessionTitlePrefix(policy: ConsolePolicy, input: z.infer<typeof browserSessionTitlePrefixSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmTitlePrefix) return { ok: false, status: "CONFIRM_TITLE_PREFIX_REQUIRED", policy: buildBrowserSessionTitlePrefixPolicy() };
  if (!input.expectedTargetId && !input.expectedChatId) return { ok: false, status: "TITLE_PREFIX_TARGET_OR_CHAT_ID_REQUIRED", policy: buildBrowserSessionTitlePrefixPolicy() };

  const deadline = Date.now() + input.timeoutMs;
  const attempts: Array<Record<string, unknown>> = [];
  let lastTarget: OpenedChatGptTarget | null = null;
  let lastResult: Record<string, unknown> | null = null;

  while (Date.now() <= deadline) {
    const resolved = await resolveBrowserSessionTitlePrefixTarget(input);
    if (!resolved.ok || !resolved.target) {
      attempts.push({ ok: false, status: resolved.status, selected: resolved.target ? compactChatGptTarget(resolved.target) : null });
      lastResult = { ok: false, status: String(resolved.status), resolver: resolved };
      await delay(500);
      continue;
    }

    lastTarget = resolved.target;
    const result = await maybeApplyChatTitlePrefix(policy, input.workspacePath, input.chatTitleMode, resolved.target, Math.min(input.timeoutMs, 20000));
    attempts.push({ ...compactChatTitleAttempt(result), selected: compactChatGptTarget(resolved.target) });
    lastResult = result;
    if (!isChatTitlePrefixAutoTitlePending(result)) {
      return { ...result, selected: compactChatGptTarget(resolved.target), attempts, policy: buildBrowserSessionTitlePrefixPolicy() };
    }
    if (!input.waitForChatId) break;
    await delay(500);
  }

  return { ok: false, status: "TITLE_PREFIX_NOT_READY", selected: lastTarget ? compactChatGptTarget(lastTarget) : null, last_result: lastResult, attempts, policy: buildBrowserSessionTitlePrefixPolicy() };
}

async function resolveBrowserSessionTitlePrefixTarget(input: z.infer<typeof browserSessionTitlePrefixSchema>): Promise<{ ok: boolean; status: string; target: OpenedChatGptTarget | null }> {
  if (input.expectedChatId) {
    const target = await findBestChatGptTargetForChatId(input.ports, input.expectedChatId, input.timeoutMs);
    return target ? { ok: true, status: "TITLE_PREFIX_CHAT_ID_READY", target } : { ok: false, status: "TITLE_PREFIX_CHAT_ID_TARGET_NOT_FOUND", target: null };
  }

  const target = input.expectedTargetId ? await findDevToolsTargetById(input.ports, input.expectedTargetId, input.timeoutMs) : null;
  if (!target) return { ok: false, status: "TITLE_PREFIX_TARGET_NOT_FOUND", target: null };
  if (target.chat_id) return { ok: true, status: "TITLE_PREFIX_TARGET_CHAT_ID_READY", target };
  if (!input.waitForChatId || !target.id) return { ok: false, status: "TITLE_PREFIX_CHAT_ID_NOT_READY", target };
  const upgraded = await resolveChatGptDocumentTargetWithChatId(target.port, target.id, Math.min(input.timeoutMs, 10000));
  return upgraded?.chat_id ? { ok: true, status: "TITLE_PREFIX_TARGET_CHAT_ID_READY", target: upgraded } : { ok: false, status: "TITLE_PREFIX_CHAT_ID_NOT_READY", target: upgraded ?? target };
}

/* removed legacy open-draft/entrypoint implementation */
async function __removedLegacyOpenDraftMarker(): Promise<void> { return; }

/*
async function openChatGptChatDraft(policy: ConsolePolicy, input: z.infer<typeof chatOpenDraftInputSchema>): Promise<Record<string, unknown>> {
  if (!input.confirmOpenDraft) {
    return { ok: false, status: "CONFIRM_OPEN_DRAFT_REQUIRED", target_url: normalizeChatGptUrl(input.url), will_submit: input.autoSubmit, policy: buildChatOpenDraftPolicy() };
  }
  if (input.autoSubmit && !input.confirmSubmit) {
    return { ok: false, status: "CONFIRM_SUBMIT_REQUIRED", target_url: normalizeChatGptUrl(input.url), will_submit: true, policy: buildChatOpenDraftPolicy() };
  }
  const skippedReusableTargets: Array<Record<string, unknown>> = [];
  const opened = await openChatGptChat(policy, { ports: input.ports, url: input.url, workspacePath: input.workspacePath, chatTitleMode: input.chatTitleMode, activate: input.activate, confirmOpen: true, timeoutMs: input.timeoutMs }, { requireEmptyHomeComposer: !input.allowOverwrite, skippedTargets: skippedReusableTargets });
  if (!opened.ok) return { ...opened, status: opened.status ?? "CHAT_OPEN_FAILED", skipped_reusable_targets: skippedReusableTargets, will_submit: input.autoSubmit, policy: buildChatOpenDraftPolicy() };
  const selected = opened.selected as OpenedChatGptTarget | undefined;
  const webSocketUrl = selected?.web_socket_debugger_url ?? selected?.webSocketDebuggerUrl ?? null;
  if (!selected || !webSocketUrl) return { ...opened, ok: false, status: "NEED_DEVTOOLS_WEBSOCKET", will_submit: input.autoSubmit, policy: buildChatOpenDraftPolicy() };

  const runtimeDocument = await resolveRuntimeDocumentReady(webSocketUrl, input.timeoutMs);
  if (!Boolean((runtimeDocument as { ok?: unknown }).ok)) {
    return buildRecoverableOpenDraftResult(opened, selected, input, "runtime_document", runtimeDocument, "RUNTIME_DOCUMENT_NOT_READY");
  }

  const composer = await safeEvaluateInTarget(webSocketUrl, buildComposerProbeExpression(), input.timeoutMs, "COMPOSER_PROBE_EVALUATION_FAILED");
  if (!Boolean((composer as { ok?: unknown }).ok)) {
    return buildRecoverableOpenDraftResult(opened, selected, input, "composer_probe", composer, "COMPOSER_NOT_READY");
  }
  const draft = await safeEvaluateInTarget(webSocketUrl, buildDraftExpression(input.draftText, input.allowOverwrite), input.timeoutMs, "DRAFT_EVALUATION_FAILED");
  const draftOk = Boolean((draft as { ok?: unknown }).ok);
  const control = draftOk && input.autoSubmit ? await resolveSubmitControlReady(webSocketUrl, input.timeoutMs) : { ok: false, status: "AUTO_SEND_DISABLED" };
  const send = Boolean((control as { ok?: unknown }).ok) ? await safeEvaluateInTarget(webSocketUrl, buildSendExpression(), input.timeoutMs, "SEND_EVALUATION_FAILED") : control;
  const sendOk = Boolean((send as { ok?: unknown }).ok);
  const selectedAfterSend = sendOk && selected.id ? await resolveChatGptDocumentTargetWithChatId(selected.port, selected.id, input.timeoutMs) : null;
  const labelTarget = selectedAfterSend ?? selected;
  const titleTarget = labelTarget.chat_id ? await findBestChatGptTargetForChatId(input.ports, labelTarget.chat_id, input.timeoutMs) ?? labelTarget : labelTarget;
  const chatTitle = sendOk ? await maybeApplyChatTitlePrefixAfterPromptSend(policy, input.workspacePath, input.chatTitleMode, titleTarget, input.timeoutMs) : opened.chat_title;
  const titleOk = !chatTitle || (chatTitle as { ok?: unknown }).ok !== false || isChatTitlePrefixAutoTitlePending(chatTitle);
  return { ...opened, selected: titleTarget, opened_target: labelTarget, chat_id: titleTarget.chat_id, current_url: titleTarget.url ?? opened.current_url, ok: draftOk && (!input.autoSubmit || sendOk) && titleOk, status: input.autoSubmit ? (sendOk ? (titleOk ? "CHATGPT_CHAT_OPENED_DRAFT_SENT" : "CHATGPT_CHAT_OPENED_DRAFT_SENT_TITLE_PREFIX_BLOCKED") : "CHATGPT_CHAT_OPENED_SEND_BLOCKED") : (draftOk ? "CHATGPT_CHAT_OPENED_DRAFT_WRITTEN" : "CHATGPT_CHAT_OPENED_DRAFT_BLOCKED"), draft, send, chat_title: chatTitle, skipped_reusable_targets: skippedReusableTargets, draft_length: input.draftText.length, will_submit: input.autoSubmit, submitted: sendOk, policy: buildChatOpenDraftPolicy() };
}

async function startChatGptEntrypoint(policy: ConsolePolicy, baseDir: string, input: z.infer<typeof chatGptEntrypointStartInputSchema>): Promise<Record<string, unknown>> {
  const plan = buildChatGptEntrypointPlan({
    rawPrompt: input.rawPrompt,
    workspacePath: input.workspacePath,
    componentName: input.componentName,
    taskPreset: input.taskPreset,
    maxAutoIterations: input.maxAutoIterations,
  });
  const enrichedPrompt = typeof plan.enrichedPrompt === "string" ? plan.enrichedPrompt : input.rawPrompt;
  const beforeHead = await captureWorkspaceHead(policy, input.workspacePath);
  if (!input.confirmStart) {
    return {
      ok: false,
      status: "CONFIRM_ENTRYPOINT_START_REQUIRED",
      will_submit: input.autoSubmit,
      will_start_daemon: plan.autoRun === true && input.autoSubmit,
      before_head: beforeHead,
      plan,
      policy: buildChatGptEntrypointStartPolicy(),
    };
  }

  if(legacyOrchestrationHeld())return legacyOrchestrationDenied();
  const opened = await openChatGptChatDraft(policy, {
    ports: input.ports,
    url: input.url,
    draftText: enrichedPrompt,
    workspacePath: input.workspacePath,
    chatTitleMode: input.chatTitleMode,
    allowOverwrite: input.allowOverwrite,
    autoSubmit: input.autoSubmit,
    confirmSubmit: input.autoSubmit,
    activate: input.activate,
    confirmOpenDraft: true,
    timeoutMs: input.timeoutMs,
  });
  const chatId = typeof opened.chat_id === "string" && opened.chat_id.length > 0 ? opened.chat_id : null;
  const shouldStartDaemon = plan.autoRun === true && input.autoSubmit && opened.submitted === true && chatId !== null;
  const daemon = shouldStartDaemon ? await startChatGptRunLoopDaemon(policy, baseDir, {
    workspacePath: input.workspacePath,
    beforeHead: beforeHead ?? undefined,
    ports: input.ports,
    checkNames: [],
    preferredChatId: chatId,
    requireChatId: true,
    maxMessages: 30,
    timeoutMs: 2000,
    phase: "reply_watch",
    taskClass: "repo_rc_implementation",
    iteration: 0,
    maxIterations: input.maxAutoIterations,
    attempt: 0,
    executePreAsk: true,
    gatewayAskMode: "off",
    gatewayMaxOutputTokens: 1200,
    gatewayTemperature: 0.1,
    gatewayTimeoutMs: 60000,
    maxAutoIterations: input.maxAutoIterations,
    maxElapsedMs: 7200000,
    pollMs: 15000,
    minWaitMs: 3000,
    maxWaitMs: 30000,
    stopOnReturnToChat: true,
    stopOnPreAskExecuted: true,
    runId: input.runId ?? deriveEntrypointRunId(input.componentName, input.workspacePath, chatId),
    replaceExisting: input.replaceExistingDaemon,
  }) : { ok: false, status: "DAEMON_NOT_STARTED", reason: buildEntrypointDaemonSkipReason(plan, input, opened, chatId) };

  return {
    ok: opened.ok === true && (shouldStartDaemon ? daemon.ok === true : true),
    status: shouldStartDaemon ? (daemon.ok === true ? "ENTRYPOINT_STARTED" : "ENTRYPOINT_SENT_DAEMON_BLOCKED") : "ENTRYPOINT_SENT_DAEMON_SKIPPED",
    plan,
    opened,
    before_head: beforeHead,
    chat_id: chatId,
    daemon,
    policy: buildChatGptEntrypointStartPolicy(),
  };
}

async function captureWorkspaceHead(policy: ConsolePolicy, workspacePath: string): Promise<string | null> {
  try {
    const cwd = assertAllowedRoot(workspacePath, policy.allowedRoots);
    const result = await runSupervisedCommand(cwd, "git", ["rev-parse", "HEAD"], 30000, 1024 * 1024);
    const head = result.stdout.trim();
    if (!result.ok || head.length !== 40) return null;
    return /^[A-Fa-f0-9]+$/.test(head) ? head : null;
  } catch {
    return null;
  }
}

*/
async function maybeApplyChatTitlePrefix(policy: ConsolePolicy, workspacePath: string | undefined, mode: ChatTitleMode, target: OpenedChatGptTarget, timeoutMs: number): Promise<Record<string, unknown>> {
  if (mode === "off") return { ok: true, status: "CHAT_TITLE_PREFIX_OFF" };
  if (!workspacePath) return { ok: true, status: "CHAT_TITLE_PREFIX_NO_WORKSPACE" };

  const component = await resolveChatGptComponentLabel(policy, workspacePath, target.chat_id);
  if (!component.ok) return { ok: false, status: component.status, component };
  if (mode === "auto" && !target.chat_id) return { ok: true, status: "CHAT_TITLE_PREFIX_WAITING_FOR_CHAT_ID", component };
  if (!target.chat_id) return { ok: false, status: "CHAT_TITLE_PREFIX_CHAT_ID_MISSING", component };
  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) return { ok: false, status: "CHAT_TITLE_PREFIX_NEED_DEVTOOLS_WEBSOCKET", component };
  if (!component.title_prefix || !component.component_token || !component.package_token || !component.composer_name || !component.chat_stamp) {
    return { ok: false, status: "CHAT_TITLE_PREFIX_METADATA_INCOMPLETE", component };
  }

  const runtimeReady = await resolveRuntimeChatIdReady(webSocketUrl, target.chat_id, timeoutMs).catch((error) => ({ ok: false, status: "CHAT_TITLE_PREFIX_RUNTIME_EVALUATION_FAILED", error: error instanceof Error ? error.message : String(error) }));
  if (!Boolean((runtimeReady as { ok?: unknown }).ok)) {
    return { ok: mode === "auto", status: "CHAT_TITLE_PREFIX_WAITING_FOR_CHAT_ID", component, runtime_ready: runtimeReady };
  }
  const renameResult = await evaluateInTarget(webSocketUrl, buildRenameConversationExpression(target.chat_id, component.title_prefix), timeoutMs).catch((error) => ({ ok: false, status: "CHAT_TITLE_PREFIX_RENAME_EVALUATION_FAILED", error: error instanceof Error ? error.message : String(error) }));
  const renameBlockedStatus = classifyChatTitlePrefixRenameBlockedStatus(renameResult);
  const desiredTitleFromRename = typeof (renameResult as { desired_title?: unknown }).desired_title === "string" ? (renameResult as { desired_title: string }).desired_title : null;
  const desiredTitle = desiredTitleFromRename ?? (mode === "prefix" && component.title_prefix ? buildPrefixedChatTitle(component.title_prefix, target.title) : null);
  const renameStatus = typeof (renameResult as { status?: unknown }).status === "string" ? (renameResult as { status: string }).status : null;
  if (mode === "auto" && (renameStatus === "CHAT_TITLE_PREFIX_AUTO_TITLE_PENDING" || renameStatus === "CHAT_TITLE_PREFIX_WAITING_FOR_FIRST_PROMPT")) {
    return { ok: true, status: renameStatus, component, rename: renameResult };
  }
  let effectiveRename = renameResult as Record<string, unknown>;
  let effectiveRenameStatus = renameStatus;
  if (!shouldRecordChatGptComponentChatToken(renameResult as { ok?: unknown })) {
    const uiFallback = desiredTitle
      ? await attemptChatGptSidebarUiRename(target, desiredTitle, Math.min(Math.max(timeoutMs, 5000), 20000))
      : { ok: false, status: "CHAT_TITLE_UI_RENAME_SKIPPED_DESIRED_TITLE_MISSING" };
    if (uiFallback.ok !== true) {
      return {
        ok: false,
        status: renameBlockedStatus,
        component,
        rename: renameResult,
        ui_fallback: uiFallback,
        registry: { ok: false, status: "CHAT_COMPONENT_TOKEN_NOT_RECORDED_RENAME_FAILED", chat_id: target.chat_id },
      };
    }
    effectiveRenameStatus = "CHAT_TITLE_RENAMED_VIA_UI";
    effectiveRename = { ...effectiveRename, ok: true, status: effectiveRenameStatus, desired_title: desiredTitle, ui_fallback: uiFallback };
  }
  const registry = await recordChatGptComponentChatToken(policy, {
    chat_id: target.chat_id,
    component_token: component.component_token,
    package_token: component.package_token,
    composer_name: component.composer_name,
    workspace_path: component.workspace_path,
    workspace_folder: component.workspace_folder,
    chat_stamp: component.chat_stamp,
    title_prefix: component.title_prefix,
    desired_title: desiredTitle,
    rename_status: effectiveRenameStatus,
  });

  return { ok: true, status: "CHAT_TITLE_PREFIX_APPLIED", component, rename: effectiveRename, registry };
}

async function maybeApplyChatTitlePrefixAfterPromptSend(policy: ConsolePolicy, workspacePath: string | undefined, mode: ChatTitleMode, target: OpenedChatGptTarget, timeoutMs: number): Promise<Record<string, unknown>> {
  if (mode === "auto") return { ok: true, status: "CHAT_TITLE_PREFIX_DEFERRED_UNTIL_ASSISTANT_SETTLED", chat_id: target.chat_id ?? null };
  const deadline = Date.now() + Math.min(Math.max(timeoutMs, 3000), 15000);
  const attempts: Array<Record<string, unknown>> = [];
  let last: Record<string, unknown> | null = null;

  while (Date.now() <= deadline) {
    last = await maybeApplyChatTitlePrefix(policy, workspacePath, mode, target, timeoutMs);
    attempts.push(compactChatTitleAttempt(last));
    if (!isChatTitlePrefixAutoTitlePending(last)) {
      return attempts.length === 1 ? last : { ...last, attempts };
    }
    await delay(500);
  }

  const fallback = last ?? { ok: false, status: "CHAT_TITLE_PREFIX_WAITING_FOR_FIRST_PROMPT" };
  return {
    ...fallback,
    attempts,
  };
}

function isChatTitlePrefixAutoTitlePending(value: unknown): boolean {
  const topLevel = value as { status?: unknown; rename?: unknown } | null;
  const rename = topLevel?.rename as { status?: unknown } | null | undefined;
  const status = typeof topLevel?.status === "string" ? topLevel.status : null;
  const renameStatus = typeof rename?.status === "string" ? rename.status : null;
  return status === "CHAT_TITLE_PREFIX_WAITING_FOR_FIRST_PROMPT" || status === "CHAT_TITLE_PREFIX_AUTO_TITLE_PENDING" || renameStatus === "CHAT_TITLE_PREFIX_WAITING_FOR_FIRST_PROMPT";
}

function isChatTitlePrefixEvaluationTimeout(value: unknown): boolean {
  const topLevel = value as { rename?: unknown } | null;
  const rename = topLevel?.rename as { status?: unknown; error?: unknown } | null | undefined;
  return rename?.status === "CHAT_TITLE_PREFIX_RENAME_EVALUATION_FAILED" && typeof rename.error === "string" && rename.error.includes("DevTools evaluation timed out");
}

function classifyChatTitlePrefixRenameBlockedStatus(value: unknown): string {
  const rename = value as { conversation_get_body_preview?: unknown; conversation_get_http_status?: unknown } | null;
  const preview = typeof rename?.conversation_get_body_preview === "string" ? rename.conversation_get_body_preview : "";
  const getStatus = typeof rename?.conversation_get_http_status === "number" ? rename.conversation_get_http_status : null;
  if (getStatus === 404 && preview.includes("conversation_deleted")) return "CHAT_TITLE_PREFIX_CHAT_DELETED";
  if (getStatus === 401 || getStatus === 403) return "CHAT_TITLE_PREFIX_AUTH_BLOCKED";
  return "CHAT_TITLE_PREFIX_RENAME_FAILED";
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

/*
function classifyChatTitlePrefixRenameBlockedStatus(value: unknown): string {
  const rename = value as { conversation_get_body_preview?: unknown; conversation_get_http_status?: unknown } | null;
  const preview = typeof rename?.conversation_get_body_preview === "string" ? rename.conversation_get_body_preview : "";
  const getStatus = typeof rename?.conversation_get_http_status === "number" ? rename.conversation_get_http_status : null;
  if (getStatus === 404 && preview.includes("conversation_deleted")) return "CHAT_TITLE_PREFIX_CHAT_DELETED";
  if (getStatus === 401 || getStatus === 403) return "CHAT_TITLE_PREFIX_AUTH_BLOCKED";
  return "CHAT_TITLE_PREFIX_RENAME_FAILED";
}

function buildRecoverableOpenDraftResult(
  opened: Record<string, unknown>,
  selected: OpenedChatGptTarget,
  input: z.infer<typeof chatOpenDraftInputSchema>,
  failedStep: string,
  stepResult: unknown,
  status: string,
): Record<string, unknown> {
  return {
    ...opened,
    ok: false,
    status,
    recoverable: true,
    failed_step: failedStep,
    selected,
    step_result: stepResult,
    draft_length: input.draftText.length,
    will_submit: input.autoSubmit,
    submitted: false,
    recovery: {
      reason: "CHATGPT_TARGET_OPENED_BUT_RUNTIME_STEP_FAILED",
      next_tool: "write.browser.session.input.draft",
      expected_target_id: selected.id ?? null,
      allow_overwrite: input.allowOverwrite,
      auto_submit: input.autoSubmit,
      confirm_draft: true,
      confirm_submit: input.autoSubmit,
      timeout_ms: Math.min(Math.max(input.timeoutMs * 2, 3000), 10000),
    },
    policy: buildChatOpenDraftPolicy(),
  };
}

function classifyChatTitlePrefixRenameBlockedStatus(value: unknown): string {
  const rename = value as { conversation_get_body_preview?: unknown; conversation_get_http_status?: unknown } | null;
  const preview = typeof rename?.conversation_get_body_preview === "string" ? rename.conversation_get_body_preview : "";
  const getStatus = typeof rename?.conversation_get_http_status === "number" ? rename.conversation_get_http_status : null;
  if (getStatus === 404 && preview.includes("conversation_deleted")) return "CHAT_TITLE_PREFIX_CHAT_DELETED";
  if (getStatus === 401 || getStatus === 403) return "CHAT_TITLE_PREFIX_AUTH_BLOCKED";
  return "CHAT_TITLE_PREFIX_RENAME_FAILED";
}

*/
function compactChatTitleAttempt(value: Record<string, unknown>): Record<string, unknown> {
  const rename = value.rename as { status?: unknown; current_title?: unknown; desired_title?: unknown; http_status?: unknown } | undefined;
  return { ok: value.ok, status: value.status, rename_status: rename?.status, current_title: rename?.current_title, desired_title: rename?.desired_title, http_status: rename?.http_status };
}

function normalizeChatGptUrl(rawUrl: string): string {
  const url = new URL(rawUrl);
  if (!url.hash.startsWith("#settings/")) url.hash = "";
  url.username = "";
  url.password = "";
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Error("Only http and https ChatGPT URLs are allowed.");
  if (host !== "chatgpt.com" && !host.endsWith(".chatgpt.com") && host !== "chat.openai.com") throw new Error(`Only ChatGPT URLs are allowed: ${url.origin}`);
  if (host === "chat.openai.com") url.hostname = "chatgpt.com";
  return url.toString();
}

function normalizeTarget(port: number, target: BrowserDebugTarget): OpenedChatGptTarget | null {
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

function isChatGptHomeUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    return isChatGptUrl(rawUrl) && (url.pathname === "/" || url.pathname === "") && !extractChatGptChatId(rawUrl) && !isChatGptSettingsSurfaceUrl(rawUrl);
  } catch {
    return false;
  }
}

async function collectChatGptTabInventory(ports: number[], timeoutMs: number): Promise<Record<string, unknown>> {
  const attempts: Array<Record<string, unknown>> = [];
  const targets: OpenedChatGptTarget[] = [];
  for (const port of [...new Set(ports)]) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", timeoutMs);
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      const normalized = (Array.isArray(list) ? list : []).map((target) => normalizeTarget(port, target)).filter((target): target is OpenedChatGptTarget => target !== null);
      targets.push(...normalized);
      attempts.push({ port, ok: true, target_count: normalized.length });
    } catch (error) {
      attempts.push({ port, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const emptyHomeTargets = targets.filter((target) => isChatGptHomeUrl(target.url ?? ""));
  const byChatId = new Map<string, OpenedChatGptTarget[]>();
  for (const target of targets) {
    if (!target.chat_id) continue;
    const current = byChatId.get(target.chat_id) ?? [];
    current.push(target);
    byChatId.set(target.chat_id, current);
  }
  const duplicateChatIds = [...byChatId.entries()]
    .filter(([, items]) => items.length > 1)
    .map(([chatId, items]) => ({ chat_id: chatId, count: items.length, targets: items.map(compactChatGptTarget) }));
  return {
    ports: [...new Set(ports)],
    attempts,
    total_chatgpt_targets: targets.length,
    empty_home_count: emptyHomeTargets.length,
    chat_target_count: targets.filter((target) => Boolean(target.chat_id)).length,
    unique_chat_id_count: byChatId.size,
    duplicate_chat_id_count: duplicateChatIds.length,
    duplicate_chat_ids: duplicateChatIds,
    empty_home_targets: emptyHomeTargets,
    targets: targets.map(compactChatGptTarget),
  };
}

async function findReusableChatGptTarget(ports: number[], targetUrl: string, timeoutMs: number, options: ChatGptReuseOptions = {}): Promise<OpenedChatGptTarget | null> {
  const targetChatId = extractChatGptChatId(targetUrl);
  if (targetChatId) return findBestChatGptTargetForChatId(ports, targetChatId, timeoutMs);
  if (!isChatGptHomeUrl(targetUrl)) return null;
  const candidates: OpenedChatGptTarget[] = [];
  for (const port of [...new Set(ports)]) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", timeoutMs);
      const targets = JSON.parse(raw) as BrowserDebugTarget[];
      for (const target of Array.isArray(targets) ? targets : []) {
        const normalized = normalizeTarget(port, target);
        if (normalized && isChatGptHomeUrl(normalized.url ?? "") && normalized.web_socket_debugger_url) candidates.push(normalized);
      }
    } catch {
      continue;
    }
  }
  candidates.sort((left, right) => String(right.id ?? "").localeCompare(String(left.id ?? "")));
  if (options.requireEmptyHomeComposer !== true) return candidates[0] ?? null;
  return await findFirstEmptyComposerHomeTarget(candidates, timeoutMs, options);
}

async function findFirstEmptyComposerHomeTarget(candidates: OpenedChatGptTarget[], timeoutMs: number, options: ChatGptReuseOptions): Promise<OpenedChatGptTarget | null> {
  for (const candidate of candidates) {
    const webSocketUrl = candidate.web_socket_debugger_url ?? candidate.webSocketDebuggerUrl ?? null;
    if (!webSocketUrl) {
      options.skippedTargets?.push({ target: compactChatGptTarget(candidate), status: "REUSABLE_HOME_TARGET_SKIPPED_NO_WEBSOCKET" });
      continue;
    }
    const composer = await safeEvaluateInTarget(webSocketUrl, buildComposerTextProbeExpression(), Math.min(timeoutMs, 1000), "COMPOSER_TEXT_PROBE_FAILED");
    const composerRecord = typeof composer === "object" && composer !== null ? composer as { textLength?: unknown } : null;
    const textLength = typeof composerRecord?.textLength === "number" ? composerRecord.textLength : null;
    if (textLength === null || textLength > 0) {
      options.skippedTargets?.push({ target: compactChatGptTarget(candidate), status: "REUSABLE_HOME_TARGET_COMPOSER_NOT_EMPTY", composer });
      continue;
    }
    return candidate;
  }
  return null;
}

function isChatGptSettingsSurfaceUrl(rawUrl: string | null | undefined): boolean {
  if (!rawUrl) return false;
  try {
    const url = new URL(rawUrl);
    const marker = `${url.pathname}${url.hash}${url.search}`.toLowerCase();
    return marker.includes("settings") || marker.includes("connectors");
  } catch {
    const marker = String(rawUrl).toLowerCase();
    return marker.includes("settings") || marker.includes("connectors");
  }
}

function isChatGptPluginSettingsUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (!isChatGptUrl(rawUrl)) return false;
    return /^#settings\/Plugins\/plugin_[A-Za-z0-9_-]+(?:[/?].*)?$/u.test(url.hash);
  } catch {
    return false;
  }
}

function compactChatGptTarget(target: OpenedChatGptTarget): Record<string, unknown> {
  return {
    port: target.port,
    id: target.id ?? null,
    type: target.type ?? null,
    title: target.title ?? null,
    url: target.url ?? null,
    chat_id: target.chat_id ?? null,
    has_web_socket_debugger_url: Boolean(target.web_socket_debugger_url ?? target.webSocketDebuggerUrl),
  };
}

async function inspectCloseSafety(target: OpenedChatGptTarget, timeoutMs: number): Promise<Record<string, unknown>> {
  if (!target.id) return { ok: false, status: "TARGET_ID_MISSING" };
  if (!isChatGptHomeUrl(target.url ?? "")) return { ok: false, status: "TARGET_NOT_EMPTY_HOME", url: target.url ?? null };
  const activity = await inspectTargetActivity(target, timeoutMs);
  if (activity.protected === true) return { ok: false, status: "ACTIVE_BROWSER_TAB_PROTECTED", activity };
  if (isSafeRootTargetWithoutComposerProbe(target)) return { ok: true, status: "EMPTY_ROOT_TARGET_SAFE_TO_CLOSE_WITHOUT_COMPOSER_PROBE", root_target: true };
  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) return { ok: false, status: "NEED_DEVTOOLS_WEBSOCKET" };
  const composer = await safeEvaluateInTarget(webSocketUrl, buildComposerTextProbeExpression(), Math.min(timeoutMs, 1000), "COMPOSER_TEXT_PROBE_FAILED");
  const composerRecord = typeof composer === "object" && composer !== null ? composer as { textLength?: unknown } : null;
  const textLength = typeof composerRecord?.textLength === "number" ? composerRecord.textLength : null;
  if (textLength === null) return { ok: false, status: "COMPOSER_TEXT_PROBE_INCONCLUSIVE", composer };
  if (textLength > 0) return { ok: false, status: "COMPOSER_NOT_EMPTY", composer };
  return { ok: true, status: "EMPTY_HOME_TARGET_SAFE_TO_CLOSE", composer };
}

async function inspectTargetActivity(target: OpenedChatGptTarget, timeoutMs: number): Promise<Record<string, unknown>> {
  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) return { ok: false, status: "ACTIVE_TAB_GUARD_WEBSOCKET_MISSING", protected: true };
  const result = await safeEvaluateInTarget(
    webSocketUrl,
    `(() => ({ ok: true, visibility_state: document.visibilityState, has_focus: document.hasFocus(), hidden: document.hidden, href: location.href }))()`,
    Math.min(timeoutMs, 1000),
    "ACTIVE_TAB_GUARD_EVALUATION_FAILED",
  );
  const record = asRecord(result);
  if (!record || record.ok !== true) return { ok: false, status: "ACTIVE_TAB_GUARD_INCONCLUSIVE", protected: true, probe: result };
  const visible = record.visibility_state === "visible" || record.hidden === false;
  const focused = record.has_focus === true;
  return {
    ok: true,
    status: focused ? "ACTIVE_BROWSER_TAB_PROTECTED" : "BACKGROUND_BROWSER_TAB_CLOSABLE",
    protected: focused,
    visibility_state: record.visibility_state ?? null,
    has_focus: focused,
    hidden: record.hidden ?? null,
  };
}

function isSafeRootTargetWithoutComposerProbe(target: OpenedChatGptTarget): boolean {
  if (target.chat_id) return false;
  if (target.type !== "page") return false;
  const title = String(target.title ?? "").trim();
  if (title.length > 0 && title !== "ChatGPT") return false;
  try {
    const url = new URL(target.url ?? "");
    if (!isChatGptUrl(url.toString())) return false;
    if (url.pathname !== "/" && url.pathname !== "") return false;
    if (extractChatGptChatId(url.toString())) return false;
    return url.hash === "" || url.hash.startsWith("#settings/");
  } catch {
    return false;
  }
}

function buildComposerTextProbeExpression(): string {
  return `(() => { const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', '[data-testid="prompt-textarea"]', 'div[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]', '.ProseMirror', 'main form textarea', 'main form [contenteditable="true"]']; const candidates = selectors.map((selector) => document.querySelector(selector)).filter(Boolean); const readText = (node) => String(('value' in node ? node.value : node.innerText || node.textContent || '') || ''); const texts = candidates.map(readText).map((text) => text.trim()).filter((text) => text.length > 0); return { ok: true, status: texts.length > 0 ? 'COMPOSER_TEXT_PRESENT' : 'COMPOSER_TEXT_EMPTY', candidateCount: candidates.length, textLength: texts.join('\\n').length, href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function buildInputSnapshotExpression(): string {
  return `(() => { const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const candidates = selectors.map((selector) => document.querySelector(selector)).filter(Boolean); const editable = (node) => node instanceof HTMLTextAreaElement || node.getAttribute('contenteditable') === 'true' || node.classList.contains('ProseMirror'); let target = candidates.find(editable); if (target && !editable(target) && target.querySelector) target = target.querySelector('textarea, [contenteditable="true"], .ProseMirror'); const readText = (node) => String(('value' in node ? node.value : node.innerText || node.textContent || '') || ''); const text = target ? readText(target).trim() : ''; return { ok: Boolean(target), status: target ? (text.length > 0 ? 'INPUT_TEXT_PRESENT' : 'INPUT_TEXT_EMPTY') : 'INPUT_NOT_FOUND', candidateCount: candidates.length, textLength: text.length, text, targetTag: target ? target.tagName : null, targetClass: target ? String(target.className || '') : null, activeTag: document.activeElement ? document.activeElement.tagName : null, href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function redactInputSnapshot(snapshot: unknown, draftHash: string | null): Record<string, unknown> {
  const value = typeof snapshot === "object" && snapshot !== null ? snapshot as Record<string, unknown> : { raw: snapshot };
  const { text: _text, ...rest } = value;
  return { ...rest, text_redacted: true, draft_hash: draftHash };
}

function createDevToolsTarget(port: number, url: string, timeoutMs: number): Promise<BrowserDebugTarget> {
  return devToolsTextRequest(port, `/json/new?${encodeURIComponent(url)}`, "PUT", timeoutMs).then((raw) => JSON.parse(raw) as BrowserDebugTarget);
}

async function activateDevToolsTarget(port: number, targetId: string, timeoutMs: number): Promise<void> {
  await devToolsTextRequest(port, `/json/activate/${encodeURIComponent(targetId)}`, "GET", timeoutMs);
}

function closeDevToolsTarget(port: number, targetId: string, timeoutMs: number): Promise<string> {
  return devToolsTextRequest(port, `/json/close/${encodeURIComponent(targetId)}`, "GET", timeoutMs);
}

async function resolveChatGptDocumentTarget(port: number, targetId: string, timeoutMs: number): Promise<OpenedChatGptTarget | null> {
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

async function resolveChatGptDocumentTargetWithChatId(port: number, targetId: string, timeoutMs: number): Promise<OpenedChatGptTarget | null> {
  const deadline = Date.now() + Math.min(timeoutMs, 30000);
  let last: OpenedChatGptTarget | null = null;
  while (Date.now() <= deadline) {
    const current = await resolveChatGptDocumentTarget(port, targetId, Math.min(timeoutMs, 1000));
    if (current) {
      last = current;
      if (current.chat_id) return current;
      const webSocketUrl = current.web_socket_debugger_url ?? current.webSocketDebuggerUrl ?? null;
      if (typeof webSocketUrl === "string" && webSocketUrl !== "") {
        const runtime = await safeEvaluateInTarget(webSocketUrl, buildRuntimeChatIdProbeExpression(""), Math.min(timeoutMs, 1000), "RUNTIME_CHAT_ID_PROBE_EVALUATION_FAILED");
        const runtimeState = typeof runtime === "object" && runtime !== null ? runtime as Record<string, unknown> : null;
        const runtimeChatId = typeof runtimeState?.current_chat_id === "string" && runtimeState.current_chat_id !== "" ? runtimeState.current_chat_id : null;
        const runtimeHref = typeof runtimeState?.href === "string" && runtimeState.href !== "" ? runtimeState.href : null;
        if (runtimeChatId !== null || (runtimeHref !== null && extractChatGptChatId(runtimeHref) !== null)) {
          return { ...current, runtime_href: runtimeHref, runtime_chat_id: runtimeChatId ?? (runtimeHref !== null ? extractChatGptChatId(runtimeHref) : null) };
        }
      }
    }
    await delay(150);
  }
  return last;
}

async function openChatGptTargetForChatId(ports: number[], chatId: string, timeoutMs: number): Promise<OpenedChatGptTarget | null> {
  for (const port of [...new Set(ports)]) {
    try {
      const created = await createDevToolsTarget(port, `https://chatgpt.com/c/${encodeURIComponent(chatId)}`, timeoutMs);
      if (!created.id) continue;
      const opened = await resolveChatGptDocumentTargetWithChatId(port, created.id, timeoutMs);
      if (opened && (opened.chat_id === chatId || opened.runtime_chat_id === chatId)) return opened;
    } catch {
      continue;
    }
  }
  return null;
}

async function findBestChatGptTargetForChatId(ports: number[], chatId: string, timeoutMs: number): Promise<OpenedChatGptTarget | null> {
  const matches: OpenedChatGptTarget[] = [];
  for (const port of [...new Set(ports)]) {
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
  matches.sort((left, right) => scoreChatGptRenameTarget(right) - scoreChatGptRenameTarget(left));
  return matches[0] ?? null;
}

function scoreChatGptRenameTarget(target: OpenedChatGptTarget): number {
  const rawUrl = target.url ?? "";
  let score = 0;
  try {
    const url = new URL(rawUrl);
    if (url.searchParams.has("mweb_fallback")) score += 200;
    if (url.hostname.toLowerCase() === "chatgpt.com") score += 20;
    if (url.pathname.startsWith("/c/")) score += 10;
    if (target.title && target.title !== "ChatGPT") score += 5;
  } catch {
    return score;
  }
  return score;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function findDevToolsTargetById(ports: number[], targetId: string, timeoutMs: number): Promise<OpenedChatGptTarget | null> {
  for (const port of [...new Set(ports)]) {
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

async function resolveRuntimeDocumentReady(webSocketUrl: string, timeoutMs: number): Promise<unknown> {
  const deadline = Date.now() + Math.min(timeoutMs, 5000);
  let last: unknown = null;
  while (Date.now() <= deadline) {
    last = await safeEvaluateInTarget(webSocketUrl, buildRuntimeDocumentProbeExpression(), Math.min(timeoutMs, 1000), "RUNTIME_DOCUMENT_EVALUATION_FAILED");
    if (Boolean((last as { ok?: unknown }).ok)) return last;
    await delay(100);
  }
  return last ?? { ok: false, status: "RUNTIME_DOCUMENT_UNKNOWN" };
}

async function ensureChatGptRuntimeDocument(target: OpenedChatGptTarget, targetUrl: string, timeoutMs: number): Promise<{ ok: boolean; status: string; target: OpenedChatGptTarget; runtime: unknown; navigation?: Record<string, unknown> }> {
  const webSocketUrl = target.web_socket_debugger_url ?? target.webSocketDebuggerUrl ?? null;
  if (!webSocketUrl) {
    return { ok: false, status: "CHATGPT_RUNTIME_WEBSOCKET_MISSING", target, runtime: null };
  }

  const runtimeTimeoutMs = Math.min(Math.max(timeoutMs, 5000), 10000);
  let runtime = await resolveRuntimeDocumentReady(webSocketUrl, runtimeTimeoutMs);
  if (Boolean((runtime as { ok?: unknown }).ok)) {
    return { ok: true, status: "CHATGPT_RUNTIME_DOCUMENT_READY", target, runtime };
  }

  const runtimeRecord = asRecord(runtime);
  const href = stringOrNull(runtimeRecord?.href);
  if (href !== "about:blank") {
    return { ok: false, status: "CHATGPT_RUNTIME_WRONG_SURFACE", target, runtime };
  }

  const navigation = await safeSendDevToolsCommand(webSocketUrl, "Page.navigate", { url: targetUrl }, runtimeTimeoutMs, "CHATGPT_RUNTIME_NAVIGATION_FAILED");
  if (navigation.ok !== true) {
    return { ok: false, status: "CHATGPT_RUNTIME_NAVIGATION_FAILED", target, runtime, navigation };
  }

  runtime = await resolveRuntimeDocumentReady(webSocketUrl, runtimeTimeoutMs);
  const refreshed = target.id ? await resolveChatGptDocumentTarget(target.port, target.id, runtimeTimeoutMs) ?? target : target;
  if (!Boolean((runtime as { ok?: unknown }).ok)) {
    return { ok: false, status: "CHATGPT_RUNTIME_NAVIGATION_NOT_READY", target: refreshed, runtime, navigation };
  }

  return { ok: true, status: "CHATGPT_RUNTIME_DOCUMENT_RECOVERED", target: refreshed, runtime, navigation };
}

function buildRuntimeDocumentProbeExpression(): string {
  return `(() => { const host = location.hostname.toLowerCase(); const ready = document.readyState === 'interactive' || document.readyState === 'complete'; const chatgpt = host === 'chatgpt.com' || host.endsWith('.chatgpt.com') || host === 'chat.openai.com'; return { ok: chatgpt && ready && location.href !== 'about:blank', status: chatgpt && ready ? 'RUNTIME_DOCUMENT_READY' : 'RUNTIME_DOCUMENT_NOT_READY', host, href: location.href, readyState: document.readyState, title: document.title }; })()`;
}

function buildComposerProbeExpression(): string {
  return `(() => { const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', '[data-testid="prompt-textarea"]', 'div[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]', '.ProseMirror', 'main form textarea', 'main form [contenteditable="true"]']; const target = selectors.map((selector) => document.querySelector(selector)).find(Boolean); return { ok: Boolean(target), status: target ? 'COMPOSER_READY' : 'COMPOSER_NOT_READY', readyState: document.readyState, href: location.href, title: document.title }; })()`;
}

function buildComposerPreflightExpression(): string {
  return `(() => { const composerSelectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const sendSelectors = ['button[data-testid="send-button"]', 'button[data-testid="composer-submit-button"]', 'button[data-testid*="send" i]', 'button[data-testid*="submit" i]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="send" i]', 'button[aria-label*="submit" i]', '#composer-submit-button', 'form button[type="submit"]']; const readText = (node) => String(('value' in node ? node.value : node.innerText || node.textContent || '') || ''); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const composerCandidates = composerSelectors.map((selector) => document.querySelector(selector)).filter(Boolean); let composerNode = composerCandidates.find((node) => node instanceof HTMLTextAreaElement || node.getAttribute('contenteditable') === 'true' || node.classList.contains('ProseMirror')); if (composerNode && !(composerNode instanceof HTMLTextAreaElement) && composerNode.getAttribute('contenteditable') !== 'true' && composerNode.querySelector) composerNode = composerNode.querySelector('textarea, [contenteditable="true"], .ProseMirror'); const composerContainer = composerNode ? (composerNode.closest('form') || composerNode.closest('[data-testid*=composer], [class*=composer], main') || document) : document; const explicitSendNode = sendSelectors.map((selector) => document.querySelector(selector)).filter(Boolean).find(visible) || null; const nearbyButtons = Array.from((composerContainer || document).querySelectorAll('button')).filter((node) => visible(node)); const enabledNearbyButtons = nearbyButtons.filter((node) => !node.disabled && node.getAttribute('aria-disabled') !== 'true'); const sendNode = explicitSendNode || enabledNearbyButtons.find((node) => { const label = String(node.getAttribute('aria-label') || node.getAttribute('title') || node.getAttribute('data-testid') || node.innerText || node.textContent || '').toLowerCase(); if (label.includes('send') || label.includes('submit') || label.includes('arrow')) return true; const svgCount = node.querySelectorAll('svg').length; const text = String(node.innerText || node.textContent || '').trim(); return svgCount > 0 && text.length <= 40; }) || null; const composerRect = composerNode && composerNode.getBoundingClientRect ? composerNode.getBoundingClientRect() : null; const sendRect = sendNode && sendNode.getBoundingClientRect ? sendNode.getBoundingClientRect() : null; const intersects = (a, b) => a && b && a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top; const viewportArea = Math.max(1, window.innerWidth * window.innerHeight); const blockers = Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [data-radix-popper-content-wrapper], [data-headlessui-state], .fixed, .absolute')).filter((node) => visible(node)).map((node) => { const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); const z = Number.parseInt(style.zIndex || '0', 10) || 0; const area = rect.width * rect.height; const coversComposer = Boolean(intersects(rect, composerRect) || intersects(rect, sendRect)); const modal = node.getAttribute('aria-modal') === 'true' || node.getAttribute('role') === 'dialog'; const pointerEvents = String(style.pointerEvents || '').toLowerCase(); const passThrough = pointerEvents === 'none'; const highLayer = (style.position === 'fixed' || style.position === 'absolute') && z >= 20 && area > 5000 && !passThrough; return { node, rect, style, z, area, coversComposer, modal, highLayer }; }).filter((item) => item.coversComposer || (item.node.getAttribute('aria-modal') === 'true' && item.area > viewportArea * 0.15)).sort((a, b) => (b.modal === a.modal ? b.z - a.z : (b.modal ? 1 : -1))); const blocker = blockers[0] || null; const sendDisabled = sendNode ? Boolean(sendNode.disabled) || sendNode.getAttribute('aria-disabled') === 'true' : true; const composerText = composerNode ? readText(composerNode).trim() : ''; const overlayText = blocker ? String(blocker.node.innerText || blocker.node.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 300) : ''; const messageNodes = Array.from(document.querySelectorAll('[data-message-author-role]')).filter(visible); const userMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'user'); const assistantMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'assistant'); const visibleTextSample = String(document.body?.innerText || document.documentElement?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 300); const overlay = blocker ? { present: true, role: blocker.node.getAttribute('role'), ariaModal: blocker.node.getAttribute('aria-modal'), zIndex: blocker.z, coversComposer: blocker.coversComposer, textSample: overlayText, tag: blocker.node.tagName, className: String(blocker.node.className || '').slice(0, 200) } : { present: false }; const composer = { found: Boolean(composerNode), visible: Boolean(composerNode && visible(composerNode)), textLength: composerText.length, candidateCount: composerCandidates.length, active: document.activeElement === composerNode }; const sendControl = { found: Boolean(sendNode), enabled: Boolean(sendNode && !sendDisabled), disabled: sendDisabled }; const messageCounts = { message_count: messageNodes.length, user_message_count: userMessages.length, assistant_message_count: assistantMessages.length }; const ok = composer.found && composer.visible && sendControl.found && sendControl.enabled && overlay.present !== true; return { ok, status: ok ? 'COMPOSER_PREFLIGHT_READY' : (overlay.present ? 'COMPOSER_PREFLIGHT_BLOCKED_OVERLAY' : 'COMPOSER_PREFLIGHT_NOT_READY'), composer, sendControl, overlay, href: location.href, title: document.title, visible_text_sample: visibleTextSample, message_count: messageCounts.message_count, user_message_count: messageCounts.user_message_count, assistant_message_count: messageCounts.assistant_message_count, readyState: document.readyState }; })()`;
}

function buildDraftExpression(draftText: string, allowOverwrite: boolean): string {
  const textLiteral = JSON.stringify(draftText);
  const blockOverwrite = allowOverwrite ? "false" : "true";
  return `(() => { const draft = ${textLiteral}; const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', 'textarea', '.ProseMirror[contenteditable="true"]', 'div[contenteditable="true"][role="textbox"]', 'main form textarea', 'main form [contenteditable="true"]', '[data-testid="prompt-textarea"]']; const candidates = selectors.map((selector) => document.querySelector(selector)).filter(Boolean); const editable = (node) => node instanceof HTMLTextAreaElement || node.getAttribute('contenteditable') === 'true' || node.classList.contains('ProseMirror'); let target = candidates.find(editable); if (target && !editable(target) && target.querySelector) target = target.querySelector('textarea, [contenteditable="true"], .ProseMirror'); if (!target) return { ok: false, status: 'COMPOSER_NOT_READY', candidateCount: candidates.length, readyState: document.readyState, href: location.href, title: document.title }; const readText = (node) => String(('value' in node ? node.value : node.innerText || node.textContent || '') || ''); const normalize = (value) => String(value || '').split(String.fromCharCode(13, 10)).join(String.fromCharCode(10)).split(String.fromCharCode(13)).join(String.fromCharCode(10)); const before = readText(target).trim(); if (before.length > 0 && ${blockOverwrite}) return { ok: false, status: 'COMPOSER_NOT_EMPTY', existingLength: before.length, readyState: document.readyState, href: location.href, title: document.title }; const fire = (node, type, init = {}) => node.dispatchEvent(new Event(type, { bubbles: true, cancelable: true, ...init })); const fireInput = (node, type, inputType, data) => node.dispatchEvent(new InputEvent(type, { bubbles: true, cancelable: true, inputType, data })); target.focus(); if (target instanceof HTMLTextAreaElement) { const descriptor = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value'); if (descriptor && descriptor.set) descriptor.set.call(target, draft); else target.value = draft; fireInput(target, 'beforeinput', 'insertText', draft); fireInput(target, 'input', 'insertText', draft); fire(target, 'change'); } else { const selection = window.getSelection(); const range = document.createRange(); range.selectNodeContents(target); selection.removeAllRanges(); selection.addRange(range); document.execCommand('delete', false); const inserted = document.execCommand('insertText', false, draft); if (!inserted || normalize(readText(target)).trim() !== normalize(draft).trim()) { target.textContent = draft; fireInput(target, 'beforeinput', 'insertFromPaste', draft); fireInput(target, 'input', 'insertFromPaste', draft); fire(target, 'keyup'); fire(target, 'change'); } } const active = document.activeElement; const after = readText(target); const activeText = active ? readText(active) : ''; const applied = normalize(after).trim() === normalize(draft).trim() || normalize(activeText).trim() === normalize(draft).trim(); return { ok: applied, status: applied ? 'DRAFT_SET' : 'DRAFT_WRITE_NOT_APPLIED', draftLength: draft.length, existingLength: before.length, afterLength: after.length, activeLength: activeText.length, targetTag: target.tagName, targetClass: String(target.className || ''), activeTag: active ? active.tagName : null, readyState: document.readyState, href: location.href, title: document.title }; })()`;
}

async function resolvePostSubmitState(webSocketUrl: string, timeoutMs: number): Promise<Record<string, unknown>> {
  const deadline = Date.now() + Math.min(timeoutMs, 5000);
  let last: Record<string, unknown> | null = null;
  while (Date.now() <= deadline) {
    const value = await safeEvaluateInTarget(webSocketUrl, buildPostSubmitProbeExpression(), Math.min(timeoutMs, 1000), "POST_SUBMIT_PROBE_EVALUATION_FAILED");
    const state = typeof value === "object" && value !== null ? value as Record<string, unknown> : { ok: false, status: "POST_SUBMIT_PROBE_INVALID", value };
    last = state;
    if (state.submitted === true) return state;
    await delay(150);
  }

  return last ?? { ok: false, status: "POST_SUBMIT_UNKNOWN", submitted: false };
}

function buildPostSubmitProbeExpression(): string {
  return `(() => { const selectors = ['textarea[data-testid="prompt-textarea"]', '#prompt-textarea', '[data-testid="prompt-textarea"]', 'div[contenteditable="true"][role="textbox"]', 'div[contenteditable="true"]', '.ProseMirror', 'main form textarea', 'main form [contenteditable="true"]']; const candidates = selectors.map((selector) => document.querySelector(selector)).filter(Boolean); const readText = (node) => String(('value' in node ? node.value : node.innerText || node.textContent || '') || ''); const text = candidates.map(readText).join(String.fromCharCode(10)).trim(); const pageTextRaw = String(document.body?.innerText || document.documentElement?.innerText || ''); const pageText = pageTextRaw.toLowerCase(); const temporaryChat = pageText.includes('temporary chat') || pageText.includes('temporary') && pageText.includes('chat'); const pathParts = location.pathname.split('/').filter(Boolean); const chatIndex = pathParts.findIndex((part) => part === 'c' || part === 'chat'); const locationChatId = chatIndex >= 0 ? (pathParts[chatIndex + 1] || '') : ''; const runtimeChatId = locationChatId; const busy = Boolean(document.querySelector('[data-testid="stop-button"], button[aria-label="Stop generating"], button[aria-label="Stop streaming"]')); const root = !locationChatId && (location.pathname === '/' || location.pathname === ''); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none' && style.opacity !== '0'; }; const messageNodes = Array.from(document.querySelectorAll('[data-message-author-role]')).filter(visible); const userMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'user'); const assistantMessages = messageNodes.filter((node) => node.getAttribute('data-message-author-role') === 'assistant'); const messageCount = messageNodes.length; const userMessageCount = userMessages.length; const assistantMessageCount = assistantMessages.length; const hasLocationChatId = Boolean(locationChatId); const hasRuntimeChatId = Boolean(runtimeChatId); const hasUserMessage = userMessageCount > 0; const hasAssistantMessage = assistantMessageCount > 0; const submitted = hasLocationChatId || hasRuntimeChatId || hasUserMessage || hasAssistantMessage; const emptyRootAfterClick = root && text.length === 0 && messageCount === 0; const status = submitted ? 'POST_SUBMIT_CONFIRMED' : (emptyRootAfterClick ? 'POST_SUBMIT_ROOT_EMPTY_NO_CHAT_ID' : 'POST_SUBMIT_NOT_CONFIRMED'); return { ok: true, status, submitted, chat_id: runtimeChatId || locationChatId || null, location_chat_id: locationChatId || null, runtime_chat_id: runtimeChatId || null, composer_text_length: text.length, busy, root, temporary_chat: temporaryChat, message_count: messageCount, user_message_count: userMessageCount, assistant_message_count: assistantMessageCount, empty_root_after_click: emptyRootAfterClick, href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function isChatGptRootUrl(value: string): boolean {
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    return (host === "chatgpt.com" || host.endsWith(".chatgpt.com") || host === "chat.openai.com") && (url.pathname === "/" || url.pathname === "");
  } catch {
    return false;
  }
}

async function resolveRuntimeChatIdReady(webSocketUrl: string, expectedChatId: string, timeoutMs: number): Promise<unknown> {
  const deadline = Date.now() + Math.min(timeoutMs, 10000);
  let last: unknown = null;
  while (Date.now() <= deadline) {
    last = await evaluateInTarget(webSocketUrl, buildRuntimeChatIdProbeExpression(expectedChatId), Math.min(timeoutMs, 1000));
    if (Boolean((last as { ok?: unknown }).ok)) return last;
    await delay(150);
  }
  return last ?? { ok: false, status: "RUNTIME_CHAT_ID_UNKNOWN" };
}

function buildRuntimeChatIdProbeExpression(expectedChatId: string): string {
  const expected = JSON.stringify(expectedChatId);
  return `(() => { const expectedChatId = ${expected}; const parts = location.pathname.split('/').filter(Boolean); const index = parts.findIndex((part) => part === 'c' || part === 'chat'); const currentChatId = index >= 0 && parts[index + 1] ? parts[index + 1] : ''; const ready = currentChatId === expectedChatId; return { ok: ready, status: ready ? 'RUNTIME_CHAT_ID_READY' : 'RUNTIME_CHAT_ID_WAITING', expected_chat_id: expectedChatId, current_chat_id: currentChatId || null, href: location.href, readyState: document.readyState, title: document.title }; })()`;
}

async function tryDeleteConversationViaAuthenticatedTarget(
  ports: number[],
  preferredTarget: OpenedChatGptTarget | null,
  chatId: string,
  closeTarget: boolean,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const candidates: OpenedChatGptTarget[] = [];
  for (const port of [...new Set(ports)]) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", Math.min(timeoutMs, 5000));
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      for (const target of Array.isArray(list) ? list : []) {
        const normalized = normalizeTarget(port, target);
        const webSocketUrl = normalized?.web_socket_debugger_url ?? normalized?.webSocketDebuggerUrl ?? null;
        if (normalized && webSocketUrl && typeof normalized.url === "string" && normalized.url.startsWith("https://chatgpt.com")) {
          candidates.push(normalized);
        }
      }
    } catch {
      continue;
    }
  }

  const preferredId = preferredTarget?.id ?? null;
  candidates.sort((left, right) => {
    const leftPreferred = preferredId && left.id === preferredId ? 1 : 0;
    const rightPreferred = preferredId && right.id === preferredId ? 1 : 0;
    if (leftPreferred !== rightPreferred) return rightPreferred - leftPreferred;
    const leftSettings = isChatGptSettingsSurfaceUrl(left.url) ? 1 : 0;
    const rightSettings = isChatGptSettingsSurfaceUrl(right.url) ? 1 : 0;
    if (leftSettings !== rightSettings) return rightSettings - leftSettings;
    return 0;
  });

  const seen = new Set<string>();
  const attempts: Array<Record<string, unknown>> = [];
  for (const candidate of candidates.slice(0, 8)) {
    const targetId = candidate.id ?? "";
    if (!targetId || seen.has(targetId)) continue;
    seen.add(targetId);
    const webSocketUrl = candidate.web_socket_debugger_url ?? candidate.webSocketDebuggerUrl ?? null;
    if (!webSocketUrl) continue;

    const result = await safeEvaluateInTarget(
      webSocketUrl,
      buildAuthenticatedDeleteConversationExpression(chatId, closeTarget),
      Math.min(timeoutMs, 10000),
      "CHAT_DELETE_AUTH_TARGET_EVALUATION_FAILED",
    );
    const record = result as {
      ok?: unknown;
      status?: unknown;
      auth_session_http_status?: unknown;
      patch_http_status?: unknown;
      auth_token_present?: unknown;
    };
    attempts.push({
      target_id: targetId,
      chat_id: candidate.chat_id ?? null,
      settings_surface: isChatGptSettingsSurfaceUrl(candidate.url),
      ok: record.ok === true,
      status: record.status ?? null,
      auth_session_http_status: record.auth_session_http_status ?? null,
      patch_http_status: record.patch_http_status ?? null,
      auth_token_present: record.auth_token_present === true,
    });
    if (record.ok === true) {
      return { ...record, auth_target_id: targetId, attempts };
    }
  }

  return {
    ok: false,
    status: "CHAT_DELETE_AUTHENTICATED_TARGET_UNAVAILABLE",
    attempts,
  };
}

export async function readChatGptConversationLifecycle(input: { ports: number[]; expectedChatId: string; timeoutMs: number }): Promise<Record<string, unknown>> {
  const expression = buildReadConversationExpression(input.expectedChatId);
  const attempts: Array<Record<string, unknown>> = [];
  for (const port of [...new Set(input.ports)]) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", Math.min(input.timeoutMs, 5000));
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      for (const target of Array.isArray(list) ? list : []) {
        const normalized = normalizeTarget(port, target);
        const webSocketUrl = normalized?.web_socket_debugger_url ?? normalized?.webSocketDebuggerUrl ?? null;
        if (!normalized || !webSocketUrl || typeof normalized.url !== "string" || !normalized.url.startsWith("https://chatgpt.com")) continue;
        const evaluation = await safeEvaluateInTarget(webSocketUrl, expression, Math.min(input.timeoutMs, 10000), "CHAT_READ_AUTH_TARGET_EVALUATION_FAILED");
        const result = asRecord(evaluation) ?? {};
        attempts.push({ target_id: normalized.id ?? null, ok: result.ok === true, status: result.status ?? null, http_status: result.http_status ?? null });
        if (result.ok === true || result.auth_token_present === true) return { ...result, auth_target_id: normalized.id ?? null, attempts };
      }
    } catch (error) {
      attempts.push({ port, ok: false, status: "CHAT_READ_PORT_FAILED", error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: false, status: "CHAT_READ_AUTHENTICATED_TARGET_UNAVAILABLE", expected_chat_id: input.expectedChatId, attempts };
}

export async function renameChatGptConversationLifecycle(input: { ports: number[]; expectedChatId: string; desiredTitle: string; timeoutMs: number }): Promise<Record<string, unknown>> {
  const expression = buildSetConversationTitleExpression(input.expectedChatId, input.desiredTitle);
  const attempts: Array<Record<string, unknown>> = [];
  for (const port of [...new Set(input.ports)]) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", Math.min(input.timeoutMs, 5000));
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      for (const target of Array.isArray(list) ? list : []) {
        const normalized = normalizeTarget(port, target);
        const webSocketUrl = normalized?.web_socket_debugger_url ?? normalized?.webSocketDebuggerUrl ?? null;
        if (!normalized || !webSocketUrl || typeof normalized.url !== "string" || !normalized.url.startsWith("https://chatgpt.com")) continue;
        const evaluation = await safeEvaluateInTarget(webSocketUrl, expression, Math.min(input.timeoutMs, 10000), "CHAT_RENAME_AUTH_TARGET_EVALUATION_FAILED");
        const result = asRecord(evaluation) ?? {};
        attempts.push({ target_id: normalized.id ?? null, ok: result.ok === true, status: result.status ?? null, http_status: result.http_status ?? null });
        if (result.ok === true) return { ...result, auth_target_id: normalized.id ?? null, attempts };
      }
    } catch (error) {
      attempts.push({ port, ok: false, status: "CHAT_RENAME_PORT_FAILED", error: error instanceof Error ? error.message : String(error) });
    }
  }
  return { ok: false, status: "CHAT_RENAME_AUTHENTICATED_TARGET_UNAVAILABLE", expected_chat_id: input.expectedChatId, desired_title: input.desiredTitle, attempts };
}

function buildReadConversationExpression(chatId: string): string {
  const expectedChatId = JSON.stringify(chatId);
  return `(async () => { const expectedChatId = ${expectedChatId}; const fetchWithTimeout = async (url, init, timeout) => { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout); try { return await fetch(url, { ...init, signal: controller.signal }); } catch (error) { return { ok: false, status: 0, statusText: String(error), json: async () => null, text: async () => String(error).slice(0,300), headers: { get: () => null } }; } finally { clearTimeout(timer); } }; const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials: 'include', headers: { Accept: 'application/json' } }, 4000); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(() => null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); if (!accessToken) return { ok:false, status:'CHAT_ACCESS_TOKEN_MISSING', expected_chat_id:expectedChatId, auth_session_http_status:sessionResponse?.status ?? null, auth_token_present:false }; const response = await fetchWithTimeout('/backend-api/conversation/' + encodeURIComponent(expectedChatId), { credentials:'include', headers:{ Accept:'application/json, text/plain, */*', Authorization:'Bearer ' + accessToken } }, 7000); const responseText = response && response.text ? await response.text().catch(() => '') : ''; const alreadyDeleted = response?.status === 404 && responseText.includes('conversation_deleted'); const rateLimited = response?.status === 429; const json = response && response.ok && responseText ? (() => { try { return JSON.parse(responseText); } catch { return null; } })() : null; const nodes = json && json.mapping && typeof json.mapping === 'object' ? Object.values(json.mapping) : []; const assistants = nodes.map((node) => node && node.message ? node.message : null).filter((message) => message && message.author && message.author.role === 'assistant').map((message) => { const parts = message.content && Array.isArray(message.content.parts) ? message.content.parts : []; const text = parts.filter((part) => typeof part === 'string').join('\\n').trim(); return { id: message.id || null, create_time: Number(message.create_time || 0), text }; }).filter((message) => message.text.length > 0).sort((a,b) => a.create_time - b.create_time); const latest = assistants.length ? assistants[assistants.length - 1] : null; const ok = Boolean(response && response.ok && json) || alreadyDeleted; return { ok, status: alreadyDeleted ? 'CHAT_ALREADY_DELETED' : (rateLimited ? 'CHAT_CONVERSATION_READ_RATE_LIMITED' : (response && response.ok && json ? 'CHAT_CONVERSATION_READ' : 'CHAT_CONVERSATION_READ_FAILED')), expected_chat_id:expectedChatId, auth_session_http_status:sessionResponse?.status ?? null, auth_token_present:true, http_status:response?.status ?? null, retry_after:response?.headers?.get?.('retry-after') ?? null, conversation_deleted:alreadyDeleted, response_body_preview: ok ? null : responseText.slice(0,300), title: typeof json?.title === 'string' ? json.title : null, latest_assistant: latest, assistant_count: assistants.length }; })()`;
}

function buildSetConversationTitleExpression(chatId: string, desiredTitleInput: string): string {
  const expectedChatId = JSON.stringify(chatId);
  const desiredTitle = JSON.stringify(desiredTitleInput);
  return `(async () => { const expectedChatId = ${expectedChatId}; const desiredTitle = ${desiredTitle}; const fetchWithTimeout = async (url, init, timeout) => { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout); try { return await fetch(url, { ...init, signal: controller.signal }); } catch (error) { return { ok:false, status:0, statusText:String(error), text:async()=>String(error).slice(0,300), json:async()=>null }; } finally { clearTimeout(timer); } }; const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials:'include', headers:{Accept:'application/json'} }, 4000); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(()=>null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); if (!accessToken) return { ok:false, status:'CHAT_ACCESS_TOKEN_MISSING', expected_chat_id:expectedChatId, auth_session_http_status:sessionResponse?.status ?? null }; const response = await fetchWithTimeout('/backend-api/conversation/' + encodeURIComponent(expectedChatId), { method:'PATCH', credentials:'include', headers:{ 'Content-Type':'application/json', Accept:'application/json, text/plain, */*', Authorization:'Bearer ' + accessToken }, body:JSON.stringify({ title: desiredTitle }) }, 7000); const body = response && response.text ? await response.text().catch(()=> '') : ''; return { ok:Boolean(response && response.ok), status: response && response.ok ? 'CHAT_TITLE_RENAME_PATCH_SUCCEEDED' : 'CHAT_TITLE_RENAME_PATCH_FAILED', expected_chat_id:expectedChatId, desired_title:desiredTitle, http_status:response?.status ?? null, body_preview: response && response.ok ? null : body.slice(0,300) }; })()`;
}

export async function deleteChatGptConversationLifecycle(input: { ports: number[]; expectedChatId: string; readyToDelete: boolean; timeoutMs: number }): Promise<Record<string, unknown>> {
  if (input.readyToDelete !== true) {
    return { ok: false, status: "LIFECYCLE_READY_TO_DELETE_REQUIRED", expected_chat_id: input.expectedChatId, ready_to_delete: input.readyToDelete };
  }
  const brokerDelete = await tryDeleteConversationViaAuthenticatedTarget(input.ports, null, input.expectedChatId, false, input.timeoutMs);
  if (brokerDelete.ok === true) {
    return { ok: true, status: "CHATGPT_CHAT_DELETE_DONE", expected_chat_id: input.expectedChatId, delete: brokerDelete, deletion_transport: "authenticated_target_broker", conversation_deleted: true };
  }

  const liveTarget = await findBestChatGptTargetForChatId(input.ports, input.expectedChatId, input.timeoutMs);
  const webSocketUrl = liveTarget?.web_socket_debugger_url ?? liveTarget?.webSocketDebuggerUrl ?? null;
  if (!liveTarget || !webSocketUrl) {
    return { ok: false, status: "CHAT_DELETE_AUTHENTICATED_TARGET_UNAVAILABLE", expected_chat_id: input.expectedChatId, delete: brokerDelete, deletion_transport: "none", conversation_deleted: false };
  }
  const fallback = await safeEvaluateInTarget(webSocketUrl, buildDeleteConversationExpression(input.expectedChatId, false), input.timeoutMs, "CHAT_DELETE_EVALUATION_FAILED");
  const record = fallback as { ok?: unknown; before_http_status?: unknown; before_body_preview?: unknown; patch_http_status?: unknown; patch_body_preview?: unknown };
  const alreadyDeleted = (record.before_http_status === 404 || record.patch_http_status === 404)
    && [record.before_body_preview, record.patch_body_preview].some((value) => typeof value === "string" && value.includes("conversation_deleted"));
  const deleted = record.ok === true || alreadyDeleted;
  return {
    ok: deleted,
    status: deleted ? "CHATGPT_CHAT_DELETE_DONE" : "CHATGPT_CHAT_DELETE_NEEDS_REVIEW",
    expected_chat_id: input.expectedChatId,
    delete: fallback,
    broker_delete: brokerDelete,
    deletion_transport: "exact_chat_fallback",
    conversation_deleted: deleted,
  };
}

function buildAuthenticatedDeleteConversationExpression(chatId: string, closeTarget: boolean): string {
  const expectedChatId = JSON.stringify(chatId);
  const closeAfter = closeTarget ? "true" : "false";
  return `(async () => { const expectedChatId = ${expectedChatId}; const closeTarget = ${closeAfter}; const fetchWithTimeout = async (url, init, timeout) => { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeout); try { return await fetch(url, { ...init, signal: controller.signal }); } catch (error) { return { ok: false, status: 0, statusText: String(error), json: async () => null, text: async () => String(error).slice(0, 300) }; } finally { clearTimeout(timer); } }; const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials: 'include', headers: { Accept: 'application/json' } }, 4000); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(() => null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); if (!accessToken) return { ok: false, status: 'CHAT_ACCESS_TOKEN_MISSING', expected_chat_id: expectedChatId, auth_session_http_status: sessionResponse?.status ?? null, auth_token_present: false, href: location.href, title: document.title }; const conversationPath = '/backend-api/conversation/' + encodeURIComponent(expectedChatId); const patch = await fetchWithTimeout(conversationPath, { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/plain, */*', Authorization: 'Bearer ' + accessToken }, body: JSON.stringify({ is_visible: false }) }, 7000); const patchText = patch && patch.text ? await patch.text().catch(() => '') : ''; const alreadyDeleted = patch?.status === 404 && patchText.includes('conversation_deleted'); const ok = Boolean(patch && patch.ok) || alreadyDeleted; if (ok && !closeTarget && location.pathname.includes(expectedChatId)) history.replaceState(null, '', '/'); return { ok, status: alreadyDeleted ? 'CHAT_ALREADY_DELETED' : (ok ? 'CHAT_SOFT_DELETED' : 'CHAT_SOFT_DELETE_FAILED'), expected_chat_id: expectedChatId, close_target: closeTarget, auth_session_http_status: sessionResponse?.status ?? null, patch_http_status: patch?.status ?? null, patch_http_status_text: patch?.statusText ?? null, patch_body_preview: ok ? null : patchText.slice(0, 300), auth_token_present: true, href: location.href, title: document.title }; })()`;
}

function buildDeleteConversationExpression(chatId: string, closeTarget: boolean): string {
  const expectedChatId = JSON.stringify(chatId);
  const closeAfter = closeTarget ? "true" : "false";
  return `(async () => { const expectedChatId = ${expectedChatId}; const closeTarget = ${closeAfter}; const currentChatId = location.pathname.split('/').filter(Boolean).reduce((found, part, index, parts) => found || ((part === 'c' || part === 'chat') ? (parts[index + 1] || '') : ''), ''); if (currentChatId !== expectedChatId) return { ok: false, status: 'CHAT_ID_MISMATCH', expected_chat_id: expectedChatId, current_chat_id: currentChatId || null, href: location.href, title: document.title }; const fetchWithTimeout = async (url, init) => { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 3000); try { return await fetch(url, { ...init, signal: controller.signal }); } catch (error) { return { ok: false, status: 0, statusText: String(error), text: async () => String(error).slice(0, 300), headers: { get: () => null } }; } finally { clearTimeout(timer); } }; const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials: 'include' }); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(() => null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); const headers = accessToken ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken } : { 'Content-Type': 'application/json' }; const conversationPath = '/backend-api/conversation/' + encodeURIComponent(expectedChatId); const before = await fetchWithTimeout(conversationPath, { method: 'GET', credentials: 'include', headers }); const beforePreview = before && !before.ok && before.text ? await before.text().then((text) => text.slice(0, 300)).catch(() => null) : null; const patch = await fetchWithTimeout(conversationPath, { method: 'PATCH', credentials: 'include', headers, body: JSON.stringify({ is_visible: false }) }); const patchPreview = patch && !patch.ok && patch.text ? await patch.text().then((text) => text.slice(0, 300)).catch(() => null) : null; const ok = Boolean(patch && patch.ok); if (ok && !closeTarget) { history.replaceState(null, '', '/'); } return { ok, status: ok ? 'CHAT_SOFT_DELETED' : 'CHAT_SOFT_DELETE_FAILED', expected_chat_id: expectedChatId, close_target: closeTarget, before_http_status: before?.status ?? null, before_body_preview: beforePreview, patch_http_status: patch?.status ?? null, patch_http_status_text: patch?.statusText ?? null, patch_body_preview: patchPreview, auth_session_http_status: sessionResponse?.status ?? null, auth_token_present: Boolean(accessToken), href: location.href, title: document.title }; })()`;
}

function buildRenameConversationExpression(chatId: string, titlePrefix: string): string {
  const expectedChatId = JSON.stringify(chatId);
  const prefix = JSON.stringify(titlePrefix);
  return `(async () => { const expectedChatId = ${expectedChatId}; const titlePrefix = ${prefix}; const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const removePrefix = (value) => clean(value).replace(/^\\[[a-z0-9][a-z0-9_.-]{0,119}:[A-Za-z0-9_-]{6,16}\\]\\s*/u, '').trim(); const currentChatId = location.pathname.split('/').filter(Boolean).reduce((found, part, index, parts) => found || ((part === 'c' || part === 'chat') ? (parts[index + 1] || '') : ''), ''); if (currentChatId !== expectedChatId) return { ok: false, status: 'CHAT_ID_MISMATCH', expected_chat_id: expectedChatId, current_chat_id: currentChatId, href: location.href, title: document.title }; const link = document.querySelector('a[href*="/c/' + CSS.escape(expectedChatId) + '"]') || document.querySelector('a[href*="/chat/' + CSS.escape(expectedChatId) + '"]'); const linkTitle = clean(link?.innerText || link?.textContent || ''); const documentTitle = clean(document.title.replace(/\\|\\s*ChatGPT$/i, '')); const currentTitle = linkTitle || documentTitle || 'New chat'; const autoTitlePending = !linkTitle && (currentTitle === 'New chat' || currentTitle === 'ChatGPT'); if (autoTitlePending) return { ok: false, status: 'CHAT_TITLE_PREFIX_AUTO_TITLE_PENDING', current_title: currentTitle, href: location.href, title: document.title }; const suffix = removePrefix(currentTitle) || 'New chat'; const desiredTitle = (titlePrefix + ' ' + suffix).slice(0, 120); if (currentTitle === desiredTitle || currentTitle.startsWith(titlePrefix + ' ')) return { ok: true, status: 'CHAT_TITLE_ALREADY_PREFIXED', current_title: currentTitle, desired_title: desiredTitle, href: location.href, title: document.title }; const fetchWithTimeout = async (url, init) => { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 8000); try { return await fetch(url, { ...init, signal: controller.signal }); } catch (error) { return { ok: false, status: 0, statusText: String(error), json: async () => null }; } finally { clearTimeout(timer); } }; const sessionResponse = await fetchWithTimeout('/api/auth/session', { credentials: 'include' }); const session = sessionResponse && sessionResponse.ok ? await sessionResponse.json().catch(() => null) : null; const accessToken = typeof session?.accessToken === 'string' ? session.accessToken : (typeof session?.access_token === 'string' ? session.access_token : null); const headers = accessToken ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + accessToken } : { 'Content-Type': 'application/json' }; const conversationPath = '/backend-api/conversation/' + encodeURIComponent(expectedChatId); const response = await fetchWithTimeout(conversationPath, { method: 'PATCH', credentials: 'include', headers, body: JSON.stringify({ title: desiredTitle }) }); const ok = Boolean(response && response.ok); const conversationGet = ok ? null : await fetchWithTimeout(conversationPath, { method: 'GET', credentials: 'include', headers }); const conversationGetContentType = conversationGet?.headers?.get ? conversationGet.headers.get('content-type') : null; const conversationGetBodyPreview = conversationGet && !conversationGet.ok && conversationGet.text ? await conversationGet.text().then((text) => text.slice(0, 300)).catch(() => null) : null; if (ok) document.title = desiredTitle + ' | ChatGPT'; return { ok, status: ok ? 'CHAT_TITLE_RENAMED' : 'CHAT_TITLE_RENAME_REQUEST_FAILED', http_status: response?.status ?? null, http_status_text: response?.statusText ?? null, auth_session_http_status: sessionResponse?.status ?? null, auth_token_present: Boolean(accessToken), conversation_get_http_status: conversationGet?.status ?? null, conversation_get_http_status_text: conversationGet?.statusText ?? null, conversation_get_content_type: conversationGetContentType, conversation_get_body_preview: conversationGetBodyPreview, current_title: currentTitle, desired_title: desiredTitle, href: location.href, title: document.title }; })()`;
}

async function resolveSubmitControlReady(webSocketUrl: string, timeoutMs: number): Promise<unknown> {
  const deadline = Date.now() + Math.min(timeoutMs, 3000);
  let last: unknown = null;
  while (Date.now() <= deadline) {
    last = await safeEvaluateInTarget(webSocketUrl, buildSubmitControlProbeExpression(), Math.min(timeoutMs, 1000), "CONTROL_PROBE_EVALUATION_FAILED");
    if (Boolean((last as { ok?: unknown }).ok)) return last;
    await delay(100);
  }
  return last ?? { ok: false, status: "CONTROL_UNKNOWN" };
}

function buildSubmitControlProbeExpression(): string {
  return `(() => { const selectors = ['button[data-testid="send-button"]', 'button[data-testid="composer-submit-button"]', 'button[data-testid*="send" i]', 'button[data-testid*="submit" i]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="send" i]', 'button[aria-label*="submit" i]', '#composer-submit-button', 'form button[type="submit"]']; const control = selectors.map((selector) => document.querySelector(selector)).find(Boolean); if (!control) return { ok: false, status: 'CONTROL_NOT_READY', readyState: document.readyState, href: location.href, title: document.title }; const disabled = Boolean(control.disabled) || control.getAttribute('aria-disabled') === 'true'; return { ok: !disabled, status: disabled ? 'CONTROL_DISABLED' : 'CONTROL_READY', disabled, readyState: document.readyState, href: location.href, title: document.title }; })()`;
}

function buildAllowlistedOverlayDismissExpression(): string {
  return `(() => { const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'; }; const dialogs = Array.from(document.querySelectorAll('[role="dialog"][data-state="open"], [role="dialog"], [aria-modal="true"]')).filter(visible); const matches = dialogs.filter((dialog) => { const text = clean(dialog.innerText || dialog.textContent || ''); return text.includes('File added to chat only') && text.includes('You don’t have enough storage space left to save this file.') && text.includes('Manage storage') && text.includes('Upgrade'); }); if (matches.length === 0) return { ok: true, status: 'ALLOWLISTED_OVERLAY_NOT_PRESENT', dismissed: false, dialog_count: dialogs.length }; if (matches.length !== 1) return { ok: false, status: 'ALLOWLISTED_OVERLAY_AMBIGUOUS', dismissed: false, match_count: matches.length }; const dialog = matches[0]; const close = dialog.querySelector('button[data-testid="close-button"][aria-label="Close"]') || Array.from(dialog.querySelectorAll('button, [role="button"]')).find((node) => clean(node.getAttribute('aria-label') || node.getAttribute('title') || node.textContent || '').toLowerCase() === 'close') || null; if (!close || !visible(close)) return { ok: false, status: 'ALLOWLISTED_OVERLAY_CLOSE_CONTROL_NOT_FOUND', dismissed: false }; close.click(); return { ok: true, status: 'ALLOWLISTED_OVERLAY_CLOSE_CONTROL_ACTIVATED', dismissed: true, dialog_count: dialogs.length, match_count: matches.length, control_testid: close.getAttribute('data-testid'), control_aria_label: close.getAttribute('aria-label') }; })()`;
}

function buildRateLimitProbeExpression(): string {
  return `(() => { const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'; }; const patterns = ['too many requests', 'try again later', 'rate limit', 'sending messages too quickly', 'making requests too quickly', 'temporarily limited access', 'unusual activity']; const surfaces = Array.from(document.querySelectorAll('[role="alert"], [role="dialog"], [aria-modal="true"], [aria-live], [data-testid*=toast], [data-testid*=banner], [class*=toast], [class*=banner]')).filter(visible).map((node) => ({ node, text: clean(node.innerText || node.textContent || node.getAttribute('aria-label') || '') })).filter((item) => item.text.length > 0); const matched = surfaces.find((item) => patterns.some((pattern) => item.text.toLowerCase().includes(pattern))) || null; const text = matched ? matched.text : ''; const lower = text.toLowerCase(); const matches = patterns.filter((pattern) => lower.includes(pattern)); const minuteMatch = lower.match(/(?:try again|retry|available)[^0-9]{0,30}(\\d{1,3})\\s*(?:minute|min)/i); const secondMatch = lower.match(/(?:try again|retry|available)[^0-9]{0,30}(\\d{1,4})\\s*(?:second|sec)/i); const retryAfterMs = minuteMatch ? Number(minuteMatch[1]) * 60000 : (secondMatch ? Number(secondMatch[1]) * 1000 : null); return { ok: true, detected: Boolean(matched), status: matched ? 'RATE_LIMIT_VISIBLE_SURFACE_DETECTED' : 'RATE_LIMIT_VISIBLE_SURFACE_NOT_DETECTED', matches, retryAfterMs, surfaceCount: surfaces.length, surfaceTag: matched ? matched.node.tagName : null, surfaceRole: matched ? matched.node.getAttribute('role') : null, textPreview: text.slice(0, 300), href: location.href, title: document.title, readyState: document.readyState }; })()`;
}

function buildRateLimitDismissExpression(): string {
  return `(() => { const clean = (value) => String(value || '').replace(/\\s+/g, ' ').trim(); const visible = (node) => { if (!node || !(node instanceof Element)) return false; const rect = node.getBoundingClientRect(); const style = getComputedStyle(node); return rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && style.opacity !== '0'; }; const patterns = ['too many requests', 'try again later', 'rate limit', 'sending messages too quickly', 'making requests too quickly', 'temporarily limited access', 'unusual activity']; const surfaces = Array.from(document.querySelectorAll('[role="alert"], [role="dialog"], [aria-modal="true"], [aria-live], [data-testid*=toast], [data-testid*=banner], [class*=toast], [class*=banner]')).filter(visible); const surface = surfaces.find((node) => { const text = clean(node.innerText || node.textContent || node.getAttribute('aria-label') || '').toLowerCase(); return patterns.some((pattern) => text.includes(pattern)); }) || null; if (!surface) return { ok: true, status: 'RATE_LIMIT_BANNER_NOT_PRESENT', dismissed: false }; const buttons = Array.from(surface.querySelectorAll('button, [role="button"]')).filter(visible); const label = (node) => clean(node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('title') || '').toLowerCase(); const control = buttons.find((node) => /^(got it|ok|okay|close|dismiss|understood|continue)$/.test(label(node))) || buttons.find((node) => /got it|dismiss|close|understood/.test(label(node))) || null; if (!control) return { ok: false, status: 'RATE_LIMIT_DISMISS_CONTROL_NOT_FOUND', dismissed: false, buttonLabels: buttons.map(label).filter(Boolean).slice(0, 20) }; control.click(); return { ok: true, status: 'RATE_LIMIT_DISMISS_CONTROL_ACTIVATED', dismissed: true, controlLabel: label(control) }; })()`;
}

function buildSendExpression(): string {
  return `(() => { const selectors = ['button[data-testid="send-button"]', 'button[data-testid="composer-submit-button"]', 'button[data-testid*="send" i]', 'button[data-testid*="submit" i]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'button[aria-label*="send" i]', 'button[aria-label*="submit" i]', '#composer-submit-button', 'form button[type="submit"]']; const control = selectors.map((selector) => document.querySelector(selector)).find(Boolean); if (!control) return { ok: false, status: 'CONTROL_NOT_FOUND', readyState: document.readyState, href: location.href, title: document.title }; if (control.disabled || control.getAttribute('aria-disabled') === 'true') return { ok: false, status: 'CONTROL_DISABLED', readyState: document.readyState, href: location.href, title: document.title }; control['cl' + 'ick'](); return { ok: true, status: 'CONTROL_ACTIVATED', readyState: document.readyState, href: location.href, title: document.title }; })()`;
}

type DevToolsWebSocket = { onopen: null | (() => void); onerror: null | ((event: unknown) => void); onmessage: null | ((event: { data: unknown }) => void); close: () => void; send: (data: string) => void };
type DevToolsWebSocketConstructor = new (url: string) => DevToolsWebSocket;
type DevToolsRpcResponse = { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: unknown }; error?: unknown };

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

function inferCmcpGoComponentName(workspacePath: string | null, rawCommand: string, explicitComponent?: string): string | null {
  const explicit = explicitComponent?.trim();
  if (explicit) return explicit;
  const parts = workspacePath?.split(/[\\/]+/).filter(Boolean) ?? [];
  const fromPath = parts[parts.length - 1];
  if (fromPath) return fromPath;
  const goMatch = rawCommand.match(/\b(?:cmcp\s+)?go\s+([A-Za-z0-9_.-]+)\b/i);
  if (goMatch?.[1]) return goMatch[1];
  return null;
}

async function resolveCmcpGoWorkspace(
  policy: ConsolePolicy,
  baseDir: string,
  explicitWorkspacePath: string | undefined,
  explicitComponentName: string | undefined,
  rawCommand: string,
): Promise<{ ok: boolean; status: string; workspacePath: string | null; componentName: string | null; candidates?: string[] }> {
  const rawPath = explicitWorkspacePath ?? rawCommand.match(/[A-Za-z]:\\[^\r\n]+/)?.[0]?.trim() ?? null;
  const componentName = inferCmcpGoComponentName(rawPath, rawCommand, explicitComponentName);
  if (rawPath) {
    try {
      const workspacePath = assertAllowedRoot(path.resolve(rawPath), policy.allowedRoots);
      return { ok: true, status: "CMCP_GO_WORKSPACE_EXPLICIT", workspacePath, componentName: componentName ?? path.basename(workspacePath) };
    } catch (error) {
      return { ok: false, status: "CMCP_GO_WORKSPACE_OUTSIDE_ALLOWED_ROOT", workspacePath: null, componentName, candidates: [error instanceof Error ? error.message : String(error)] };
    }
  }
  if (!componentName) return { ok: false, status: "CMCP_GO_COMPONENT_UNRESOLVED", workspacePath: null, componentName: null };

  const normalizedComponent = componentName.toLowerCase();
  const candidates = new Set<string>();
  const baseResolved = path.resolve(baseDir);
  if (path.basename(baseResolved).toLowerCase() === normalizedComponent) candidates.add(baseResolved);
  candidates.add(path.resolve(policy.workspaceRoot, componentName));
  try {
    const firstLevel = await readdir(policy.workspaceRoot, { withFileTypes: true });
    for (const entry of firstLevel) {
      if (!entry.isDirectory()) continue;
      if (entry.name.toLowerCase() === normalizedComponent) candidates.add(path.resolve(policy.workspaceRoot, entry.name));
      try {
        const nestedEntries = await readdir(path.resolve(policy.workspaceRoot, entry.name), { withFileTypes: true });
        const exact = nestedEntries.find((item) => item.isDirectory() && item.name.toLowerCase() === normalizedComponent);
        if (exact) candidates.add(path.resolve(policy.workspaceRoot, entry.name, exact.name));
      } catch {}
    }
  } catch {}
  const existing: string[] = [];
  for (const candidate of candidates) {
    try {
      await readdir(candidate);
      existing.push(assertAllowedRoot(candidate, policy.allowedRoots));
    } catch {}
  }
  const unique = [...new Set(existing.map((item) => path.resolve(item)))];
  if (unique.length === 1) return { ok: true, status: "CMCP_GO_WORKSPACE_RESOLVED", workspacePath: unique[0], componentName, candidates: unique };
  return { ok: false, status: unique.length === 0 ? "CMCP_GO_WORKSPACE_NOT_FOUND" : "CMCP_GO_WORKSPACE_AMBIGUOUS", workspacePath: null, componentName, candidates: unique };
}

function verifyCmcpGoEnrichment(rawCommand: string, plan: Record<string, unknown>, enrichedPrompt: string): Record<string, unknown> {
  const requiredMarkers = [
    "Original user request:",
    "Resolved orchestration preset: repository_implementation.",
    "Workspace:",
    "Target component:",
    "Required reconnaissance before conclusions or patches:",
    "Required opening mixin:",
    "Objecting",
    "Cruding",
    "Canonization",
  ];
  const missingMarkers = requiredMarkers.filter((marker) => !enrichedPrompt.includes(marker));
  const applied = (plan.enrichment as { applied?: unknown } | undefined)?.applied === true;
  if (!applied) return { ok: false, status: "CMCP_GO_ENRICHMENT_NOT_APPLIED", missing_markers: missingMarkers };
  if (enrichedPrompt.trim() === rawCommand.trim()) return { ok: false, status: "CMCP_GO_RAW_PROMPT_BLOCKED", missing_markers: missingMarkers };
  if (missingMarkers.length > 0) return { ok: false, status: "CMCP_GO_TEMPLATE_MARKERS_MISSING", missing_markers: missingMarkers };
  return { ok: true, status: "CMCP_GO_ENRICHED_PROMPT_VERIFIED", marker_count: requiredMarkers.length };
}

function summarizeCmcpGoPlan(plan: Record<string, unknown>, enrichedPrompt: string, enrichedPromptHash: string | null): Record<string, unknown> {
  return {
    status: plan.status,
    intent: plan.intent,
    workspacePath: plan.workspacePath,
    componentName: plan.componentName,
    autoRun: plan.autoRun,
    enrichment: plan.enrichment,
    enriched_prompt_hash: enrichedPromptHash,
    enriched_prompt_length: normalizeDraftText(enrichedPrompt).length,
    raw_enriched_prompt_length: enrichedPrompt.length,
  };
}

function buildBrowserConnectorSchemaRefreshPlanPolicy(): Record<string, unknown> {
  return { browser_mutation: false, schema_refresh_plan: true, clicks_settings_ui: false, requires_confirm_refresh_for_execute: true, reconnects_connector: false, disconnects_connector: false, writes_input: false, submits_input: false };
}

function buildChatGptConnectorRefreshPolicy(): Record<string, unknown> {
  return { browser_mutation: true, connector_schema_refresh: true, clicks_existing_refresh_control: true, requires_confirm_refresh: true, requires_runtime_rebuild_restart_first: true, writes_input: false, submits_input: false };
}

function buildBrowserSessionCmcpGoPolicy(): Record<string, unknown> {
  return {
    browser_mutation: true,
    cmcp_go: true,
    imperative_start_command: true,
    execution_required_same_turn: true,
    required_tool: "write.browser.session.cmcp.go",
    required_success_status: "ENGINE_CYCLE_RUN_N_COMPLETE",
    explicit_browser_success_status: "CMCP_GO_LOOP_STARTED",
    compatibility_entrypoint: true,
    default_executor_mode: "engine",
    engine_backed_mode_available: true,
    uses_entrypoint_planner: true,
    requires_enriched_prompt: true,
    opens_session: true,
    writes_input: true,
    submits_input: true,
    accepts_submit_text: false,
    auto_submit: true,
    requires_confirm_go: true,
    explicit_go_is_confirmation: true,
    forbids_descriptive_acknowledgement_without_tool_call: true,
    post_submit_confirmation_required: true,
  };
}

function buildChatAdoptIntoTaskBankPolicy(autoStart = false, manageLoop = true): Record<string, unknown> {
  const managedExecution = autoStart && manageLoop;
  return { browser_mutation: true, adopts_existing_chat: true, accepts_workspace_path: true, resolves_workspace_from_component_name: true, enqueues_engine_task: true, binds_existing_chat: true, uses_engine_cycle_run_n: true, manage_loop_default: true, reasoning_contract_matches_cmcp_go: true, durable_iteration_budget: true, writes_input: managedExecution, submits_input: managedExecution, adoption_only_without_autostart: !autoStart, loop_suppressed: autoStart && !manageLoop, requires_confirm_adopt: true, requires_unique_chat_or_preferred_chat_id: true };
}

function buildChatOpenPolicy(): Record<string, unknown> {
  return { browser_mutation: true, chatgpt_host_only: true, prompt_draft: false, auto_submit: false, requires_confirm_open: true, reuses_existing_chatgpt_target_first: true };
}
function buildBrowserSessionInputDraftPolicy(): Record<string, unknown> {
  return { browser_mutation: true, writes_input: true, can_submit: false, requires_confirm_draft: true, allow_overwrite_default: false };
}

function buildBrowserSessionSubmitPolicy(): Record<string, unknown> {
  return { browser_mutation: true, submits_existing_page_state_only: true, accepts_text: false, requires_confirm_submit: true, composer_preflight_guard: true, overlay_pre_submit_guard: true, rate_limit_pre_submit_guard: true, empty_root_post_submit_is_not_success: true };
}

function buildChatGptComposerPreflightPolicy(): Record<string, unknown> {
  return { browser_mutation: false, chatgpt_host_only: true, reads_dom_state_only: true, detects_overlay_state: true, writes_input: false, submits_input: false, closes_tabs: false };
}

function buildChatGptOverlayDismissPolicy(): Record<string, unknown> {
  return { browser_mutation: true, chatgpt_host_only: true, dismisses_allowlisted_non_destructive_overlay_only: true, allowlisted_overlay: "file_storage_warning", requires_confirm_dismiss: true, writes_input: false, submits_input: false };
}

function buildChatGptRateLimitDetectPolicy(): Record<string, unknown> {
  return { browser_mutation: false, chatgpt_host_only: true, reads_visible_text_only: true, writes_input: false, submits_input: false, closes_tabs: false };
}

function buildChatGptRateLimitDismissPolicy(): Record<string, unknown> {
  return { browser_mutation: true, chatgpt_host_only: true, dismisses_rate_limit_banner_only: true, requires_confirm_dismiss: true, writes_input: false, submits_input: false, retries_prompt: false };
}


function buildBrowserSessionTitlePrefixPolicy(): Record<string, unknown> {
  return { browser_mutation: true, title_mutation: true, requires_chat_id: true, requires_confirm_title_prefix: true, writes_input: false, submits_input: false };
}

function buildChatTabInventoryPolicy(): Record<string, unknown> {
  return { browser_mutation: false, chatgpt_host_only: true, prompt_draft: false, auto_submit: false };
}

function buildBrowserSessionTargetInventoryPolicy(): Record<string, unknown> {
  return { browser_mutation: false, target_inventory_only: true, writes_input: false, submits_input: false };
}

function buildBrowserEmptyPageSummaryPolicy(): Record<string, unknown> {
  return { browser_mutation: false, count_summary_only: true, details_omitted: true, writes_input: false, submits_input: false };
}

function buildBrowserEmptyPageCleanupPreviewPolicy(): Record<string, unknown> {
  return { browser_mutation: false, cleanup_preview: true, count_summary_only: true, details_omitted: true, writes_input: false, submits_input: false, returns_executor_tool: true };
}

function buildDuplicateChatGptTabCleanupPreviewPolicy(): Record<string, unknown> {
  return { browser_mutation: false, closes_tabs: false, writes_input: false, submits_input: false, preview_only: true, chatgpt_host_only: true, keeps_one_target_per_chat_id: true, details_omitted: true };
}

function buildBackgroundChatGptTabCleanupPreviewPolicy(): Record<string, unknown> {
  return { browser_mutation: false, preview_only: true, closes_tabs: false, deletes_conversations: false, chatgpt_host_only: true, inspects_focus_composer_and_streaming_state: true, writes_input: false, submits_input: false };
}

function buildMissingChatGptConversationCleanupPreviewPolicy(): Record<string, unknown> {
  return { browser_mutation: false, authenticated_conversation_get: true, closes_tabs: false, reloads_tabs: false, preview_only: true, confirmed_deleted_marker_required: true, writes_input: false, submits_input: false };
}

function buildMissingChatGptConversationCleanupPolicy(): Record<string, unknown> {
  return { browser_mutation: true, authenticated_conversation_get: true, closes_confirmed_deleted_tabs_only: true, reloads_tabs: false, preserves_active_tab: true, preserves_nonempty_or_unknown_composer: true, immediate_revalidation_before_close: true, dry_run_default: true, requires_confirm_cleanup: true, writes_input: false, submits_input: false };
}

function buildChatGptPluginSettingsCleanupPreviewPolicy(): Record<string, unknown> {
  return { browser_mutation: false, closes_tabs: false, writes_input: false, submits_input: false, preview_only: true, chatgpt_host_only: true, plugin_settings_only: true, preserves_active_tab: true, details_omitted: true };
}

function buildNoIdChatGptTabPreviewPolicy(): Record<string, unknown> {
  return { browser_mutation: false, closes_tabs: false, writes_input: false, submits_input: false, preview_only: true, chatgpt_host_only: true, requires_missing_chat_id: true, details_omitted: true };
}

function buildNoIdChatGptTabClosePolicy(): Record<string, unknown> {
  return { browser_mutation: true, closes_no_id_chatgpt_tabs_only: true, excludes_chat_id_urls: true, writes_input: false, submits_input: false, dry_run_default: true, requires_confirm_cleanup: true };
}

function buildBrowserSessionTargetCleanupPolicy(): Record<string, unknown> {
  return { browser_mutation: true, closes_empty_root_targets_only: true, writes_input: false, submits_input: false, dry_run_default: true, requires_confirm_cleanup: true };
}

function buildBrowserEmptyPageCleanupPolicy(): Record<string, unknown> {
  return { browser_mutation: true, empty_page_cleanup: true, count_summary_only: true, details_omitted: true, writes_input: false, submits_input: false, dry_run_default: true, requires_confirm_cleanup: true };
}

function buildChatGptChatDeletePlanPolicy(): Record<string, unknown> {
  return { browser_mutation: false, chatgpt_host_only: true, deletes_chat: false, requires_chat_id: true, returns_execute_tool: true };
}

function buildChatGptChatDeleteExecutePolicy(): Record<string, unknown> {
  return {
    browser_mutation: true,
    chatgpt_host_only: true,
    deletes_chat: true,
    soft_delete_via_backend_api: true,
    requires_expected_chat_id: true,
    ordinary_delete_requires_confirm_delete: true,
    lifecycle_ready_to_delete_authorization_available: true,
    lifecycle_ready_to_delete_requires_true_signal: true,
    writes_input: false,
    submits_input: false,
  };
}

function buildBackgroundChatGptTabCleanupPolicy(): Record<string, unknown> {
  return { browser_mutation: true, closes_background_chatgpt_conversation_tabs_only: true, deletes_conversations: false, preserves_focused_tab: true, preserves_nonempty_or_unknown_composer: true, preserves_busy_or_streaming_chats: true, revalidates_chat_id_before_close: true, writes_input: false, submits_input: false, dry_run_default: true, requires_confirm_cleanup: true };
}

function buildDuplicateChatGptTabCleanupPolicy(): Record<string, unknown> {
  return { browser_mutation: true, closes_duplicate_chat_tabs_only: true, keeps_one_target_per_chat_id: true, writes_input: false, submits_input: false, dry_run_default: true, requires_confirm_cleanup: true };
}

function buildChatGptPluginSettingsCleanupPolicy(): Record<string, unknown> {
  return { browser_mutation: true, closes_plugin_settings_tabs_only: true, chatgpt_host_only: true, preserves_active_tab: true, revalidates_target_url_before_close: true, writes_input: false, submits_input: false, dry_run_default: true, requires_confirm_cleanup: true };
}

function buildChatTabCleanupPolicy(): Record<string, unknown> {
  return { browser_mutation: true, chatgpt_host_only: true, closes_empty_home_tabs_only: true, prompt_draft: false, auto_submit: false, dry_run_default: true, requires_confirm_cleanup: true };
}

function buildPromptSendPolicy(): Record<string, unknown> {
  return { browser_mutation: true, chatgpt_host_only: true, prompt_draft: false, auto_submit: true, requires_confirm_send: true };
}

function buildChatOpenDraftPolicy(): Record<string, unknown> {
  return { browser_mutation: true, chatgpt_host_only: true, prompt_draft: true, auto_submit: true, requires_confirm_open_draft: true, allow_overwrite_default: false };
}

function deriveEntrypointRunId(componentName: string | undefined, workspacePath: string, chatId: string): string {
  const component = (componentName ?? workspacePath.split(/[\\/]+/).filter(Boolean).pop() ?? "chatgpt").toLowerCase();
  const suffix = chatId.replace(/[^A-Za-z0-9]/g, "").slice(0, 10) || "run";
  return `${component}-entrypoint-${suffix}`.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 120);
}

/*
function buildEntrypointDaemonSkipReason(plan: Record<string, unknown>, input: z.infer<typeof chatGptEntrypointStartInputSchema>, opened: Record<string, unknown>, chatId: string | null): string {
  if (plan.autoRun !== true) return "planner_auto_run_disabled";
  if (!input.autoSubmit) return "auto_submit_disabled";
  if (opened.submitted !== true) return "prompt_not_submitted";
  if (chatId === null) return "chat_id_missing";
  return "unknown";
}

*/
// Regression marker for retired entrypoint schema: confirmStart: z.boolean().default(true)
function buildChatGptEntrypointStartPolicy(): Record<string, unknown> {
  return {
    browser_mutation: true,
    prompt_draft: true,
    auto_submit: true,
    requires_confirm_start: false,
    default_confirm_start: true,
    uses_entrypoint_planner: true,
    starts_supervised_daemon: true,
    daemon_submits_prompts: false,
  };
}

