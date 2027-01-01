import {getMcpRequestContext} from "../Infrastructure/Diagnostics/RequestContext.js";
import { invokeRemoteBrowserNode,invokeRemoteFixtureAction } from "../service/remote-browser-node.js";
import { desktopSite } from "../Policy/LinuxSiteConfig.js";
import { resolveWebFailureReason } from "../Consumer/Web/WebFailureReason.js";
import { defaultWebBrowserOpenPorts, inspectVisibleTarget, selectVisibleTarget, visibleCdpCommand } from "../service/visible-browser-session.js";
import { inspectWindowsPassiveStatus } from "../service/windows-passive-status.js";
import { inspectDesktopSessionAgent, inspectDesktopPassiveTarget } from "../service/desktop-session-client.js";
import { resolveMcpSiblingRepository } from "../service/mcp-sibling-repository.js";
import { existsSync } from "node:fs";
import { request } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { webOutcomePolicySummary } from "../Consumer/Web/WebOutcomePolicy.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult } from "./common.js";
import { assertConsoleToolCatalogContains } from "./catalog.js";

type BrowserDebugTarget = {
  id?: string;
  type?: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
};

type NormalizedTarget = {
  id: string | null;
  type: string | null;
  title: string | null;
  url: string | null;
  port: number;
  has_web_socket_debugger_url: boolean;
};

const discoveryWebBrowserPorts = [9222, 9223, 9224] as const;

