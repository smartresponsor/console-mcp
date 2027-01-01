import { randomUUID } from "node:crypto";
import { classifyWebConsumerOutcome } from "../Consumer/Web/WebOutcomePolicy.js";
import { lstatSync, realpathSync } from "node:fs";
import { inspectVisibleProcessLeaseRoot, getDelegatedAdmissionPin } from "../service/visible-browser-process-lock.js";
import { resolveMcpSiblingRepository } from "../service/mcp-sibling-repository.js";
import { request } from "node:http";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { getMcpRequestContext } from "../Infrastructure/Diagnostics/RequestContext.js";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult } from "./common.js";
import { assertConsoleToolCatalogContains } from "./catalog.js";

type WebDomainDefinition = {
  canonicalName: string;
  consoleName: string;
  route: string;
  capabilityName: string;
  access: "read" | "write";
  description: string;
  inputSchema: z.ZodTypeAny;
  toPayload: (input: unknown) => unknown;
};

type WebDomainDefinitionsModule = {
  createWebCoreDomainToolDefinitions: () => readonly WebDomainDefinition[];
};

type LoadedWebDefinitions = {
  path: string;
  definitions: readonly WebDomainDefinition[];
  zod?: typeof import("zod");
  error: string | null;
};

const requireFromHere = createRequire(import.meta.url);

export const consoleWebDomainToolNames = [
  "read_.web.browser.targets",
  "write.web.browser.bind",
  "write.web.target.open",
  "write.web.job.open",
  "read_.web.chatgpt.snapshot",
  "read_.web.page.capture",
  "read_.web.page.capture.dom",
  "read_.web.page.capture.form",
  "read_.web.page.wait",
  "read_.web.form.inspect",
  "write.web.page.click",
  "read_.web.form.extract",
  "write.web.form.proposal.preview",
  "write.web.form.fill",
  "write.web.form.upload",
  "write.web.form.review.snapshot",
  "write.web.form.submit",
] as const;

const correlationCapabilities = new Set([
  "web.click",
  "web.fill_after_approval",
  "web.upload_artifact",
  "web.submit_after_approval",
]);

