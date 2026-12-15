import { request } from "node:http";
import { createHash } from "node:crypto";
import { buildChatGptMessageCaptureExpression } from "../Consumer/ChatGpt/Message/ChatGptMessageCapture.js";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { createChatGptArtifactCursor, createChatGptSessionBinding, extractChatGptChatId, hashChatGptArtifactText } from "../Consumer/ChatGpt/ArtifactGuard/ChatGptArtifactGuard.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult, truncateText } from "./common.js";

type BrowserDebugTarget = { id?: string; type?: string; title?: string; url?: string; webSocketDebuggerUrl?: string };
type BoundTarget = BrowserDebugTarget & { port: number; chat_id: string | null; web_socket_debugger_url: string | null };
type CapturedMessage = { role: "user" | "assistant" | "system" | "unknown"; text: string; hash: string; index: number };
type DevToolsWebSocket = { onclose: null | (() => void); onopen: null | (() => void); onerror: null | ((event: unknown) => void); onmessage: null | ((event: { data: unknown }) => void); close: () => void; send: (data: string) => void };
type DevToolsWebSocketConstructor = new (url: string) => DevToolsWebSocket;
type DevToolsRpcResponse = { id?: number; result?: { result?: { value?: unknown }; exceptionDetails?: unknown }; error?: unknown };
type AnswerSettleTiming = { maxWaitMs: number; observationBudgetMs: number; pollMs: number; minStableSamples: number; idleQuietMs: number; composerStopConfirmMs: number };
type OutlineMetrics = { visible: boolean; section_count: number; hash: string | null; latest_section_text: string | null; latest_section_hash: string | null };
type ScrollMetrics = { height: number; top: number; viewport_height: number; latest_assistant_bottom: number | null };
type ClientStreamErrorSignal = { detected: boolean; mode: string; text: string | null; retry_visible: boolean; connecting_to_app: boolean; error_in_message_stream: boolean; delivery_timed_out: boolean; rate_limited: boolean };
type ObservedControlKind = "code_copy" | "message_copy" | "retry" | "regenerate" | "rethink" | "utility" | "associated_button" | "unclassified";
type ObservedAssistantControl = { index: number; kind: ObservedControlKind; label: string; enabled: boolean; code_dom_index: number | null; code_sha256: string | null; code_byte_length: number | null; payload_observed: false };
type LatestAssistantControls = { copy_visible: boolean; retry_visible: boolean; regenerate_visible: boolean; rethink_visible: boolean; button_count: number; labels: string[]; current_assistant: boolean; truncated: boolean; records: ObservedAssistantControl[]; revision: string };

const messageCaptureInputSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([9222, 9223]),
  preferredChatId: z.string().min(1).optional(),
  expectedTargetId: z.string().min(1).optional(),
  expectedTaskId: z.string().min(1).max(200).optional(),
  requireChatId: z.boolean().default(true),
  maxMessages: z.number().int().min(1).max(100).default(30),
  timeoutMs: z.number().int().min(250).max(10000).default(2000),
}).strict();

const answerSettleInputSchema = messageCaptureInputSchema.extend({
  baselineAssistantHash: z.string().min(1).optional(),
  lastGuardedAssistantHash: z.string().min(1).optional(),
  readinessProfile: z.enum(["quick_probe", "rc_gate", "long_run"]).default("rc_gate"),
  maxWaitMs: z.number().int().min(1000).max(600000).optional(),
  observationBudgetMs: z.number().int().min(1000).max(60000).optional(),
  pollMs: z.number().int().min(250).max(5000).optional(),
  minStableSamples: z.number().int().min(2).max(30).optional(),
  idleQuietMs: z.number().int().min(1000).max(300000).optional(),
  composerStopConfirmMs: z.number().int().min(1000).max(300000).optional(),
  requireComposerSendMode: z.boolean().default(false),
}).strict();

const watchTaskClassSchema = z.enum(["startup_light", "tiny_validation", "short_reply", "normal_answer", "code_patch", "repo_scan", "repo_rc_implementation", "repair_iteration"]);

const watchProbeInputSchema = messageCaptureInputSchema.extend({
  phase: z.enum(["startup", "after_send", "reply_watch", "settle_gate"]).default("reply_watch"),
  taskClass: watchTaskClassSchema.default("normal_answer"),
  sentAt: z.string().min(1).optional(),
  baselineAssistantHash: z.string().min(1).optional(),
  previousAssistantHash: z.string().min(1).optional(),
  previousTextLength: z.number().int().min(0).optional(),
  previousTailHash: z.string().min(1).optional(),
  previousOutlineHash: z.string().min(1).optional(),
  previousOutlineSectionCount: z.number().int().min(0).optional(),
  previousScrollHeight: z.number().int().min(0).optional(),
  lastProgressAt: z.string().min(1).optional(),
  attempt: z.number().int().min(0).max(1000).default(0),
  inputTokens: z.number().int().min(0).max(200000).optional(),
  expectedOutputTokens: z.number().int().min(0).max(200000).optional(),
}).strict();

const watchNextInputSchema = z.object({
  phase: z.enum(["startup", "after_send", "reply_watch", "settle_gate"]).default("reply_watch"),
  taskClass: watchTaskClassSchema.default("normal_answer"),
  sentAt: z.string().min(1).optional(),
  lastProgressAt: z.string().min(1).optional(),
  attempt: z.number().int().min(0).max(1000).default(0),
  currentStatus: z.string().min(1).optional(),
  progressSeen: z.boolean().optional(),
  composerActionMode: z.string().min(1).optional(),
  devtoolsOk: z.boolean().default(true),
  chatBindingOk: z.boolean().default(true),
  inputTokens: z.number().int().min(0).max(200000).optional(),
  expectedOutputTokens: z.number().int().min(0).max(200000).optional(),
}).strict();

const messageControlClickInputSchema = messageCaptureInputSchema.extend({
  action: z.enum(["copy", "retry", "regenerate", "rethink"]),
  confirmAction: z.boolean().default(false),
}).strict();

const sessionControlInventoryInputSchema = messageCaptureInputSchema;

const exactControlSchema = z.object({
  assistantHash: z.string().regex(/^[a-f0-9]{64}$/),
  assistantIndex: z.number().int().min(0).max(99),
  controlsRevision: z.string().regex(/^[a-f0-9]{64}$/),
  controlIndex: z.number().int().min(0).max(19),
}).strict();
const sessionControlCopyInputSchema = messageCaptureInputSchema.extend({
  exactControl: exactControlSchema.extend({
    codeSha256: z.string().regex(/^[a-f0-9]{64}$/),
    codeByteLength: z.number().int().min(0).max(65536),
  }).strict().optional(),
  confirmCopy: z.boolean().default(false),
}).strict();

const sessionControlActivateInputSchema = messageCaptureInputSchema.extend({
  controlName: z.enum(["retry", "regenerate", "rethink", "associated_button"]),
  exactControl: exactControlSchema.extend({
    expectedUserMessageHash: z.string().regex(/^[a-f0-9]{64}$/),
    confirmUnobservedPayloadActivation: z.literal(true),
  }).strict().optional(),
  confirmControlActivation: z.boolean().default(false),
}).strict();

const runLoopPlanInputSchema = z.object({
  phase: z.enum(["startup", "after_send", "reply_watch", "pre_ask", "return_to_chat"]).default("reply_watch"),
  taskClass: watchTaskClassSchema.default("normal_answer"),
  iteration: z.number().int().min(0).max(1000).default(0),
  maxIterations: z.number().int().min(1).max(1000).default(20),
  watchStatus: z.string().min(1).optional(),
  watchNextAction: z.string().min(1).optional(),
  watchNextProbeAfterMs: z.number().int().min(0).optional(),
  preAskStatus: z.string().min(1).optional(),
  preAskReady: z.boolean().optional(),
  sentAt: z.string().min(1).optional(),
  lastProgressAt: z.string().min(1).optional(),
  attempt: z.number().int().min(0).max(1000).default(0),
  chatId: z.string().min(1).optional(),
  workspacePath: z.string().min(1).optional(),
  beforeHead: z.string().min(1).optional(),
  lastSeenAssistantHash: z.string().min(1).optional(),
  lastSeenTextLength: z.number().int().min(0).optional(),
  lastSeenTailHash: z.string().min(1).optional(),
  lastSeenOutlineHash: z.string().min(1).optional(),
  lastSeenOutlineSectionCount: z.number().int().min(0).optional(),
  lastSeenScrollHeight: z.number().int().min(0).optional(),
}).strict();