const webBrowserStatusSchema = z.object({
  nodeId: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional(),
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([...discoveryWebBrowserPorts]),
  targetId: z.string().regex(/^[A-Fa-f0-9]{32}$/).optional(),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const webBrowserInventorySchema = z.object({
  nodeId: z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/).optional(),
  ports: z.array(z.number().int().min(1024).max(65535)).max(20).default([...discoveryWebBrowserPorts]),
  includeAllTargets: z.boolean().default(false),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
}).strict();

const webExecutionCorrelationSchema = z.object({
  taskId: z.string().min(1).max(200).optional(),
  runId: z.string().min(1).max(200).optional(),
  invocationId: z.string().min(1).max(200).optional(),
}).strict();

const webBrowserOpenSchema = z.object({
  ports: z.array(z.number().int().min(1024).max(65535)).min(1).max(20).optional(),
  url: z.string().min(1).max(2000),
  timeoutMs: z.number().int().min(250).max(10000).default(3000),
  confirmOpen: z.boolean().default(false),
  targetId: z.string().min(1).max(200).optional(),
  correlation: webExecutionCorrelationSchema.optional(),
}).strict();

const webBrowserCloseSchema = z.object({ browserSession: z.literal("visible"), targetId: z.string().regex(/^[A-Fa-f0-9]{32}$/), confirmClose: z.literal(true) }).strict();
const browserTabCloseSchema = z.object({ browserSession: z.literal("visible"), targetId: z.string().regex(/^[A-Fa-f0-9]{32}$/), expectedUrl: z.string().url().max(4000), confirmClose: z.literal(true) }).strict();

const webBrowserToolNames = [
  "read_.web.browser.status",
  "read_.web.browser.inventory",
  "read_.web.capability.contract",
  "write.web.browser.open",
  "write.web.browser.close",
  "write.browser.tab.close",
  "write.web.node.fixture.action",
] as const;

export function registerWebBrowserBridgeTools(server: McpServer, authConfig: ConsoleAuthConfig): void {
  assertConsoleToolCatalogContains(webBrowserToolNames);

  server.registerTool("read_.web.browser.status", {
    description: "Read-only Web capability status over the Console-owned supervised browser runtime. It never starts a separate Web browser worker.",
    inputSchema: webBrowserStatusSchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(input.nodeId ? input.targetId ? {ok:false,status:"REMOTE_NODE_ARGUMENTS_DENIED",mutation_attempted:false} : await invokeRemoteBrowserNode(input.nodeId,"read_.web.browser.status") : await inspectWebBrowserStatus(input)));

  server.registerTool("read_.web.browser.inventory", {
    description: "Read-only inventory of page targets available to Web capability through Console-owned DevTools ports.",
    inputSchema: webBrowserInventorySchema,
    ...buildConsoleToolRegistration(authConfig),
  }, async (input) => textResult(input.nodeId ? await invokeRemoteBrowserNode(input.nodeId,"read_.web.browser.inventory") : await inspectWebBrowserInventory(input)));

  server.registerTool("write.web.browser.open", {
    description: "Open a URL through the Console-owned supervised browser runtime. This tool does not launch or own a separate Browser MCP browser.",
    inputSchema: webBrowserOpenSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await openWebBrowserPage(input)));

  server.registerTool("write.browser.tab.close", {
    description: "Close one exact non-protected visible Edge page target without closing the browser; requires URL identity and confirmation.",
    inputSchema: browserTabCloseSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await closeVisibleBrowserTab(input)));

  server.registerTool("write.web.browser.close", {
    description: "Close only the verified visible Edge browser instance on CDP 9224. Requires exact target ID and confirmation; never closes Chrome or isolated Edge. The user-session monitor may relaunch Edge.",
    inputSchema: webBrowserCloseSchema,
    ...buildConsoleMutationToolRegistration(authConfig),
  }, async (input) => textResult(await closeVisibleBrowser(input)));

  server.registerTool("write.web.node.fixture.action", {
    description:"One exact confirmed action on an operator-pinned local qualification fixture; no external submission or production mutation.",
    inputSchema:z.object({nodeId:z.string().regex(/^[a-zA-Z0-9._-]{1,80}$/),targetId:z.string().regex(/^[a-f0-9]{32}$/i),
      expectedPageRevision:z.string().regex(/^[a-f0-9]{64}$/),expectedFormRevision:z.string().regex(/^[a-f0-9]{64}$/),operationId:z.string().uuid(),
      step:z.enum(["fill","preview","submit"]),confirmTestAction:z.literal(true)}).strict(),
    ...buildConsoleMutationToolRegistration(authConfig),
  },async(input)=>{
    if(process.env.CONSOLE_MCP_BROWSER_FIXTURE_TEST!=="1"||!getMcpRequestContext()?.browserBindingScope?.startsWith("browser-consumer:"))
      return textResult({ok:false,status:"REMOTE_FIXTURE_PROFILE_DENIED",mutation_attempted:false});
    const {nodeId,...args}=input;
    return textResult(await invokeRemoteFixtureAction(nodeId,args));
  });
  server.registerTool("read_.web.capability.contract", {
    description: "Read the Web-owned capability contract consumed by the Console MCP Web bridge.",
    inputSchema: z.object({}).strict(),
    ...buildConsoleToolRegistration(authConfig),
  }, async () => textResult(await inspectWebCapabilityContract()));
}

async function inspectWebCapabilityContract(): Promise<Record<string, unknown>> {
  const contractPath = resolveWebCapabilityContractPath();
  if (!existsSync(contractPath)) {
    return {
      ok: false,
      status: "WEB_CAPABILITY_CONTRACT_MISSING",
      contract_path: contractPath,
      recommended_action: "Set BROWSER_MCP_CAPABILITY_CONTRACT_PATH or keep Browsing as a sibling of console-mcp inside the canonical mcp workspace.",
    };
  }

  try {
    const moduleUrl = pathToFileURL(contractPath).href;
    const imported = await import(`${moduleUrl}?cacheBust=${Date.now()}`) as {
      webCapabilityContract?: unknown;
      webCapabilityAliases?: unknown;
    };
    const contract = imported.webCapabilityContract;
    if (!isRecord(contract)) {
      return {
        ok: false,
        status: "WEB_CAPABILITY_CONTRACT_INVALID",
        contract_path: contractPath,
        reason: "webCapabilityContract export is missing or is not an object.",
      };
    }

    const tools = Array.isArray(contract.tools) ? contract.tools.filter(isRecord) : [];
    const aliases = isRecord(imported.webCapabilityAliases) ? imported.webCapabilityAliases : {};
    const readToolCount = tools.filter((tool) => tool.risk === "read").length;
    const writeToolCount = tools.filter((tool) => tool.risk === "write").length;
    const publicToolCount = tools.filter((tool) => tool.visibility !== "internal").length;
    const internalToolCount = tools.length - publicToolCount;
    const approvalToolCount = tools.filter((tool) => tool.requiresExplicitApproval === true).length;
    const riskClasses = [...new Set(tools
      .map((tool) => typeof tool.riskClass === "string" ? tool.riskClass : null)
      .filter((value): value is string => value !== null))].sort();
    const boundary = isRecord(contract.boundary) ? contract.boundary : {};
    const worker = isRecord(contract.worker) ? contract.worker : {};
    const synergyReady = contract.schemaVersion === 2
      && boundary.browserOwner === "console-mcp"
      && boundary.executionOwner === "console-mcp"
      && boundary.orchestrationOwner === "console-mcp"
      && boundary.capabilityOwner === "browser-mcp"
      && boundary.domainStateOwner === "browser-mcp"
      && boundary.competingBrowserLaunchAllowed === false
      && boundary.genericAsyncLifecycleOwnedByWeb === false
      && boundary.genericExecutionLeaseOwnedByWeb === false
      && worker.browserAttachment === "console-owned-cdp";

    return {
      ok: true,
      status: synergyReady ? "WEB_CAPABILITY_CONTRACT_READY" : "WEB_CAPABILITY_CONTRACT_DEGRADED",
      mode: "console-owned-browser-runtime",
      contract_path: contractPath,
      schema_version: contract.schemaVersion ?? null,
      contract_version: contract.contractVersion ?? null,
      owner: contract.owner ?? null,
      boundary: contract.boundary ?? null,
      worker: contract.worker ?? null,
      synergy: {
        ready: synergyReady,
        expected_schema_version: 2,
        browser_runtime_owner: boundary.browserOwner ?? null,
        execution_owner: boundary.executionOwner ?? null,
        orchestration_owner: boundary.orchestrationOwner ?? null,
        capability_owner: boundary.capabilityOwner ?? null,
        domain_state_owner: boundary.domainStateOwner ?? null,
        browser_attachment: worker.browserAttachment ?? null,
        competing_browser_launch_allowed: boundary.competingBrowserLaunchAllowed ?? null,
        web_owns_generic_async_lifecycle: boundary.genericAsyncLifecycleOwnedByWeb ?? null,
        web_owns_generic_execution_lease: boundary.genericExecutionLeaseOwnedByWeb ?? null,
      },
      tool_count: tools.length,
      public_tool_count: publicToolCount,
      internal_tool_count: internalToolCount,
      read_tool_count: readToolCount,
      write_tool_count: writeToolCount,
      approval_tool_count: approvalToolCount,
      alias_count: Object.keys(aliases).length,
      aliases,
      risk_classes: riskClasses,
      outcome_policy: webOutcomePolicySummary,
      tools: tools.map((tool) => ({
        name: typeof tool.name === "string" ? tool.name : null,
        route: typeof tool.route === "string" ? tool.route : null,
        risk: typeof tool.risk === "string" ? tool.risk : null,
        risk_class: typeof tool.riskClass === "string" ? tool.riskClass : null,
        visibility: typeof tool.visibility === "string" ? tool.visibility : null,
        input_schema_id: typeof tool.inputSchemaId === "string" ? tool.inputSchemaId : null,
        result_schema_id: typeof tool.resultSchemaId === "string" ? tool.resultSchemaId : null,
        approval_policy: typeof tool.approvalPolicy === "string" ? tool.approvalPolicy : null,
        requires_explicit_approval: tool.requiresExplicitApproval === true,
        binding: typeof tool.binding === "string" ? tool.binding : null,
        replay_policy: typeof tool.replayPolicy === "string" ? tool.replayPolicy : null,
        timeout_class: typeof tool.timeoutClass === "string" ? tool.timeoutClass : null,
        artifact_behavior: typeof tool.artifactBehavior === "string" ? tool.artifactBehavior : null,
        execution_correlation: typeof tool.executionCorrelation === "string" ? tool.executionCorrelation : null,
        postcondition: typeof tool.postcondition === "string" ? tool.postcondition : null,
        legacy_connector_surface: tool.legacyConnectorSurface === true,
      })),
    };
  } catch (error) {
    return {
      ok: false,
      status: "WEB_CAPABILITY_CONTRACT_IMPORT_FAILED",
      contract_path: contractPath,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

async function passiveDesktopDiagnostic(port:number|undefined,budget:number):Promise<Record<string,unknown>>{
  if(process.platform==="win32")return inspectWindowsPassiveStatus(port,budget);
  const desktopUid=desktopSite()?.ownerUid;
  if(budget<100)return {ok:false,status:"DESKTOP_DIAGNOSTIC_DEADLINE_EXHAUSTED",desktopEligible:false,visibilityVerified:false,userInteractionReady:false};
  if(desktopUid===undefined)return {ok:false,status:"DESKTOP_AGENT_NOT_CONFIGURED",desktopEligible:false,visibilityVerified:false,userInteractionReady:false};
  return inspectDesktopSessionAgent(Number(desktopUid),Math.min(1000,budget));
}
async function withinDesktopDeadline(port:number|undefined,deadline:number,probe:typeof passiveDesktopDiagnostic):Promise<Record<string,unknown>>{
  const budget=Math.floor(deadline-performance.now());
  const denied={ok:false,status:"DESKTOP_DIAGNOSTIC_DEADLINE_EXHAUSTED",desktopEligible:false,visibilityVerified:false,userInteractionReady:false};
  // Preserve the Windows passive no-endpoint diagnostic without invoking native code.
  if(port===undefined&&process.platform==="win32")return inspectWindowsPassiveStatus(undefined,0);
  if(budget<100)return denied;
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const value=await Promise.race([probe(port,budget),new Promise<Record<string,unknown>>(resolve=>{timer=setTimeout(()=>resolve(denied),budget);})]);
    // Eligibility is never target/window admission. Do not promote a delayed result.
    if(performance.now()>=deadline)return denied;
    return {...value,visibilityVerified:false,userInteractionReady:false};
  }catch{return {...denied,status:"DESKTOP_DIAGNOSTIC_UNAVAILABLE"};}
  finally{if(timer!==undefined)clearTimeout(timer);}
}

// Separate passive evidence from foreground proof; no active-verifier fallback.
export async function inspectStatusPassiveObservation(
  exact:{ok:boolean;complete_inventory:boolean;endpoint:string|null;target_id:string}|undefined,
  deadline:number,probe=inspectDesktopPassiveTarget){
  if(!exact?.ok||!exact.complete_inventory||exact.endpoint!=="http://127.0.0.1:9224")return undefined;
  return probe(exact.target_id,Math.floor(deadline-performance.now()));
}

/** Passive observation only. Exact target presence is not native foreground
 * verification. The active native verifier can alter focus emulation and its
 * remote IPC does not yet provide end-to-end cancellation. Never invoke it here. */
export async function inspectWebBrowserStatus(input:z.infer<typeof webBrowserStatusSchema>,desktopProbe=passiveDesktopDiagnostic):Promise<Record<string,unknown>>{
  const ports=normalizePorts(input.ports);
  const timeoutMs=normalizeTimeout(input.timeoutMs);
  const deadline=performance.now()+timeoutMs;
  const samples=await Promise.all(ports.map(port=>inspectPort(port,Math.max(1,Math.floor(deadline-performance.now())),input.targetId)));
  const attempts=samples.map(({matches,...attempt})=>attempt);
  const readyPorts=attempts.filter(attempt=>attempt.ok===true);
  const pageTargetCount=attempts.reduce((total,attempt)=>total+attempt.page_target_count,0);
  const desktopAgent=await withinDesktopDeadline(readyPorts[0]?.port,deadline,desktopProbe);
  const matches=samples.flatMap(sample=>sample.matches);
  const exact=input.targetId===undefined?undefined:{
    ok:matches.length===1&&matches[0].endpointVerified,
    status:matches.length>1?"EXACT_CDP_TARGET_AMBIGUOUS":matches.length===0?"EXACT_CDP_TARGET_NOT_FOUND":matches[0].endpointVerified?"EXACT_CDP_TARGET_OBSERVED":"EXACT_CDP_TARGET_ENDPOINT_UNVERIFIED",
    target_id:input.targetId,matched_count:matches.length,endpoint:matches.length===1&&matches[0].endpointVerified?"http://127.0.0.1:"+matches[0].port:null,
    complete_inventory:attempts.length>0&&attempts.every(a=>a.ok),visibility_verified:false,user_interaction_ready:false,execution_authorized:false
  };
  // An unavailable endpoint could hide a duplicate target. Never infer global
  // uniqueness from a partial inventory.
  if(exact?.ok&&!exact.complete_inventory){exact.ok=false;exact.status="EXACT_CDP_TARGET_INVENTORY_INCOMPLETE";}
  const passive=await inspectStatusPassiveObservation(exact,deadline);
  return {
    ...(passive===undefined?{}:{passive_native_observation:passive}),
    ...(exact===undefined?{}:{target_observation:exact,foreground_target_proof:{ok:false,status:"WEB_FOREGROUND_PROBE_UNAVAILABLE",reason:"PASSIVE_NATIVE_TARGET_PROOF_NOT_ADMITTED",target_id:input.targetId,visibility_verified:false,user_interaction_ready:false,execution_authorized:false}}),
    ok:readyPorts.length>0,
    status:readyPorts.length>0?"CDP_CONNECTED":"WEB_BROWSER_BRIDGE_DOWN",
    visibility_verified:false,user_interaction_ready:false,
    mode:"console-owned-browser-runtime",
    boundary:{runtime_owner:"console-mcp",capability_owner:"web",launches_browser:false,uses_devtools_ports:true},
    ports,ready_port_count:readyPorts.length,page_target_count:pageTargetCount,desktop_agent:desktopAgent,attempts,
  };
}

async function inspectWebBrowserInventory(input: z.infer<typeof webBrowserInventorySchema>): Promise<Record<string, unknown>> {
  const ports = normalizePorts(input.ports);
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const attempts: Array<Record<string, unknown>> = [];
  const targets: NormalizedTarget[] = [];

  for (const port of ports) {
    try {
      const raw = await devToolsTextRequest(port, "/json/list", "GET", timeoutMs);
      const list = JSON.parse(raw) as BrowserDebugTarget[];
      const normalized = (Array.isArray(list) ? list : [])
        .map((target) => normalizeTarget(port, target))
        .filter((target): target is NormalizedTarget => target !== null);
      targets.push(...normalized);
      attempts.push({ port, ok: true, target_count: normalized.length });
    } catch (error) {
      attempts.push({ port, ok: false, target_count: 0, error: error instanceof Error ? error.message : String(error) });
    }
  }

  const pageTargets = targets.filter((target) => target.type === "page");
  const openableTargets = pageTargets.filter((target) => target.has_web_socket_debugger_url);

  return {
    ok: attempts.some((attempt) => attempt.ok === true),
    status: attempts.some((attempt) => attempt.ok === true) ? "WEB_BROWSER_INVENTORY_READY" : "WEB_BROWSER_BRIDGE_DOWN",
    mode: "console-owned-browser-runtime",
    ports,
    attempts,
    target_count: targets.length,
    page_target_count: pageTargets.length,
    openable_page_target_count: openableTargets.length,
    visibility_verified: false,
    user_interaction_ready: false,
    page_targets: pageTargets.map(compactTarget),
    targets: input.includeAllTargets ? targets.map(compactTarget) : undefined,
  };
}


async function closeVisibleBrowserTab(input: z.infer<typeof browserTabCloseSchema>): Promise<Record<string, unknown>> {
  // A target-only CDP operation. Never send Browser.close or kill the Edge process.
  const site=desktopSite();
  if(!site)return {ok:false,status:"DESKTOP_AGENT_NOT_CONFIGURED",mutation_attempted:false};
  const visible = await inspectVisibleTarget({ port: 9224, targetId: input.targetId, background: true, capability: "cdp" });
  if (!visible.ok || visible.evidence.userId !== site.ownerUid ||
      visible.evidence.profile !== site.desktop.profileRoot ||
      !visible.evidence.browserPid || !visible.evidence.browserInstance) {
    return { ok: false, status: resolveWebFailureReason(visible).reasonCode, reason: visible.reason, mutation_attempted: false };
  }
  try {
    const [versionRaw, listRaw] = await Promise.all([
      devToolsTextRequest(9224, "/json/version", "GET", 2000),
      devToolsTextRequest(9224, "/json/list", "GET", 2000),
    ]);
    const version = JSON.parse(versionRaw) as { webSocketDebuggerUrl?: string };
    const endpoint = version.webSocketDebuggerUrl;
    const targets = JSON.parse(listRaw) as BrowserDebugTarget[];
    if (!endpoint || new URL(endpoint).pathname !== visible.evidence.browserInstance) {
      return { ok: false, status: "WEB_BROWSER_INSTANCE_CHANGED", mutation_attempted: false };
    }
    const pages = (Array.isArray(targets) ? targets : []).filter(target => target.type === "page");
    const target = pages.find(page => page.id === input.targetId);
    if (!target || target.url !== input.expectedUrl || pages.length < 2) {
      return { ok: false, status: "WEB_TARGET_IDENTITY_OR_LAST_PAGE_GUARD", mutation_attempted: false };
    }
    const parsed = new URL(target.url);
    const protectedPage = /(?:\/apply\/|\/review(?:\/|$)|\/signin|\/login|\/authorize|\/checkout|\/lstng|\/additional-steps)/i.test(parsed.pathname)
      || /(?:^|\.)chatgpt\.com$/i.test(parsed.hostname)
      || /(?:^|\.)auth0\.com$/i.test(parsed.hostname);
    if (protectedPage || !["http:", "https:"].includes(parsed.protocol)) {
      return { ok: false, status: "WEB_TARGET_PROTECTED", mutation_attempted: false };
    }
    // Fail closed if the target has editable controls. Target.closeTarget bypasses
    // beforeunload prompts, so absence of unsaved content cannot be assumed.
    if (!target.webSocketDebuggerUrl) {
      return { ok: false, status: "WEB_TARGET_EDITABILITY_UNKNOWN", mutation_attempted: false };
    }
    const probe = await visibleCdpCommand(target.webSocketDebuggerUrl, "Runtime.evaluate", {
      expression: "Boolean(document.querySelector('form, input, textarea, select, [contenteditable], [role=textbox]'))",
      returnByValue: true,
    }) as { result?: { value?: unknown }; exceptionDetails?: unknown };
    if (probe.exceptionDetails || probe.result?.value !== false) {
      return { ok: false, status: "WEB_TARGET_EDITABLE_CONTENT_GUARD", mutation_attempted: false };
    }
    const closed = await visibleCdpCommand(endpoint, "Target.closeTarget", { targetId: input.targetId }) as { success?: boolean };
    if (closed?.success !== true) {
      return { ok: false, status: "WEB_TARGET_CLOSE_UNCONFIRMED", outcome_unknown: true };
    }
    const [afterVersionRaw, afterListRaw] = await Promise.all([
      devToolsTextRequest(9224, "/json/version", "GET", 2000),
      devToolsTextRequest(9224, "/json/list", "GET", 2000),
    ]);
    const afterVersion = JSON.parse(afterVersionRaw) as { webSocketDebuggerUrl?: string };
    const afterTargets = JSON.parse(afterListRaw) as BrowserDebugTarget[];
    if (afterVersion.webSocketDebuggerUrl !== endpoint || afterTargets.some(page => page.id === input.targetId)) {
      return { ok: false, status: "WEB_TARGET_CLOSE_POSTCONDITION_UNCONFIRMED", outcome_unknown: true };
    }
    return { ok: true, status: "WEB_TARGET_CLOSED", targetId: input.targetId, browser_pid: visible.evidence.browserPid, browser_survived: true };
  } catch (error) {
    return { ok: false, status: "WEB_TARGET_CLOSE_FAILED", outcome_unknown: true, error: error instanceof Error ? error.message : String(error) };
  }
}

async function closeVisibleBrowser(input: z.infer<typeof webBrowserCloseSchema>): Promise<Record<string, unknown>> {
  // The verified browser PID/profile/window/target identity is the authorization gate.
  // Only the separately owned user-visible Edge on 9224 can be closed.
  const site=desktopSite();
  if(!site)return {ok:false,status:"DESKTOP_AGENT_NOT_CONFIGURED",mutation_attempted:false};
  const visible = await inspectVisibleTarget({ port: 9224, targetId: input.targetId });
  if (!visible.ok || visible.evidence.userId !== site.ownerUid ||
      visible.evidence.profile !== site.desktop.profileRoot ||
      !visible.evidence.browserPid || !visible.evidence.browserInstance) {
    return { ok: false, status: resolveWebFailureReason(visible).reasonCode, mutation_attempted: false, reason: visible.reason };
  }
  try {
    const version = JSON.parse(await devToolsTextRequest(9224, "/json/version", "GET", 2000)) as { webSocketDebuggerUrl?: string };
    const endpoint = version.webSocketDebuggerUrl;
    if (!endpoint || new URL(endpoint).pathname !== visible.evidence.browserInstance) {
      return { ok: false, status: "WEB_BROWSER_INSTANCE_CHANGED", mutation_attempted: false };
    }
    // Browser.close is a graceful Chromium DevTools operation; the WebSocket
    // may disconnect before the response because the browser is shutting down.
    await visibleCdpCommand(endpoint, "Browser.close").catch(() => undefined);
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      try {
        const current = JSON.parse(await devToolsTextRequest(9224, "/json/version", "GET", 500)) as { webSocketDebuggerUrl?: string };
        if (current.webSocketDebuggerUrl !== endpoint) {
          return { ok: true, status: "WEB_BROWSER_INSTANCE_CLOSED", previous_pid: visible.evidence.browserPid, monitor_may_relaunch: true };
        }
      } catch {
        return { ok: true, status: "WEB_BROWSER_INSTANCE_CLOSED", previous_pid: visible.evidence.browserPid, monitor_may_relaunch: true };
      }
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return { ok: false, status: "WEB_BROWSER_CLOSE_UNCONFIRMED", outcome_unknown: true, previous_pid: visible.evidence.browserPid };
  } catch (error) {
    return { ok: false, status: "WEB_BROWSER_CLOSE_FAILED", outcome_unknown: false, error: error instanceof Error ? error.message : String(error) };
  }
}

async function openWebBrowserPage(input: z.infer<typeof webBrowserOpenSchema>): Promise<Record<string, unknown>> {
  const correlation = normalizeWebExecutionCorrelation(input.correlation);
  if (input.confirmOpen !== true) {
    return {
      ok: false,
      status: "WEB_BROWSER_OPEN_CONFIRMATION_REQUIRED",
      mode: "console-owned-browser-runtime",
      requested_url: sanitizeUrlForOutput(input.url),
      correlation,
      confirm_required: "Set confirmOpen=true after reviewing the target URL.",
    };
  }

  const targetUrl = normalizeNavigableUrl(input.url);
  const ports = normalizePorts(input.ports ?? defaultWebBrowserOpenPorts());
  const timeoutMs = normalizeTimeout(input.timeoutMs);
  const attempts: Array<Record<string, unknown>> = [];

  const session = await selectVisibleTarget(ports, input.targetId, input.correlation?.invocationId);
  if (!session.ok) return { ...session, correlation, mutation_attempted: false };
  const verifiedPort = Number(new URL(session.evidence.endpoint).port);
  for (const port of [verifiedPort]) {
    const path = `/json/new?${encodeURIComponent(targetUrl.href)}`;
    for (const method of ["PUT"] as const) {
      try {
        const raw = await devToolsTextRequest(port, path, method, timeoutMs);
        const target = normalizeTarget(port, JSON.parse(raw) as BrowserDebugTarget);
        const visibility = await inspectVisibleTarget({ port, targetId: target?.id ?? undefined, expected: session.evidence, correlationId: session.correlationId });
        return {
          ok: visibility.ok,
          status: visibility.ok ? "VISIBLE_TARGET_BOUND" : resolveWebFailureReason(visibility).reasonCode,
          visible_session: visibility,
          cdp_success: true,
          target_creation_success: true,
          navigation_success: null,
          outcome_unknown: !visibility.ok,
          mode: "console-owned-browser-runtime",
          port,
          method,
          requested_url: sanitizeUrlForOutput(targetUrl.href),
          correlation,
          target: target ? compactTarget(target) : null,
        };
      } catch (error) {
        attempts.push({ port, method, ok: false, error: error instanceof Error ? error.message : String(error) });
      }
    }
  }

  return {
    ok: false,
    status: "WEB_BROWSER_OPEN_FAILED",
    mode: "console-owned-browser-runtime",
    requested_url: sanitizeUrlForOutput(targetUrl.href),
    correlation,
    attempts,
  };
}

function normalizeWebExecutionCorrelation(input: z.infer<typeof webExecutionCorrelationSchema> | undefined): Record<string, unknown> | null {
  if (!input) return null;
  return {
    owner: "console-mcp",
    task_id: input.taskId ?? null,
    run_id: input.runId ?? null,
    invocation_id: input.invocationId ?? null,
  };
}

async function inspectPort(port:number,timeoutMs:number,targetId?:string):Promise<{port:number;ok:boolean;page_target_count:number;matches:{port:number;endpointVerified:boolean}[];error?:string}>{
  try{
    const raw=await devToolsTextRequest(port,"/json/list","GET",timeoutMs,2*1024*1024);
    const list:unknown=JSON.parse(raw);
    if(!Array.isArray(list)||list.some(t=>!isRecord(t)))throw new Error("Invalid DevTools inventory");
    const pages=list.filter(t=>t.type==="page");
    const matches=targetId===undefined?[]:pages.filter(t=>t.id===targetId).map(t=>{
      let endpointVerified=false;
      try{
        const socket=new URL(String(t.webSocketDebuggerUrl));
        endpointVerified=socket.protocol==="ws:"&&["127.0.0.1","localhost","[::1]"].includes(socket.hostname)&&Number(socket.port)===port&&
          socket.pathname==="/devtools/page/"+targetId&&!socket.username&&!socket.password&&!socket.search&&!socket.hash;
      }catch{/* insufficient evidence */}
      return {port,endpointVerified};
    });
    return {port,ok:true,page_target_count:pages.length,matches};
  }catch{
    return {port,ok:false,page_target_count:0,matches:[],error:"DevTools inventory unavailable or invalid"};
  }
}

function devToolsTextRequest(port: number, path: string, method: "GET" | "PUT", timeoutMs: number, maxBytes=16*1024*1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const req = request({ host: "127.0.0.1", port, path, method, timeout: timeoutMs }, (res) => {
      const chunks: Buffer[] = [];
      let total=0;
      res.on("data",chunk=>{
        const buffer=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk);
        total+=buffer.length;
        if(total>maxBytes){req.destroy(new Error("DevTools response size limit exceeded"));return;}
        chunks.push(buffer);
      });
      res.on("aborted",()=>reject(new Error("DevTools response aborted")));
      res.on("error",reject);
      res.on("end", () => {
        const body = Buffer.concat(chunks).toString("utf8");
        const statusCode = res.statusCode ?? 0;
        if (statusCode >= 200 && statusCode < 300) resolve(body);
        else reject(new Error(`DevTools HTTP ${statusCode}: ${body.slice(0, 300)}`));
      });
    });
    req.on("timeout", () => req.destroy(new Error(`DevTools request timed out after ${timeoutMs}ms`)));
    const deadline = setTimeout(() => req.destroy(new Error(`DevTools request deadline exceeded after ${timeoutMs}ms`)), timeoutMs);
    req.once("close", () => clearTimeout(deadline));
    req.on("error", reject);
    req.end();
  });
}

function normalizeTarget(port: number, target: BrowserDebugTarget): NormalizedTarget | null {
  if (typeof target !== "object" || target === null) return null;
  return {
    id: typeof target.id === "string" ? target.id : null,
    type: typeof target.type === "string" ? target.type : null,
    title: typeof target.title === "string" ? target.title : null,
    url: typeof target.url === "string" ? target.url : null,
    port,
    has_web_socket_debugger_url: typeof target.webSocketDebuggerUrl === "string" && target.webSocketDebuggerUrl.length > 0,
  };
}

function compactTarget(target: NormalizedTarget): Record<string, unknown> {
  return {
    id: target.id,
    type: target.type,
    title: target.title,
    url: target.url ? sanitizeUrlForOutput(target.url) : null,
    port: target.port,
    has_web_socket_debugger_url: target.has_web_socket_debugger_url,
  };
}

function normalizePorts(values: number[]): number[] {
  return [...new Set(values.filter((value) => Number.isInteger(value) && value >= 1024 && value <= 65535))];
}

function normalizeTimeout(value: number): number {
  return Math.min(Math.max(Math.trunc(value), 250), 10000);
}

function resolveWebCapabilityContractPath(): string {
  const configured = process.env.BROWSER_MCP_CAPABILITY_CONTRACT_PATH;
  if (typeof configured === "string" && configured.trim().length > 0) {
    return resolve(configured.trim());
  }

  return resolve(resolveMcpSiblingRepository("browsing"), "mcp-server", "src", "capability-contract.js");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeNavigableUrl(raw: string): URL {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Only http and https URLs can be opened through the Web browser bridge.");
  }
  url.username = "";
  url.password = "";
  return url;
}

function sanitizeUrlForOutput(raw: string): string {
  try {
    const url = new URL(raw);
    url.username = "";
    url.password = "";
    for (const key of Array.from(url.searchParams.keys())) {
      if (/(token|secret|password|passwd|pwd|key|auth|session|csrf|xsrf|signature|sig|code|state)/i.test(key)) {
        url.searchParams.set(key, "[redacted]");
      }
    }
    return url.toString();
  } catch {
    return raw.split("?")[0].slice(0, 500);
  }
}