export function registerWebDomainBridgeTools(server: McpServer, authConfig: ConsoleAuthConfig): void {
  assertConsoleToolCatalogContains(consoleWebDomainToolNames);

  const loaded = loadWebDomainDefinitions();
  // Resolve extension schemas from the actual definitions provider. An absent
  // optional Browsing checkout must leave the core Console runtime available.
  const webZod = loaded.zod ?? z;
  const browserSessionSchema = webZod.enum(["isolated", "visible", "background", "grants"]).optional();
  const definitionsByConsoleName = new Map(loaded.definitions.map((definition) => [definition.consoleName, definition]));

  for (const consoleName of consoleWebDomainToolNames) {
    const definition = definitionsByConsoleName.get(consoleName);
    const access: "read" | "write" = consoleName.startsWith("read_.") ? "read" : "write";
    const registration = access === "write"
      ? buildConsoleMutationToolRegistration(authConfig)
      : buildConsoleToolRegistration(authConfig);

    if (!definition) {
      server.registerTool(consoleName, {
        description: "Web domain capability is unavailable because the canonical Web definitions could not be loaded.",
        inputSchema: z.object({}).passthrough(),
        ...registration,
      }, async () => textResult({
        ok: false,
        status: "WEB_DOMAIN_DEFINITIONS_UNAVAILABLE",
        definitions_path: loaded.path,
        error: loaded.error,
        capability: consoleName,
        recommended_action: "Restore the canonical sibling mcp/Browsing definitions and retry.",
      }));
      continue;
    }

    if (definition.access !== access) {
      throw new Error(`Web definition access mismatch for ${consoleName}: definition=${definition.access}, console=${access}`);
    }

    server.registerTool(consoleName, {
      description: definition.description + (consoleName === "read_.web.page.capture"
        ? " To reconcile an existing action, send only actionEvidenceId and the browserSession returned by that action (isolated, visible, or grants). Do not include a target, screenshot, or workflow options. Never replay the action."
        : "") + (["write.web.form.proposal.preview", "write.web.form.fill"].includes(consoleName)
        ? " Local secrets use one or two exact password fields sharing a secretRef in the visible session. Never pass credential values. Authorize the complete field set with one receipt; filling never submits and requires local quarantine cleanup afterward."
        : "") + (consoleName === "write.web.page.click" ? " Explicit optional-cookie rejection uses cookieConsentAction=reject_optional, approved=true, expectedUrl, exact target and revisions. Never accept all cookies or supply a click selector for this action." : ""),
      inputSchema: typeof (definition.inputSchema as z.ZodObject<z.ZodRawShape>).extend === "function"
        ? (definition.inputSchema as z.ZodObject<z.ZodRawShape>).extend({
          browserSession: browserSessionSchema,
          ...(consoleName === "write.web.browser.bind" ? { workflowControl: webZod.discriminatedUnion("action", [
            webZod.object({action:webZod.literal("reserve"),workflowId:webZod.string().uuid(),level:webZod.enum(["browser","target"]),ttlMs:webZod.number().int().min(1).max(30000)}).strict(),
            webZod.object({action:webZod.literal("renew"),workflowId:webZod.string().uuid(),generation:webZod.string().uuid(),ttlMs:webZod.number().int().min(1).max(30000)}).strict(),
            webZod.object({action:webZod.literal("release"),workflowId:webZod.string().uuid(),generation:webZod.string().uuid()}).strict()
          ]).optional() } : {}),
          ...(["read_.web.page.capture","write.web.form.proposal.preview","write.web.form.fill"].includes(consoleName) ? { workflowFence:webZod.object({workflowId:webZod.string().uuid(),generation:webZod.string().uuid()}).strict().optional() } : {}),
          ...(consoleName === "write.web.form.fill" ? { approvalText: webZod.string().optional() } : {}),
          ...(consoleName === "write.web.page.click" ? { cookieConsentAction: webZod.literal("reject_optional").optional(), approved: webZod.boolean().optional(), expectedUrl: webZod.string().optional() } : {}),
          ...(["read_.web.page.capture", "write.web.form.proposal.preview", "write.web.target.open"].includes(consoleName) ? { targetId: webZod.string().regex(/^[A-Fa-f0-9]{32}$/).optional() } : {}),
        })
        : definition.inputSchema,
      ...registration,
    }, async (input) => {
      const rawInput = isRecord(input) ? input : {};
      // The guarded Console dispatcher consumes these fields; the provider may never interpret them.
      if (rawInput.workflowControl !== undefined || rawInput.workflowFence !== undefined)
        return textResult({ok:false,status:"WEB_WORKFLOW_DISPATCH_REQUIRED",automatic_retry_allowed:false});
      if (consoleName === "read_.web.page.capture" && "actionEvidenceId" in rawInput) {
        const session=rawInput.browserSession;
        const validSession = session === "isolated" || session === "visible" || session === "grants";
        const mixedRequest = Object.keys(rawInput).some(k => !["actionEvidenceId", "browserSession"].includes(k));
        if (!validSession || mixedRequest) return textResult({
          ok:false,status:"WEB_ACTION_EVIDENCE_LOOKUP_DENIED",
          reason: mixedRequest ? "MIXED_CAPTURE_AND_EVIDENCE_INPUT" : "ORIGINAL_BROWSER_SESSION_REQUIRED",
          recommended_action:"Send only actionEvidenceId and the original action's browserSession. Do not repeat the action.",
          automatic_retry_allowed:false
        });
        const observed=await callWebDomainWorker({...definition,route:"/action-evidence-status",access:"read"},{actionEvidenceId:rawInput.actionEvidenceId},session);
        return textResult({...observed,actionEvidenceScope:"worker",automatic_retry_allowed:false,manual_reconciliation_required:true});
      }
      const requestedSession = rawInput.browserSession === "grants" ? "grants" : rawInput.browserSession === "visible" || (!rawInput.browserSession && consoleName === "write.web.form.proposal.preview") || (!rawInput.browserSession && consoleName.startsWith("write.web.form.") && typeof rawInput.expectedTargetId === "string") ? "visible" : "isolated";
      const { browserSession: _browserSession, ...domainInput } = rawInput;
      if (consoleName === "write.web.page.click" && domainInput.cookieConsentAction !== undefined) {
        const allowed = domainInput.cookieConsentAction === "reject_optional" && domainInput.approved === true
          && typeof domainInput.expectedTargetId === "string" && /^[a-f0-9]{32}$/i.test(domainInput.expectedTargetId)
          && ["expectedPageRevision", "expectedFormRevision"].every(k => typeof domainInput[k] === "string" && /^[a-f0-9]{64}$/i.test(domainInput[k] as string))
          && typeof domainInput.expectedUrl === "string" && /^https?:\/\//i.test(domainInput.expectedUrl)
          && !domainInput.text && !domainInput.selector && (domainInput.nth === undefined || domainInput.nth === 0)
          && !domainInput.expectedOutcome && ["isolated","visible"].includes(String(rawInput.browserSession));
        if (!allowed) return textResult({ok:false,status:"WEB_APPROVAL_REQUIRED",automatic_retry_allowed:false});
        const cookiePayload = attachConsoleExecutionCorrelation("web.click", {
          cookieConsentAction:"reject_optional", approved:true, expectedUrl:domainInput.expectedUrl,
          expectedTargetId:domainInput.expectedTargetId, expectedPageRevision:domainInput.expectedPageRevision,
          expectedFormRevision:domainInput.expectedFormRevision, actionEvidenceId:randomUUID()
        });
        return textResult(await callWebDomainWorker({...definition,route:"/cookie-reject-optional"},cookiePayload,rawInput.browserSession as "isolated"|"visible"));
      }
      let payload = attachConsoleExecutionCorrelation(definition.capabilityName, definition.toPayload(domainInput));
      if (["web.click","web.submit_after_approval"].includes(definition.capabilityName) && isRecord(payload)) payload={...payload,actionEvidenceId:randomUUID()};
      // Secret references cross the MCP boundary; values are resolved only by the
      // explicitly staged trusted worker, after its canonical gates and receipt.
      const secretFields = Array.isArray(domainInput.fields) && domainInput.fields.some(field => isRecord(field) && "secretRef" in field);
      if (secretFields) {
        if (!["write.web.form.proposal.preview", "write.web.form.fill"].includes(consoleName)
            || requestedSession !== "visible") {
          return textResult({ ok: false, status: "WEB_SECRET_FILL_DENIED", automatic_retry_allowed: false });
        }
        let secretRootIdentity: string;
        try {
          const root = process.env.CONSOLE_WEB_SECRET_ROOT;
          if (!root || !root.startsWith("/")) throw new Error("unconfigured");
          const stat = lstatSync(root);
          if (!stat.isDirectory() || stat.isSymbolicLink() || stat.uid !== process.getuid?.()
              || (stat.mode & 0o077) || realpathSync(root) !== resolve(root)) throw new Error("invalid configuration");
          secretRootIdentity = `${stat.dev}:${stat.ino}`;
        } catch {
          return textResult({ ok: false, status: "WEB_SECRET_FILL_DENIED", automatic_retry_allowed: false });
        }
        const preview = consoleName === "write.web.form.proposal.preview";
        const result = await callWebDomainWorker({ ...definition, route: preview ? "/secret-propose" : "/secret-fill" },
          { ...(isRecord(payload) ? payload : {}), expectedTargetId: domainInput.expectedTargetId ?? domainInput.targetId, secretRootIdentity }, "visible");
        if (preview && result.ok === true && result.status === "WEB_SECRET_PROPOSAL_READY") {
          return textResult({ ok: true, status: result.status, approvalReceipt: result.approvalReceipt,
            targetId: result.targetId, pageRevision: result.pageRevision, formRevision: result.formRevision,
            fields: domainInput.fields, origin: result.origin });
        }
        return textResult({ ok: result.ok === true && result.status === "WEB_SECRET_FILL_VERIFIED",
          status: result.ok === true && result.status === "WEB_SECRET_FILL_VERIFIED" ? "WEB_SECRET_FILL_VERIFIED" : "WEB_SECRET_FILL_DENIED",
          outcome_unknown: !preview, automatic_retry_allowed: false, local_cleanup_required: !preview });
      }
      if (consoleName === "write.web.form.fill") {
        const receiptBound = domainInput.approved === true &&
          ["approvalReceiptId", "expectedTargetId", "expectedPageRevision", "expectedFormRevision"].every(
            key => typeof domainInput[key] === "string" && (domainInput[key] as string).trim() !== "",
          );
        if (!receiptBound || !isRecord(payload)) {
          return textResult({ ok: false, status: "WEB_APPROVAL_REQUIRED",
            message: "Explicitly approve the exact field set using its current target, revisions and one-time fill receipt.",
            automatic_retry_allowed: false });
        }
        // The legacy wire token is not an approval signal. Enforce the same
        // receipt binding before using either client spelling.
        if (domainInput.approvalText === undefined) payload = { ...payload, approvalText: "APPLY" };
      }
      if (requestedSession === "grants" && consoleName === "write.web.browser.bind" && typeof domainInput.targetId === "string") {
        return textResult(await callWebDomainWorker(definition, payload, "grants"));
      }
      if (consoleName === "write.web.browser.bind" && getDelegatedAdmissionPin()) {
        return textResult(await callWebDomainWorker(definition, payload, "isolated"));
      }
      if (consoleName === "write.web.browser.bind" && typeof domainInput.targetId === "string") {
        const targetId = domainInput.targetId;
        const isolatedWorker = resolveWebWorkerUrl("isolated");
        const visibleWorker = resolveWebWorkerUrl("visible");
        const searchedSessions = planExactWebTargetBindingSessions(
          process.platform, isolatedWorker.ok ? isolatedWorker.url : null, visibleWorker.ok ? visibleWorker.url : null,
        );
        const matches: Array<"isolated" | "visible"> = [];
        for (const session of searchedSessions) {
          const inventory = await callWebDomainWorker({
            ...definition,
            route: "/browser-targets",
            capabilityName: "web.browser_targets",
            access: "read",
          }, {}, session);
          if (inventory.ok !== true || !Array.isArray(inventory.targets)) continue;
          if (inventory.targets.some((target: unknown) => isRecord(target)
            && (target.targetId === targetId || target.id === targetId))) {
            matches.push(session);
          }
        }
        if (matches.length !== 1) {
          return textResult({
            ok: false,
            status: matches.length === 0 ? "WEB_TARGET_NOT_FOUND_IN_ANY_SESSION" : "WEB_TARGET_AMBIGUOUS_SESSION",
            targetId,
            searchedSessions,
            automatic_retry_allowed: false,
          });
        }
        return textResult(await callWebDomainWorker(definition, payload, matches[0]));
      }
      if (consoleName === "write.web.target.open" && typeof domainInput.targetId === "string") {
        return textResult(await callWebDomainWorker(definition, { ...(isRecord(payload) ? payload : {}), targetId: domainInput.targetId }, getDelegatedAdmissionPin() ? "isolated" : requestedSession === "grants" ? "grants" : "visible"));
      }
      if (consoleName === "write.web.page.click" && typeof domainInput.expectedTargetId === "string") {
        return textResult(await callWebDomainWorker(definition, payload, rawInput.browserSession === "isolated" ? "isolated" : requestedSession === "grants" ? "grants" : "visible"));
      }
      return textResult(await callWebDomainWorker(definition, payload, requestedSession));
    });
  }
}

