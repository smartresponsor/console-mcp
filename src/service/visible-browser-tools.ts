import { requestDesktopSessionAgent } from "./desktop-session-client.js";
import { invokeRemoteNativeBrowserNode, REMOTE_BROWSER_READ_TOOLS } from "./remote-browser-node.js";
import { isWindowsWebAuthTool, withWindowsWebAuthAdmission, windowsWebAuthQuarantined } from "./windows-web-auth.js";
import { acquireVisibleProcessLease, runWithHeldVisibleProcessLease, runWithDelegatedAdmissionPin, type ProcessLease } from "./visible-browser-process-lock.js";
import { consoleWebDomainToolNames } from "../tool/web-domain-bridge.js";
import { consoleWebArtifactImportToolName } from "./browser-web-contract.js";
import { resolveWebFailureReason } from "../Consumer/Web/WebFailureReason.js";
import { classifyWebConsumerOutcome } from "../Consumer/Web/WebOutcomePolicy.js";
import { assessBrowserAuthContinuity } from "./browser-auth-continuity.js";
import { lstatSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { backgroundReadDecision } from "./background-read-policy.js";
import { inspectIsolatedBackground } from "./isolated-background-session.js";
import { inspectGrantsTarget, isGrantsAllowedUrl } from "./grants-browser-session.js";
import { getMcpRequestContext } from "../Infrastructure/Diagnostics/RequestContext.js";
import { browserWorkflowReservations, type WorkflowFence, type WorkflowResource } from "./browser-workflow-reservation.js";
import { createChatPromptScreenshotBudget, type ScreenshotBudget } from "../engine/chat-prompt-screenshot-target.js";
import { observeWithinScreenshotBudget } from "../engine/chat-prompt-screenshot-budget.js";
import { isIsolatedPageScreenshot, hasIsolatedScreenshotProof, isIsolatedDomRead, hasIsolatedCdpProof } from "./isolated-page-screenshot-policy.js";
import { defaultWebBrowserOpenPorts, inspectVisibleTarget, readLocalCdpJson, visibleCdpCommand, selectVisibleTarget, sameVisibleRuntime, sameCdpRuntime, type VisibleSessionEvidence, type VisibleSessionResult } from "./visible-browser-session.js";

// With an already proven native Edge window, activate its exact tab at the
// browser transport (not a renderer that may be suspended). No navigation,
// page input or change to the admission contract. Revalidate the live browser
// instance and target-to-CDP-window identity immediately before activation.
export async function activateExactForegroundTab(e: VisibleSessionEvidence, targetId: string,
    held: () => boolean, signal: AbortSignal, read: typeof readLocalCdpJson = readLocalCdpJson,
    command: typeof visibleCdpCommand = visibleCdpCommand): Promise<void> {
  if (!held() || signal.aborted || e.endpoint !== "http://127.0.0.1:9224" ||
      e.targetId !== targetId || !/^[a-f0-9]{32}$/i.test(targetId) ||
      !/^0x[0-9a-f]+$/i.test(e.windowId ?? "") || !Number.isSafeInteger(e.cdpWindowId) ||
      !/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(e.browserInstance ?? "")) throw Error("TAB_ACTIVATION_IDENTITY_UNVERIFIED");
  const version = await read(9224,"/json/version") as {webSocketDebuggerUrl?:string};
  const ws = new URL(version.webSocketDebuggerUrl ?? "");
  if (ws.protocol!=="ws:" || ws.hostname!=="127.0.0.1" || ws.port!=="9224" ||
      ws.pathname!==e.browserInstance || ws.username || ws.password || ws.search || ws.hash ||
      !held() || signal.aborted) throw Error("TAB_ACTIVATION_INSTANCE_CHANGED");
  const w = await command(ws.href,"Browser.getWindowForTarget",{targetId},false,signal);
  if (w?.windowId!==e.cdpWindowId || !held() || signal.aborted) throw Error("TAB_ACTIVATION_WINDOW_CHANGED");
  await command(ws.href,"Target.activateTarget",{targetId},false,signal);
  if (!held() || signal.aborted) throw Error("TAB_ACTIVATION_LEASE_LOST");
}

// One bounded focus recovery, before any page operation, under the existing
// browser-instance lease. The native node profile or an explicit legacy-site opt-in admits it.
export async function recoverNativeForeground(candidate: VisibleSessionResult, targetId: string,
    expected: VisibleSessionEvidence | undefined, held: () => boolean,
    focus: typeof requestDesktopSessionAgent = requestDesktopSessionAgent,
    inspect: typeof inspectVisibleTarget = inspectVisibleTarget,
    activate: typeof activateExactForegroundTab = activateExactForegroundTab): Promise<VisibleSessionResult> {
  const e = candidate.evidence;
  if (candidate.ok || !held() || process.platform !== "linux" ||
      (process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE !== "native-desktop" && process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY !== "true") ||
      !/^[a-f0-9]{32}$/i.test(targetId) || e.targetId !== targetId ||
      e.endpoint !== "http://127.0.0.1:9224" || e.os !== "linux" ||
      !e.browserInstance || e.cdpWindowId == null || !e.browserPid || !e.guiSessionId || !e.processStartedAt || !e.profile ||
      !candidate.states.includes("GUI_SESSION_IDENTIFIED") ||
      !candidate.states.includes("CDP_TARGET_BOUND") ||
      !["WEB_WINDOW_FOREGROUND_MISMATCH", "WEB_PAGE_NOT_FOREGROUND"].includes(resolveWebFailureReason(candidate).reasonCode) ||
      (expected && (!sameVisibleRuntime(expected, e) || expected.cdpWindowId !== e.cdpWindowId || expected.targetId !== targetId)))
    return candidate;
  const signal = AbortSignal.timeout(18000);
  const denied = (stage: string): VisibleSessionResult => ({...candidate,evidence:{...candidate.evidence,verificationStage:stage}});
  try {
    // A native window already verified by the local agent does not need a
    // second OS focus request. The legacy site explicitly opts into this tab
    // recovery; the native-desktop default is unchanged.
    if (process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY === "true" &&
        resolveWebFailureReason(candidate).reasonCode === "WEB_PAGE_NOT_FOREGROUND" && e.windowId) {
      const before = await inspect({port:9224,targetId,correlationId:candidate.correlationId,capability:"native-gui",signal});
      if (!held() || signal.aborted || !sameVisibleRuntime(e,before.evidence) ||
          before.evidence.targetId!==targetId || before.evidence.windowId!==e.windowId ||
          before.evidence.cdpWindowId!==e.cdpWindowId ||
          (!before.ok && resolveWebFailureReason(before).reasonCode!=="WEB_PAGE_NOT_FOREGROUND"))
        return denied("EXACT_TAB_PRECONDITION_UNVERIFIED");
      if (!before.ok) await activate(before.evidence,targetId,held,signal);
      const after=await inspect({port:9224,targetId,expected:before.evidence,correlationId:candidate.correlationId,capability:"native-gui",signal});
      if (!held() || signal.aborted || !after.ok || !after.visibility_verified || !after.user_interaction_ready ||
          !sameVisibleRuntime(before.evidence,after.evidence) || after.evidence.targetId!==targetId ||
          after.evidence.windowId!==e.windowId || after.evidence.cdpWindowId!==e.cdpWindowId)
        return denied("EXACT_TAB_ACTIVATION_UNVERIFIED");
      return after;
    }
    const reply = await focus("focus", 15000, targetId, candidate.correlationId, signal) as unknown as VisibleSessionResult;
    if (!held() || signal.aborted || !reply.ok || !reply.visibility_verified || !reply.user_interaction_ready ||
        !reply.evidence?.windowId || !sameVisibleRuntime(e, reply.evidence) ||
        reply.evidence.targetId !== targetId || reply.evidence.cdpWindowId !== e.cdpWindowId ||
        (expected && expected.windowId !== reply.evidence.windowId)) return candidate;
    const fresh = await inspect({port:9224,targetId,expected:reply.evidence,correlationId:candidate.correlationId,
      capability:"native-gui",signal});
    if (!held() || signal.aborted || !fresh.ok || !fresh.visibility_verified || !fresh.user_interaction_ready ||
        !sameVisibleRuntime(reply.evidence,fresh.evidence) || fresh.evidence.targetId !== targetId ||
        fresh.evidence.windowId !== reply.evidence.windowId || fresh.evidence.cdpWindowId !== reply.evidence.cdpWindowId) return candidate;
    return fresh;
  } catch { return denied("FOREGROUND_RECOVERY_FAILED"); }
}

const backgroundWebTools = new Set(["read_.web.page.capture", "read_.web.page.capture.dom", "read_.web.page.capture.form", "read_.web.form.inspect", "read_.web.form.extract", "read_.web.page.wait", "read_.web.page.viewport", "read_.web.page.element.inspect", "read_.web.chatgpt.snapshot"]);
const cdpWebTools = new Set([...backgroundWebTools,
  "write.web.auth.login.preview", "write.web.auth.login",
  "write.web.browser.open", "write.web.browser.close", "write.browser.tab.close", "write.web.browser.bind", "write.web.target.open", "write.web.job.open",
  "write.web.page.click", "write.web.page.scroll", "write.web.form.proposal.preview", "write.web.form.fill", "write.web.form.review.snapshot", "write.web.form.submit"]);
const diagnosticWebTools = new Set(["read_.web.browser.status", "read_.web.browser.inventory", "read_.web.browser.targets", "read_.web.capability.contract"]);
export function requiresVisibleBrowser(name: string, input: Record<string, unknown>): boolean {
  // Artifact ingestion is a guarded filesystem operation, not a browser interaction.
  if (name === "write.web.artifact.import") return false;
  if (name === "read_.web.page.capture" && typeof input.actionEvidenceId==="string") return false;
  if (name.startsWith("write.browser.")) return true;
  if (/^(write|read_)\.web\./.test(name)) return !diagnosticWebTools.has(name);
  // Recovery must remain callable when the current page is a login form or
  // the visible-browser verifier itself is unhealthy. Command allowlists and
  // watchdog-owned safety checks enforce the recovery boundary separately.
  if (name === "write.dev.console.command.run") {
    const command = String(input.command ?? "");
    // Recovery and read-only diagnostics must not depend on an already visible session.
    // The dev-console command allowlist remains the separate recovery boundary.
    if (["watchdog-heal", "desktop-heal-plan", "desktop-preflight", "browser-ensure-visible", "chatgpt-ensure-page", "desktop-agent-heartbeat", "desktop-agent-heartbeat-loop", "desktop-agent-start-loop", "desktop-agent-loop-status", "desktop-agent-install-task-plan"].includes(command)) return false;
    return /ensure|heal|start|refresh/.test(command);
  }
  return /^write\.engine\.(prompt\.(draft|submit|orphan)|reply\.|cycle\.|chat\.bind)/.test(name) && !name.endsWith(".stop");
}
const visibleOperations = new Set<string>();
const instanceKey = (endpoint: string, instance: string | null) => JSON.stringify([endpoint, instance]);
const osLeasesRequired = () => process.env.CONSOLE_MCP_VISIBLE_OS_LEASES === "required";
const delegatedWebTools = new Set<string>(consoleWebDomainToolNames);
// The executing Browsing Worker owns the lease for delegated isolated operations.
// A versioned HTTP route prevents an older Worker from accepting that request.
const workerOwnsLease = (name: string, endpoint: string) => endpoint === "http://127.0.0.1:9223" && delegatedWebTools.has(name);
// Identity pins survive stateless server recreation, never visibility/approval decisions.
// No eviction can silently turn a stale pin back into unconstrained discovery.
const authenticatedBindings = new Map<string, VisibleSessionEvidence>();
const bindingLimit = 1024;
const visibleOperationOwners = new Map<string, { correlationId: string; tool: string; acquiredAt: number }>();

// Internal screenshot admission. Shares the existing browser-instance lease
// with interactive tools. Never use a caller-selected port, profile or target.
export async function withChatPromptScreenshotLease<T>(
  run: (anchor: VisibleSessionEvidence, verify: (cleanup?: boolean) => Promise<void>) => Promise<T>,
  probes = { select: selectVisibleTarget, inspect: inspectVisibleTarget },
  budget: ScreenshotBudget = createChatPromptScreenshotBudget(),
): Promise<T> {
  const correlationId = getMcpRequestContext()?.correlationId ?? randomUUID();
  const port = 9223;
  const before = await observeWithinScreenshotBudget(budget, false,
    () => probes.select([port], undefined, correlationId, false, "cdp"));
  const anchor = before.evidence;
  if (!before.ok || before.cdp_ready !== true || anchor.runtimeOwner !== "console-mcp" ||
      anchor.endpoint !== "http://127.0.0.1:9223" || !anchor.targetId || !anchor.verifiedAt ||
      !anchor.browserInstance || !/^\/devtools\/browser\/[a-f0-9-]+$/i.test(anchor.browserInstance)) {
    throw Object.assign(new Error("CHAT_PROMPT_SCREENSHOT_ADMISSION_DENIED"), { status: before.status });
  }
  const lease = `${anchor.endpoint}:${anchor.browserInstance}`;
  if (visibleOperations.has(lease)) throw new Error("CHAT_PROMPT_SCREENSHOT_LEASE_BUSY");
  visibleOperations.add(lease);
  visibleOperationOwners.set(lease, { correlationId, tool: "write.engine.chat.prompt.screenshot", acquiredAt: Date.now() });
  let processLease: ProcessLease | undefined;
  const verify = async (cleanup = false) => {
    if (!processLease?.ok || !processLease.isHeld()) throw new Error("CHAT_PROMPT_SCREENSHOT_LEASE_LOST");
    const fresh = await observeWithinScreenshotBudget(budget, cleanup,
      () => probes.inspect({ port, targetId: anchor.targetId!, expected: anchor, correlationId, capability: "cdp" }));
    if (!fresh.ok || fresh.cdp_ready !== true || fresh.evidence.targetId !== anchor.targetId ||
        !sameCdpRuntime(anchor, fresh.evidence)) throw new Error("CHAT_PROMPT_SCREENSHOT_ADMISSION_LOST");
    if (!processLease.isHeld()) throw new Error("CHAT_PROMPT_SCREENSHOT_LEASE_LOST");
  };
  try {
    if (!osLeasesRequired()) throw new Error("CHAT_PROMPT_SCREENSHOT_SHARED_LEASE_REQUIRED");
    budget();
    processLease = await acquireVisibleProcessLease(instanceKey(anchor.endpoint, anchor.browserInstance), "browser", null);
    if (!processLease.ok) throw new Error(processLease.reason === "CROSS_PROCESS_LEASE_BUSY" ? "CHAT_PROMPT_SCREENSHOT_LEASE_BUSY" :
      processLease.reason === "CROSS_PROCESS_LEASE_RECOVERY_REQUIRED" ? "CHAT_PROMPT_SCREENSHOT_RECOVERY_REQUIRED" : "CHAT_PROMPT_SCREENSHOT_LEASE_UNAVAILABLE");
    await verify();
    // Persist intent before any capture-side mutation; a process crash or
    // uncertain result leaves a barrier in the shared lock inode.
    await processLease.armRecoveryBarrier();
    const result = await run(anchor, verify);
    await verify(true);
    await processLease.clearRecoveryBarrier();
    return result;
  } finally {
    // Never race lease release against a timer: ownership must actually end.
    try { if (processLease?.ok) await processLease.release(); budget(true); }
    finally {
    visibleOperationOwners.delete(lease);
    visibleOperations.delete(lease);
    }
  }
}
const record = (v: unknown): Record<string, unknown> => typeof v === "object" && v !== null ? v as Record<string, unknown> : {};
function blocked(session: VisibleSessionResult, mutationAttempted = false): unknown { return { content: [{ type: "text", text: JSON.stringify({ ...session, ok: false, cdp_ready: session.cdp_ready === true, native_gui_ready: false, status: resolveWebFailureReason(session).reasonCode, ...resolveWebFailureReason(session), visibility_verified: false, user_interaction_ready: false, states: session.states.filter(s => s !== "VISIBLE_TARGET_BOUND" && s !== "USER_INTERACTION_READY" && (s !== "CDP_TARGET_BOUND" || session.cdp_ready === true)), evidence: { ...session.evidence, verifiedAt: null }, mutation_attempted: mutationAttempted, outcome_unknown: mutationAttempted, automatic_retry_allowed: false }) }], isError: true }; }
export function enforceVisibleBrowserTools(server: McpServer, probes: {
  select: typeof selectVisibleTarget;
  inspect: typeof inspectVisibleTarget;
  readVersion?: (port: number) => Promise<unknown>;
} = { select: selectVisibleTarget, inspect: inspectVisibleTarget, readVersion: port => readLocalCdpJson(port, "/json/version") }): McpServer {
  const localBindings = new Map<string, VisibleSessionEvidence>();
  return new Proxy(server, {
    get(target, property, receiver) {
      if (property !== "registerTool") return Reflect.get(target, property, receiver);
      return (name: string, config: unknown, handler: (...args: any[]) => Promise<any>) => {
        const guarded = async (dispatch: Record<string,unknown>, ...args: any[]) => {
          const input = record(args[0]);
          const trace=(fields:Record<string,unknown>)=>{
            if(name==="write.web.browser.bind") Object.assign(dispatch,fields);
          };
          trace({revision:"exact-bind-dispatch-v2",phase:"entry",
            platform_linux:process.platform==="linux",os_leases_required:osLeasesRequired(),
            legacy_opt_in:process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY==="true",
            native_consumer:process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE==="native-desktop",
            session:input.browserSession===undefined?"omitted":
              ["visible","isolated","background","grants"].includes(String(input.browserSession))?input.browserSession:"invalid",
            exact_target_argument:typeof input.targetId==="string"&&/^[a-f0-9]{32}$/i.test(input.targetId),
            expected_target_argument:typeof input.expectedTargetId==="string",
            workflow_control:input.workflowControl!==undefined});
          // A filled page can echo credentials into text, URLs or screenshots.
          // Quarantine survives process recreation and has no remote reset route.
          const secretDenial = () => {
            if (/web\.|browser\.|desktop\.|engine\./.test(name) && windowsWebAuthQuarantined()) return { content: [{type:"text",text:JSON.stringify({ok:false,status:"WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED",automatic_retry_allowed:false})}],isError:true };
            const secretRoot = process.env.CONSOLE_WEB_SECRET_ROOT;
            if (secretRoot && /web\.|browser\.|desktop\.|engine\./.test(name)) {
              let configurationInvalid = false, quarantined = false;
              try {
                const root = resolve(secretRoot), stat = lstatSync(root);
                if (!secretRoot.startsWith("/") || !stat.isDirectory() || stat.isSymbolicLink()
                    || stat.uid !== process.getuid?.() || (stat.mode & 0o077) || realpathSync(root) !== root)
                  configurationInvalid = true;
                try { lstatSync(resolve(root, "quarantine")); quarantined = true; }
                catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") configurationInvalid = true; }
              } catch { configurationInvalid = true; }
              if (configurationInvalid || quarantined) {
                return { content: [{ type: "text", text: JSON.stringify({ ok: false,
                  status: configurationInvalid ? "WEB_SECRET_CONFIGURATION_REQUIRED" : "WEB_SECRET_LOCAL_CLEANUP_REQUIRED",
                  automatic_retry_allowed: false }) }], isError: true };
              }
            }
            return undefined;
          };
          // Workflow controls are consumed here, not by the Browsing definition
          // provider. Only reviewed exact-target visible routes can use this lease.
          const workflowReply = (body:Record<string,unknown>) => ({structuredContent:body,content:[{type:"text",text:JSON.stringify(body)}],isError:body.ok!==true});
          const workflowDenied = (status:string, attempted=false) => workflowReply({ok:false,status,mutation_attempted:attempted,outcome_unknown:attempted,automatic_retry_allowed:false});
          // A named remote read belongs to the registered node's local Console
          // authority, not to this host's CDP/lease. Never send mutation or workflow
          // operations to the remote read adapter; quarantine still applies.
          const nativeRemoteProfile=process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE==="node-router"&&getMcpRequestContext()?.browserBindingScope?.startsWith("browser-consumer:");
          const nativeAtomic=name===consoleWebArtifactImportToolName||consoleWebDomainToolNames.some(n=>n===name);
          if(nativeRemoteProfile&&nativeAtomic&&input.nodeId===undefined)
            return workflowDenied("REMOTE_NATIVE_NODE_REQUIRED");
          if(input.nodeId!==undefined){
            const denied=secretDenial();if(denied)return denied;
            if(nativeRemoteProfile&&typeof input.nodeId==="string"&&nativeAtomic){
              const {nodeId,...nativeArgs}=input;
              if(nativeArgs.browserSession!==undefined&&nativeArgs.browserSession!=="visible")return workflowDenied("REMOTE_NATIVE_VISIBLE_REQUIRED");
              const body=await invokeRemoteNativeBrowserNode(nodeId,name,name===consoleWebArtifactImportToolName?nativeArgs:{...nativeArgs,browserSession:"visible"});
              if(body!==null)return workflowReply(body);
            }
            if(name==="write.web.node.fixture.action"){
              if(process.env.CONSOLE_MCP_BROWSER_FIXTURE_TEST!=="1"||!getMcpRequestContext()?.browserBindingScope?.startsWith("browser-consumer:")||
                input.confirmTestAction!==true||input.workflowControl!==undefined||input.workflowFence!==undefined)return workflowDenied("REMOTE_FIXTURE_PROFILE_DENIED");
              const response=await handler(...args);
              const body=record(response.structuredContent);
              if(body.node_id!==input.nodeId||body.execution_authorized!==false||body.fixture_test_only!==true||body.external_effect!==false||
                 body.automatic_retry_allowed!==false||typeof body.mutation_attempted!=="boolean"||
                 (body.ok===true&&(body.targetId!==input.targetId||body.step!==input.step||body.status!=="NODE_FIXTURE_STEP_VERIFIED"||body.mutation_attempted!==true)))
                return workflowDenied("REMOTE_FIXTURE_OUTCOME_UNVERIFIED",true);
              return response;
            }
            const remoteCapture=name==="read_.web.page.capture.dom"||name==="read_.web.page.capture.form";
            if(typeof input.nodeId!=="string"||!REMOTE_BROWSER_READ_TOOLS.includes(name as typeof REMOTE_BROWSER_READ_TOOLS[number])||
                input.workflowControl!==undefined||input.workflowFence!==undefined||
                (remoteCapture&&(input.browserSession!=="visible"||typeof input.targetId!=="string"||! /^[a-f0-9]{32}$/i.test(input.targetId))))
              return workflowDenied("REMOTE_NODE_READ_ATOMIC_ONLY");
            const response=await handler(...args);
            const body=record(response.structuredContent);
            if(body.node_id!==input.nodeId||body.execution_authorized!==false||body.mutation_attempted!==false||
                (remoteCapture&&body.ok===true&&(body.targetId!==input.targetId||body.read_foreground_observed!==true||body.status!=="NODE_EXACT_READ_CAPTURE")))
              return workflowDenied("REMOTE_NODE_RESULT_UNVERIFIED");
            return response;
          }
          if (input.workflowControl !== undefined || input.workflowFence !== undefined) {
            if (getMcpRequestContext()?.workflowAuthenticated !== true) return workflowDenied("WEB_WORKFLOW_AUTH_REQUIRED");
            if (process.platform!=="linux" || !osLeasesRequired()) return workflowDenied("WEB_WORKFLOW_AUTHORITY_UNAVAILABLE");
            const control=record(input.workflowControl);
            const fence=record(input.workflowFence ?? control) as WorkflowFence;
            let dispatched=false;
            const port=9224,endpoint="http://127.0.0.1:9224";
            const verify=async(resource:WorkflowResource, expected?:VisibleSessionEvidence, readOnly=false, held?:()=>boolean) => {
              let proof=await probes.inspect({port,targetId:resource.targetId,expected,background:readOnly,
                capability:readOnly?"cdp":"native-gui",signal:AbortSignal.timeout(20000)});
              // Focus only before an explicitly fenced browser-scope step; post-action verification is observational.
              trace({phase:"workflow_preproof",candidate_reason:resolveWebFailureReason(proof).reasonCode,
                same_instance:proof.evidence.browserInstance===resource.browserInstance,
                held:held?.()===true,level:resource.level});
              if(!readOnly && !expected && held && resource.level==="browser" && proof.evidence.browserInstance===resource.browserInstance){
                proof=await recoverNativeForeground(proof,resource.targetId,undefined,held,undefined,probes.inspect);
                trace({phase:"workflow_recovery_returned",recovery_stage:proof.evidence.verificationStage??null,recovery_ok:proof.ok});
              }
              if(!proof.ok || proof.evidence.endpoint!==endpoint || proof.evidence.browserInstance!==resource.browserInstance ||
                  proof.evidence.targetId!==resource.targetId || (!readOnly && (!proof.visibility_verified || !proof.user_interaction_ready)) ||
                  (expected && (readOnly ? !sameCdpRuntime(expected,proof.evidence) :
                    !sameVisibleRuntime(expected,proof.evidence)||expected.windowId!==proof.evidence.windowId||expected.cdpWindowId!==proof.evidence.cdpWindowId)))
                throw Object.assign(new Error("WEB_WORKFLOW_TARGET_UNVERIFIED"),{code:"WEB_WORKFLOW_TARGET_UNVERIFIED"});
              return proof;
            };
            try {
              if(input.workflowControl!==undefined) {
                if(name!=="write.web.browser.bind"||input.workflowFence!==undefined) return workflowDenied("WEB_WORKFLOW_ROUTE_DENIED");
                if(Object.keys(input).some(k=>!["workflowControl","browserSession","targetId"].includes(k))) return workflowDenied("WEB_WORKFLOW_RESOURCE_INVALID");
                if(control.action==="release") return workflowReply({ok:true,status:"WEB_WORKFLOW_RELEASE",...await browserWorkflowReservations.release(fence)});
                if(control.action==="renew") {
                  if(secretDenial()) return workflowDenied("WEB_SECRET_LOCAL_CLEANUP_REQUIRED");
                  return workflowReply({ok:true,status:"WEB_WORKFLOW_RENEWED",...browserWorkflowReservations.renew(fence,Number(control.ttlMs))});
                }
                if(control.action!=="reserve"||input.browserSession!=="visible"||typeof input.targetId!=="string"||
                    !/^[a-f0-9]{32}$/i.test(input.targetId)||!["browser","target"].includes(String(control.level)))
                  return workflowDenied("WEB_WORKFLOW_RESOURCE_INVALID");
                if(secretDenial()) return workflowDenied("WEB_SECRET_LOCAL_CLEANUP_REQUIRED");
                const version=record(await (probes.readVersion??(p=>readLocalCdpJson(p,"/json/version")))(port));
                const socket=new URL(String(version.webSocketDebuggerUrl));
                if(socket.protocol!=="ws:"||!["127.0.0.1","localhost","[::1]"].includes(socket.hostname)||Number(socket.port)!==port||
                    socket.username||socket.password||socket.search||socket.hash||!/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(socket.pathname))
                  return workflowDenied("WEB_WORKFLOW_RESOURCE_INVALID");
                const resource:WorkflowResource={endpoint,browserInstance:socket.pathname,targetId:input.targetId,level:control.level as "browser"|"target"};
                const receipt=await browserWorkflowReservations.reserve(String(control.workflowId),resource,Number(control.ttlMs),async held=>{
                  await verify(resource,undefined,resource.level==="target",held);
                });
                return workflowReply({ok:true,status:"WEB_WORKFLOW_RESERVED",...receipt,resource,automatic_retry_allowed:false});
              }
              const secret=secretDenial();if(secret)return secret;
              const resource=browserWorkflowReservations.resourceFor(fence);
              const readOnly=name==="read_.web.page.capture";
              const writeStep=["write.web.form.proposal.preview","write.web.form.fill"].includes(name);
              if(resource.endpoint!==endpoint||input.browserSession!=="visible"||(!readOnly&&!writeStep)||
                  input.actionEvidenceId!==undefined||input.screenshot===true||
                  (Array.isArray(input.fields)&&input.fields.some(field=>"secretRef" in record(field))))
                return workflowDenied("WEB_WORKFLOW_ROUTE_DENIED");
              const target=input.targetId??input.expectedTargetId;
              if(target!==resource.targetId||
                  (input.targetId!==undefined&&input.targetId!==resource.targetId)||
                  (input.expectedTargetId!==undefined&&input.expectedTargetId!==resource.targetId))
                return workflowDenied("WEB_WORKFLOW_RESOURCE_MISMATCH");
              if(writeStep&&resource.level!=="browser")return workflowDenied("WEB_WORKFLOW_MUTATION_REQUIRES_BROWSER_SCOPE");
              const {workflowFence:_workflowFence,...constrained}=input;
              return await browserWorkflowReservations.run(fence,resource,writeStep,async held=>{
                let before:VisibleSessionResult;
                try{before=await verify(resource,undefined,readOnly,held);}
                catch{return {value:workflowDenied("WEB_WORKFLOW_TARGET_UNVERIFIED"),disposition:"not_attempted"};}
                dispatched=true;
                const response=await handler(constrained,...args.slice(1));
                let body:Record<string,unknown>;
                try {
                  if(!Array.isArray(response.content)||response.content.length!==1||response.content[0].type!=="text")throw Error("invalid response");
                  body=record(JSON.parse(response.content[0].text));
                } catch{return {value:workflowDenied("WEB_WORKFLOW_OUTCOME_UNKNOWN",writeStep),disposition:"uncertain"};}
                if(body.ok!==true||response.isError===true||body.outcome_unknown===true||body.externalActionMayHaveOccurred===true){
                  // Only an explicit non-attempt verdict can leave the workflow reusable.
                  const safe=body.mutation_attempted===false&&body.outcome_unknown!==true&&body.externalActionMayHaveOccurred!==true;
                  return {value:workflowReply({...body,ok:false,automatic_retry_allowed:false}),disposition:safe?"not_attempted":"uncertain"};
                }
                const observedTarget=body.targetId??record(body.after).targetId;
                const workerProof=record(body.visible_session);
                const workerEvidence=record(workerProof.evidence);
                const expectedStatus=name==="write.web.form.proposal.preview"?"WEB_PROPOSAL_READY":name==="write.web.form.fill"?"WEB_FORM_MUTATION_VERIFIED":undefined;
                if(observedTarget!==resource.targetId || (expectedStatus!==undefined && body.status!==expectedStatus) ||
                    workerProof.ok!==true || workerEvidence.endpoint!==resource.endpoint || workerEvidence.browserInstance!==resource.browserInstance ||
                    workerEvidence.targetId!==resource.targetId || (!readOnly && (workerProof.visibility_verified!==true || workerProof.user_interaction_ready!==true)))
                  return {value:workflowReply({...body,ok:false,status:"WEB_WORKFLOW_OUTCOME_UNKNOWN",mutation_attempted:writeStep,outcome_unknown:writeStep,automatic_retry_allowed:false}),disposition:"uncertain"};
                try {
                  const after=await verify(resource,before.evidence,readOnly);
                  return {value:workflowReply({...body,visible_session:after,workflowFence:fence,automatic_retry_allowed:false,
                    console_outcome:classifyWebConsumerOutcome(body,resource.targetId)}),disposition:"verified"};
                } catch{return {value:workflowReply({...body,ok:false,status:"WEB_WORKFLOW_POSTCONDITION_UNVERIFIED",mutation_attempted:writeStep,outcome_unknown:writeStep,automatic_retry_allowed:false}),disposition:"uncertain"};}
              });
            } catch(error) {
              const code=record(error).code;
              const status=typeof code==="string"&&/^(WEB_WORKFLOW_|CROSS_PROCESS_LEASE_)[A-Z_]+$/.test(code)?code:"WEB_WORKFLOW_OPERATION_FAILED";
              return workflowDenied(status,dispatched&&name.startsWith("write."));
            }
          }
          const denied = secretDenial();
          if (denied) return denied;
          const secretFill = name === "write.web.form.fill" && Array.isArray(input.fields) &&
            input.fields.some(field => "secretRef" in record(field));
          if (name === "read_.web.page.capture" && typeof input.actionEvidenceId==="string") return handler(...args);
          if (input.browserSession === "grants") {
            const allowed = new Set([
              "read_.web.browser.targets", "write.web.browser.bind", "write.web.target.open",
              "read_.web.page.capture", "read_.web.page.capture.dom", "read_.web.page.capture.form",
              "read_.web.page.wait", "read_.web.form.inspect", "read_.web.form.extract",
              "write.web.page.click", "write.web.form.proposal.preview", "write.web.form.fill",
              "write.web.form.upload", "write.web.form.review.snapshot", "write.web.form.submit"
            ]);
            const refuse = (reason: string) => ({
              content: [{ type: "text", text: JSON.stringify({
                ok: false, status: "WEB_GRANTS_SESSION_NOT_READY", reason,
                mutation_attempted: false, automatic_retry_allowed: false
              }) }], isError: true
            });
            if (!allowed.has(name)) return refuse("GRANTS_OPERATION_DENIED");
            if (name === "write.web.target.open" && !isGrantsAllowedUrl(String(input.url ?? "")))
              return refuse("GRANTS_HOST_NOT_ALLOWED");
            const id = typeof input.targetId === "string" ? input.targetId
              : typeof input.expectedTargetId === "string" ? input.expectedTargetId : undefined;
            const before = await inspectGrantsTarget({ proofLevel: "console", targetId: id,
              destinationUrl: name === "write.web.target.open" ? String(input.url ?? "") : undefined });
            if (!before.ok || !before.evidence) return refuse(before.reason);
            const lease = "grants:" + before.evidence.browserInstance;
            if (visibleOperations.has(lease)) return refuse("GRANTS_SESSION_BUSY");
            visibleOperations.add(lease);
            try {
              const response = await handler({ ...input, browserSession: "grants",
                ...(["write.web.browser.bind", "write.web.target.open"].includes(name)
                  ? { targetId: before.evidence.targetId } : {}) }, ...args.slice(1));
              const after = await inspectGrantsTarget({ proofLevel: "console",
                targetId: before.evidence.targetId, expected: before.evidence });
              for (const item of response.content ?? []) {
                if (item.type !== "text") continue;
                try {
                  const body = record(JSON.parse(item.text));
                  item.text = JSON.stringify({ ...body, grants_session: after,
                    ...(!after.ok ? { ok: false, status: "WEB_GRANTS_SESSION_CHANGED",
                      outcome_unknown: name.startsWith("write."), automatic_retry_allowed: false } : {}) });
                } catch { /* do not upgrade unparseable results */ }
              }
              if (!after.ok) response.isError = true;
              return response;
            } finally { visibleOperations.delete(lease); }
          }
          if (input.browserSession === "background") {
            const proof = await inspectIsolatedBackground(typeof input.targetId === "string" ? input.targetId : undefined);
            const decision = backgroundReadDecision({ tool: name, url: name === "write.web.job.open" ? String(input.url ?? "") : String(proof.targetUrl ?? ""), sessionKind: "dedicated-background", provisioned: proof.ok });
            const refuse = (reason: string) => ({ content: [{ type: "text", text: JSON.stringify({ ok: false, status: "WEB_BACKGROUND_SESSION_NOT_READY", reason, mutation_attempted: false, automatic_retry_allowed: false }) }], isError: true });
            if (!decision.allowed) return refuse(proof.ok ? decision.reason : proof.reason);
            // Background and screenshot use the same isolated CDP browser instance.
            if (!proof.browserInstance) return refuse("BACKGROUND_CDP_INVALID");
            const lease = `http://127.0.0.1:9223:${proof.browserInstance}`;
            if (visibleOperations.has(lease)) return refuse("BACKGROUND_SESSION_BUSY");
            visibleOperations.add(lease);
            let processLease: ProcessLease | undefined;
            try {
              if (osLeasesRequired() && !workerOwnsLease(name, "http://127.0.0.1:9223")) {
                processLease = await acquireVisibleProcessLease(instanceKey("http://127.0.0.1:9223", proof.browserInstance), "browser", null);
                if (!processLease.ok) return refuse(processLease.reason);
                if (!processLease.isHeld()) return refuse("CROSS_PROCESS_LEASE_UNAVAILABLE");
              }
              const response = await handler({ ...input, browserSession: "isolated" }, ...args.slice(1));
              const after = await inspectIsolatedBackground();
              if (!after.ok || after.browserInstance !== proof.browserInstance || (processLease?.ok && !processLease.isHeld())) {
                return { content: [{ type: "text", text: JSON.stringify({ ok: false, status: "WEB_BACKGROUND_SESSION_CHANGED", reason: after.reason, outcome_unknown: true, automatic_retry_allowed: false }) }], isError: true };
              }
              return response;
            } finally {
              try { if (processLease?.ok) await processLease.release(); }
              finally { visibleOperations.delete(lease); }
            }
          }
          if (!requiresVisibleBrowser(name, input)) {
            const response = await handler(...args);
            // Image delivery must fail closed if quarantine changed during capture.
            if (name === "write.engine.chat.prompt.screenshot") {
              const denialAfterCapture = secretDenial();
              if (denialAfterCapture) return denialAfterCapture;
            }
            if (/^read_\.(web\.browser|browser\.)/.test(name)) {
              for (const item of response.content ?? []) {
                if (item.type !== "text") continue;
                try { item.text = JSON.stringify({ ...record(JSON.parse(item.text)), visibility_verified: false, user_interaction_ready: false }); } catch { /* opaque diagnostics imply no visibility proof */ }
              }
            }
            return response;
          }
          const correlationId = getMcpRequestContext()?.correlationId ?? randomUUID();
          const runtimeCdpPort = Number(process.env.BROWSER_MCP_REMOTE_DEBUGGING_PORT || 9223);
          const visibleCdpPort = process.platform === "win32" ? runtimeCdpPort : 9224;
          const ports = name === "write.browser.tab.close" ? [visibleCdpPort] : name.includes(".web.") && name !== "write.web.browser.open" ? [input.browserSession === "visible" || (!input.browserSession && (name === "read_.web.form.inspect" || name === "read_.web.page.capture" || name === "write.web.form.proposal.preview")) ? visibleCdpPort : runtimeCdpPort] : Array.isArray(input.ports) ? input.ports.filter((p): p is number => typeof p === "number") : name === "write.web.browser.open" ? defaultWebBrowserOpenPorts() : [9222, 9223];
          const targetId = typeof input.targetId === "string" ? input.targetId : typeof input.expectedTargetId === "string" ? input.expectedTargetId : undefined;
          // Reviewed web bridge operations use CDP admission. Unclassified tools
          // retain desktop admission; caller input cannot select capability.
          const isolatedPageScreenshot = isIsolatedPageScreenshot(name, input, process.platform, runtimeCdpPort, osLeasesRequired());
          const isolatedDomAt = (port: number) => isIsolatedDomRead(name, input, process.platform, port,
            osLeasesRequired() && workerOwnsLease(name, "http://127.0.0.1:" + port));
          const capabilityAt = (port: number) => (isolatedDomAt(port) || isolatedPageScreenshot || name === "write.browser.tab.close" ||
            (process.platform === "win32" && cdpWebTools.has(name))) ? "cdp" as const : "native-gui" as const;
          const backgroundAt = (port: number) => name === "write.browser.tab.close" ||
            (input.browserSession === "visible" && backgroundWebTools.has(name)) ||
            (process.platform === "linux" && port === visibleCdpPort && !input.browserSession &&
              name === "read_.web.page.capture.dom" && Boolean(targetId));
          let capability = capabilityAt(ports[0]);
          let cdpOnly = capability === "cdp";
          let background = backgroundAt(ports[0]);
          // Exact target binding must resolve the same CDP instance as inventory.
          // Probe both known Console-owned instances; never fall back from failed visibility evidence.
          const exactBind = (isWindowsWebAuthTool(name) || name === "write.web.browser.open" || name === "write.web.browser.bind" || name === "write.web.page.click" || name === "write.web.page.scroll" || name === "write.web.form.proposal.preview" || name === "write.web.form.fill" || name === "write.web.form.review.snapshot" || name === "write.web.form.submit" || name === "write.web.target.open") && Boolean(targetId);
          // Read-only capture can resolve the sole actually visible target per request.
          // Never silently redirect mutations or ambiguous sessions.
          // Exact DOM capture without a session must resolve the owning endpoint,
          // rather than defaulting to the runtime port. Explicit sessions remain strict.
          const discoverCapture = !input.browserSession &&
            ((name === "read_.web.page.capture" && !targetId) ||
             (name === "read_.web.page.capture.dom" && Boolean(targetId)));
          const candidates = input.browserSession === "visible" ? [visibleCdpPort] : name === "write.web.browser.open" && Array.isArray(input.ports) ? ports : exactBind || discoverCapture ? [...new Set([runtimeCdpPort, visibleCdpPort])] : ports;
          const scope = getMcpRequestContext()?.browserBindingScope;
          const bindings = scope ? authenticatedBindings : localBindings;
          const key = (port: number) => `${scope ?? "local"}:${port}`;
          const bindingPorts = input.browserSession ? ports : [visibleCdpPort, runtimeCdpPort];
          const pins = name.includes(".web.") && name !== "write.web.browser.bind" && name !== "write.web.browser.open"
            ? [...new Set(bindingPorts)].map(port => bindings.get(key(port))).filter((pin): pin is VisibleSessionEvidence => Boolean(pin) && (!targetId || pin?.targetId === targetId)) : [];
          if (pins.length > 1) return blocked({ ok: false, status: "WEB_TARGET_SELECTION_AMBIGUOUS", reason: "AMBIGUOUS_VISIBLE_SESSIONS",
            evidence: pins[0], resolution_candidates: pins.map(evidence => ({ reason: "BOUND_SESSION", evidence })), states: [], correlationId, page_authentication_observation: "NOT_CHECKED", visibility_verified: false, user_interaction_ready: false });
          const pin = pins[0];
          const pinnedLease = pin?.browserInstance ? `${pin.endpoint}:${pin.browserInstance}` : null;
          let pinReserved = false;
          let pinnedProcessLease: ProcessLease | undefined;
          const inspected: VisibleSessionResult[] = [];
          if (pin) {
            const denyPin = (reason: string) => blocked({
              ok: false, status: resolveWebFailureReason({ reason }).reasonCode, reason, states: [], evidence: pin,
              correlationId, page_authentication_observation: "NOT_CHECKED", visibility_verified: false, user_interaction_ready: false,
            });
            if (!pinnedLease) return denyPin("CROSS_PROCESS_LEASE_UNAVAILABLE");
            if (visibleOperations.has(pinnedLease)) return denyPin("VISIBLE_SESSION_BUSY");
            visibleOperations.add(pinnedLease);
            visibleOperationOwners.set(pinnedLease, { correlationId, tool: name, acquiredAt: Date.now() });
            pinReserved = true;
            let verifiedPin = false;
            try {
              if (osLeasesRequired() && process.platform === "linux") {
                pinnedProcessLease = await acquireVisibleProcessLease(instanceKey(pin.endpoint, pin.browserInstance), "browser", null);
                if (!pinnedProcessLease.ok) return denyPin(pinnedProcessLease.reason);
                if (!pinnedProcessLease.isHeld()) return denyPin("CROSS_PROCESS_LEASE_UNAVAILABLE");
              }
              const signal = AbortSignal.timeout(20000);
              const port = Number(new URL(pin.endpoint).port);
              capability = capabilityAt(port); cdpOnly = capability === "cdp"; background = backgroundAt(port);
              if (probes.readVersion) {
                try {
                  const version = record(await probes.readVersion(port));
                  const socket = new URL(String(version.webSocketDebuggerUrl));
                  if (socket.protocol !== "ws:" || !["127.0.0.1", "localhost", "[::1]"].includes(socket.hostname) ||
                      Number(socket.port) !== port || socket.pathname !== pin.browserInstance) {
                    return denyPin("VISIBLE_TARGET_IDENTITY_CHANGED");
                  }
                } catch {
                  return denyPin("SESSION_UNAVAILABLE");
                }
              }
              if (signal.aborted) return denyPin("VISIBLE_DISCOVERY_TIMEOUT");
              let candidate = await probes.inspect({ port, targetId: pin.targetId ?? undefined,
                expected: pin, correlationId, background, capability, signal });
              if (!candidate.ok && !background && !cdpOnly && name.startsWith("write.") && pin.targetId && pinnedProcessLease?.ok)
                candidate = await recoverNativeForeground(candidate,pin.targetId,pin,()=>Boolean(pinnedProcessLease?.ok&&pinnedProcessLease.isHeld()),undefined,probes.inspect);
              if (signal.aborted) return denyPin("VISIBLE_DISCOVERY_TIMEOUT");
              if (pinnedProcessLease?.ok && !pinnedProcessLease.isHeld()) return denyPin("CROSS_PROCESS_LEASE_UNAVAILABLE");
              // Keep the exact window identity as well as the process/instance pin. A tab moved
              // to another native window needs an explicit rebind, never an implicit redirect.
              if (candidate.ok && (!(isolatedDomAt(port) ? sameCdpRuntime(pin, candidate.evidence) : sameVisibleRuntime(pin, candidate.evidence)) || candidate.evidence.targetId !== pin.targetId ||
                  (candidate.evidence.cdpWindowId !== pin.cdpWindowId || (!cdpOnly && !background && candidate.evidence.windowId !== pin.windowId)))) {
                return blocked({ ...candidate, ok: false, status: "WEB_VISIBLE_TARGET_IDENTITY_CHANGED", reason: "VISIBLE_TARGET_IDENTITY_CHANGED", visibility_verified: false, user_interaction_ready: false });
              }
              if (!candidate.ok) return blocked(candidate);
              inspected.push(candidate);
              verifiedPin = true;
            } finally {
              if (!verifiedPin) {
                try { if (pinnedProcessLease?.ok) await pinnedProcessLease.release(); }
                finally { visibleOperationOwners.delete(pinnedLease); visibleOperations.delete(pinnedLease); }
              }
            }
          }
          // Unpinned discovery must not enter native proof before admission.
          // Retain acquired candidates until selection is final.
          const early = new Map<string, Extract<ProcessLease, {ok:true}>>();
          const releaseEarly = async (leaseKey: string) => {
            const held = early.get(leaseKey);
            if (!held) return;
            try { await held.release(); }
            finally { early.delete(leaseKey); visibleOperationOwners.delete(leaseKey); visibleOperations.delete(leaseKey); }
          };
          const earlyDenial = (port: number, reason: string, instance: string | null = null): VisibleSessionResult => ({
            ok:false, status:resolveWebFailureReason({reason}).reasonCode, reason, states:[], correlationId, capability,
            evidence:{host:hostname(),os:process.platform,runtimeOwner:"console-mcp",endpoint:"http://127.0.0.1:"+port,
              browserInstance:instance,targetId:targetId??null,interactiveUser:null,userId:null,guiSessionId:null,
              browserPid:null,processStartedAt:null,profile:null,display:null,windowId:null,cdpWindowId:null,verifiedAt:null},
            visibility_verified:false,user_interaction_ready:false,page_authentication_observation:"NOT_CHECKED"
          });
          const atomicDiscovery = osLeasesRequired() && process.platform === "linux";
          trace({phase:"discovery",atomic_discovery:atomicDiscovery,exact_bind:exactBind,pinned:!!pin,
            candidate_ports:candidates.map(p=>p===9224?"visible":p===9223?"isolated":"other")});
          const readInstance = async (port: number) => {
            const version = record(await (probes.readVersion ?? (p => readLocalCdpJson(p,"/json/version")))(port));
            const socket = new URL(String(version.webSocketDebuggerUrl));
            if (socket.protocol !== "ws:" || !["127.0.0.1","localhost","[::1]"].includes(socket.hostname) ||
                Number(socket.port) !== port || socket.username || socket.password || socket.search || socket.hash ||
                !/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(socket.pathname)) throw new Error("CDP identity invalid");
            return socket.pathname;
          };
          try {
          for (const port of pin ? [] : candidates) {
            capability = capabilityAt(port); cdpOnly = capability === "cdp"; background = backgroundAt(port);
            if (!atomicDiscovery) {
              inspected.push(await probes.select([port], targetId, correlationId, background, capability));
              if (!exactBind && !discoverCapture) break;
              continue;
            }
            let instance: string;
            try { instance = await readInstance(port); }
            catch {
              inspected.push(earlyDenial(port,"SESSION_UNAVAILABLE"));
              if (!exactBind && !discoverCapture) break;
              continue;
            }
            const endpoint = "http://127.0.0.1:"+port, leaseKey = endpoint+":"+instance;
            if (visibleOperations.has(leaseKey)) return blocked(earlyDenial(port,"VISIBLE_SESSION_BUSY",instance));
            visibleOperations.add(leaseKey);
            visibleOperationOwners.set(leaseKey,{correlationId,tool:name,acquiredAt:Date.now()});
            let held: ProcessLease | undefined;
            try { held = await acquireVisibleProcessLease(instanceKey(endpoint,instance),"browser",null); }
            finally {
              if (!held?.ok) { visibleOperationOwners.delete(leaseKey); visibleOperations.delete(leaseKey); }
            }
            if (!held.ok) return blocked(earlyDenial(port,held.reason,instance));
            early.set(leaseKey,held);
            if (!held.isHeld()) return blocked(earlyDenial(port,"CROSS_PROCESS_LEASE_UNAVAILABLE",instance));
            try { if (await readInstance(port) !== instance) return blocked(earlyDenial(port,"VISIBLE_TARGET_IDENTITY_CHANGED",instance)); }
            catch { return blocked(earlyDenial(port,"SESSION_UNAVAILABLE",instance)); }
            const candidate = await probes.select([port],targetId,correlationId,background,capability);
            // Exact legacy bind may recover foreground after all admissible CDP
            // instances are inspected. Keep only the verified visible candidate's
            // lease; never activate an ambiguous target or on a read.
            const pendingForeground = name === "write.web.browser.bind" &&
              typeof input.targetId === "string" && targetId === input.targetId &&
              (input.browserSession === "visible" || input.browserSession === undefined) &&
              !background && !cdpOnly && port === visibleCdpPort &&
              candidate.evidence.endpoint === endpoint && candidate.evidence.browserInstance === instance &&
              candidate.evidence.targetId === targetId && !candidate.ok &&
              ["WEB_WINDOW_FOREGROUND_MISMATCH","WEB_PAGE_NOT_FOREGROUND"].includes(resolveWebFailureReason(candidate).reasonCode);
            trace({phase:"candidate_probed",candidate_port:port===9224?"visible":port===9223?"isolated":"other",
              candidate_ok:candidate.ok,candidate_reason:resolveWebFailureReason(candidate).reasonCode,
              candidate_instance_match:candidate.evidence.browserInstance===instance,
              candidate_endpoint_match:candidate.evidence.endpoint===endpoint,
              candidate_target_match:candidate.evidence.targetId===targetId,
              held:held.isHeld(),pending_foreground:pendingForeground,background,cdp_only:cdpOnly});
            if (!held.isHeld()) return blocked(earlyDenial(port,"CROSS_PROCESS_LEASE_UNAVAILABLE",instance));
            if (candidate.ok && (candidate.evidence.endpoint !== endpoint || candidate.evidence.browserInstance !== instance ||
                (targetId && candidate.evidence.targetId !== targetId)))
              return blocked(earlyDenial(port,"VISIBLE_TARGET_IDENTITY_CHANGED",instance));
            inspected.push(candidate);
            if (!candidate.ok && !pendingForeground) await releaseEarly(leaseKey);
            if (!exactBind && !discoverCapture) break;
          }
          // A compatibility connector may omit browserSession while retaining an
          // exact targetId. Only the explicitly enabled legacy profile may recover
          // that case, and only if all other instances positively prove target absence.
          trace({phase:"post_discovery",inspected_count:inspected.length,
            exact_eligible:inspected.filter(c=>c.evidence.targetId===targetId && c.evidence.endpoint==="http://127.0.0.1:"+visibleCdpPort && !c.ok &&
              ["WEB_WINDOW_FOREGROUND_MISMATCH","WEB_PAGE_NOT_FOREGROUND"].includes(resolveWebFailureReason(c).reasonCode)).length});
          if (!pin && atomicDiscovery && name === "write.web.browser.bind" &&
              typeof input.targetId === "string" && targetId === input.targetId &&
              (input.browserSession === "visible" ||
                (input.browserSession === undefined && process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY === "true"))) {
            const visible = inspected.filter(c=>c.evidence.endpoint === "http://127.0.0.1:"+visibleCdpPort &&
              c.evidence.targetId === targetId && !c.ok &&
              ["WEB_WINDOW_FOREGROUND_MISMATCH","WEB_PAGE_NOT_FOREGROUND"].includes(resolveWebFailureReason(c).reasonCode));
            if (visible.length===1) {
              const c=visible[0], k=c.evidence.endpoint+":"+c.evidence.browserInstance, held=early.get(k);
              const otherAbsent=inspected.every(p=>p===c ||
                (!p.ok && p.reason==="BROWSER_TARGET_STALE" && p.states.includes("CDP_CONNECTED") && !p.states.includes("BROWSER_TARGET_EXISTS")));
              const selectionProved=inspected.length===candidates.length && otherAbsent &&
                (input.browserSession==="visible" ? inspected.length===1 : candidates.length>1);
              const denial=(stage:string):VisibleSessionResult=>({...c,evidence:{...c.evidence,verificationStage:stage}});
              trace({phase:"recovery_selection",selection_proved:selectionProved,held:held?.ok===true&&held.isHeld()});
              let recovered:VisibleSessionResult;
              if (!selectionProved) return blocked(denial("EXACT_FOREGROUND_SELECTION_UNVERIFIED"));
              else if (!held?.ok || !held.isHeld()) return blocked(denial("EXACT_FOREGROUND_LEASE_UNVERIFIED"));
              else {
                recovered=await recoverNativeForeground(c,targetId,undefined,()=>held.isHeld(),undefined,probes.inspect);
                if (recovered===c) recovered=denial("EXACT_FOREGROUND_RECOVERY_NOT_ADMITTED");
                trace({phase:"recovery_returned",recovery_ok:recovered.ok,recovery_stage:recovered.evidence.verificationStage??null});
                if (!held.isHeld()) return blocked(earlyDenial(visibleCdpPort,"CROSS_PROCESS_LEASE_UNAVAILABLE",c.evidence.browserInstance));
              }
              inspected[inspected.indexOf(c)]=recovered;
              if (!recovered.ok) return blocked(recovered);
            }
          }
          const valid = inspected.filter(candidate => candidate.ok);
          if (!pin && (exactBind || discoverCapture) && valid.length !== 1) {
            if (valid.length > 1) return blocked({ ...valid[0], reason: "AMBIGUOUS_VISIBLE_SESSIONS",
              resolution_candidates: valid.map(({ reason, evidence }) => ({ reason, evidence })) });
            const matched = inspected.find(candidate => candidate.reason !== "BROWSER_TARGET_STALE" && candidate.reason !== "SESSION_UNAVAILABLE");
            trace({phase:"discovery_denied"});
            return blocked(matched ?? inspected[0]);
          }
          const before = exactBind || discoverCapture ? valid[0] ?? inspected[0] : inspected[0];
          const selectedPort = Number(new URL(before.evidence.endpoint).port);
          capability = capabilityAt(selectedPort); cdpOnly = capability === "cdp"; background = backgroundAt(selectedPort);
          const isolatedDomRead = isolatedDomAt(selectedPort);
          const bindingKey = key(selectedPort);
          if (name === "write.web.browser.bind" && !bindings.has(bindingKey) && bindings.size >= bindingLimit)
            return blocked({ ...before, ok: false, status: "WEB_VISIBLE_BINDING_CAPACITY", reason: "VISIBLE_BINDING_CAPACITY_REACHED", visibility_verified: false, user_interaction_ready: false });
          if (!before.ok) return blocked(before);
          // Require the exact, existing kernel socket/service identity proof,
          // not a port-only or generic CDP readiness verdict.
          if ((isolatedPageScreenshot && !hasIsolatedScreenshotProof(before, targetId)) ||
              (isolatedDomRead && !hasIsolatedCdpProof(before, targetId)))
            return blocked({ ...before, ok: false, cdp_ready: false, reason: "VISIBILITY_UNKNOWN" });
          const lease = `${before.evidence.endpoint}:${before.evidence.browserInstance}`;
          const earlyHeld = early.get(lease);
          if (!pinReserved && !earlyHeld && visibleOperations.has(lease)) {
             const owner = visibleOperationOwners.get(lease);
             const denial = blocked({ ...before, ok: false, status: "WEB_SESSION_LEASE_BUSY", reason: "VISIBLE_SESSION_BUSY", visibility_verified: false, user_interaction_ready: false });
             const item = (denial as { content: { type: string; text: string }[] }).content[0];
             item.text = JSON.stringify({ ...JSON.parse(item.text), lease_diagnostic: owner ? {
               holder_correlation_id: owner.correlationId, holder_tool: owner.tool,
               held_ms: Math.max(0, Date.now() - owner.acquiredAt),
             } : { holder_unknown: true } });
             return denial;
           }
          if (!pinReserved && !earlyHeld) {
            visibleOperations.add(lease);
            visibleOperationOwners.set(lease, { correlationId, tool: name, acquiredAt: Date.now() });
          }
          let processLease = pinnedProcessLease ?? earlyHeld;
          const leaseDenied = (reason: string) => blocked({ ...before, ok: false, status: "WEB_SESSION_LEASE_BUSY", reason, visibility_verified: false, user_interaction_ready: false });
          try {
            // Transfer the selected lease to the existing operation lifecycle.
            if (earlyHeld) early.delete(lease);
            for (const other of [...early.keys()]) await releaseEarly(other);
            if (!processLease && osLeasesRequired() && process.platform === "linux" && !workerOwnsLease(name, before.evidence.endpoint)) {
              if (!before.evidence.browserInstance) return leaseDenied("CROSS_PROCESS_LEASE_UNAVAILABLE");
              processLease = await acquireVisibleProcessLease(instanceKey(before.evidence.endpoint, before.evidence.browserInstance), "browser", null);
              if (!processLease.ok) return leaseDenied(processLease.reason);
              if (!processLease.isHeld()) return leaseDenied("CROSS_PROCESS_LEASE_UNAVAILABLE");
            }
            // Constrain downstream selection to the verified endpoint and target; do not allow port fallback.
            const port = Number(new URL(before.evidence.endpoint).port);
            const constrained = { ...input };
            if (pin || discoverCapture || (!input.browserSession && (name === "read_.web.form.inspect" || name === "write.web.form.proposal.preview")) || (exactBind && (name.startsWith("write.web.form.") || name === "write.web.target.open"))) {
              constrained.browserSession = port === 9224 ? "visible" : "isolated";
              constrained.targetId = before.evidence.targetId;
            }
            if ("ports" in input || name === "write.web.browser.open") constrained.ports = [port];
            if ("targetId" in input || name === "write.web.browser.open") constrained.targetId = before.evidence.targetId;
            // The delegated worker must independently acquire and verify its own lease.
            // Retain local admission; never dispatch under a competing kernel lock.
            const delegatedPreflight = processLease?.ok && workerOwnsLease(name,before.evidence.endpoint);
            if (delegatedPreflight) {
              if (!processLease?.ok || !processLease.isHeld() || !before.evidence.browserInstance || !before.evidence.targetId) return leaseDenied("CROSS_PROCESS_LEASE_UNAVAILABLE");
              constrained.browserSession = "isolated";
              await processLease.release(); processLease = undefined;
            }
            const execute = () => isWindowsWebAuthTool(name) ? withWindowsWebAuthAdmission(before.evidence, () => handler(constrained, ...args.slice(1))) : handler(constrained, ...args.slice(1));
            const response = delegatedPreflight
              ? await runWithDelegatedAdmissionPin(before.evidence.browserInstance!, before.evidence.targetId!, execute)
              : processLease?.ok ? await runWithHeldVisibleProcessLease(instanceKey(before.evidence.endpoint, before.evidence.browserInstance), processLease, execute) : await execute();
            if (isWindowsWebAuthTool(name)) {
              // Never collect page/DOM evidence across a password operation, even
              // if the upstream result is uncertain. Only the fixed provider
              // response and exact CDP process identity are permitted.
              const body = record(response.structuredContent);
              if (body.ok !== true) return response;
              const observed = await probes.inspect({port,targetId:before.evidence.targetId ?? undefined,expected:before.evidence,correlationId,background,capability});
              if (!observed.ok || !sameCdpRuntime(before.evidence,observed.evidence) || observed.evidence.targetId!==before.evidence.targetId)
                return workflowDenied("WEB_AUTH_OUTCOME_UNKNOWN",true);
              return response;
            }
            if (processLease?.ok && !processLease.isHeld()) {
              const denial=blocked({ ...before, ok: false, status: "WEB_SESSION_LEASE_BUSY", reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" }, name.startsWith("write.")) as {content:{type:string;text:string}[]};
              // Retain the already-returned worker evidence identity; never
              // retain its success claim after Console loses its own lease.
              for(const item of response.content??[]) {
                if(item.type!=="text")continue;
                try {
                  const body=record(JSON.parse(item.text));
                  if(typeof body.actionEvidenceId==="string" && /^[a-f0-9-]{36}$/.test(body.actionEvidenceId)
                      && ["isolated","visible","grants"].includes(String(body.browserSession))) {
                    denial.content[0].text=JSON.stringify({...JSON.parse(denial.content[0].text),actionEvidenceId:body.actionEvidenceId,browserSession:body.browserSession,manual_reconciliation_required:true});
                  }
                } catch {}
              }
              return denial;
            }
            if (isolatedPageScreenshot || isolatedDomRead) {
              const deniedAfterCapture = secretDenial();
              if (deniedAfterCapture) return deniedAfterCapture;
              // Only a single structured worker response can carry a page artifact.
              if (!Array.isArray(response.content) || response.content.length !== 1 || response.content[0].type !== "text")
                return blocked({ ...before, ok: false, cdp_ready: false, reason: "POST_OPERATION_VISIBILITY_UNKNOWN" });
            }
            let verifiedResult = false;
            for (const item of response.content ?? []) {
              if (item.type !== "text") continue;
              let body: Record<string, unknown>;
              try { body = record(JSON.parse(item.text)); } catch { continue; }
              verifiedResult = true;
              // A confirmed browser close intentionally invalidates its target and visibility.
              // Preserve only the exact instance's terminal result; all other outcomes keep the post-gate.
              if (name === "write.web.browser.close" && body.ok === true &&
                  body.status === "WEB_BROWSER_INSTANCE_CLOSED" && body.previous_pid === before.evidence.browserPid) {
                bindings.delete(bindingKey);
                item.text = JSON.stringify({ ...body, closed_session: before.evidence,
                  visibility_verified: false, user_interaction_ready: false, automatic_retry_allowed: false });
                continue;
              }
              // Target-only closure intentionally invalidates the old target.
              // Its handler verifies disappearance and unchanged CDP browser identity.
              if (name === "write.browser.tab.close" && body.ok === true &&
                  body.status === "WEB_TARGET_CLOSED" && body.targetId === before.evidence.targetId &&
                  body.browser_pid === before.evidence.browserPid && body.browser_survived === true) {
                bindings.delete(bindingKey);
                item.text = JSON.stringify({ ...body, postcondition_verified: true,
                  automatic_retry_allowed: false });
                continue;
              }
              const created = record(body.target);
              const afterId = typeof created.id === "string" ? created.id : typeof body.targetId === "string" ? body.targetId : before.evidence.targetId ?? undefined;
              const observed = await probes.inspect({ port, targetId: afterId, expected: before.evidence, correlationId, background, capability });
              if (isolatedDomRead && (!hasIsolatedCdpProof(observed, targetId) ||
                  !sameCdpRuntime(before.evidence, observed.evidence) ||
                  before.evidence.cdpWindowId !== observed.evidence.cdpWindowId ||
                  (body.ok === true && body.targetId !== targetId)))
                return blocked({ ...observed, ok: false, cdp_ready: false, reason: "POST_OPERATION_VISIBILITY_UNKNOWN" });
              if (isolatedPageScreenshot && (!hasIsolatedScreenshotProof(observed, targetId) ||
                  !sameCdpRuntime(before.evidence, observed.evidence) ||
                  before.evidence.cdpWindowId !== observed.evidence.cdpWindowId ||
                  (body.ok === true && (body.targetId !== targetId || typeof body.screenshot !== "string" || !body.screenshot))))
                return blocked({ ...observed, ok: false, cdp_ready: false, reason: "POST_OPERATION_VISIBILITY_UNKNOWN" });
              if (isolatedPageScreenshot || isolatedDomRead) {
                const deniedAfterProof = secretDenial();
                if (deniedAfterProof) return deniedAfterProof;
                // A failed worker must never return a screenshot or page contents.
                if (body.ok !== true || response.isError === true) return workflowDenied(
                  typeof body.status === "string" && /^WEB_[A-Z0-9_]{1,100}$/.test(body.status) ? body.status : "WEB_PAGE_CAPTURE_FAILED");
              }
              const changed = pin && observed.ok && (!(isolatedDomRead ? sameCdpRuntime(pin, observed.evidence) : sameVisibleRuntime(pin, observed.evidence)) || observed.evidence.targetId !== pin.targetId ||
                (observed.evidence.cdpWindowId !== pin.cdpWindowId || (!cdpOnly && !background && observed.evidence.windowId !== pin.windowId)));
              const after = changed ? { ...observed, cdp_ready: false, native_gui_ready: false, ok: false, status: "WEB_VISIBLE_TARGET_IDENTITY_CHANGED", reason: "VISIBLE_TARGET_IDENTITY_CHANGED",
                states: observed.states.filter(state => !["CDP_TARGET_BOUND", "VISIBLE_TARGET_BOUND", "USER_INTERACTION_READY"].includes(state)),
                evidence: { ...observed.evidence, verifiedAt: null }, visibility_verified: false, user_interaction_ready: false } : observed;
              const failureDetail = body.ok === false && typeof body.status === "string" && body.status.startsWith("WEB_")
                ? resolveWebFailureReason(body) : {};
              const postGateDetail = !after.ok ? resolveWebFailureReason(after) : {};
              const finalBody = { ...body, ...failureDetail, ...(after.ok ? {} : { ok: false, status: resolveWebFailureReason(after).reasonCode, ...postGateDetail, upstream_status: typeof body.status==="string" && /^[A-Z][A-Z0-9_]{0,127}$/.test(body.status) ? body.status : null, upstream_error_present: body.ok===false && typeof body.error==="string", outcome_unknown: true, automatic_retry_allowed: false }), visible_session: after, browser_telemetry: { correlation_id: correlationId, cdp_success: after.states.includes("CDP_CONNECTED"), operation_success: body.ok === true, navigation_success: /\.(open|navigate)$/.test(name) ? body.navigation_success ?? null : null, target_binding_success: after.ok, visibility_verification_success: after.visibility_verified, user_interaction_ready: after.user_interaction_ready }, auth_continuity:assessBrowserAuthContinuity(before,after) };
              item.text=JSON.stringify({...finalBody,console_outcome:classifyWebConsumerOutcome(finalBody,after.evidence.targetId??undefined)});
              if (!after.ok) response.isError = true;
              // Only a successful explicit bind establishes/replaces an identity pin.
              if (name === "write.web.browser.bind" && body.ok === true && after.ok)
                bindings.set(bindingKey, { ...after.evidence });
            }
            if (!verifiedResult) return blocked({ ...before, ok: false, status: "WEB_POST_OPERATION_PROOF_LOST", reason: "POST_OPERATION_VISIBILITY_UNKNOWN", visibility_verified: false, user_interaction_ready: false }, true);
            if (secretFill) {
              const success = !response.isError && (response.content ?? []).some((item: any) => {
                try { return item.type === "text" && JSON.parse(item.text).ok === true; } catch { return false; }
              });
              return { content: [{ type: "text", text: JSON.stringify({ ok: success,
                status: success ? "WEB_SECRET_FILL_VERIFIED" : "WEB_SECRET_FILL_DENIED",
                outcome_unknown: !success, local_cleanup_required: true, automatic_retry_allowed: false }) }], isError: !success };
            }
            if (processLease?.ok && !processLease.isHeld()) {
              const denial=blocked({ ...before, ok: false, status: "WEB_SESSION_LEASE_BUSY", reason: "CROSS_PROCESS_LEASE_UNAVAILABLE" }, name.startsWith("write.")) as {content:{type:string;text:string}[]};
              // Retain the already-returned worker evidence identity; never
              // retain its success claim after Console loses its own lease.
              for(const item of response.content??[]) {
                if(item.type!=="text")continue;
                try {
                  const body=record(JSON.parse(item.text));
                  if(typeof body.actionEvidenceId==="string" && /^[a-f0-9-]{36}$/.test(body.actionEvidenceId)
                      && ["isolated","visible","grants"].includes(String(body.browserSession))) {
                    denial.content[0].text=JSON.stringify({...JSON.parse(denial.content[0].text),actionEvidenceId:body.actionEvidenceId,browserSession:body.browserSession,manual_reconciliation_required:true});
                  }
                } catch {}
              }
              return denial;
            }
            return response;
          } finally {
            try { if (processLease?.ok) await processLease.release(); }
            finally { visibleOperationOwners.delete(lease); visibleOperations.delete(lease); }
          }
          } finally {
            const releases = await Promise.allSettled([...early.keys()].map(releaseEarly));
            if (releases.some(result => result.status === "rejected")) throw new Error("CROSS_PROCESS_LEASE_RELEASE_UNVERIFIED");
          }
        };
        // The guard can replace a worker's success verdict with a denial after
        // postcondition checks. MCP structuredContent and text must report the
        // same final verdict, never the original upstream success or secret data.
        const publish = async (...args: any[]) => {
          const dispatch:Record<string,unknown>={};
          const response = await guarded(dispatch,...args);
          if (!/^(write|read_)\.web\./.test(name) && name !== "write.browser.tab.close") return response;
          if (!Array.isArray(response?.content) || response.content.length !== 1 || response.content[0].type !== "text") return response;
          let payload: unknown;
          try { payload = JSON.parse(response.content[0].text); } catch { return response; }
          if (!payload || typeof payload !== "object" || Array.isArray(payload)) return response;
          if(name==="write.web.browser.bind" && record(payload).ok===false){
            const annotated={...record(payload),foreground_dispatch:dispatch};
            return {...response,content:[{type:"text",text:JSON.stringify(annotated)}],structuredContent:annotated,isError:true};
          }
          return { ...response, structuredContent: payload, isError: response.isError === true || record(payload).ok === false };
        };
        return (target.registerTool as any).call(target, name, config, publish);
      };
    },
  });
}