export function registerChatGptMessageCaptureTool(server: McpServer, authConfig: ConsoleAuthConfig): void {
  server.registerTool("read_.browser.chatgpt.message.capture", {
    description: "Read-only capture preparation for ChatGPT user and assistant messages from a supervised browser tab.",
    inputSchema: messageCaptureInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await captureChatGptMessages(input)));

  server.registerTool("read_.browser.chatgpt.answer.settle", {
    description: "Read-only watcher that waits until the latest ChatGPT assistant answer is stable before ASK or semantic gate verification.",
    inputSchema: answerSettleInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await settleChatGptAnswer(input)));

  server.registerTool("read_.browser.chatgpt.watch.probe", {
    description: "Read-only lightweight ChatGPT watch probe with progress signals, outline metrics, scroll metrics, and next-action recommendation.",
    inputSchema: watchProbeInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await probeChatGptWatch(input)));

  server.registerTool("read_.browser.chatgpt.watch.next", {
    description: "Read-only ChatGPT watch policy decision from task class, timing, and progress evidence.",
    inputSchema: watchNextInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(planChatGptWatchNext(input)));

  server.registerTool("read_.browser.chatgpt.run.loop.plan", {
    description: "Read-only ChatGPT run-loop planner that turns watch/pre-ASK status and iteration context into the next orchestration action.",
    inputSchema: runLoopPlanInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(planChatGptRunLoop(input)));

  server.registerTool("read_.browser.session.control.inventory", {
    description: "Read visible controls for the latest assistant artifact in the bound browser session. It does not click controls.",
    inputSchema: sessionControlInventoryInputSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(await inventoryLatestAssistantSessionControls(input)));

  server.registerTool("write.browser.session.control.copy", {
    description: "Copy the latest assistant artifact after explicit confirmation. For exactControl, bind code block and revision and verify a fresh clipboard match; no automatic retry.",
    inputSchema: sessionControlCopyInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await copyLatestAssistantSessionControl(input)));

  server.registerTool("write.browser.session.control.activate", {
    description: "Activate a legacy control, or exact revision-bound associated_button with separate approval of unobserved payload and independently known expected user-message hash.",
    inputSchema: sessionControlActivateInputSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await activateLatestAssistantSessionControl(input)));

}

async function captureChatGptMessages(input: z.infer<typeof messageCaptureInputSchema>): Promise<Record<string, unknown>> {
  const tabResult = await findChatGptTarget(input);
  if (!tabResult.ok || tabResult.target === null) {
    return { ...tabResult, messages: [], latest_assistant: null, policy: buildMessageCapturePolicy() };
  }
  const target = tabResult.target;
  if (input.requireChatId && target.chat_id === null) {
    return { ...tabResult, ok: false, status: "NEED_CHAT_ID", messages: [], latest_assistant: null, policy: buildMessageCapturePolicy() };
  }
  if (!target.web_socket_debugger_url) {
    return { ...tabResult, ok: false, status: "NEED_DEVTOOLS_WEBSOCKET", messages: [], latest_assistant: null, policy: buildMessageCapturePolicy() };
  }
  const rawMessages = await evaluateMessageDom(target.web_socket_debugger_url, input.maxMessages, input.timeoutMs);
  const messages = normalizeMessages(rawMessages, input.maxMessages);
  const latestAssistant = [...messages].reverse().find((message) => message.role === "assistant") ?? null;
  const binding = target.chat_id === null ? null : createChatGptSessionBinding({ url: target.url ?? "", boundAt: new Date().toISOString(), baselineAssistantHash: latestAssistant?.hash ?? null });
  return {
    ok: messages.length > 0,
    status: messages.length > 0 ? "MESSAGES_CAPTURED" : "MESSAGE_CAPTURE_EMPTY",
    selected: target,
    scans: tabResult.scans,
    binding,
    cursor: binding === null ? null : createChatGptArtifactCursor(binding),
    messages,
    latest_assistant: latestAssistant,
    policy: buildMessageCapturePolicy(),
  };
}

export function isDeletedConversationPlaceholder(text: string | null | undefined): boolean {
  const normalized = String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
  return normalized === "conversation has been deleted start new chat"
    || normalized === "conversation has been deleted"
    || normalized === "start new chat"
    || (normalized.includes("conversation has been deleted") && normalized.includes("start new chat"));
}

export const runChatGptMessageCapture = captureChatGptMessages;
export const runChatGptAnswerSettle = settleChatGptAnswer;
export const runChatGptWatchProbe = probeChatGptWatch;
export const runChatGptWatchNext = planChatGptWatchNext;
export const runChatGptRunLoopPlan = planChatGptRunLoop;

async function inventoryLatestAssistantSessionControls(input: z.infer<typeof sessionControlInventoryInputSchema>): Promise<Record<string, unknown>> {
  const probe = await probeChatGptWatch({ ...input, phase: "reply_watch", taskClass: "normal_answer", attempt: 0 });
  const latestAssistantControls = (probe.probe as { latest_assistant_controls?: unknown } | null)?.latest_assistant_controls ?? null;
  const artifactBinding = buildObservedControlBinding(probe.selected, probe.latest_assistant, latestAssistantControls);
  return { ok: probe.ok === true, status: probe.ok === true ? "SESSION_CONTROL_INVENTORY_READY" : "SESSION_CONTROL_INVENTORY_BLOCKED", artifact_binding: artifactBinding, settlement_verified: false, upstream_status: typeof probe.status==="string" && /^[A-Z][A-Z0-9_]{0,127}$/.test(probe.status) ? probe.status : null, upstream_error_present: probe.ok!==true && typeof probe.error==="string", selected: probe.selected ?? null, controls: latestAssistantControls, policy: buildSessionControlInventoryPolicy() };
}

async function copyLatestAssistantSessionControl(input: z.infer<typeof sessionControlCopyInputSchema>): Promise<Record<string, unknown>> {
  if (input.exactControl) return exactAssistantControl(input, "copy", input.confirmCopy);
  const result = await clickLatestAssistantMessageControl({ ...input, action: "copy", confirmAction: input.confirmCopy });
  return { ...result, status: result.ok === true ? "SESSION_CONTROL_COPIED" : String(result.status ?? "SESSION_CONTROL_COPY_BLOCKED"), policy: buildSessionControlCopyPolicy() };
}

async function activateLatestAssistantSessionControl(input: z.infer<typeof sessionControlActivateInputSchema>): Promise<Record<string, unknown>> {
  if (input.controlName === "associated_button") {
    if (!input.exactControl) return exactDenied("EXACT_CONTROL_REQUIRED");
    return exactAssistantControl(input, "activate", input.confirmControlActivation);
  }
  if (input.exactControl) return exactDenied("EXACT_CONTROL_KIND_MISMATCH");
  const result = await clickLatestAssistantMessageControl({ ...input, action: input.controlName, confirmAction: input.confirmControlActivation });
  return { ...result, status: result.ok === true ? "SESSION_CONTROL_ACTIVATED" : String(result.status ?? "SESSION_CONTROL_ACTIVATION_BLOCKED"), control_name: input.controlName, policy: buildSessionControlActivatePolicy() };
}

type ExactInput = z.infer<typeof sessionControlCopyInputSchema> | z.infer<typeof sessionControlActivateInputSchema>;
function exactDenied(status: string) {
  return { ok: false, status, clicked: false, mutation_attempted: false, outcome_unknown: false, automatic_retry_allowed: false };
}
function exactUnknown(status: string) {
  return { ok: false, status, mutation_attempted: true, outcome_unknown: true, automatic_retry_allowed: false };
}
async function exactAssistantControl(input: ExactInput, mode: "copy"|"activate", confirmed: boolean): Promise<Record<string,unknown>> {
  const exact=input.exactControl;
  if (!confirmed || !exact || !input.expectedTargetId || !input.preferredChatId || !input.requireChatId) return exactDenied("EXACT_CONTROL_CONFIRMATION_AND_BINDING_REQUIRED");
  const bound=await findChatGptTarget(input);
  const target=bound.target;
  if (!bound.ok || !target?.web_socket_debugger_url || target.id!==input.expectedTargetId || target.chat_id!==input.preferredChatId) return exactDenied("EXACT_CONTROL_TARGET_MISMATCH");
  let raw: unknown;
  try { raw=await evaluateConversationState(target.web_socket_debugger_url,input.maxMessages,input.timeoutMs); }
  catch { return exactDenied("EXACT_CONTROL_OBSERVATION_UNAVAILABLE"); }
  const witness=prepareExactControlWitness(raw,input.maxMessages,exact,mode,target.url ?? "");
  if (!witness) return exactDenied("EXACT_CONTROL_STALE_OR_UNVERIFIED");
  try {
    const receipt=await callDevToolsRuntimeEvaluate(target.web_socket_debugger_url,buildExactControlActionExpression(input.maxMessages,witness),input.timeoutMs,true);
    if (!receipt || typeof receipt!=="object") return exactUnknown("EXACT_CONTROL_OUTCOME_UNKNOWN");
    const result=receipt as Record<string,unknown>;
    if (result.ok===true && result.clicked===true && result.verified===true)
      return {...result,target_id:target.id,chat_id:target.chat_id,assistant_hash:exact.assistantHash,controls_revision:exact.controlsRevision,control_index:exact.controlIndex,automatic_retry_allowed:false};
    if (result.mutation_attempted===false && result.clicked===false) return exactDenied(String(result.status??"EXACT_CONTROL_BLOCKED"));
    return exactUnknown(String(result.status??"EXACT_CONTROL_OUTCOME_UNKNOWN"));
  } catch { return exactUnknown("EXACT_CONTROL_TRANSPORT_OUTCOME_UNKNOWN"); }
}

/** Opt-in text-only submit on an already bound conversation. Legacy submit is separate. */
export async function submitExactBoundDraft(input:{ports:number[];targetId:string;chatId?:string;root?:boolean;hash:string;length:number;timeoutMs:number}):Promise<Record<string,unknown>> {
  const root=input.root===true;
  if(root===Boolean(input.chatId))return {...exactDenied("EXACT_SUBMIT_BINDING_CONFLICT"),submitted:false};
  const href=root?"https://chatgpt.com/":"https://chatgpt.com/c/"+input.chatId;
  const bound=await findChatGptTarget({ports:input.ports,expectedTargetId:input.targetId,preferredChatId:input.chatId,requireChatId:!root,maxMessages:100,timeoutMs:input.timeoutMs});
  const t=bound.target;
  if(!bound.ok||!t?.web_socket_debugger_url||t.id!==input.targetId||t.chat_id!==(root?null:input.chatId)||t.url!==href)
    return {...exactDenied("EXACT_SUBMIT_TARGET_MISMATCH"),submitted:false};
  try {
    const raw=await callDevToolsRuntimeEvaluate(t.web_socket_debugger_url,buildExactBoundSubmitExpression(href,input.hash,input.length,root),input.timeoutMs,true);
    const result=raw && typeof raw==="object"?raw as Record<string,unknown>:{};
    if(result.ok===true&&result.submitted===true&&result.fresh_user_message===true&&result.user_message_hash===input.hash){
      if(!root)return {...result,target_id:t.id,chat_id:t.chat_id,automatic_retry_allowed:false};
      // Materialization must be observed on the same CDP endpoint and target,
      // not inferred from a new tab, a title or an echoed caller ID.
      const chat=result.materialized_chat_id;
      if(typeof chat!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(chat))
        return {...exactUnknown("EXACT_ROOT_MATERIALIZATION_UNVERIFIED"),submitted:false};
      const after=await findChatGptTarget({ports:[t.port],expectedTargetId:input.targetId,preferredChatId:chat,requireChatId:true,maxMessages:100,timeoutMs:input.timeoutMs});
      if(!after.ok||after.target?.id!==t.id||after.target?.chat_id!==chat||after.target?.url!=="https://chatgpt.com/c/"+chat||
        after.target?.web_socket_debugger_url!==t.web_socket_debugger_url)
        return {...exactUnknown("EXACT_ROOT_TARGET_REBIND_UNVERIFIED"),submitted:false};
      return {...result,target_id:t.id,chat_id:chat,automatic_retry_allowed:false};
    }
    if(result.mutation_attempted===false)return {...exactDenied(String(result.status??"EXACT_SUBMIT_BLOCKED")),submitted:false};
    return {...exactUnknown(String(result.status??"EXACT_SUBMIT_OUTCOME_UNKNOWN")),submitted:false};
  } catch {return {...exactUnknown("EXACT_SUBMIT_TRANSPORT_OUTCOME_UNKNOWN"),submitted:false};}
}

export function buildExactBoundSubmitExpression(href:string,hash:string,length:number,root=false):string {
  return "(async()=>{const expected="+JSON.stringify({href,hash,length,root})+";const read=()=>"+buildConversationStateExpression(100,true)+";"+String.raw`
  const deny=status=>({ok:false,status,submitted:false,mutation_attempted:false,outcome_unknown:false});
  const unknown=status=>({ok:false,status,submitted:false,mutation_attempted:true,outcome_unknown:true});
  const visible=node=>{if(!node)return false;for(let n=node;n;n=n.parentElement){const s=getComputedStyle(n);if(n.hidden||n.getAttribute('aria-hidden')==='true'||s.display==='none'||s.visibility==='hidden'||Number(s.opacity)===0)return false;}const r=node.getBoundingClientRect();return r.width>0&&r.height>0;};
  const digest=async text=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))),v=>v.toString(16).padStart(2,'0')).join('');
  const ready=()=>{
    if(location.href!==expected.href||document.visibilityState!=='visible'||!document.hasFocus())return null;
    const state=read(),composer=state.internalComposer;
    if(state.generating||state.toolBusy||state.composerActionMode!=='send'||state.clientStreamError.detected||!composer||
       !visible(composer)||!composer.matches('#prompt-textarea,[data-testid="prompt-textarea"]')||state.messages.length>=100||
       (expected.root?state.messages.length!==0:(state.messages.length>0&&state.messages.at(-1).role!=='assistant')))return null;
    const form=composer.closest('form');if(!form||form.querySelector('[data-testid*="attachment" i],[data-testid*="file-chip" i],[aria-busy="true"]'))return null;
    if(Array.from(form.querySelectorAll('input[type="file"]')).some(input=>input.files?.length>0))return null;
    if(Array.from(document.querySelectorAll('[role="dialog"],[aria-modal="true"]')).some(visible))return null;
    const candidates=Array.from(form.querySelectorAll('button[data-testid="send-button"],button[data-testid="composer-submit-button"],button[aria-label="Send prompt"],button[aria-label="Send message"],button[type="submit"]')).filter(visible);
    if(candidates.length!==1)return null;
    const button=candidates[0];if(button.disabled||button.getAttribute('aria-disabled')==='true'||button.closest('[inert]'))return null;
    const r=button.getBoundingClientRect(),hit=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    if(!hit||(hit!==button&&!button.contains(hit)))return null;
    return {composer,button,text:String(composer.value??composer.innerText??composer.textContent??''),messages:state.messages};
  };
  const before=ready();if(!before)return deny('EXACT_SUBMIT_NOT_READY');
  if(before.text.length!==expected.length||await digest(before.text)!==expected.hash)return deny('EXACT_SUBMIT_DRAFT_MISMATCH');
  const fresh=ready();
  if(!fresh||fresh.composer!==before.composer||fresh.button!==before.button||fresh.text!==before.text||JSON.stringify(fresh.messages)!==JSON.stringify(before.messages))return deny('EXACT_SUBMIT_PRECLICK_CHANGED');
  try{fresh.button.click();}catch{return unknown('EXACT_SUBMIT_CLICK_UNKNOWN');}
  try{for(let i=0;i<25;i++){
    await new Promise(resolve=>setTimeout(resolve,100));
    if(!document.hasFocus()||document.visibilityState!=='visible')return unknown('EXACT_SUBMIT_CONTEXT_LOST');
    const materialized=expected.root&&location.href!==expected.href ? /^https:\/\/chatgpt\.com\/c\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.exec(location.href) : null;
    if(location.href!==expected.href&&!materialized)return unknown('EXACT_SUBMIT_CONTEXT_LOST');
    const messages=read().messages,n=before.messages.length;
    if(messages.length<=n)continue;
    if(JSON.stringify(messages.slice(0,n))!==JSON.stringify(before.messages)||messages[n]?.role!=='user')return unknown('EXACT_SUBMIT_UNEXPECTED_MESSAGE');
    if(messages[n].text!==before.text||await digest(messages[n].text)!==expected.hash)return unknown('EXACT_SUBMIT_USER_MESSAGE_MISMATCH');
    if(expected.root&&!materialized)continue;
    return {ok:true,status:expected.root?'EXACT_ROOT_DRAFT_SUBMITTED':'EXACT_BOUND_DRAFT_SUBMITTED',submitted:true,fresh_user_message:true,user_message_hash:expected.hash,mutation_attempted:true,outcome_unknown:false,...(materialized?{materialized_chat_id:materialized[1]}:{})};
  }}catch{return unknown('EXACT_SUBMIT_POSTCONDITION_UNAVAILABLE');}
  return unknown('EXACT_SUBMIT_POSTCONDITION_UNVERIFIED');})()
`;
}

async function clickLatestAssistantMessageControl(input: z.infer<typeof messageControlClickInputSchema>): Promise<Record<string, unknown>> {
  const tabResult = await findChatGptTarget(input);
  if (!tabResult.ok || tabResult.target === null) {
    return { ...tabResult, ok: false, status: "CONTROL_TARGET_NOT_BOUND", clicked: false, policy: buildMessageControlClickPolicy() };
  }
  const target = tabResult.target;
  if (input.requireChatId && target.chat_id === null) {
    return { ...tabResult, ok: false, status: "NEED_CHAT_ID", clicked: false, policy: buildMessageControlClickPolicy() };
  }
  if (!target.web_socket_debugger_url) {
    return { ...tabResult, ok: false, status: "NEED_DEVTOOLS_WEBSOCKET", clicked: false, policy: buildMessageControlClickPolicy() };
  }
  if (!input.confirmAction) {
    return { ok: false, status: "CONFIRM_MESSAGE_CONTROL_CLICK_REQUIRED", clicked: false, action: input.action, selected: target, scans: tabResult.scans, policy: buildMessageControlClickPolicy() };
  }

  const result = await evaluateLatestAssistantControlClick(target.web_socket_debugger_url, input.action, input.timeoutMs);
  const clicked = typeof result === "object" && result !== null && (result as Record<string, unknown>).clicked === true;
  return { ok: clicked, status: clicked ? "MESSAGE_CONTROL_CLICKED" : "MESSAGE_CONTROL_NOT_AVAILABLE", action: input.action, selected: target, scans: tabResult.scans, result, policy: buildMessageControlClickPolicy() };
}

async function probeChatGptWatch(input: z.infer<typeof watchProbeInputSchema>): Promise<Record<string, unknown>> {
  const tabResult = await findChatGptTarget(input);
  if (!tabResult.ok || tabResult.target === null) {
    // A successful inventory establishes CDP reachability, not a unique chat
    // binding. Do not diagnose a healthy transport as down or recommend a
    // refresh when the caller actually needs to supply an exact binding.
    const devtoolsOk = tabResult.scans.some(scan =>
      typeof scan === "object" && scan !== null && "ok" in scan && scan.ok === true);
    const status = devtoolsOk ? "CHAT_BINDING_LOST" : "TRANSPORT_UNHEALTHY";
    return {
      ...tabResult,
      ok: false,
      status,
      binding_status: tabResult.status,
      probe: null,
      decision: planChatGptWatchNext({ ...input, devtoolsOk, chatBindingOk: false, currentStatus: status }),
      policy: buildWatchPolicy(),
    };
  }

  const target = tabResult.target;
  if (input.requireChatId && target.chat_id === null) {
    return {
      ...tabResult,
      ok: false,
      status: "CHAT_BINDING_LOST",
      probe: null,
      decision: planChatGptWatchNext({ ...input, devtoolsOk: true, chatBindingOk: false, currentStatus: "CHAT_BINDING_LOST" }),
      policy: buildWatchPolicy(),
    };
  }
  if (!target.web_socket_debugger_url) {
    return {
      ...tabResult,
      ok: false,
      status: "TRANSPORT_UNHEALTHY",
      probe: null,
      decision: planChatGptWatchNext({ ...input, devtoolsOk: false, chatBindingOk: Boolean(target.chat_id), currentStatus: "TRANSPORT_UNHEALTHY" }),
      policy: buildWatchPolicy(),
    };
  }

  let rawState: unknown;
  try {
    rawState = await evaluateConversationState(target.web_socket_debugger_url, input.maxMessages, input.timeoutMs);
  } catch (error) {
    return {
      ok: false,
      status: "TRANSPORT_UNHEALTHY",
      selected: target,
      scans: tabResult.scans,
      error: error instanceof Error ? error.message : String(error),
      probe: null,
      decision: planChatGptWatchNext({ ...input, devtoolsOk: false, chatBindingOk: Boolean(target.chat_id), currentStatus: "TRANSPORT_UNHEALTHY" }),
      policy: buildWatchPolicy(),
    };
  }

  const state = normalizeConversationState(rawState, input.maxMessages);
  const latestAssistant = state.latestAssistant;
  const latestHash = latestAssistant?.hash ?? null;
  const textLength = latestAssistant?.text.length ?? 0;
  const tailText = latestAssistant?.text.slice(-500) ?? "";
  const tailHash = tailText === "" ? null : hashChatGptArtifactText(tailText);
  const progress = buildWatchProgressEvidence(input, state, latestHash, textLength, tailHash);
  const currentStatus = classifyWatchProbeStatus(input, state, progress);
  const decision = planChatGptWatchNext({
    ...input,
    currentStatus,
    progressSeen: progress.progress_seen,
    composerActionMode: state.composerActionMode,
    devtoolsOk: true,
    chatBindingOk: !input.requireChatId || target.chat_id !== null,
  });

  return {
    ok: true,
    status: currentStatus,
    selected: target,
    scans: tabResult.scans,
    messages: state.messages,
    latest_assistant: latestAssistant,
    probe: {
      phase: input.phase,
      task_class: input.taskClass,
      attempt: input.attempt,
      latest_assistant_hash: latestHash,
      latest_assistant_text_length: textLength,
      latest_assistant_tail_hash: tailHash,
      composer_action_mode: state.composerActionMode,
      composer_stop_control_mode: state.composerStopControlMode,
      busy: state.busy,
      devtools_ok: true,
      chat_binding_ok: !input.requireChatId || target.chat_id !== null,
      outline: state.outline,
      scroll: state.scroll,
      tail_activity_mode: state.tailActivityMode,
      animated_status_mode: state.animatedStatusMode,
      client_stream_error: state.clientStreamError,
      latest_assistant_controls: state.latestAssistantControls,
    },
    progress,
    decision,
    context_update: {
      phase: input.phase,
      taskClass: input.taskClass,
      chatId: target.chat_id,
      sentAt: input.sentAt ?? null,
      lastSeenAssistantHash: latestHash,
      lastSeenTextLength: textLength,
      lastSeenTailHash: tailHash,
      lastSeenOutlineHash: state.outline.hash,
      lastSeenOutlineSectionCount: state.outline.section_count,
      lastSeenScrollHeight: state.scroll.height,
      lastProgressAt: progress.progress_seen ? new Date().toISOString() : (input.lastProgressAt ?? null),
      attempt: input.attempt + 1,
    },
    policy: buildWatchPolicy(),
  };
}

function planChatGptRunLoop(input: z.infer<typeof runLoopPlanInputSchema>): Record<string, unknown> {
  const stopReason = input.iteration >= input.maxIterations ? "max_iterations_reached" : null;
  if (stopReason !== null) {
    return buildRunLoopPlan(input, "STOP_FOR_USER", "RUN_LOOP_STOPPED", null, stopReason);
  }

  if (input.preAskReady === true || input.preAskStatus === "PRE_ASK_READY") {
    return buildRunLoopPlan(input, "RETURN_TO_CHAT", "PRE_ASK_READY", 0, "pre_ask_ready");
  }

  if (input.preAskStatus && input.preAskStatus.startsWith("PRE_ASK_BLOCKED_")) {
    return buildRunLoopPlan(input, "STOP_FOR_USER", input.preAskStatus, null, "pre_ask_blocked");
  }

  if (input.preAskStatus === "PRE_ASK_WAITING_REPLY") {
    return buildRunLoopPlan(input, "WAIT_AND_PROBE", "PRE_ASK_WAITING_REPLY", input.watchNextProbeAfterMs ?? null, "pre_ask_watch_waiting");
  }

  if (input.watchStatus === "READY_FOR_STABLE_CAPTURE") {
    return buildRunLoopPlan(input, "RUN_PRE_ASK_CAPTURE", "READY_FOR_STABLE_CAPTURE", 0, "watch_ready_for_stable_capture");
  }

  if (input.watchStatus === "TRANSPORT_UNHEALTHY" || input.watchStatus === "CHAT_BINDING_LOST" || input.watchStatus === "CLIENT_STREAM_ERROR" || input.watchStatus === "HUNG_STREAM_CANDIDATE" || input.watchStatus === "MAX_WATCH_EXPIRED") {
    return buildRunLoopPlan(input, "STOP_FOR_USER", input.watchStatus, null, "watch_hard_stop");
  }

  if (input.watchNextAction === "WAIT_AND_PROBE" || input.watchStatus === "STREAMING_PROGRESS" || input.watchStatus === "STREAMING_NO_RECENT_PROGRESS" || input.watchStatus === "WAITING_INITIAL_COOLDOWN" || input.watchStatus === "PROBING" || input.watchStatus === "STARTUP_WAITING_FOR_COMPOSER") {
    return buildRunLoopPlan(input, "WAIT_AND_PROBE", input.watchStatus ?? "WATCH_WAITING", input.watchNextProbeAfterMs ?? 30000, "watch_requires_more_observation");
  }

  if (input.phase === "startup") {
    return buildRunLoopPlan(input, "RUN_WATCH_PROBE", "STARTUP_PROBE_REQUIRED", 0, "startup_needs_probe");
  }

  return buildRunLoopPlan(input, "RUN_WATCH_PROBE", input.watchStatus ?? "WATCH_PROBE_REQUIRED", 0, "default_probe_required");
}

function buildRunLoopPlan(input: z.infer<typeof runLoopPlanInputSchema>, nextAction: string, status: string, delayMs: number | null, reason: string): Record<string, unknown> {
  return {
    ok: nextAction !== "STOP_FOR_USER",
    status,
    next_action: nextAction,
    next_probe_after_ms: delayMs,
    reason,
    iteration: input.iteration,
    next_iteration: nextAction === "RETURN_TO_CHAT" ? input.iteration + 1 : input.iteration,
    context: {
      phase: input.phase,
      taskClass: input.taskClass,
      chatId: input.chatId ?? null,
      workspacePath: input.workspacePath ?? null,
      beforeHead: input.beforeHead ?? null,
      sentAt: input.sentAt ?? null,
      lastProgressAt: input.lastProgressAt ?? null,
      attempt: input.attempt,
      lastSeenAssistantHash: input.lastSeenAssistantHash ?? null,
      lastSeenTextLength: input.lastSeenTextLength ?? null,
      lastSeenTailHash: input.lastSeenTailHash ?? null,
      lastSeenOutlineHash: input.lastSeenOutlineHash ?? null,
      lastSeenOutlineSectionCount: input.lastSeenOutlineSectionCount ?? null,
      lastSeenScrollHeight: input.lastSeenScrollHeight ?? null,
    },
    recommended_call: buildRunLoopRecommendedCall(input, nextAction),
    policy: {
      browser_mutation: false,
      prompt_injection: false,
      auto_submit: false,
      dom_write: false,
      schedules_future_work: false,
    },
  };
}

function buildRunLoopRecommendedCall(input: z.infer<typeof runLoopPlanInputSchema>, nextAction: string): Record<string, unknown> | null {
  if (nextAction === "RUN_WATCH_PROBE" || nextAction === "WAIT_AND_PROBE") {
    return {
      tool: "read_.browser.chatgpt.watch.probe",
      arguments: {
        preferredChatId: input.chatId ?? undefined,
        phase: input.phase === "pre_ask" || input.phase === "return_to_chat" ? "reply_watch" : input.phase,
        taskClass: input.taskClass,
        sentAt: input.sentAt,
        previousAssistantHash: input.lastSeenAssistantHash,
        previousTextLength: input.lastSeenTextLength,
        previousTailHash: input.lastSeenTailHash,
        previousOutlineHash: input.lastSeenOutlineHash,
        previousOutlineSectionCount: input.lastSeenOutlineSectionCount,
        previousScrollHeight: input.lastSeenScrollHeight,
        lastProgressAt: input.lastProgressAt,
        attempt: input.attempt + 1,
      },
    };
  }
  if (nextAction === "RUN_PRE_ASK_CAPTURE") {
    return {
      tool: "read_.browser.chatgpt.implementation.ask.preflight.capture",
      arguments: {
        workspacePath: input.workspacePath,
        beforeHead: input.beforeHead,
        preferredChatId: input.chatId,
        watchMode: "probe_only",
        watchPhase: "reply_watch",
        watchTaskClass: input.taskClass,
        watchSentAt: input.sentAt,
        watchLastProgressAt: input.lastProgressAt,
        watchAttempt: input.attempt,
        watchPreviousAssistantHash: input.lastSeenAssistantHash,
        watchPreviousTextLength: input.lastSeenTextLength,
        watchPreviousTailHash: input.lastSeenTailHash,
        watchPreviousOutlineHash: input.lastSeenOutlineHash,
        watchPreviousOutlineSectionCount: input.lastSeenOutlineSectionCount,
        watchPreviousScrollHeight: input.lastSeenScrollHeight,
      },
    };
  }
  return null;
}

export function buildWatchProgressEvidence(
  input: z.infer<typeof watchProbeInputSchema>,
  state: NormalizedConversationState,
  latestHash: string | null,
  textLength: number,
  tailHash: string | null,
): Record<string, unknown> & { progress_seen: boolean } {
  const evidence = {
    assistant_hash_changed: Boolean(input.previousAssistantHash && latestHash && input.previousAssistantHash !== latestHash),
    assistant_hash_newer_than_baseline: Boolean(input.baselineAssistantHash && latestHash && input.baselineAssistantHash !== latestHash),
    assistant_text_length_grew: typeof input.previousTextLength === "number" && textLength > input.previousTextLength,
    assistant_tail_hash_changed: Boolean(input.previousTailHash && tailHash && input.previousTailHash !== tailHash),
    outline_section_count_changed: state.outline.visible && typeof input.previousOutlineSectionCount === "number" && state.outline.section_count !== input.previousOutlineSectionCount,
    outline_hash_changed: Boolean(input.previousOutlineHash && state.outline.hash && input.previousOutlineHash !== state.outline.hash),
    scroll_height_changed: typeof input.previousScrollHeight === "number" && state.scroll.height !== input.previousScrollHeight,
    composer_stop_visible: state.composerActionMode === "stop",
    active_busy_signal: state.busy,
  };
  const strongSignals = [evidence.assistant_hash_changed, evidence.assistant_text_length_grew, evidence.assistant_tail_hash_changed];
  // Global scroll and a persistent busy signal are diagnostics, not new answer progress.
  const supplementalSignals = [evidence.outline_section_count_changed, evidence.outline_hash_changed];
  const progressSeen = strongSignals.some(Boolean) || supplementalSignals.some(Boolean);
  const progressScore = Math.min(1, strongSignals.filter(Boolean).length * 0.35 + supplementalSignals.filter(Boolean).length * 0.15);
  return { ...evidence, progress_seen: progressSeen, progress_score: progressScore };
}

export function classifyWatchProbeStatus(input: z.infer<typeof watchProbeInputSchema>, state: NormalizedConversationState, progress: { progress_seen: boolean }): string {
  if (state.clientStreamError.detected) {
    return state.clientStreamError.mode === "rate_limited" ? "RATE_LIMITED" : "CLIENT_STREAM_ERROR";
  }

  if (input.phase === "startup") {
    return state.composerActionMode === "send" || state.composerActionMode === "disabled" ? "STARTUP_READY" : "STARTUP_WAITING_FOR_COMPOSER";
  }

  if (progress.progress_seen) {
    return "STREAMING_PROGRESS";
  }

  if (state.composerActionMode === "stop" || state.busy) {
    return "STREAMING_NO_RECENT_PROGRESS";
  }

  if (state.composerActionMode === "send") {
    return "LIKELY_STABLE";
  }

  return state.busy ? "PROBING" : "LIKELY_STABLE";
}

function planChatGptWatchNext(input: z.infer<typeof watchNextInputSchema>): Record<string, unknown> {
  const policy = resolveWatchPolicy(input);
  const now = Date.now();
  const sentAtMs = parseTimeMs(input.sentAt);
  const lastProgressAtMs = parseTimeMs(input.lastProgressAt);
  const elapsedSinceSendMs = sentAtMs === null ? null : Math.max(0, now - sentAtMs);
  const lastProgressAgeMs = lastProgressAtMs === null
    ? elapsedSinceSendMs
    : Math.max(0, now - lastProgressAtMs);

  if (!input.devtoolsOk) {
    return { status: "TRANSPORT_UNHEALTHY", next_action: "STOP_FOR_USER_OR_REFRESH", next_probe_after_ms: null, soft_recovery_actions: buildSoftRecoveryActions("TRANSPORT_UNHEALTHY"), policy, evidence: { devtools_ok: false, chat_binding_ok: input.chatBindingOk } };
  }
  if (!input.chatBindingOk) {
    return { status: "CHAT_BINDING_LOST", next_action: "STOP_FOR_USER_OR_REBIND", next_probe_after_ms: null, soft_recovery_actions: buildSoftRecoveryActions("CHAT_BINDING_LOST"), policy, evidence: { devtools_ok: input.devtoolsOk, chat_binding_ok: false } };
  }

  if (input.currentStatus === "CLIENT_STREAM_ERROR") {
    return { status: "CLIENT_STREAM_ERROR", next_action: "STOP_FOR_USER_OR_RETRY", next_probe_after_ms: null, soft_recovery_actions: buildSoftRecoveryActions("CLIENT_STREAM_ERROR"), policy, evidence: { client_stream_error: true } };
  }

  if (input.currentStatus === "RATE_LIMITED") {
    // ChatGPT's own "Too many requests" modal explicitly says to wait a few minutes - retrying on
    // the normal quick_probe/backoff cadence just re-triggers the same limit. Wait long (90s) and
    // do not treat this as a hard stop; it usually clears on its own.
    return { status: "RATE_LIMITED", next_action: "WAIT_AND_PROBE", next_probe_after_ms: 90000, recommended_profile: "quick_probe", soft_recovery_actions: buildSoftRecoveryActions("RATE_LIMITED"), policy, evidence: { rate_limited: true } };
  }

  if (input.phase === "after_send" && elapsedSinceSendMs !== null && elapsedSinceSendMs < policy.initial_cooldown_ms) {
    return { status: "WAITING_INITIAL_COOLDOWN", next_action: "WAIT_AND_PROBE", next_probe_after_ms: policy.initial_cooldown_ms - elapsedSinceSendMs, policy, evidence: { elapsed_since_send_ms: elapsedSinceSendMs } };
  }

  if (input.currentStatus === "LIKELY_STABLE" && input.composerActionMode === "send") {
    return { status: "READY_FOR_STABLE_CAPTURE", next_action: "RUN_STABLE_CAPTURE", next_probe_after_ms: 0, recommended_profile: "stable_capture", policy, evidence: { composer_action_mode: input.composerActionMode } };
  }

  if (input.progressSeen) {
    return { status: "STREAMING_PROGRESS", next_action: "WAIT_AND_PROBE", next_probe_after_ms: selectBackoff(policy.backoff_ms, input.attempt), recommended_profile: "quick_probe", policy, evidence: { progress_seen: true, last_progress_age_ms: lastProgressAgeMs } };
  }

  if (input.composerActionMode === "stop" && lastProgressAgeMs !== null && lastProgressAgeMs >= policy.no_progress_hard_ms) {
    return { status: "HUNG_STREAM_CANDIDATE", next_action: "STOP_FOR_USER_OR_REFRESH", next_probe_after_ms: null, soft_recovery_actions: buildSoftRecoveryActions("HUNG_STREAM_CANDIDATE"), policy, evidence: { last_progress_age_ms: lastProgressAgeMs, no_progress_hard_ms: policy.no_progress_hard_ms } };
  }

  if (elapsedSinceSendMs !== null && elapsedSinceSendMs >= policy.max_watch_ms) {
    return { status: "MAX_WATCH_EXPIRED", next_action: "STOP_FOR_USER_OR_CAPTURE_CURRENT", next_probe_after_ms: null, soft_recovery_actions: buildSoftRecoveryActions("MAX_WATCH_EXPIRED"), policy, evidence: { elapsed_since_send_ms: elapsedSinceSendMs, max_watch_ms: policy.max_watch_ms } };
  }

  return { status: input.currentStatus ?? "PROBING", next_action: "WAIT_AND_PROBE", next_probe_after_ms: selectBackoff(policy.backoff_ms, input.attempt), recommended_profile: "quick_probe", policy, evidence: { elapsed_since_send_ms: elapsedSinceSendMs, last_progress_age_ms: lastProgressAgeMs } };
}

function buildSoftRecoveryActions(status: string): string[] {
  if (status === "CLIENT_STREAM_ERROR") return ["CLICK_LATEST_RETRY", "REFRESH_PAGE", "OPEN_FRESH_CHAT"];
  if (status === "RATE_LIMITED") return ["WAIT_LONGER", "DO_NOT_REFRESH", "DO_NOT_RETRY_IMMEDIATELY"];
  if (status === "HUNG_STREAM_CANDIDATE") return ["COPY_LATEST_ASSISTANT", "CLICK_LATEST_RETHINK", "CLICK_LATEST_REGENERATE", "REFRESH_PAGE"];
  if (status === "MAX_WATCH_EXPIRED") return ["COPY_LATEST_ASSISTANT", "CAPTURE_CURRENT_ASSISTANT", "CLICK_LATEST_RETHINK", "OPEN_FRESH_CHAT"];
  if (status === "CHAT_BINDING_LOST") return ["RE_BIND_CHAT", "OPEN_FRESH_CHAT"];
  if (status === "TRANSPORT_UNHEALTHY") return ["REFRESH_PAGE", "OPEN_FRESH_CHAT"];
  return [];
}

function resolveWatchPolicy(input: z.infer<typeof watchNextInputSchema>): Record<string, number | number[] | string> & { initial_cooldown_ms: number; max_watch_ms: number; no_progress_hard_ms: number; backoff_ms: number[] } {
  const byClass: Record<z.infer<typeof watchTaskClassSchema>, { initial: number; max: number; noProgressHard: number; backoff: number[]; base: number; inputMs: number; outputMs: number }> = {
    startup_light: { initial: 500, max: 60000, noProgressHard: 15000, backoff: [500, 1000, 1500, 2500], base: 500, inputMs: 1, outputMs: 5 },
    tiny_validation: { initial: 3000, max: 30000, noProgressHard: 15000, backoff: [3000, 5000, 8000], base: 5000, inputMs: 2, outputMs: 30 },
    short_reply: { initial: 8000, max: 60000, noProgressHard: 30000, backoff: [8000, 12000, 15000], base: 10000, inputMs: 3, outputMs: 35 },
    normal_answer: { initial: 30000, max: 180000, noProgressHard: 90000, backoff: [20000, 30000, 45000], base: 15000, inputMs: 4, outputMs: 40 },
    code_patch: { initial: 30000, max: 600000, noProgressHard: 180000, backoff: [20000, 30000, 45000, 60000], base: 45000, inputMs: 6, outputMs: 50 },
    repo_scan: { initial: 60000, max: 900000, noProgressHard: 240000, backoff: [30000, 45000, 60000, 90000], base: 60000, inputMs: 8, outputMs: 55 },
    repo_rc_implementation: { initial: 60000, max: 1200000, noProgressHard: 240000, backoff: [30000, 45000, 60000, 90000], base: 90000, inputMs: 8, outputMs: 60 },
    repair_iteration: { initial: 30000, max: 900000, noProgressHard: 180000, backoff: [20000, 30000, 45000, 60000], base: 45000, inputMs: 6, outputMs: 50 },
  };
  const selected = byClass[input.taskClass];
  const tokenEstimate = selected.base + (input.inputTokens ?? 0) * selected.inputMs + (input.expectedOutputTokens ?? 0) * selected.outputMs;
  return {
    source: "task_class_token_estimate",
    task_class: input.taskClass,
    initial_cooldown_ms: readNumberEnv("CONSOLE_CHATGPT_REPLY_INITIAL_COOLDOWN_MS", selected.initial),
    estimated_watch_ms: Math.min(selected.max, Math.max(selected.initial, tokenEstimate)),
    max_watch_ms: readNumberEnv("CONSOLE_CHATGPT_REPLY_MAX_WATCH_MS", selected.max),
    no_progress_hard_ms: readNumberEnv("CONSOLE_CHATGPT_REPLY_NO_PROGRESS_HARD_MS", selected.noProgressHard),
    backoff_ms: readNumberListEnv("CONSOLE_CHATGPT_REPLY_BACKOFF_MS", selected.backoff),
  };
}

function buildWatchPolicy(): Record<string, unknown> {
  return { browser_mutation: false, prompt_injection: false, auto_submit: false, dom_write: false, progress_aware: true, outline_signal: true, scroll_signal: true, recovery_signal_only: true, client_stream_error_signal: true, env_overrides: ["CONSOLE_CHATGPT_REPLY_INITIAL_COOLDOWN_MS", "CONSOLE_CHATGPT_REPLY_MAX_WATCH_MS", "CONSOLE_CHATGPT_REPLY_NO_PROGRESS_HARD_MS", "CONSOLE_CHATGPT_REPLY_BACKOFF_MS"] };
}

function parseTimeMs(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function selectBackoff(values: number[], attempt: number): number {
  return values[Math.min(Math.max(0, attempt), Math.max(0, values.length - 1))] ?? 30000;
}

function readNumberEnv(name: string, fallback: number): number {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readNumberListEnv(name: string, fallback: number[]): number[] {
  const value = process.env[name];
  if (!value) return fallback;
  const parsed = value.split(",").map((item) => Number.parseInt(item.trim(), 10)).filter((item) => Number.isFinite(item) && item >= 0);
  return parsed.length > 0 ? parsed : fallback;
}

async function settleChatGptAnswer(input: z.infer<typeof answerSettleInputSchema>): Promise<Record<string, unknown>> {
  const tabResult = await findChatGptTarget(input);
  if (!tabResult.ok || tabResult.target === null) {
    return { ...tabResult, messages: [], latest_assistant: null, settled: false, ready_for_gate: false, policy: buildAnswerSettlePolicy() };
  }

  const target = tabResult.target;
  if (input.requireChatId && target.chat_id === null) {
    return { ...tabResult, ok: false, status: "NEED_CHAT_ID", messages: [], latest_assistant: null, settled: false, ready_for_gate: false, policy: buildAnswerSettlePolicy() };
  }
  if (!target.web_socket_debugger_url) {
    return { ...tabResult, ok: false, status: "NEED_DEVTOOLS_WEBSOCKET", messages: [], latest_assistant: null, settled: false, ready_for_gate: false, policy: buildAnswerSettlePolicy() };
  }

  const timing = resolveAnswerSettleTiming(input);
  const observationStartedAt = Date.now();
  const deadline = observationStartedAt + timing.maxWaitMs;
  let stableSamples = 0;
  let previousAssistantHash: string | null = null;
  let previousActivitySignature: string | null = null;
  let idleSince: number | null = null;
  let assistantHashStableSince: number | null = null;
  let lastState: NormalizedConversationState | null = null;

  while (Date.now() <= deadline) {
    let rawState: unknown;
    try {
      rawState = await evaluateConversationState(target.web_socket_debugger_url, input.maxMessages, input.timeoutMs);
    } catch (error) {
      return { ok: false, status: "CONVERSATION_STATE_EVALUATE_FAILED", settled: false, ready_for_gate: false, selected: target, scans: tabResult.scans, messages: [], latest_assistant: null, stability: { stable_samples: stableSamples, min_stable_samples: timing.minStableSamples, busy: null, composer_action_mode: null, composer_control_reason: null, composer_stop_control_mode: null, composer_stop_control_reason: null, composer_control_count: null, visible_composer_control_count: null, hidden_composer_control_count: null, sidebar_activity_mode: null, sidebar_activity_reason: null, animated_status_mode: null, animated_status_reason: null, animated_status_text: null, tail_activity_mode: null, tail_activity_reason: null, tail_activity_text: null, require_composer_send_mode: input.requireComposerSendMode, idle_quiet_ms: timing.idleQuietMs, composer_stop_confirm_ms: timing.composerStopConfirmMs, waited_ms: Date.now() - observationStartedAt, observation_budget_ms: timing.observationBudgetMs, max_wait_ms: timing.maxWaitMs, evaluation_error: error instanceof Error ? error.message : String(error) }, policy: buildAnswerSettlePolicy() };
    }
    const state = normalizeConversationState(rawState, input.maxMessages);
    lastState = state;
    const latestAssistant = state.latestAssistant;
    if (isDeletedConversationPlaceholder(latestAssistant?.text)) {
      return { ok: false, status: "ANSWER_CONVERSATION_DELETED", settled: false, ready_for_gate: false, selected: target, scans: tabResult.scans, messages: state.messages, latest_assistant: null, deleted_placeholder: latestAssistant, stability: { stable_samples: stableSamples, min_stable_samples: timing.minStableSamples, busy: state.busy, composer_action_mode: state.composerActionMode, composer_control_reason: state.composerControlReason, waited_ms: Date.now() - observationStartedAt, observation_budget_ms: timing.observationBudgetMs, max_wait_ms: timing.maxWaitMs }, policy: buildAnswerSettlePolicy() };
    }
    const currentHash = latestAssistant?.hash ?? null;
    const hasNewAssistant = state.messages.at(-1)?.role === "assistant" && currentHash !== null && currentHash !== input.baselineAssistantHash && currentHash !== input.lastGuardedAssistantHash;
    const now = Date.now();
    if (state.activitySignature === previousActivitySignature && !state.busy) {
      idleSince ??= now;
    } else {
      idleSince = null;
    }
    if (currentHash !== null && currentHash === previousAssistantHash && !state.busy) {
      assistantHashStableSince ??= now;
    } else {
      assistantHashStableSince = null;
    }
    previousActivitySignature = state.activitySignature;
    const idleStableMs = idleSince === null ? 0 : now - idleSince;
    const assistantHashStableMs = assistantHashStableSince === null ? 0 : now - assistantHashStableSince;
    const stickyStopCandidate = state.composerStopControlMode === "visible_idle_unconfirmed" && !state.busy;
    const stickyStopConfirmed = stickyStopCandidate && assistantHashStableMs >= timing.composerStopConfirmMs;
    const idleQuiet = idleStableMs >= timing.idleQuietMs;
    const noVisibleActivity = state.sidebarActivityMode === "idle" && state.animatedStatusMode === "not_found" && state.tailActivityMode === "not_found";
    const hungObservationMs = Math.max(30000, timing.composerStopConfirmMs * 4);
    void stickyStopConfirmed;
    void noVisibleActivity;
    void hungObservationMs;
    // Do not stop early on an ambiguous sticky Stop control. Long repository runs can legitimately
    // spend minutes in tool execution without another visible busy signal. Keep observing until the
    // configured settle deadline; the final timeout path preserves hung-stream diagnostics while
    // the strict composer-send gate still prevents partial assistant capture.

    // A visible Stop control is generation authority, even when every secondary busy signal is idle.
    // Never turn a quiet/sticky Stop button into a successful settle: that can capture a partial or stale
    // assistant artifact. stickyStopConfirmed remains diagnostic evidence for hung-stream recovery only.
    const composerReady = state.composerActionMode !== "stop" && (!input.requireComposerSendMode || state.composerActionMode === "send" || state.composerActionMode === "disabled");

    if (hasNewAssistant && idleQuiet && composerReady && currentHash === previousAssistantHash) {
      stableSamples += 1;
    } else if (hasNewAssistant && idleQuiet && composerReady) {
      stableSamples = 1;
    } else {
      stableSamples = 0;
    }

    previousAssistantHash = currentHash;

    if (hasNewAssistant && stableSamples >= timing.minStableSamples) {
      const binding = target.chat_id === null ? null : createChatGptSessionBinding({ url: target.url ?? "", boundAt: new Date().toISOString(), baselineAssistantHash: latestAssistant?.hash ?? null });
      return { ok: true, status: "ANSWER_STABLE", settled: true, ready_for_gate: true, selected: target, scans: tabResult.scans, binding, cursor: binding === null ? null : createChatGptArtifactCursor(binding), messages: state.messages, latest_assistant: latestAssistant, stability: { stable_samples: stableSamples, min_stable_samples: timing.minStableSamples, busy: state.busy, composer_action_mode: state.composerActionMode, composer_control_reason: state.composerControlReason, composer_stop_control_mode: state.composerStopControlMode, composer_stop_control_reason: state.composerStopControlReason, composer_control_count: state.composerControlCount, visible_composer_control_count: state.visibleComposerControlCount, hidden_composer_control_count: state.hiddenComposerControlCount, composer_control_snapshot: state.composerControlSnapshot, sidebar_activity_mode: state.sidebarActivityMode, sidebar_activity_reason: state.sidebarActivityReason, animated_status_mode: state.animatedStatusMode, animated_status_reason: state.animatedStatusReason, animated_status_text: state.animatedStatusText, tail_activity_mode: state.tailActivityMode, tail_activity_reason: state.tailActivityReason, tail_activity_text: state.tailActivityText, require_composer_send_mode: input.requireComposerSendMode, idle_quiet_ms: timing.idleQuietMs, composer_stop_confirm_ms: timing.composerStopConfirmMs, idle_since_ms: idleSince === null ? null : now - idleSince, waited_ms: Date.now() - observationStartedAt, observation_budget_ms: timing.observationBudgetMs, max_wait_ms: timing.maxWaitMs }, policy: buildAnswerSettlePolicy() };
    }

    await delay(timing.pollMs);
  }

  const finalComposerMode = lastState?.composerActionMode ?? null;
  const strictComposerBlocked = input.requireComposerSendMode && finalComposerMode !== "send" && finalComposerMode !== "disabled";
  const staleComposerStopCandidate = strictComposerBlocked && lastState?.composerStopControlMode === "visible_idle_unconfirmed";
  const finalStatus = staleComposerStopCandidate ? "ANSWER_IDLE_BUT_COMPOSER_STOP_STALE_CANDIDATE" : (strictComposerBlocked ? "ANSWER_IDLE_BUT_COMPOSER_NOT_SEND" : "ANSWER_MAX_WAIT_EXPIRED");
  const hungState = buildHungStreamCandidate(finalStatus, lastState, input.requireComposerSendMode, timing, Date.now() - observationStartedAt);
  const refreshProbe = buildRefreshProbeRecommendation(finalStatus, lastState, input.requireComposerSendMode, hungState);
  return { ok: false, status: finalStatus, settled: false, ready_for_gate: false, hung_stream_candidate: hungState, refresh_probe: refreshProbe, selected: target, scans: tabResult.scans, messages: lastState?.messages ?? [], latest_assistant: lastState?.latestAssistant ?? null, stability: { stable_samples: stableSamples, min_stable_samples: timing.minStableSamples, busy: lastState?.busy ?? null, composer_action_mode: finalComposerMode, composer_control_reason: lastState?.composerControlReason ?? null, composer_stop_control_mode: lastState?.composerStopControlMode ?? null, composer_stop_control_reason: lastState?.composerStopControlReason ?? null, composer_control_count: lastState?.composerControlCount ?? null, visible_composer_control_count: lastState?.visibleComposerControlCount ?? null, hidden_composer_control_count: lastState?.hiddenComposerControlCount ?? null, composer_control_snapshot: lastState?.composerControlSnapshot ?? null, sidebar_activity_mode: lastState?.sidebarActivityMode ?? null, sidebar_activity_reason: lastState?.sidebarActivityReason ?? null, animated_status_mode: lastState?.animatedStatusMode ?? null, animated_status_reason: lastState?.animatedStatusReason ?? null, animated_status_text: lastState?.animatedStatusText ?? null, tail_activity_mode: lastState?.tailActivityMode ?? null, tail_activity_reason: lastState?.tailActivityReason ?? null, tail_activity_text: lastState?.tailActivityText ?? null, require_composer_send_mode: input.requireComposerSendMode, idle_quiet_ms: timing.idleQuietMs, composer_stop_confirm_ms: timing.composerStopConfirmMs, waited_ms: Date.now() - observationStartedAt, observation_budget_ms: timing.observationBudgetMs, max_wait_ms: timing.maxWaitMs }, policy: buildAnswerSettlePolicy() };
}

export function selectExactTaskBinding(candidates: BoundTarget[], expectedTaskId: string, latestUserTextByTargetId: Readonly<Record<string, string>>): { ok: boolean; status: string; target: BoundTarget | null } {
  const marker = `Task ID: ${expectedTaskId}`;
  const matches = candidates.filter((candidate) => typeof candidate.id === "string" && latestUserTextByTargetId[candidate.id]?.includes(marker));
  if (matches.length === 1) return { ok: true, status: "BOUND_BY_TASK_ID", target: matches[0] };
  return { ok: false, status: matches.length > 1 ? "TASK_BINDING_AMBIGUOUS" : "TASK_BINDING_NOT_FOUND", target: null };
}

async function findChatGptTarget(input: z.infer<typeof messageCaptureInputSchema>): Promise<{ ok: boolean; status: string; target: BoundTarget | null; candidates: BoundTarget[]; scans: unknown[] }> {
  const scans = [];
  const candidates: BoundTarget[] = [];
  for (const port of [...new Set(input.ports)]) {
    try {
      const targets = await readDevToolsTargetList(port, input.timeoutMs);
      scans.push({ port, ok: true, target_count: targets.length });
      for (const target of targets) {
        const normalized = normalizeTarget(port, target);
        if (normalized !== null) candidates.push(normalized);
      }
    } catch (error) {
      scans.push({ port, ok: false, error: error instanceof Error ? error.message : String(error) });
    }
  }
  const exactTargetMatches = input.expectedTargetId ? candidates.filter((candidate) => candidate.id === input.expectedTargetId) : [];
  if (exactTargetMatches.length > 1) {
    return { ok: false, status: "TARGET_BINDING_AMBIGUOUS", target: null, candidates, scans };
  }
  if (exactTargetMatches.length === 1) {
    const target = exactTargetMatches[0];
    // A browser target can navigate to a different conversation while retaining
    // its ID. Both explicit identities must agree before any DOM operation.
    if (input.preferredChatId && target.chat_id !== input.preferredChatId) {
      return { ok: false, status: "CHAT_TARGET_BINDING_MISMATCH", target: null, candidates, scans };
    }
    return { ok: true, status: "BOUND", target, candidates, scans };
  }

  const chatMatches = input.preferredChatId ? candidates.filter((candidate) => candidate.chat_id === input.preferredChatId) : [];
  if (chatMatches.length === 1) {
    return { ok: true, status: input.expectedTargetId ? "BOUND_REBOUND_BY_CHAT_ID" : "BOUND", target: chatMatches[0], candidates, scans };
  }
  if (chatMatches.length > 1) {
    return { ok: false, status: "CHAT_BINDING_AMBIGUOUS", target: null, candidates, scans };
  }

  if (input.expectedTaskId) {
    const latestUserTextByTargetId: Record<string, string> = {};
    for (const candidate of candidates) {
      if (!candidate.id || !candidate.web_socket_debugger_url || candidate.chat_id === null) continue;
      try {
        const rawMessages = await evaluateMessageDom(candidate.web_socket_debugger_url, input.maxMessages, input.timeoutMs);
        const messages = normalizeMessages(rawMessages, input.maxMessages);
        const latestUser = [...messages].reverse().find((message) => message.role === "user") ?? null;
        if (latestUser) latestUserTextByTargetId[candidate.id] = latestUser.text;
      } catch {
        // Ignore stale/closing tabs and continue checking exact task identity on remaining targets.
      }
    }
    const selected = selectExactTaskBinding(candidates, input.expectedTaskId, latestUserTextByTargetId);
    return { ...selected, candidates, scans };
  }

  return { ok: false, status: "NEED_EXACT_BINDING", target: null, candidates, scans };
}

function normalizeTarget(port: number, target: BrowserDebugTarget): BoundTarget | null { const url = typeof target.url === "string" ? target.url : ""; if (target.type !== "page" || !isChatGptUrl(url)) return null; return { ...target, port, chat_id: extractChatGptChatId(url), web_socket_debugger_url: target.webSocketDebuggerUrl ?? null }; }
function isChatGptUrl(rawUrl: string): boolean { try { const url = new URL(rawUrl); const host = url.hostname.toLowerCase(); return host === "chatgpt.com" || host.endsWith(".chatgpt.com") || host === "chat.openai.com"; } catch { return false; } }
async function readDevToolsTargetList(port: number, timeoutMs: number): Promise<BrowserDebugTarget[]> { const raw = await readLoopbackText(port, "/json/list", timeoutMs); const parsed = JSON.parse(raw) as unknown; if (!Array.isArray(parsed)) throw new Error("DevTools target list did not return an array."); return parsed as BrowserDebugTarget[]; }
function readLoopbackText(port: number, path: string, timeoutMs: number): Promise<string> { return new Promise((resolve, reject) => { const req = request({ host: "127.0.0.1", port, path, method: "GET", timeout: timeoutMs }, (res) => { const chunks: Buffer[] = []; res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk))); res.on("end", () => resolve(Buffer.concat(chunks).toString("utf8"))); }); req.on("timeout", () => req.destroy(new Error(`DevTools request timed out on port ${port}.`))); req.on("error", reject); req.end(); }); }
function resolveAnswerSettleTiming(input: z.infer<typeof answerSettleInputSchema>): AnswerSettleTiming {
  const profileTiming: Record<z.infer<typeof answerSettleInputSchema>["readinessProfile"], AnswerSettleTiming> = {
    quick_probe: { maxWaitMs: 60000, observationBudgetMs: 12000, pollMs: 750, minStableSamples: 3, idleQuietMs: 2000, composerStopConfirmMs: 4000 },
    rc_gate: { maxWaitMs: 300000, observationBudgetMs: 30000, pollMs: 1000, minStableSamples: 5, idleQuietMs: 2000, composerStopConfirmMs: 8000 },
    long_run: { maxWaitMs: 600000, observationBudgetMs: 45000, pollMs: 1500, minStableSamples: 6, idleQuietMs: 3000, composerStopConfirmMs: 12000 },
  };

  return {
    maxWaitMs: input.maxWaitMs ?? profileTiming[input.readinessProfile].maxWaitMs,
    observationBudgetMs: input.observationBudgetMs ?? profileTiming[input.readinessProfile].observationBudgetMs,
    pollMs: input.pollMs ?? profileTiming[input.readinessProfile].pollMs,
    minStableSamples: input.minStableSamples ?? profileTiming[input.readinessProfile].minStableSamples,
    idleQuietMs: input.idleQuietMs ?? profileTiming[input.readinessProfile].idleQuietMs,
    composerStopConfirmMs: input.composerStopConfirmMs ?? profileTiming[input.readinessProfile].composerStopConfirmMs,
  };
}

function buildMessageCapturePolicy(): Record<string, unknown> {
  return { browser_mutation: false, prompt_injection: false, auto_submit: false, dom_write: false };
}

function buildMessageControlClickPolicy(): Record<string, unknown> {
  return { browser_mutation: true, prompt_injection: false, auto_submit: false, dom_write: true, requires_explicit_confirmation: true, revalidates_latest_assistant_control: true };
}

function buildSessionControlInventoryPolicy(): Record<string, unknown> {
  return { browser_mutation: false, reads_visible_controls: true, activates_controls: false, observation_only: true, grants_authority: false, verifies_clipboard: false };
}

function buildSessionControlCopyPolicy(): Record<string, unknown> {
  return { browser_mutation: true, copy_only: true, activates_generation: false, requires_explicit_confirmation: true };
}

function buildSessionControlActivatePolicy(): Record<string, unknown> {
  return { browser_mutation: true, activates_existing_visible_control_only: true, accepts_text: false, requires_explicit_confirmation: true };
}

function buildAnswerSettlePolicy(): Record<string, unknown> {
  return { browser_mutation: false, prompt_injection: false, auto_submit: false, dom_write: false, waits_for_stable_assistant: true, requires_idle_quiet_window: true };
}

async function evaluateLatestAssistantControlClick(webSocketUrl: string, action: z.infer<typeof messageControlClickInputSchema>["action"], timeoutMs: number): Promise<unknown> {
  return callDevToolsRuntimeEvaluate(webSocketUrl, buildLatestAssistantControlClickExpression(action), timeoutMs);
}

function buildLatestAssistantControlClickExpression(action: z.infer<typeof messageControlClickInputSchema>["action"]): string {
  const actionJson = JSON.stringify(action);
  return `(() => { const action = ${actionJson}; const nodes = Array.from(document.querySelectorAll('[data-message-author-role]')); const latestAssistantNode = [...nodes].reverse().find((node) => node.getAttribute('data-message-author-role') === 'assistant') || null; const isVisibleActionable = (node) => { if (!(node instanceof HTMLElement)) return false; if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false; const rect = node.getBoundingClientRect(); if (rect.width <= 0 || rect.height <= 0) return false; const style = window.getComputedStyle(node); if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity || '1') === 0) return false; return true; }; if (!latestAssistantNode) return { clicked: false, status: 'LATEST_ASSISTANT_NOT_FOUND', action }; const buttons = Array.from(latestAssistantNode.querySelectorAll('button, [role="button"]')).filter(isVisibleActionable); const patterns = { copy: /copy|копир|скопир/i, retry: /retry|try again|повторить|повторіть/i, regenerate: /regenerate|rerun|generate again|обнов|перегенер|сгенер/i, rethink: /rethink|think again|перепродум|подум|reason/i }; const pattern = patterns[action]; const labeled = buttons.map((node, index) => ({ node, index, label: String(node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('data-testid') || node.getAttribute('title') || '').trim() })); const match = labeled.find((item) => pattern.test(item.label)); if (!match) return { clicked: false, status: 'CONTROL_NOT_FOUND', action, button_count: buttons.length, labels: labeled.map((item) => item.label).slice(0, 20) }; match.node.click(); return { clicked: true, status: 'CONTROL_CLICKED', action, matched_index: match.index, matched_label: match.label, button_count: buttons.length, labels: labeled.map((item) => item.label).slice(0, 20) }; })()`;
}

async function evaluateMessageDom(webSocketUrl: string, maxMessages: number, timeoutMs: number): Promise<unknown> { return callDevToolsRuntimeEvaluate(webSocketUrl, buildMessageDomExpression(maxMessages), timeoutMs); }
export function buildMessageDomExpression(maxMessages:number):string { return buildChatGptMessageCaptureExpression(maxMessages); }

async function evaluateConversationState(webSocketUrl: string, maxMessages: number, timeoutMs: number): Promise<unknown> { return callDevToolsRuntimeEvaluate(webSocketUrl, buildConversationStateExpression(maxMessages), timeoutMs); }
export function buildConversationStateExpression(maxMessages: number, internalNodes = false): string { return `(() => { const {messages,latestAssistantNode,currentAssistantNode} = ${buildChatGptMessageCaptureExpression(maxMessages,true)}; const controlSelectors = ['button[data-testid="stop-button"]', 'button[data-testid="composer-stop-button"]', 'button[data-testid="send-button"]', 'button[data-testid="composer-submit-button"]', 'button[aria-label="Stop generating"]', 'button[aria-label="Stop streaming"]', 'button[aria-label="Send prompt"]', 'button[aria-label="Send message"]', 'form button[type="submit"]']; const composerInput = document.querySelector('#prompt-textarea, textarea, [contenteditable="true"]'); const composerRoot = composerInput ? (composerInput.closest('form') || composerInput.closest('[data-testid*="composer" i]') || composerInput.parentElement) : null; const composerButtons = composerRoot ? Array.from(composerRoot.querySelectorAll('button')) : []; const globalControls = controlSelectors.flatMap((selector) => Array.from(document.querySelectorAll(selector))).filter(Boolean); const controlCandidates = Array.from(new Set([...globalControls, ...composerButtons].filter(Boolean))); const isVisibleActionable = (node) => { if (!(node instanceof HTMLElement)) return false; for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) { const style = window.getComputedStyle(ancestor); if (ancestor.hidden || ancestor.getAttribute('aria-hidden') === 'true' || style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || Number(style.opacity || '1') === 0) return false; } const rect = node.getBoundingClientRect(); return rect.width > 0 && rect.height > 0; }; const pageText = String((document.querySelector('main') || document.body)?.innerText || '').toLowerCase(); const retryButtons = Array.from(document.querySelectorAll('button')).filter((node) => isVisibleActionable(node) && /retry|try again|повторить|повторіть/i.test(String(node.innerText || node.textContent || node.getAttribute('aria-label') || ''))); const errorInMessageStream = pageText.includes('error in message stream'); const connectingToApp = pageText.includes('connecting to app'); const deliveryTimedOut = pageText.includes('message delivery timed out') || pageText.includes('please try again'); const rateLimited = pageText.includes('too many requests') || pageText.includes('making requests too quickly') || pageText.includes('temporarily limited access'); const clientStreamErrorDetected = errorInMessageStream || deliveryTimedOut || rateLimited || (connectingToApp && retryButtons.length > 0); const clientStreamError = { detected: clientStreamErrorDetected, mode: clientStreamErrorDetected ? (rateLimited ? 'rate_limited' : (deliveryTimedOut ? 'message_delivery_timeout' : 'message_stream_error')) : 'not_found', text: clientStreamErrorDetected ? String((document.querySelector('main') || document.body)?.innerText || '').split(String.fromCharCode(10)).map((line) => line.trim()).filter(Boolean).filter((line) => /error in message stream|connecting to app|message delivery timed out|please try again|too many requests|making requests too quickly|temporarily limited access|retry/i.test(line)).slice(0, 8).join(' | ').slice(0, 500) : null, retry_visible: retryButtons.length > 0, connecting_to_app: connectingToApp, error_in_message_stream: errorInMessageStream, delivery_timed_out: deliveryTimedOut, rate_limited: rateLimited }; const controls = controlCandidates.filter(isVisibleActionable); const composerControls = controls.filter((node) => composerButtons.includes(node)); const hiddenControlCount = controlCandidates.length - controls.length; const controlText = composerControls.map((node) => String(node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('data-testid') || '')).join('|').toLowerCase(); const controlHtml = composerControls.map((node) => String(node.outerHTML || '')).join('|').toLowerCase().slice(0, 4000); const stopMode = controlText.includes('stop') || controlText.includes('останов') || controlHtml.includes('stop-button') || controlHtml.includes('composer-stop-button') || controlHtml.includes('stop generating') || controlHtml.includes('stop streaming'); const primaryControl = composerControls[0] || null; const submitDisabled = primaryControl ? Boolean(primaryControl.disabled) || primaryControl.getAttribute('aria-disabled') === 'true' : null; const enabledSubmitMode = controls.some((node) => node instanceof HTMLButtonElement && node.matches('form button[type="submit"]') && !node.disabled && node.getAttribute('aria-disabled') !== 'true'); const enabledComposerButtonMode = controls.some((node) => node instanceof HTMLButtonElement && composerButtons.includes(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true'); const sendMode = controlText.includes('send') || controlText.includes('отправ') || controlHtml.includes('send-button') || controlHtml.includes('composer-submit-button') || controlHtml.includes('send prompt') || controlHtml.includes('send message') || enabledSubmitMode || enabledComposerButtonMode; const composerActionMode = stopMode ? 'stop' : (sendMode ? (submitDisabled ? 'disabled' : 'send') : 'unknown'); const composerControlReason = composerControls.length === 0 ? (controls.length === 0 ? (controlCandidates.length === 0 ? 'no_control_candidates' : 'all_control_candidates_hidden') : 'global_controls_ignored') : (stopMode ? 'composer_scoped_stop_control' : (sendMode ? (submitDisabled ? 'composer_scoped_send_control_disabled' : 'composer_scoped_send_control') : 'composer_scoped_control_unknown')); const composerControlSnapshot = composerControls.slice(0, 8).map((node, index) => { const rect = node.getBoundingClientRect(); return { index, tag: node.tagName.toLowerCase(), type: node instanceof HTMLButtonElement ? node.type : null, text: String(node.innerText || node.textContent || '').trim().slice(0, 80), aria_label: node.getAttribute('aria-label'), data_testid: node.getAttribute('data-testid'), title: node.getAttribute('title'), disabled: node instanceof HTMLButtonElement ? node.disabled : null, aria_disabled: node.getAttribute('aria-disabled'), rect: { width: Math.round(rect.width), height: Math.round(rect.height) } }; }); const pathParts = location.pathname.split('/'); const currentChatId = pathParts[1] === 'c' ? (pathParts[2] || '') : ''; const currentChatLink = currentChatId ? document.querySelector('a[href*="/c/' + currentChatId + '"]') : null; const sidebarRow = currentChatLink ? (currentChatLink.closest('li') || currentChatLink.closest('[role="listitem"]') || currentChatLink.closest('div')) : null; const sidebarBusyNodes = sidebarRow ? Array.from(sidebarRow.querySelectorAll('[aria-busy="true"], [role="progressbar"], [class*="spinner" i], [class*="loading" i], [class*="animate-spin" i]')) : []; const sidebarLoading = Boolean(sidebarRow && isVisibleActionable(sidebarRow) && (sidebarRow.getAttribute('aria-busy') === 'true' || sidebarBusyNodes.some(isVisibleActionable))); const sidebarActivityMode = !currentChatId ? 'unknown' : (!sidebarRow ? 'current_chat_not_found' : (sidebarLoading ? 'loading' : 'idle')); const sidebarActivityReason = !currentChatId ? 'missing_current_chat_id' : (!sidebarRow ? 'current_chat_row_not_found' : (sidebarLoading ? 'current_chat_loader' : 'current_chat_idle')); const animatedStatusTerms = ['connecting to app', 'thinking', 'analyzing', 'analyzing data', 'working', 'reading', 'searching', 'running']; const currentArtifact = currentAssistantNode && currentAssistantNode === latestAssistantNode ? latestAssistantNode : null; const latestAssistantButtonNodes = currentArtifact ? Array.from(currentArtifact.querySelectorAll('button, [role="button"]')).filter(isVisibleActionable) : []; const latestAssistantButtonLabels = latestAssistantButtonNodes.map((node) => String(node.innerText || node.textContent || node.getAttribute('aria-label') || node.getAttribute('data-testid') || node.getAttribute('title') || '').trim()).filter(Boolean).slice(0, 20); const latestAssistantControlText = latestAssistantButtonLabels.join('|').toLowerCase(); const visibleCodes = currentArtifact ? Array.from(currentArtifact.querySelectorAll('code')).filter(isVisibleActionable) : []; const accessibleLabel = node => String(node.getAttribute('aria-label') || node.innerText || node.textContent || node.getAttribute('data-testid') || node.getAttribute('title') || '').trim().slice(0,160); const isCodeCopyLabel = label => /^(copy code|копировать код|скопировать код|копіювати код)$/i.test(label); const typedRecords = latestAssistantButtonNodes.slice(0,20).map((node,index) => { const label = accessibleLabel(node); const text = String(node.innerText || node.textContent || '').trim(); const kind = isCodeCopyLabel(label) ? 'code_copy' : /^(copy|copy message|копировать|скопировать|копіювати)$/i.test(label) ? 'message_copy' : /^(retry|try again|повторить|повторіть)$/i.test(label) ? 'retry' : /^(regenerate|regenerate response|rerun|generate again|перегенерировать)$/i.test(label) ? 'regenerate' : /^(rethink|think again|перепродумать)$/i.test(label) ? 'rethink' : /^(enable word wrap|disable word wrap|run code|download|share|good response|bad response|read aloud|more actions)$/i.test(label) || node.closest('[role="toolbar"]') ? 'utility' : text && !node.getAttribute('aria-label') && !node.getAttribute('data-testid') ? 'associated_button' : 'unclassified'; let codeIndex = null; let codeText = null; if (kind === 'code_copy') { for (let parent = node.parentElement; parent && parent !== currentArtifact; parent = parent.parentElement) { const codes = Array.from(parent.querySelectorAll('code')).filter(isVisibleActionable); const copyButtons = Array.from(parent.querySelectorAll('button,[role="button"]')).filter(isVisibleActionable).filter(button => isCodeCopyLabel(accessibleLabel(button))); if (codes.length > 1 || copyButtons.length > 1) break; if (codes.length === 1 && copyButtons.length === 1) { const candidate = codes[0]; const otherButtons = Array.from(parent.querySelectorAll('button,[role="button"]')).filter(isVisibleActionable).filter(button => button !== node && !/^(enable word wrap|disable word wrap)$/i.test(accessibleLabel(button))); if (otherButtons.length === 0) { const observed = String(candidate.textContent || ''); if (observed.length <= 65536) { codeIndex = visibleCodes.indexOf(candidate); codeText = observed; } } break; } } } return { index, kind, label, enabled: !node.disabled && node.getAttribute('aria-disabled') !== 'true' && !node.closest('[inert]'), code_dom_index: codeIndex, code_text: codeText }; }); const artifactText = currentArtifact ? String(currentArtifact.innerText || currentArtifact.textContent || '') : ''; const artifactIdentity = currentArtifact ? (currentArtifact.closest('[data-message-id]')?.getAttribute('data-message-id') || currentArtifact.closest('[data-testid^="conversation-turn-"]')?.getAttribute('data-testid') || '') : ''; const latestAssistantControls = { copy_visible: /copy|копир|скопир/.test(latestAssistantControlText), retry_visible: /retry|try again|повторить|повторіть/.test(latestAssistantControlText), regenerate_visible: /regenerate|rerun|generate again|обнов|перегенер|сгенер/.test(latestAssistantControlText), rethink_visible: /rethink|think again|перепродум|подум|reason/.test(latestAssistantControlText), button_count: latestAssistantButtonNodes.length, labels: latestAssistantButtonLabels, current_assistant: Boolean(currentArtifact), truncated: latestAssistantButtonNodes.length > 20 || artifactText.length > 65536, records: typedRecords, artifact_text: artifactText.slice(0,65536), artifact_identity: artifactIdentity }; const statusScope = currentAssistantNode; const animatedStatusCandidates = Array.from(statusScope ? statusScope.querySelectorAll('*') : []).filter((node) => { const text = String(node.innerText || node.textContent || '').toLowerCase().trim(); const staticEffortLabel = /^(thinking effort|reasoning effort)(\\s*[:/\\-]\\s*|\\s+)(instant|standard|extended|light|heavy|medium|high|low)$/i.test(text); return !staticEffortLabel && text.length > 0 && text.length < 120 && animatedStatusTerms.some((term) => text.includes(term)); }); const animatedStatusNode = animatedStatusCandidates.find((node) => { if (!(node instanceof HTMLElement) || !isVisibleActionable(node)) return false; const style = window.getComputedStyle(node); const hasCssAnimation = style.animationName !== 'none' && style.animationDuration !== '0s'; const hasWebAnimation = typeof node.getAnimations === 'function' && node.getAnimations({ subtree: true }).some((animation) => animation.playState === 'running'); const className = String(node.className || '').toLowerCase(); return hasCssAnimation || hasWebAnimation || className.includes('animate') || className.includes('shimmer') || className.includes('pulse'); }) || null; const animatedStatusText = animatedStatusNode ? String(animatedStatusNode.innerText || animatedStatusNode.textContent || '').trim().slice(0, 120) : null; const animatedStatusMode = animatedStatusNode ? 'animated' : (animatedStatusCandidates.length > 0 ? 'static_or_unverified' : 'not_found'); const animatedStatusReason = animatedStatusNode ? 'visible_animated_status_text' : (animatedStatusCandidates.length > 0 ? 'status_text_without_detected_animation' : 'status_text_not_found'); const tailNodes = currentAssistantNode ? Array.from(currentAssistantNode.querySelectorAll('*')).slice(-60) : []; const tailActivityCandidates = tailNodes.filter((node) => { const text = String(node.innerText || node.textContent || node.getAttribute('aria-label') || '').toLowerCase().trim(); const className = String(node.className || '').toLowerCase(); return node.getAttribute('aria-busy') === 'true' || node.getAttribute('role') === 'progressbar' || className.includes('spinner') || className.includes('loading') || className.includes('animate-spin') || className.includes('pulse') || className.includes('shimmer') || (text.length > 0 && text.length < 120 && animatedStatusTerms.some((term) => text.includes(term))); }); const tailActivityNode = tailActivityCandidates.find((node) => { if (!(node instanceof HTMLElement) || !isVisibleActionable(node)) return false; if (node.getAttribute('aria-busy') === 'true' || node.getAttribute('role') === 'progressbar') return true; const style = window.getComputedStyle(node); const hasCssAnimation = style.animationName !== 'none' && style.animationDuration !== '0s'; const hasWebAnimation = typeof node.getAnimations === 'function' && node.getAnimations({ subtree: true }).some((animation) => animation.playState === 'running'); const className = String(node.className || '').toLowerCase(); return hasCssAnimation || hasWebAnimation || className.includes('animate') || className.includes('spinner') || className.includes('loading') || className.includes('pulse') || className.includes('shimmer'); }) || null; const tailActivityText = tailActivityNode ? String(tailActivityNode.innerText || tailActivityNode.textContent || tailActivityNode.getAttribute('aria-label') || '').trim().slice(0, 120) : null; const tailActivityMode = tailActivityNode ? 'animated' : (tailActivityCandidates.length > 0 ? 'static_or_unverified' : 'not_found'); const tailActivityReason = tailActivityNode ? 'latest_assistant_tail_activity' : (tailActivityCandidates.length > 0 ? 'latest_assistant_tail_static_or_unverified' : 'latest_assistant_tail_activity_not_found'); const busySelectors = '[aria-busy="true"],[role="progressbar"],[role="status"],[data-testid*="tool-status" i],[data-testid*="tool-progress" i]'; const busyNodes = currentAssistantNode ? [ ...(currentAssistantNode.matches(busySelectors) ? [currentAssistantNode] : []), ...Array.from(currentAssistantNode.querySelectorAll(busySelectors)) ].filter(isVisibleActionable).filter(node => !node.closest('button,[role="button"],[role="toolbar"],pre,code')) : []; const activeToolNodes = busyNodes.filter(node => { if (node.getAttribute('aria-busy') === 'true' || node.getAttribute('role') === 'progressbar') return true; const text = String(node.getAttribute('aria-label') || node.innerText || node.textContent || '').trim().toLowerCase(); return text.length > 0 && text.length <= 120 && /^(running|working|calling|searching|reading|using|in progress|подожд|выполня)/i.test(text) && !/(completed|finished|failed|stopped|done)/i.test(text); }); const toolText = activeToolNodes.map(node => String(node.getAttribute('aria-label') || node.innerText || node.textContent || '').trim().slice(0,120)).join('|').slice(0,2000); const toolBusy = activeToolNodes.length > 0; const activeNonComposerBusy = toolBusy || sidebarLoading || animatedStatusMode === 'animated' || tailActivityMode === 'animated'; const composerStopControlMode = stopMode ? (activeNonComposerBusy ? 'active_busy_context' : 'visible_idle_unconfirmed') : 'not_found'; const composerStopControlReason = stopMode ? (activeNonComposerBusy ? 'stop_control_with_active_busy_signal' : 'stop_control_without_active_busy_signal') : 'stop_control_not_found'; const generating = activeNonComposerBusy; const latestAssistant = [...messages].reverse().find((item) => item.role === 'assistant'); const outlineSelectors = ['nav[aria-label*="contents" i]', 'nav[aria-label*="outline" i]', '[data-testid="response-outline"]', '[data-testid="answer-outline"]', '[data-testid="table-of-contents"]']; const outlineRoots = currentAssistantNode ? outlineSelectors.flatMap(selector => Array.from(currentAssistantNode.querySelectorAll(selector))).filter(isVisibleActionable) : []; const outlineRoot = outlineRoots.find((node) => String(node.innerText || node.textContent || '').trim().length > 0) || null; const outlineItems = outlineRoot ? Array.from(outlineRoot.querySelectorAll('a, button, [role="link"], [role="button"], li, h1, h2, h3, h4')).filter(isVisibleActionable).map((node) => String(node.innerText || node.textContent || '').trim()).filter((text, index, all) => text.length > 0 && text.length < 200 && all.indexOf(text) === index).slice(0, 80) : []; const outlineText = outlineItems.join('|'); const outlineHashText = outlineText.slice(-1200); const scrollMetrics = { height: Math.round(document.scrollingElement?.scrollHeight || document.documentElement.scrollHeight || 0), top: Math.round(document.scrollingElement?.scrollTop || document.documentElement.scrollTop || 0), viewport_height: Math.round(window.innerHeight || 0), latest_assistant_bottom: latestAssistantNode ? Math.round(latestAssistantNode.getBoundingClientRect().bottom) : null }; const activitySignature = [messages.length, latestAssistant ? latestAssistant.text.length : 0, latestAssistant ? latestAssistant.text.slice(-200) : '', composerActionMode, composerControlReason, composerStopControlMode, composerStopControlReason, generating, toolText, submitDisabled, composerControls.length, composerButtons.length - composerControls.length, tailActivityMode, tailActivityReason, tailActivityText, JSON.stringify(latestAssistantControls), outlineItems.length, outlineHashText, currentAssistantNode ? currentAssistantNode.scrollHeight : 0].join('::'); return { messages, generating, toolBusy, toolText, composerActionMode, composerControlReason, composerStopControlMode, composerStopControlReason, composerControlCount: composerButtons.length, visibleComposerControlCount: composerControls.length, hiddenComposerControlCount: composerButtons.length - composerControls.length, composerControlSnapshot, activitySignature, submitDisabled, sidebarActivityMode, sidebarActivityReason, animatedStatusMode, animatedStatusReason, animatedStatusText, tailActivityMode, tailActivityReason, tailActivityText, clientStreamError, latestAssistantControls, outline: { visible: Boolean(outlineRoot), sectionCount: outlineItems.length, text: outlineText.slice(0, 4000), latestSectionText: outlineItems.length > 0 ? outlineItems[outlineItems.length - 1] : null }, scroll: scrollMetrics, readyState: document.readyState, href: location.href, title: document.title ${internalNodes ? ", internalNodes: latestAssistantButtonNodes, internalComposer: composerInput" : ""} }; })()`; }

type NormalizedConversationState = {
  [key: string]: unknown;
  messages: CapturedMessage[];
  latestAssistant: CapturedMessage | null;
  busy: boolean;
  activitySignature: string;
  composerActionMode: string;
  composerControlReason: string;
  composerStopControlMode: string;
  composerStopControlReason: string;
  composerControlCount: number | null;
  visibleComposerControlCount: number | null;
  hiddenComposerControlCount: number | null;
  sidebarActivityMode: string;
  sidebarActivityReason: string;
  animatedStatusMode: string;
  animatedStatusReason: string;
  animatedStatusText: string | null;
  tailActivityMode: string;
  tailActivityReason: string;
  tailActivityText: string | null;
  clientStreamError: ClientStreamErrorSignal;
  latestAssistantControls: LatestAssistantControls;
  outline: OutlineMetrics;
  scroll: ScrollMetrics;
};

export function normalizeConversationState(raw: unknown, maxMessages: number): NormalizedConversationState {
  const source = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  const messages = normalizeMessages(source.messages, maxMessages);
  const latestAssistant = [...messages].reverse().find((message) => message.role === "assistant") ?? null;
  const composerActionMode = String(source.composerActionMode ?? "unknown");
  const composerControlReason = String(source.composerControlReason ?? "unknown");
  const composerStopControlMode = String(source.composerStopControlMode ?? (composerActionMode === "stop" ? "visible_unclassified" : "not_found"));
  const composerStopControlReason = String(source.composerStopControlReason ?? (composerActionMode === "stop" ? "legacy_stop_control_without_classification" : "stop_control_not_found"));
  const busy = source.generating === true || source.toolBusy === true || composerStopControlMode === "active_busy_context";
  const composerControlCount = typeof source.composerControlCount === "number" ? source.composerControlCount : null;
  const visibleComposerControlCount = typeof source.visibleComposerControlCount === "number" ? source.visibleComposerControlCount : null;
  const hiddenComposerControlCount = typeof source.hiddenComposerControlCount === "number" ? source.hiddenComposerControlCount : null;
  const sidebarActivityMode = String(source.sidebarActivityMode ?? "unknown");
  const sidebarActivityReason = String(source.sidebarActivityReason ?? "unknown");
  const animatedStatusMode = String(source.animatedStatusMode ?? "unknown");
  const animatedStatusReason = String(source.animatedStatusReason ?? "unknown");
  const animatedStatusText = typeof source.animatedStatusText === "string" ? source.animatedStatusText : null;
  const tailActivityMode = String(source.tailActivityMode ?? animatedStatusMode);
  const tailActivityReason = String(source.tailActivityReason ?? animatedStatusReason);
  const tailActivityText = typeof source.tailActivityText === "string" ? source.tailActivityText : null;
  const clientStreamError = normalizeClientStreamErrorSignal(source.clientStreamError);
  const latestAssistantControls = normalizeLatestAssistantControls(source.latestAssistantControls);
  const composerControlSnapshot = Array.isArray(source.composerControlSnapshot) ? source.composerControlSnapshot.slice(0, 8) : [];
  const outline = normalizeOutlineMetrics(source.outline);
  const scroll = normalizeScrollMetrics(source.scroll);
  const activitySignature = String(source.activitySignature ?? `${latestAssistant?.hash ?? "no-assistant"}:${composerActionMode}:${composerControlReason}:${sidebarActivityMode}:${animatedStatusMode}:${String(source.toolText ?? "")}:${String(source.submitDisabled ?? "")}:${messages.length}:${outline.hash ?? "no-outline"}:${scroll.height}`);
  return { messages, latestAssistant, busy, activitySignature, composerActionMode, composerControlReason, composerStopControlMode, composerStopControlReason, composerControlCount, visibleComposerControlCount, hiddenComposerControlCount, composerControlSnapshot, sidebarActivityMode, sidebarActivityReason, animatedStatusMode, animatedStatusReason, animatedStatusText, tailActivityMode, tailActivityReason, tailActivityText, clientStreamError, latestAssistantControls, outline, scroll };
}

function normalizeLatestAssistantControls(raw: unknown): LatestAssistantControls {
  const source = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  const labels = Array.isArray(source.labels) ? source.labels.map((item) => String(item)).filter((item) => item.length > 0).slice(0, 20) : [];
  const records: ObservedAssistantControl[] = [];
  const kinds = new Set<ObservedControlKind>(["code_copy", "message_copy", "retry", "regenerate", "rethink", "utility", "associated_button", "unclassified"]);
  if (source.current_assistant === true && Array.isArray(source.records)) {
    for (const value of source.records.slice(0,20)) {
      if (!value || typeof value !== "object") break;
      const item = value as Record<string, unknown>;
      const kind = item.kind as ObservedControlKind;
      if (item.index !== records.length || !kinds.has(kind) || typeof item.label !== "string" || typeof item.enabled !== "boolean") break;
      const code = kind === "code_copy" && Number.isSafeInteger(item.code_dom_index) && Number(item.code_dom_index) >= 0 &&
        typeof item.code_text === "string" && Buffer.byteLength(item.code_text, "utf8") <= 65536 ? item.code_text : null;
      records.push({ index: Number(item.index), kind, label: item.label.slice(0,160), enabled: item.enabled,
        code_dom_index: code === null ? null : Number(item.code_dom_index),
        code_sha256: code === null ? null : createHash("sha256").update(code, "utf8").digest("hex"),
        code_byte_length: code === null ? null : Buffer.byteLength(code,"utf8"), payload_observed: false });
    }
  }
  const truncated = source.truncated === true || (typeof source.button_count === "number" && records.length !== source.button_count);
  return {
    copy_visible: source.copy_visible === true,
    retry_visible: source.retry_visible === true,
    regenerate_visible: source.regenerate_visible === true,
    rethink_visible: source.rethink_visible === true,
    button_count: typeof source.button_count === "number" ? source.button_count : labels.length,
    labels,
    current_assistant: source.current_assistant === true,
    truncated,
    records,
    revision: createHash("sha256").update(JSON.stringify({records,truncated,artifact_text:source.artifact_text ?? null,artifact_identity:source.artifact_identity ?? null}), "utf8").digest("hex"),
  };
}

/** An observation cursor, not a permission, settled-answer proof, or button payload. */
export function buildObservedControlBinding(selected: unknown, assistant: unknown, controls: unknown): Record<string, unknown> | null {
  if (!selected || typeof selected !== "object" || !assistant || typeof assistant !== "object" || !controls || typeof controls !== "object") return null;
  const target = selected as Record<string, unknown>;
  const message = assistant as Record<string, unknown>;
  const observation = controls as Partial<LatestAssistantControls>;
  if (typeof target.id !== "string" || !target.id || typeof target.chat_id !== "string" || !target.chat_id ||
      message.role !== "assistant" || typeof message.hash !== "string" || !/^[a-f0-9]{64}$/.test(message.hash) ||
      !Number.isSafeInteger(message.index) || observation.current_assistant !== true || typeof observation.revision !== "string") return null;
  return { target_id: target.id, chat_id: target.chat_id, assistant_hash: message.hash, assistant_index: message.index, controls_revision: observation.revision, complete_inventory: observation.truncated === false };
}

type ExactRequest = NonNullable<ExactInput["exactControl"]>;
type ExactWitness = { mode: "copy"|"activate"; href: string; messages: unknown[]; controls: unknown; index: number; codeText: string|null; codeHash: string|null; codeBytes: number|null; expectedUserHash: string|null };
export function prepareExactControlWitness(raw: unknown, maxMessages: number, exact: ExactRequest, mode: "copy"|"activate", expectedUrl: string): ExactWitness|null {
  if (!raw || typeof raw!=="object") return null;
  const source=raw as Record<string,unknown>;
  const state=normalizeConversationState(raw,maxMessages);
  const obs=state.latestAssistantControls;
  const r=obs.records[exact.controlIndex];
  if (!/^https:\/\/chatgpt\.com\/c\/[A-Za-z0-9-]+$/.test(expectedUrl) || source.href!==expectedUrl ||
    state.busy || !["send","disabled"].includes(state.composerActionMode) || state.clientStreamError.detected ||
    !obs.current_assistant || obs.truncated || obs.revision!==exact.controlsRevision ||
    state.latestAssistant?.hash!==exact.assistantHash || state.latestAssistant.index!==exact.assistantIndex ||
    state.messages.at(-1)?.role!=="assistant" || !r?.enabled || !Array.isArray(source.messages)) return null;
  const rawControls=source.latestAssistantControls as {records?:Array<{code_text?:unknown}>}|undefined;
  const code=rawControls?.records?.[exact.controlIndex]?.code_text;
  if(mode==="copy"){
    if(!("codeSha256" in exact)||r.kind!=="code_copy"||r.code_sha256!==exact.codeSha256||r.code_byte_length!==exact.codeByteLength||typeof code!=="string"||!code.length)return null;
    return {mode,href:expectedUrl,messages:source.messages,controls:rawControls,index:r.index,codeText:code,codeHash:r.code_sha256,codeBytes:r.code_byte_length,expectedUserHash:null};
  }
  if(!("expectedUserMessageHash" in exact)||exact.confirmUnobservedPayloadActivation!==true||r.kind!=="associated_button"||
    source.messages.length>=maxMessages) return null;
  return {mode,href:expectedUrl,messages:source.messages,controls:rawControls,index:r.index,codeText:null,codeHash:null,codeBytes:null,expectedUserHash:exact.expectedUserMessageHash};
}
/** A single click after same-turn revalidation. No clipboard permission changes. */
export function buildExactControlActionExpression(maxMessages: number,witness: ExactWitness): string {
  return "(async()=>{const expected="+JSON.stringify(witness)+";const read=()=>"+buildConversationStateExpression(maxMessages,true)+";"+String.raw`
  const deny=status=>({ok:false,status,clicked:false,mutation_attempted:false,outcome_unknown:false});
  const uncertain=status=>({ok:false,status,clicked:true,mutation_attempted:true,outcome_unknown:true});
  const same=value=>value.href===expected.href && !value.generating && !value.toolBusy && ['send','disabled'].includes(value.composerActionMode) &&
    !value.clientStreamError.detected && JSON.stringify(value.messages)===JSON.stringify(expected.messages) &&
    JSON.stringify(value.latestAssistantControls)===JSON.stringify(expected.controls);
  const ready=()=>{const value=read(); if(!same(value)||document.visibilityState!=='visible'||!document.hasFocus())return null;
    const node=value.internalNodes[expected.index]; const composer=value.internalComposer;
    if(!node||node.disabled||node.getAttribute('aria-disabled')==='true'||node.closest('[inert]')||!composer)return null;
    if(expected.mode==='activate'&&String(composer.value??composer.innerText??composer.textContent??'').trim())return null;
    const rect=node.getBoundingClientRect(), hit=document.elementFromPoint(rect.left+rect.width/2,rect.top+rect.height/2);
    return hit&&(hit===node||node.contains(hit))?node:null;};
  if(!ready())return deny('EXACT_CONTROL_CHANGED_OR_NOT_INTERACTABLE');
  const pause=()=>new Promise(resolve=>setTimeout(resolve,100));
  if(expected.mode==='copy'){
    try { if(!navigator.clipboard||(await navigator.permissions.query({name:'clipboard-read'})).state!=='granted')return deny('CLIPBOARD_READ_PERMISSION_REQUIRED');
      const before=await navigator.clipboard.readText(); if(before===expected.codeText)return deny('CLIPBOARD_ALREADY_MATCHES_NO_FRESH_COPY');
    } catch {return deny('CLIPBOARD_READ_UNAVAILABLE');}
    const node=ready();if(!node)return deny('EXACT_CONTROL_CHANGED_OR_NOT_INTERACTABLE');
    try{node.click();}catch{return uncertain('EXACT_CONTROL_CLICK_OUTCOME_UNKNOWN');}
    try { for(let i=0;i<15;i++){await pause();if(location.href!==expected.href||!document.hasFocus())return uncertain('EXACT_CONTROL_CONTEXT_LOST');
      if(await navigator.clipboard.readText()===expected.codeText)return {ok:true,status:'EXACT_CODE_COPY_VERIFIED',clicked:true,verified:true,mutation_attempted:true,outcome_unknown:false,code_sha256:expected.codeHash,code_byte_length:expected.codeBytes,clipboard_verified:true};}
    }catch{return uncertain('CLIPBOARD_POSTCONDITION_UNAVAILABLE');} return uncertain('CLIPBOARD_POSTCONDITION_MISMATCH');
  }
  const node=ready();if(!node)return deny('EXACT_CONTROL_CHANGED_OR_NOT_INTERACTABLE');
  try{node.click();}catch{return uncertain('EXACT_CONTROL_CLICK_OUTCOME_UNKNOWN');}
  try{for(let i=0;i<25;i++){await pause();if(location.href!==expected.href||!document.hasFocus())return uncertain('EXACT_CONTROL_CONTEXT_LOST');
    const after=read().messages; const n=expected.messages.length;
    if(after.length<=n)continue;
    if(JSON.stringify(after.slice(0,n))!==JSON.stringify(expected.messages)||after[n]?.role!=='user')return uncertain('EXACT_ACTIVATION_UNEXPECTED_MESSAGE');
    const bytes=new TextEncoder().encode(String(after[n].text).split(String.fromCharCode(13,10)).join(String.fromCharCode(10)).trim());
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),v=>v.toString(16).padStart(2,'0')).join('');
    if(hash!==expected.expectedUserHash)return uncertain('EXACT_ACTIVATION_PAYLOAD_MISMATCH');
    return {ok:true,status:'EXACT_ACTIVATION_USER_MESSAGE_VERIFIED',clicked:true,verified:true,mutation_attempted:true,outcome_unknown:false,user_message_hash:hash};
  }}catch{return uncertain('EXACT_ACTIVATION_POSTCONDITION_UNAVAILABLE');}
  return uncertain('EXACT_ACTIVATION_POSTCONDITION_UNVERIFIED'); })()
`;
}
function normalizeClientStreamErrorSignal(raw: unknown): ClientStreamErrorSignal {
  const source = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  const retryVisible = source.retry_visible === true;
  const connectingToApp = source.connecting_to_app === true;
  const errorInMessageStream = source.error_in_message_stream === true;
  const deliveryTimedOut = source.delivery_timed_out === true;
  const rateLimited = source.rate_limited === true;
  const detected = source.detected === true || errorInMessageStream || deliveryTimedOut || rateLimited || (connectingToApp && retryVisible);
  return {
    detected,
    mode: typeof source.mode === "string" && source.mode.length > 0 ? source.mode : (detected ? "message_stream_error" : "not_found"),
    text: typeof source.text === "string" && source.text.length > 0 ? source.text : null,
    retry_visible: retryVisible,
    connecting_to_app: connectingToApp,
    error_in_message_stream: errorInMessageStream,
    delivery_timed_out: deliveryTimedOut,
    rate_limited: rateLimited,
  };
}

function normalizeOutlineMetrics(raw: unknown): OutlineMetrics {
  const source = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  const text = typeof source.text === "string" ? source.text : "";
  const latestSectionText = typeof source.latestSectionText === "string" ? source.latestSectionText : null;
  return {
    visible: source.visible === true,
    section_count: typeof source.sectionCount === "number" ? source.sectionCount : 0,
    hash: text.trim() === "" ? null : hashChatGptArtifactText(text),
    latest_section_text: latestSectionText,
    latest_section_hash: latestSectionText === null || latestSectionText.trim() === "" ? null : hashChatGptArtifactText(latestSectionText),
  };
}

function normalizeScrollMetrics(raw: unknown): ScrollMetrics {
  const source = typeof raw === "object" && raw !== null ? raw as Record<string, unknown> : {};
  return {
    height: typeof source.height === "number" ? source.height : 0,
    top: typeof source.top === "number" ? source.top : 0,
    viewport_height: typeof source.viewport_height === "number" ? source.viewport_height : 0,
    latest_assistant_bottom: typeof source.latest_assistant_bottom === "number" ? source.latest_assistant_bottom : null,
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildHungStreamCandidate(status: string, state: NormalizedConversationState | null, requireComposerSendMode: boolean, timing: AnswerSettleTiming, waitedMs: number): Record<string, unknown> {
  const stopWithoutBusy = requireComposerSendMode && state?.composerActionMode === "stop" && state.composerStopControlMode === "visible_idle_unconfirmed" && state.busy === false;
  const noVisibleActivity = state?.sidebarActivityMode === "idle" && state.animatedStatusMode === "not_found" && state.tailActivityMode === "not_found";
  const longEnough = waitedMs >= Math.max(timing.composerStopConfirmMs, timing.idleQuietMs * 2);
  const candidate = Boolean(stopWithoutBusy && noVisibleActivity && longEnough);
  const reasons = [];
  if (stopWithoutBusy) reasons.push("stop_button_visible_without_busy_signal");
  if (noVisibleActivity) reasons.push("sidebar_tail_and_status_idle");
  if (longEnough) reasons.push("waited_beyond_sticky_stop_confirmation");
  if (status === "ANSWER_IDLE_BUT_COMPOSER_STOP_STALE_CANDIDATE") reasons.push("stale_stop_status");
  return {
    candidate,
    severity: candidate ? "OPS_REQUIRED" : "INFO",
    reasons,
    waited_ms: waitedMs,
    recommended_next_action: candidate ? "refresh_or_open_fresh_chat_probe_then_repeat_settle" : "continue_standard_settle_or_refresh_probe_if_recommended",
  };
}

function buildRefreshProbeRecommendation(status: string, state: NormalizedConversationState | null, requireComposerSendMode: boolean, hungState: Record<string, unknown> | null = null): Record<string, unknown> {
  const ambiguousComposer = requireComposerSendMode && state?.composerActionMode === "stop" && state.composerStopControlMode !== "active_busy_context";
  const ambiguousStaticTail = state?.tailActivityMode === "static_or_unverified" || state?.animatedStatusMode === "static_or_unverified";
  const hungCandidate = hungState?.candidate === true;
  const recommended = status !== "ANSWER_STABLE" && (ambiguousComposer || ambiguousStaticTail || status === "OBSERVATION_WINDOW_EXPIRED" || status === "ANSWER_MAX_WAIT_EXPIRED" || hungCandidate);
  const reasons = [];
  if (ambiguousComposer) reasons.push("composer_stop_visible_without_active_busy_signal");
  if (ambiguousStaticTail) reasons.push("status_or_tail_activity_static_or_unverified");
  if (status === "OBSERVATION_WINDOW_EXPIRED") reasons.push("observation_window_expired");
  if (status === "ANSWER_MAX_WAIT_EXPIRED") reasons.push("answer_max_wait_expired");
  if (hungCandidate) reasons.push("hung_stream_candidate");
  return {
    recommended,
    performed: false,
    policy: "read_only_settle_does_not_reload_browser",
    reasons,
  };
}

function normalizeRole(role: unknown): CapturedMessage["role"] { return role === "user" || role === "assistant" || role === "system" ? role : "unknown"; }
function validateRuntimeExpressionSyntax(expression: string): void { try { new Function(`return (${expression});`); } catch (error) { throw new Error(`Generated Runtime.evaluate expression syntax error: ${error instanceof Error ? error.message : String(error)}`); } }
export function callDevToolsRuntimeEvaluate(webSocketUrl: string, expression: string, timeoutMs: number, awaitPromise = false): Promise<unknown> {
  validateRuntimeExpressionSyntax(expression);
  const Ctor = (globalThis as unknown as { WebSocket?: DevToolsWebSocketConstructor }).WebSocket;
  if (!Ctor) return Promise.reject(new Error("Runtime WebSocket client is not available in this Node process."));
  return new Promise((resolve, reject) => {
    const ws = new Ctor(webSocketUrl);
    let settled = false;
    const finish = (error: Error | null, value?: unknown): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      ws.onopen = ws.onerror = ws.onmessage = ws.onclose = null;
      try { ws.close(); } catch { /* Transport is already unavailable. */ }
      if (error) reject(error); else resolve(value ?? null);
    };
    const timer = setTimeout(() => finish(new Error("DevTools Runtime read timed out.")), timeoutMs);
    ws.onerror = (event) => finish(new Error(`DevTools WebSocket error: ${String(event)}`));
    ws.onclose = () => finish(new Error("DevTools WebSocket closed before Runtime response."));
    ws.onopen = () => {
      try { ws.send(JSON.stringify({ id: 1, method: "Runtime." + "evaluate", params: { expression, returnByValue: true, awaitPromise } })); }
      catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
    ws.onmessage = (event) => {
      try {
        const response = JSON.parse(String(event.data)) as DevToolsRpcResponse;
        if (response.id !== 1) return;
        if (response.error) finish(new Error(`DevTools Runtime read failed: ${JSON.stringify(response.error)}`));
        else if (response.result?.exceptionDetails) finish(new Error(`DevTools Runtime evaluation exception: ${JSON.stringify(response.result.exceptionDetails)}`));
        else finish(null, response.result?.result?.value);
      } catch (error) { finish(error instanceof Error ? error : new Error(String(error))); }
    };
  });
}
function normalizeMessages(raw: unknown, maxMessages: number): CapturedMessage[] { if (!Array.isArray(raw)) return []; return raw.slice(-maxMessages).map((item, index) => { const source = typeof item === "object" && item !== null ? item as Record<string, unknown> : {}; const role = normalizeRole(source.role); const text = truncateText(String(source.text ?? "").trim(), 20000).text; return { role, text, hash: hashChatGptArtifactText(text), index }; }).filter((message) => message.text.length > 0); }