export function inspectWebDomainDefinitionLoad(): Record<string, unknown> {
  const loaded = loadWebDomainDefinitions();
  return {
    ok: loaded.error === null,
    status: loaded.error === null ? "WEB_DOMAIN_DEFINITIONS_READY" : "WEB_DOMAIN_DEFINITIONS_UNAVAILABLE",
    path: loaded.path,
    definition_count: loaded.definitions.length,
    expected_definition_count: consoleWebDomainToolNames.length,
    console_names: loaded.definitions.map((definition) => definition.consoleName),
    error: loaded.error,
  };
}

function loadWebDomainDefinitions(): LoadedWebDefinitions {
  const path = resolveWebDomainDefinitionsPath();

  try {
    const zod = createRequire(path)("zod") as typeof import("zod");
    const module = requireFromHere(path) as Partial<WebDomainDefinitionsModule>;
    if (typeof module.createWebCoreDomainToolDefinitions !== "function") {
      return {
        path,
        definitions: [],
        error: "createWebCoreDomainToolDefinitions export is missing.",
      };
    }

    const definitions = module.createWebCoreDomainToolDefinitions();
    if (!Array.isArray(definitions)) {
      return {
        path,
        definitions: [],
        error: "createWebCoreDomainToolDefinitions did not return an array.",
      };
    }

    const names = new Set(definitions.map((definition) => definition.consoleName));
    if (definitions.length !== consoleWebDomainToolNames.length
        || names.size !== consoleWebDomainToolNames.length
        || consoleWebDomainToolNames.some((name) => !names.has(name))
        || definitions.some((definition) => !definition.canonicalName?.startsWith("web.")
          || !definition.capabilityName?.startsWith("web."))) {
      return { path, definitions: [], error: "Canonical Web definitions must contain all 17 unique Web tools." };
    }

    return {
      path,
      definitions,
      zod,
      error: null,
    };
  } catch (error) {
    return {
      path,
      definitions: [],
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function resolveWebDomainDefinitionsPath(): string {
  const configured = process.env.BROWSER_MCP_CORE_DOMAIN_DEFINITIONS_PATH;
  if (typeof configured === "string" && configured.trim()) {
    return resolve(configured.trim());
  }

  return resolve(resolveMcpSiblingRepository("browsing"), "mcp-server", "src", "web-domain-tool-definitions.cjs");
}

function attachConsoleExecutionCorrelation(capabilityName: string, rawPayload: unknown): unknown {
  if (!correlationCapabilities.has(capabilityName) || !isRecord(rawPayload)) {
    return rawPayload;
  }

  const correlationId = getMcpRequestContext()?.correlationId ?? null;
  if (!correlationId) {
    return rawPayload;
  }

  const existing = isRecord(rawPayload.correlation) ? rawPayload.correlation : {};
  return {
    ...rawPayload,
    correlation: {
      ...existing,
      invocationId: typeof existing.invocationId === "string" && existing.invocationId.trim()
        ? existing.invocationId
        : correlationId,
    },
  };
}

const pairedGuardedRoutes = new Set(["/connector-sync-execute", "/browser-bind", "/open", "/open-job", "/chatgpt-snapshot", "/page-capture", "/page-capture-dom", "/page-capture-form", "/wait-for-ready", "/inspect", "/extract-form", "/propose", "/fill-after-approval", "/upload-artifact", "/click", "/cookie-reject-optional", "/review-before-submit", "/submit-after-approval"]);
const pairedDiagnosticRoutes = new Set(["/browser-status", "/health-full", "/shared-browser-status", "/connector-sync-plan", "/browser-cdp-targets", "/browser-targets", "/browser-cdp-verify-chatgpt-home", "/browser-cdp-cleanup-plan-chatgpt-home", "/action-evidence-status"]);

export function resolvePairedWebDispatch(route: string, access: "read" | "write", url: URL, token: string, leaseRoot: {identity: string} | null):
  {ok: true; route: string; leaseIdentity?: string} | {ok: false; status: string; mutation_attempted: false; automatic_retry_allowed: false} {
  const deny = (status: string) => ({ok: false as const, status, mutation_attempted: false as const, automatic_retry_allowed: false as const});
  const guarded = pairedGuardedRoutes.has(route);
  const diagnostic = pairedDiagnosticRoutes.has(route);
  if ((!guarded && !diagnostic) || (diagnostic && access !== "read")) return deny("WEB_SHARED_LEASE_ROUTE_DENIED");
  if (!token.trim() || url.origin !== "http://127.0.0.1:8791" || url.pathname !== "/" || url.username || url.password || url.search || url.hash)
    return deny("WEB_SHARED_LEASE_CONFIGURATION_REQUIRED");
  if (guarded && !leaseRoot) return deny("WEB_SHARED_LEASE_CONFIGURATION_REQUIRED");
  return guarded ? {ok: true, route: "/lease-v1" + route, leaseIdentity: leaseRoot!.identity} : {ok: true, route};
}

async function callWebDomainWorker(definition: WebDomainDefinition, payload: unknown, browserSession: "isolated" | "visible" | "grants" = "isolated"): Promise<Record<string, unknown>> {
  const worker = resolveWebWorkerUrl(browserSession);
  if (!worker.ok) {
    return {
      ok: false,
      status: "WEB_BROWSER_WORKER_CONFIGURATION_INVALID",
      error: worker.error,
      capability: definition.capabilityName,
    };
  }

  const timeoutMs = resolveWebWorkerTimeout(payload);
  const actionEvidenceId=isRecord(payload)&&typeof payload.actionEvidenceId==="string"?payload.actionEvidenceId:undefined;
  // Emit the exact, session-scoped read request after an uncertain write.
  // Clients must not guess a session, carry over capture options, or replay.
  const evidenceRef = actionEvidenceId ? {actionEvidenceId,browserSession} : {};
  const evidenceLookup = actionEvidenceId && definition.access === "write"
    ? {actionEvidenceLookup:{tool:"read_.web.page.capture",arguments:{actionEvidenceId,browserSession}}}
    : {};
  const body = JSON.stringify(payload ?? {});
  const token = process.env.BROWSER_MCP_BROWSER_WORKER_TOKEN || "";

  try {
    const paired = process.platform === "linux" && process.env.CONSOLE_MCP_VISIBLE_OS_LEASES === "required" && browserSession === "isolated";
    const dispatch = paired
      ? resolvePairedWebDispatch(definition.route, definition.access, worker.url, token, inspectVisibleProcessLeaseRoot())
      : {ok: true as const, route: definition.route, leaseIdentity: undefined};
    if (!dispatch.ok) return dispatch;
    const pin = getDelegatedAdmissionPin();
    if (pin && !dispatch.leaseIdentity) return {ok:false,status:"WEB_SHARED_LEASE_ADMISSION_LOST",mutation_attempted:false,automatic_retry_allowed:false};
    const response = await webWorkerRequest(worker.url, dispatch.route, body, token, timeoutMs, dispatch.leaseIdentity, pin);
    const parsed = parseJsonObject(response.body);
    if (parsed) {
      if (actionEvidenceId && parsed.actionEvidenceId !== undefined && parsed.actionEvidenceId !== actionEvidenceId) {
        return {ok:false,status:"WEB_ACTION_EVIDENCE_ID_MISMATCH",...evidenceRef,...evidenceLookup,outcome_unknown:true,automatic_retry_allowed:false,manual_reconciliation_required:true};
      }
      if (actionEvidenceId && definition.access === "write" && parsed.ok === true
          && (parsed.actionEvidenceId !== actionEvidenceId || parsed.actionEvidenceScope !== "worker"
            || typeof parsed.actionEvidenceSha256 !== "string" || !/^[a-f0-9]{64}$/.test(parsed.actionEvidenceSha256)
            || parsed.verified !== true || parsed.outcome_unknown === true || parsed.retrySafe !== false)) {
        return {ok:false,status:"WEB_ACTION_EVIDENCE_TERMINAL_UNVERIFIED",...evidenceRef,...evidenceLookup,outcome_unknown:true,automatic_retry_allowed:false,manual_reconciliation_required:true};
      }
      if (typeof parsed.status === "number") {
        return { ...parsed, http_status: parsed.status, status: parsed.ok === true ? "WEB_BROWSER_WORKER_RESPONSE" : "WEB_BROWSER_WORKER_ERROR", ...evidenceRef,...(parsed.ok === true ? {} : evidenceLookup) };
      }
      // Provider owns time-bounded rate limits. Never rotate or restart Edge on quota denial.
      const expected=isRecord(payload) ? (typeof payload.expectedTargetId==="string"?payload.expectedTargetId:typeof payload.targetId==="string"?payload.targetId:undefined) : undefined;
      return {...parsed,...evidenceRef,...(parsed.ok === true && parsed.verified === true ? {} : evidenceLookup),
        console_outcome:classifyWebConsumerOutcome(parsed,expected)};
    }

    if(actionEvidenceId && definition.access === "write") {
      return {ok:false,status:"WEB_ACTION_EVIDENCE_RESPONSE_UNVERIFIED",...evidenceRef,...evidenceLookup,outcome_unknown:true,automatic_retry_allowed:false,manual_reconciliation_required:true};
    }
    return {
      ok: response.statusCode >= 200 && response.statusCode < 300,
      status: response.statusCode >= 200 && response.statusCode < 300
        ? "WEB_BROWSER_WORKER_RESPONSE"
        : "WEB_BROWSER_WORKER_ERROR",
      capability: definition.capabilityName,
      route: definition.route,
      http_status: response.statusCode,
      body: response.body.slice(0, 2000),
    };
  } catch (error) {
    return {
      ok: false,
      status: error instanceof Error && /request timed out/.test(error.message)
        ? "WEB_BROWSER_WORKER_TIMEOUT" : "WEB_BROWSER_WORKER_DOWN",
      outcome_unknown: definition.access === "write",
      ...evidenceRef,...evidenceLookup,...(actionEvidenceId && definition.access === "write" ? {manual_reconciliation_required:true} : {}),
      automatic_retry_allowed: false,
      capability: definition.capabilityName,
      route: definition.route,
      worker_url: worker.url.origin,
      error: error instanceof Error ? error.message : String(error),
      recommended_action: "Check worker/CDP health and recapture the page before deciding whether to retry; a timed-out mutation may still complete.",
    };
  }
}

// Windows owns one physical visible Browser Worker behind two compatibility aliases.
// Collapse only identical validated worker URLs on Windows; never collapse separate
// Linux workers (including paired/admitted lanes) or grants.
export function planExactWebTargetBindingSessions(
  platform: string, isolatedUrl: URL | null, visibleUrl: URL | null,
): Array<"isolated" | "visible"> {
  if (platform === "win32" && isolatedUrl !== null && visibleUrl !== null
      && isolatedUrl.href === visibleUrl.href) {
    return ["visible"];
  }
  return ["isolated", "visible"];
}

function resolveWebWorkerUrl(browserSession: "isolated" | "visible" | "background" | "grants" = "isolated"): { ok: true; url: URL } | { ok: false; error: string } {
  const raw = browserSession === "grants" ? "http://127.0.0.1:8797"
    : browserSession === "background"
    ? "http://127.0.0.1:8795"
    : browserSession === "visible"
      ? process.platform === "win32" ? process.env.BROWSER_MCP_BROWSER_WORKER_URL || "http://127.0.0.1:8791" : process.env.BROWSER_MCP_VISIBLE_WORKER_URL || "http://127.0.0.1:8793"
      : process.env.BROWSER_MCP_BROWSER_WORKER_URL || "http://127.0.0.1:8791";
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:") {
      return { ok: false, error: "Web browser worker URL must use loopback HTTP." };
    }

    const hostname = url.hostname.toLowerCase();
    if (!["127.0.0.1", "localhost", "::1", "[::1]"].includes(hostname)) {
      return { ok: false, error: "Web browser worker URL must resolve to loopback." };
    }

    if (browserSession === "grants" && (url.hostname !== "127.0.0.1" || url.port !== "8797" || url.pathname !== "/" || url.username || url.password)) {
      return { ok: false, error: "Grants runtime is pinned to 127.0.0.1:8797." };
    }
    if (browserSession === "background" && (url.hostname !== "127.0.0.1" || url.port !== "8795" || url.pathname !== "/" || url.username || url.password)) {
      return { ok: false, error: "Background runtime is pinned to 127.0.0.1:8795." };
    }
    if (browserSession === "visible" && (url.hostname !== "127.0.0.1" || url.port !== (process.platform === "win32" ? "8791" : "8793") || url.pathname !== "/" || url.username || url.password)) {
      return { ok: false, error: "Visible runtime is pinned to 127.0.0.1:8793." };
    }
    return { ok: true, url };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

function resolveWebWorkerTimeout(payload: unknown): number {
  const requested = isRecord(payload) && typeof payload.timeoutMs === "number" && Number.isFinite(payload.timeoutMs)
    ? Math.trunc(payload.timeoutMs)
    : 45000;

  return Math.min(Math.max(requested + 5000, 3000), 70000);
}

function webWorkerRequest(
  workerUrl: URL,
  route: string,
  body: string,
  token: string,
  timeoutMs: number,
  leaseRootIdentity?: string,
  pin?: {browserInstance:string;targetId:string},
): Promise<{ statusCode: number; body: string }> {
  return new Promise((resolveRequest, rejectRequest) => {
    const basePath = workerUrl.pathname.replace(/\/+$/, "");
    const path = `${basePath}${route.startsWith("/") ? route : `/${route}`}`;
    const headers: Record<string, string | number> = {
      "content-type": "application/json",
      "content-length": Buffer.byteLength(body),
    };
    if (token) {
      headers.authorization = `Bearer ${token}`;
    }
    if (leaseRootIdentity) headers["x-console-browser-lease-root"] = leaseRootIdentity;
    if (pin) {
      headers["x-console-browser-instance"] = pin.browserInstance;
      headers["x-console-browser-target"] = pin.targetId;
    }

    const req = request({
      protocol: workerUrl.protocol,
      hostname: workerUrl.hostname,
      port: workerUrl.port || 80,
      method: "POST",
      path,
      headers,
      timeout: timeoutMs,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
      res.on("aborted", () => rejectRequest(new Error("Web worker response aborted")));
      res.on("error", rejectRequest);
      res.on("end", () => resolveRequest({
        statusCode: res.statusCode ?? 0,
        body: Buffer.concat(chunks).toString("utf8"),
      }));
    });

    req.on("timeout", () => req.destroy(new Error(`Web worker request timed out after ${timeoutMs}ms`)));
    req.on("error", rejectRequest);
    req.end(body);
  });
}

function parseJsonObject(raw: string): Record<string, unknown> | null {
  const text = String(raw || "").trim();
  if (!text) return null;

  try {
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

