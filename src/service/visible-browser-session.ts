import { desktopSite } from "../Policy/LinuxSiteConfig.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { hostname, platform } from "node:os";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";

import { resolveWebFailureReason } from "../Consumer/Web/WebFailureReason.js";
import { proveWindowsWindow, type WindowsWindowProof } from "./windows-window-proof.js";
import { desktopAgentTransportFailures, requestDesktopSessionAgent } from "./desktop-session-client.js";
import { inspectIsolatedCdpSocket } from "./isolated-cdp-socket-proof.js";

const exec = promisify(execFile);
export const visibleSessionStates = ["CDP_CONNECTED", "BROWSER_TARGET_EXISTS", "BROWSER_PROCESS_RUNNING", "GUI_SESSION_IDENTIFIED", "VISIBLE_WINDOW_VERIFIED", "VISIBLE_TARGET_BOUND", "USER_INTERACTION_READY"] as const;
export type VisibleSessionEvidence = {
  host: string; os: string; runtimeOwner: "console-mcp"; interactiveUser: string | null;
  userId: number | string | null; guiSessionId: string | null; browserPid: number | null;
  processStartedAt: string | null; profile: string | null; display: string | null;
  windowId: string | null; cdpWindowId: number | null; endpoint: string; browserInstance: string | null;
  windowsDiagnostic?: WindowsWindowProof;
  targetId: string | null; verifiedAt: string | null; verificationStage?: string; x11Diagnostic?: { stage: string; candidateCount?: number; matchedCount?: number; activeWindowFound?: boolean; activeWindowPresent?: boolean; browserPidWindowCount?: number; activeWindowIsBrowser?: boolean };
};
export type BrowserCapability = "cdp" | "native-gui";
// Linux native interaction belongs to the desktop endpoint, never Xvfb.
export const defaultWebBrowserOpenPorts = () => platform() === "linux" ? [9224] : [9222, 9223];
export type VisibleSessionResult = {
  capability?: BrowserCapability; cdp_ready?: boolean; native_gui_ready?: boolean;
  ok: boolean; status: string; reason: string; states: string[]; evidence: VisibleSessionEvidence;
  correlationId: string; visibility_verified: boolean; user_interaction_ready: boolean;
  cdp_observation?: "AVAILABLE" | "UNAVAILABLE" | "TARGET_STALE";
  resolution_candidates?: { reason: string; evidence: VisibleSessionEvidence }[];
  discovery_diagnostic?: { inspected_count: number; eligible_count: number; distinct_window_ids: (string | null)[]; distinct_cdp_window_ids: (number | null)[]; candidates: { target_id: string | null; endpoint: string; window_id: string | null; cdp_window_id: number | null; verified_at: string | null; accepted: boolean; reason: string }[] };
  page_authentication_observation: "LOGIN_UI_PRESENT" | "MFA_UI_PRESENT" | "CAPTCHA_UI_PRESENT" | "NOT_DETECTED" | "NOT_CHECKED";
};
export type VisibleFacts = {
  cdp: boolean; target: boolean; process: boolean; gui: boolean; window: boolean;
  headless: boolean; sameUser: boolean; sameDisplay: boolean; sameWindow: boolean;
  locked: boolean; sessionStateKnown?: boolean; sessionStateRequired?: boolean; inputReady?: boolean; ambiguous: boolean; authenticationRequired?: boolean; authenticationObservation?: VisibleSessionResult["page_authentication_observation"];
  windowHidden?: boolean; pageVisible?: boolean;
};
export function classifyVisibleSession(f: VisibleFacts): string | null {
  const identityDenial = classifyCdpSession(f);
  if (identityDenial) return identityDenial;
  // Desktop admission is strictly stronger than CDP admission.
  if (f.headless) return "SESSION_NOT_VISIBLE";
  if (!f.gui) return "GUI_SESSION_UNAVAILABLE";
  if (f.ambiguous) return "AMBIGUOUS_VISIBLE_SESSIONS";
  if (!f.sameUser || !f.sameDisplay) return "TARGET_BELONGS_TO_ANOTHER_SESSION";
  if (f.sessionStateRequired === true && f.sessionStateKnown !== true) return "SESSION_STATE_UNKNOWN";
  if (f.locked) return "SESSION_LOCKED";
  if (f.windowHidden) return "WINDOW_NOT_VISIBLE";
  if (f.pageVisible === false) return "PAGE_NOT_VISIBLE";
  if (f.inputReady === false) return "INPUT_DESKTOP_UNAVAILABLE";
  if (!f.window) return "WINDOW_NOT_VERIFIED";
  if (!f.sameWindow) return "TARGET_WINDOW_MISMATCH";
  return null;
}
// CDP admission is transport/target/process evidence only. Desktop proof is
// checked separately by classifyVisibleSession; this does not authorize any
// operation to use CDP without its own reviewed capability allowlist.
export function classifyCdpSession(f: VisibleFacts): string | null {
  if (!f.cdp) return "SESSION_UNAVAILABLE";
  if (!f.target) return "BROWSER_TARGET_STALE";
  if (!f.process) return "VISIBILITY_UNKNOWN";
  return null;
}
export function sameCdpRuntime(a: VisibleSessionEvidence, b: VisibleSessionEvidence): boolean {
  return ["host", "os", "browserPid", "processStartedAt", "endpoint", "browserInstance"].every(
    key => a[key as keyof VisibleSessionEvidence] !== null && a[key as keyof VisibleSessionEvidence] === b[key as keyof VisibleSessionEvidence],
  );
}
export function sameVisibleRuntime(a: VisibleSessionEvidence, b: VisibleSessionEvidence): boolean {
  return ["host", "os", "userId", "guiSessionId", "browserPid", "processStartedAt", "profile", "display", "endpoint", "browserInstance"].every(key => a[key as keyof VisibleSessionEvidence] !== null && a[key as keyof VisibleSessionEvidence] === b[key as keyof VisibleSessionEvidence]);
}
function result(evidence: VisibleSessionEvidence, facts: VisibleFacts, correlationId: string, capability: BrowserCapability = "native-gui"): VisibleSessionResult {
  const cdpReason = classifyCdpSession(facts);
  const nativeGuiReason = classifyVisibleSession(facts);
  const reason = capability === "cdp" ? cdpReason : nativeGuiReason;
  const cdpReady = cdpReason === null;
  const nativeReady = capability === "native-gui" && nativeGuiReason === null;
  const states = [facts.cdp && "CDP_CONNECTED", facts.target && "BROWSER_TARGET_EXISTS", facts.process && "BROWSER_PROCESS_RUNNING", facts.gui && "GUI_SESSION_IDENTIFIED", nativeReady && facts.window && facts.sameWindow && !facts.windowHidden && facts.pageVisible !== false && "VISIBLE_WINDOW_VERIFIED", cdpReady && "CDP_TARGET_BOUND", nativeReady && "VISIBLE_TARGET_BOUND", nativeReady && "USER_INTERACTION_READY"].filter((v): v is string => Boolean(v));
  return { capability, cdp_ready: cdpReady, native_gui_ready: nativeReady, ok: !reason, status: !reason ? capability === "cdp" ? "CDP_TARGET_BOUND" : "VISIBLE_TARGET_BOUND" : resolveWebFailureReason({ reason }).reasonCode, reason: reason ?? "VERIFIED", states, evidence: { ...evidence, verifiedAt: !reason ? new Date().toISOString() : null }, correlationId, visibility_verified: nativeReady, user_interaction_ready: nativeReady,
    // A visible login form describes the web page, not the Windows session.
    // It must not suppress read-only inspection or safe provider navigation.
    page_authentication_observation: facts.authenticationObservation ?? (facts.authenticationRequired === true ? "LOGIN_UI_PRESENT" : facts.authenticationRequired === false ? "NOT_DETECTED" : "NOT_CHECKED") };
}
function invalidate(session: VisibleSessionResult, reason: string): VisibleSessionResult {
  return { ...session, cdp_ready: false, native_gui_ready: false, ok: false, status: resolveWebFailureReason({ reason }).reasonCode, reason,
    states: session.states.filter(state => !["CDP_TARGET_BOUND", "VISIBLE_TARGET_BOUND", "USER_INTERACTION_READY"].includes(state)),
    evidence: { ...session.evidence, verifiedAt: null }, visibility_verified: false, user_interaction_ready: false };
}
export function assertVisibleSession(session: VisibleSessionResult): void {
  if (session.ok) return;
  throw Object.assign(new Error(session.reason), { status: session.status, visibleSession: session });
}
async function command(bin: string, args: string[], env = process.env, timeout = 2500): Promise<string> {
  return (await exec(bin, args, { timeout, maxBuffer: 1024 * 1024, env })).stdout.trim();
}
const properties = (text: string): Record<string, string> => Object.fromEntries(text.split("\n").map(line => { const i = line.indexOf("="); return [line.slice(0, i), line.slice(i + 1)]; }));
async function json(endpoint: string, route: string, signal?: AbortSignal): Promise<any> {
  const timeout = AbortSignal.timeout(2500);
  const response = await fetch(endpoint + route, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout, redirect: "error" });
  if (!response.ok) throw new Error("CDP unavailable");
  return response.json();
}
export function readLocalCdpJson(port: number, route: "/json/list" | "/json/version"): Promise<unknown> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || !["/json/list", "/json/version"].includes(route)) {
    return Promise.reject(new Error("Invalid local CDP endpoint"));
  }
  return json(`http://127.0.0.1:${port}`, route);
}
export async function visibleCdpCommand(url: string, method: string, params: Record<string, unknown> = {}, nativeFocus = false, signal?: AbortSignal): Promise<any> {
  signal?.throwIfAborted();
  const parsed = new URL(url);
  if (parsed.protocol !== "ws:" || !["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname)) throw new Error("Cross-host CDP is not authorized");
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url);
    let settled = false;
    const timer = setTimeout(() => finish(new Error("CDP verification timeout")), 2500);
    const finish = (error?: Error, value?: unknown) => { if (settled) return; settled = true; clearTimeout(timer); signal?.removeEventListener("abort", abort); socket.close(); error ? reject(error) : resolve(value); };
    const abort = () => finish(new Error("CDP verification cancelled"));
    signal?.addEventListener("abort", abort, { once: true });
    socket.addEventListener("open", () => socket.send(JSON.stringify(nativeFocus
      ? { id: 0, method: "Emulation.setFocusEmulationEnabled", params: { enabled: false } }
      : { id: 1, method, params })));
    socket.addEventListener("error", () => finish(new Error("CDP verification failed")));
    socket.addEventListener("message", event => { try { const data = JSON.parse(String(event.data)); if (nativeFocus && data.id === 0) { if (data.error) finish(new Error("Native focus evidence unavailable")); else socket.send(JSON.stringify({ id: 1, method, params })); } if (data.id === 1) finish(data.error ? new Error("CDP evidence unavailable") : undefined, data.result); } catch { finish(new Error("Invalid CDP evidence")); } });
  });
}
async function linuxEvidence(port: number, e: VisibleSessionEvidence, f: VisibleFacts, bounds: any, background = false, cdpOnly = false): Promise<void> {
  let guiSession: Record<string, string> | null = null;
  const site=desktopSite();
  if(!cdpOnly&&!site)return;
  // CDP transport admission is independent of logind and desktop availability.
  // Native GUI admission retains the full logind/session checks below.
  if (!cdpOnly) {
    const eligible: Record<string, string>[] = [];
    if (port === 9224 && process.env.CONSOLE_MCP_DESKTOP_LOCAL === "1" && process.getuid?.() === site?.ownerUid) {
      // Use the same bounded sd-login/D-Bus authority as the desktop agent.
      // Never enumerate hundreds of stale SSH sessions via individual CLI calls.
      // No fallback to a less restrictive resolver is permitted on this route.
      const session = JSON.parse(await command("/usr/bin/python3",
        [fileURLToPath(new URL("../../ops/ubuntu/script/visible-session.py", import.meta.url))], process.env, 4000));
      if (session.User === String(site?.ownerUid) && session.Name === site?.desktop.username && session.Type === "x11" &&
          session.Class === "user" && session.Remote === "no" && session.Active === "yes" &&
          ["yes", "no"].includes(session.LockedHint) && /^[\w-]+$/.test(session.Id)) eligible.push(session);
    } else {
      const sessions = (await command("loginctl", ["list-sessions", "--no-legend"])).split("\n").map(line => line.trim().split(/\s+/)[0]).filter(id => /^[\w-]+$/.test(id));
      for (const id of sessions) {
        const session = properties(await command("loginctl", ["show-session", id, "-p", "Id", "-p", "User", "-p", "Name", "-p", "Type", "-p", "Active", "-p", "Remote", "-p", "Class", "-p", "LockedHint"]));
        if (session.Active === "yes" && session.Remote === "no" && session.Class === "user" && ["x11", "wayland"].includes(session.Type)) eligible.push(session);
      }
    }
    const intended = site?.desktop.username;
    const selected = intended ? eligible.filter(session => session.Name === intended) : eligible;
    f.ambiguous = selected.length > 1;
    f.gui = selected.length === 1;
    guiSession = f.gui ? selected[0] : null;
    if (guiSession) {
      e.interactiveUser = guiSession.Name; e.userId = Number(guiSession.User);
      e.guiSessionId = guiSession.Id; f.locked = guiSession.LockedHint !== "no";
    }
  }
  // Join the actual listening socket inode to a browser PID; a command-line port is not proof.
  // The dedicated Gold isolated CDP service has a reviewed socket/UID/cgroup
  // proof; use it consistently even if global proc socket tables are readable.
  if (cdpOnly && port === 9223) {
    const proof = await inspectIsolatedCdpSocket();
    e.verificationStage = proof.reason;
    if (proof.ok) {
      e.browserPid = proof.pid; e.processStartedAt = proof.started; e.profile = proof.profile;
      f.process = true;
      return;
    }
    // Other local CDP diagnostics may run outside the dedicated service.
    // Their existing proc-based proof remains available, but cannot satisfy
    // the strict isolated DOM/screenshot policy without the success stage.
  }
  const tables = await Promise.all(["tcp", "tcp6"].map(n => readFile(`/proc/net/${n}`, "utf8").catch(() => "")));
  if (cdpOnly && port === 9223 && tables.every(table => table === "")) return;
  const inodes = new Set(tables.flatMap(text => text.split("\n").slice(1).map(line => line.trim().split(/\s+/)).filter(cols => cols[3] === "0A" && parseInt(cols[1]?.split(":")[1], 16) === port).map(cols => cols[9])));
  const owners: { pid: number; args: string[]; uid: number }[] = [];
  for (const id of (await readdir("/proc")).filter(id => /^\d+$/.test(id))) {
    try {
      const raw = (await readFile(`/proc/${id}/cmdline`, "utf8")).replace(/\0+$/, "");
      // Edge rewrites argv into a single process-title string after moving to its app scope.
      const args = raw.includes("\0") ? raw.split("\0") : raw.split(/\s+/);
      if (args.some(arg => arg.startsWith("--type=")) || !/(chrome|chromium|msedge|microsoft-edge)/.test(args[0])) continue;
      const fds = await readdir(`/proc/${id}/fd`);
      const links = await Promise.all(fds.map(fd => readlink(`/proc/${id}/fd/${fd}`).catch(() => "")));
      if (links.some(link => inodes.has(link.match(/^socket:\[(\d+)\]$/)?.[1] ?? ""))) owners.push({ pid: Number(id), args, uid: (await stat(`/proc/${id}`)).uid });
    } catch { /* inaccessible evidence cannot authorize a session */ }
  }
  if (owners.length !== 1) { e.x11Diagnostic = { stage: "socket_owner_unresolved", candidateCount: owners.length }; return; }
  const p = owners[0]; e.browserPid = p.pid; f.process = true; f.headless = p.args.some(arg => arg.startsWith("--headless")); f.sameUser = guiSession !== null && p.uid === e.userId;
  const procStat = await readFile(`/proc/${p.pid}/stat`, "utf8"); e.processStartedAt = procStat.slice(procStat.lastIndexOf(")") + 2).split(" ")[19];
  const profileArg = p.args.find(arg => arg.startsWith("--user-data-dir=")); e.profile = profileArg?.slice("--user-data-dir=".length) ?? null;
  // CDP admission needs socket-to-process proof, not an unlocked GUI session.
  // Native GUI admission still requires the same-user display/window checks below.
  if (!guiSession || !f.sameUser || f.headless) return;
  const s = guiSession;
  if (port === 9224 && (e.profile !== site?.desktop.profileRoot ||
      await readlink(`/proc/${p.pid}/exe`) !== "/opt/microsoft/msedge/msedge")) { f.process = false; return; }
  const penv = Object.fromEntries((await readFile(`/proc/${p.pid}/environ`, "utf8")).split("\0").map(v => { const i = v.indexOf("="); return [v.slice(0, i), v.slice(i + 1)]; }));
  const cgroup = await readFile(`/proc/${p.pid}/cgroup`, "utf8");
  // Display plus membership in the intended logind scope is required. Xvfb/service displays fail here.
  f.sameDisplay = cgroup.includes(`/session-${s.Id}.scope`) || (
    process.env.CONSOLE_MCP_DESKTOP_LOCAL === "1" && process.getuid?.() === site?.ownerUid &&
    cgroup.includes(`/user-${site?.ownerUid}.slice/user@${site?.ownerUid}.service/`) &&
    (cgroup.endsWith("/console-mcp-visible-edge.service\n") || cgroup.endsWith(`/app-org.chromium.Chromium-${p.pid}.scope\n`)) &&
    e.profile === site?.desktop.profileRoot &&
    (!penv.DISPLAY || penv.DISPLAY === process.env.DISPLAY) &&
    (!penv.XAUTHORITY || penv.XAUTHORITY === process.env.XAUTHORITY));
  e.display = penv.DISPLAY || (process.env.CONSOLE_MCP_DESKTOP_LOCAL === "1" && port === 9224 ? process.env.DISPLAY ?? null : null);
  if (!f.sameDisplay || s.Type !== "x11" || !e.display || !e.profile) { e.x11Diagnostic = { stage: !f.sameDisplay ? "process_scope_mismatch" : "display_or_profile_mismatch" }; return; }
  if (background) { f.window = true; f.sameWindow = true; return; }
  const xenv = { ...process.env, DISPLAY: e.display, XAUTHORITY: penv.XAUTHORITY || (process.env.CONSOLE_MCP_DESKTOP_LOCAL === "1" && port === 9224 ? process.env.XAUTHORITY ?? "" : "") };
  const resources = await command("xrdb", ["-query"], xenv);
  const dpi = Number(resources.match(/^Xft\.dpi:\s*([0-9.]+)$/m)?.[1] ?? 96);
  const scale = dpi / 96;
  if (!Number.isFinite(scale) || scale < 1 || scale > 4) { e.x11Diagnostic = { stage: "invalid_dpi" }; return; }
  const root = await command("xprop", ["-root", "_NET_CLIENT_LIST", "_NET_CURRENT_DESKTOP", "_NET_ACTIVE_WINDOW"], xenv);
  const desktop = root.match(/_NET_CURRENT_DESKTOP.*= (\d+)/)?.[1];
  const ids = root.split("\n").find(line => line.startsWith("_NET_CLIENT_LIST"))?.match(/0x[0-9a-f]+/gi) ?? [];
  const active = root.match(/_NET_ACTIVE_WINDOW[^\n]*?\b(0x[0-9a-f]+)\b/i)?.[1];
  const matched: string[] = [];
  let inventoryComplete=Boolean(root.split("\n").find(line=>/^_NET_CLIENT_LIST\([^)]*\).*#|^_NET_CLIENT_LIST\([^)]*\).*=$/.test(line)));
  e.x11Diagnostic = { stage: "window_matching", candidateCount: ids.length, activeWindowFound: Boolean(active && ids.some(id => id.toLowerCase() === active.toLowerCase())), activeWindowPresent: Boolean(active), browserPidWindowCount: 0, activeWindowIsBrowser: false };
  for (const id of ids) {
    const props = await command("xprop", ["-id", id, "_NET_WM_PID", "_NET_WM_STATE", "_NET_WM_DESKTOP", "_NET_FRAME_EXTENTS"], xenv);
    const observedPid=props.match(/_NET_WM_PID.*= (\d+)/)?.[1];
    if(!observedPid)inventoryComplete=false;
    if (Number(observedPid) === p.pid) {
      e.x11Diagnostic.browserPidWindowCount = (e.x11Diagnostic.browserPidWindowCount ?? 0) + 1;
      if (id.toLowerCase() === active?.toLowerCase()) e.x11Diagnostic.activeWindowIsBrowser = true;
    }
    if (id.toLowerCase() !== active?.toLowerCase()) continue;
    if (Number(props.match(/_NET_WM_PID.*= (\d+)/)?.[1]) !== p.pid || /_NET_WM_STATE_HIDDEN/.test(props)) continue;
    const wd = props.match(/_NET_WM_DESKTOP.*= (\d+)/)?.[1];
    if (!desktop || !wd || (wd !== desktop && wd !== "4294967295")) continue;
    const info = await command("xwininfo", ["-id", id], xenv);
    if (!/Map State: IsViewable/.test(info)) continue;
    const number = (label: string) => Number(info.match(new RegExp(label + ":\\s+(-?\\d+)"))?.[1]);
    const ext = props.match(/_NET_FRAME_EXTENTS.*= (\d+), (\d+), (\d+), (\d+)/)?.slice(1).map(Number) ?? [0, 0, 0, 0];
    if (number("Absolute upper-left X") - ext[0] === Math.round(bounds.left * scale) && number("Absolute upper-left Y") - ext[2] === Math.round(bounds.top * scale) && number("Width") + ext[0] + ext[1] === Math.round(bounds.width * scale) && number("Height") + ext[2] + ext[3] === Math.round(bounds.height * scale)) matched.push(id);
  }
  f.window = matched.length === 1 && bounds.windowState !== "minimized"; f.sameWindow = f.window;
  e.x11Diagnostic.matchedCount = matched.length;
  e.x11Diagnostic.stage = f.window ? "matched" : inventoryComplete && e.x11Diagnostic.browserPidWindowCount === 0 ? "window_not_found" : "window_mismatch";
  if (f.window) e.windowId = matched[0];
}
export async function inspectWindowsNative(port: number, timeoutMs = 12000): Promise<any> {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("Invalid browser port");
  const script = fileURLToPath(new URL("../../tool/visible-browser-native-windows.ps1", import.meta.url));
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1) throw new Error("Invalid native probe timeout");
  return JSON.parse((await exec("powershell.exe", ["-NoProfile", "-NonInteractive", "-File", script, "-Port", String(port)], { timeout: Math.min(12000, Math.floor(timeoutMs)), maxBuffer: 1024 * 1024 })).stdout);
}
async function windowsEvidence(port: number, e: VisibleSessionEvidence, f: VisibleFacts, bounds: any, background = false, cdpOnly = false): Promise<void> {
  // A later failed probe must not retain an earlier successful native proof.
  f.process = false; f.window = false; f.sameWindow = false; f.ambiguous = false; f.windowHidden = false;
  e.windowId = null;
  const native = await inspectWindowsNative(port);
  if (!/^(chrome|msedge|chromium)$/i.test(native.name)) return;
  e.browserPid = native.pid; e.processStartedAt = native.startedAt; e.profile = native.profile || null;
  e.userId = native.userSid ?? null; e.interactiveUser = native.user; e.guiSessionId = String(native.sessionId); e.display = "WinSta0/Default";
  f.process = true; f.headless = native.headless === true; f.gui = native.sessionId > 0;
  f.sameUser = native.sameUser === true; f.sameDisplay = native.sameSession === true;
  f.sessionStateRequired = true; f.sessionStateKnown = native.sessionLockStateKnown === true;
  f.locked = native.sessionLocked === true; f.inputReady = native.inputReady === true;
  const proof = proveWindowsWindow(native, bounds, background);
  e.windowsDiagnostic = proof; e.windowId = proof.windowId;
  f.window = proof.reason === null; f.sameWindow = f.window;
  f.windowHidden = proof.reason === "SESSION_NOT_VISIBLE";
  // HWND ambiguity is a native denial; listener/process ownership is shared.
  f.ambiguous = !cdpOnly && proof.reason === "AMBIGUOUS_VISIBLE_SESSIONS";
}
export async function inspectVisibleTarget(options: { port: number; targetId?: string; correlationId?: string; expected?: VisibleSessionEvidence; background?: boolean; capability?: BrowserCapability; passiveObservation?: boolean; signal?: AbortSignal }, requestAgent = requestDesktopSessionAgent, siteResolver = desktopSite): Promise<VisibleSessionResult> {
  const capability = options.capability ?? (platform() === "win32" ? "cdp" : "native-gui");
  const cdpOnly = capability === "cdp";
  const site=platform()==="linux"?siteResolver():null;
  if(options.passiveObservation && (platform()!=="linux"||process.env.CONSOLE_MCP_DESKTOP_LOCAL!=="1"||(!site||process.getuid?.()!==site.ownerUid)||options.port!==9224||options.background||cdpOnly))throw new Error("PASSIVE_OBSERVATION_NOT_ADMITTED");
  const classify = cdpOnly ? classifyCdpSession : classifyVisibleSession;
  const correlationId = options.correlationId ?? randomUUID();
  const e: VisibleSessionEvidence = { host: hostname(), os: platform(), runtimeOwner: "console-mcp", interactiveUser: null, userId: null, guiSessionId: null, browserPid: null, processStartedAt: null, profile: null, display: null, windowId: null, cdpWindowId: null, endpoint: `http://127.0.0.1:${options.port}`, browserInstance: null, targetId: options.targetId ?? null, verifiedAt: null };
  const f: VisibleFacts = { cdp: false, target: false, process: false, gui: false, window: false, headless: false, sameUser: false, sameDisplay: false, sameWindow: false, locked: false, sessionStateKnown: false, ambiguous: false };
  try {
    options.signal?.throwIfAborted();
    if (!cdpOnly && platform()==="linux" && !site && options.port===9224) return invalidate(result(e, f, correlationId, capability), "DESKTOP_AGENT_NOT_CONFIGURED");
    if (!cdpOnly && platform() === "linux" && options.port === 9224 && process.env.CONSOLE_MCP_DESKTOP_LOCAL !== "1") {
      if (!options.targetId || !/^[A-Fa-f0-9]{32}$/.test(options.targetId)) return result(e, f, correlationId, capability);
      const reply = await requestAgent(options.background ? "verify-background" : "verify", 16000, options.targetId, correlationId, options.signal);
      const verified = reply as unknown as VisibleSessionResult;
      const exactEndpoint = verified.evidence?.endpoint === e.endpoint && verified.evidence.targetId === options.targetId;
      const nativeReply = exactEndpoint && Array.isArray(verified.states) && typeof verified.reason === "string";
      if (nativeReply && site!==null && verified.evidence.userId === site.ownerUid && verified.evidence.profile===site.desktop.profileRoot &&
          (!verified.ok || (verified.visibility_verified && verified.user_interaction_ready) ||
            (options.background && verified.status === "BACKGROUND_TARGET_BOUND"))) {
        verified.correlationId = correlationId;
        if (verified.ok && options.expected && !sameVisibleRuntime(options.expected, verified.evidence)) return invalidate(verified, "TARGET_BELONGS_TO_ANOTHER_SESSION");
        return verified;
      }
      const reason = desktopAgentTransportFailures.has(verified.status) ? verified.status
        : verified.reason === "CHILD_TIMEOUT" ? "DESKTOP_AGENT_IPC_TIMEOUT"
        : verified.reason === "CHILD_EXIT_NONZERO" ? "DESKTOP_AGENT_SUBPROCESS_FAILED"
        : nativeReply && !verified.ok && verified.evidence.userId === null ? verified.reason
        : verified.evidence ? "DESKTOP_AGENT_IDENTITY_MISMATCH" : "DESKTOP_AGENT_INVALID_REPLY";
      let observation: VisibleSessionResult["cdp_observation"] = "UNAVAILABLE";
      if (!options.signal?.aborted) {
        try {
          const [version, targets] = await Promise.all([
            json(e.endpoint, "/json/version", options.signal), json(e.endpoint, "/json/list", options.signal),
          ]);
          const socket = new URL(version.webSocketDebuggerUrl);
          if (socket.protocol !== "ws:" || !["127.0.0.1", "localhost", "[::1]"].includes(socket.hostname) ||
              Number(socket.port) !== options.port || !Array.isArray(targets)) throw new Error("CDP observation invalid");
          const cdp = await visibleCdpCommand(socket.href, "Browser.getVersion", {}, false, options.signal);
          if (typeof cdp?.protocolVersion !== "string" || !cdp.protocolVersion) throw new Error("CDP version proof invalid");
          f.cdp = true;
          f.target = targets.filter(target => target.type === "page" && target.id === options.targetId).length === 1;
          observation = f.target ? "AVAILABLE" : "TARGET_STALE";
        } catch { /* Native evidence remains unknown. */ }
      }
      return { ...invalidate(result(e, f, correlationId, capability), reason), cdp_observation: observation };
    }
    if (!Number.isInteger(options.port) || options.port < 1024 || options.port > 65535) return result(e, f, correlationId, capability);
    const version = await json(e.endpoint, "/json/version"); f.cdp = true;
    const ws = new URL(version.webSocketDebuggerUrl); e.browserInstance = ws.pathname;
    if (options.expected && options.expected.browserInstance !== e.browserInstance) return { ...result(e, { ...f, target: false }, correlationId, capability), reason: "BROWSER_TARGET_STALE" };
    const targets = await json(e.endpoint, "/json/list");
    const candidates = targets.filter((t: any) => t.type === "page" && (!options.targetId || t.id === options.targetId));
    if (candidates.length !== 1) return { ...result(e, f, correlationId, capability), reason: candidates.length > 1 ? "AMBIGUOUS_VISIBLE_SESSIONS" : "BROWSER_TARGET_STALE" };
    // Advertised sockets must belong to this exact loopback endpoint, not a
    // second local service. The target list alone cannot establish ownership.
    const targetSocket = new URL(candidates[0].webSocketDebuggerUrl);
    if ([ws, targetSocket].some(socket => socket.protocol !== "ws:" ||
        !["127.0.0.1", "localhost", "[::1]"].includes(socket.hostname) || Number(socket.port) !== options.port)) throw new Error("CDP endpoint mismatch");
    e.targetId = candidates[0].id; f.target = true;
    const w = await visibleCdpCommand(ws.href, "Browser.getWindowForTarget", { targetId: e.targetId }); e.cdpWindowId = w.windowId;
    if (!Number.isSafeInteger(w.windowId)) throw new Error("CDP window identity unavailable");
    if (process.platform === "linux") await linuxEvidence(options.port, e, f, w.bounds, options.background === true, cdpOnly);
    if (process.platform === "win32") await windowsEvidence(options.port, e, f, w.bounds, cdpOnly || options.background === true, cdpOnly);
    if (process.platform === "win32" && f.process) {
      const processes = await visibleCdpCommand(ws.href, "SystemInfo.getProcessInfo");
      const browsers = processes.processInfo?.filter((p: any) => p.type === "browser") ?? [];
      if (browsers.length !== 1 || browsers[0].id !== e.browserPid) { f.process = false; f.window = false; }
    }
    if (!options.passiveObservation && !cdpOnly && !options.background && classifyVisibleSession(f) === null) {
      options.signal?.throwIfAborted();
      e.verificationStage = "PAGE_VISIBILITY_PROBE";
      const foreground = await visibleCdpCommand(candidates[0].webSocketDebuggerUrl, "Runtime.evaluate", {
        expression: "document.visibilityState === 'visible'", returnByValue: true,
      }, true, options.signal);
      const value = foreground.result?.value;
      e.verificationStage = value === true ? "NATIVE_REVALIDATION" : "PAGE_NOT_VISIBLE";
      if (typeof value === "boolean") f.pageVisible = value;
      else f.window = false;
      if (e.windowsDiagnostic) e.windowsDiagnostic.pageVisibility = typeof value === "boolean" ? value ? "visible" : "hidden" : "unavailable";
      // A foreground lease is sampled again after CDP; a focus/identity change cannot authorize interaction.
      if (process.platform === "win32" && f.pageVisible === true) {
        const before = { ...e }; const pageVisibility = e.windowsDiagnostic?.pageVisibility;
        await windowsEvidence(options.port, e, f, w.bounds);
        if (e.windowsDiagnostic) e.windowsDiagnostic.pageVisibility = pageVisibility;
        if (!sameVisibleRuntime(before, e) || before.windowId !== e.windowId) {
          f.window = false; f.sameWindow = false;
          if (e.windowsDiagnostic) { e.windowsDiagnostic.stage = "native-identity-changed"; e.windowsDiagnostic.reason = "VISIBILITY_UNKNOWN"; }
        }
      }
      e.verificationStage = "AUTHENTICATION_PROBE";
      const authentication = await visibleCdpCommand(candidates[0].webSocketDebuggerUrl, "Runtime.evaluate", {
        expression: `(() => {
          const visible=n=>{const r=n.getBoundingClientRect(),s=getComputedStyle(n);return r.width>0&&r.height>0&&s.visibility!=="hidden"&&s.visibility!=="collapse"&&s.display!=="none"&&s.opacity!=="0";};
          const any=s=>Array.from(document.querySelectorAll(s)).some(visible);
          if(any('iframe[src*="recaptcha" i][src*="bframe" i],iframe[title*="captcha challenge" i],[role="dialog"][aria-label*="captcha" i]'))return "CAPTCHA_UI_PRESENT";
          if(any('input[autocomplete="one-time-code"],input[name="otp" i],input[id="otp" i]'))return "MFA_UI_PRESENT";
          if(any('input[type="password"]'))return "LOGIN_UI_PRESENT";
          return "NOT_DETECTED";
        })()`, returnByValue: true,
      });
      const observation=authentication.result?.value;
      if (authentication.exceptionDetails || !["LOGIN_UI_PRESENT","MFA_UI_PRESENT","CAPTCHA_UI_PRESENT","NOT_DETECTED"].includes(observation)) {
        f.window = false; e.verificationStage = "AUTHENTICATION_PROBE_FAILED";
      } else {
        f.authenticationObservation=observation;
        e.verificationStage = f.window && f.sameWindow ? "AUTHENTICATION_PROBE_COMPLETED" : "NATIVE_VISIBILITY_NOT_VERIFIED";
      }
    }
    // Wayland remains explicitly unknown without compositor window evidence.
    // A remote Windows localhost route is never inferred from a Linux endpoint.
    if (process.platform === "win32" && classify(f) === null) {
      if (cdpOnly) {
        const before = { ...e };
        await windowsEvidence(options.port, e, f, w.bounds, true, true);
        if (!sameCdpRuntime(before, e)) f.process = false;
      }
      const finalVersion = await json(e.endpoint, "/json/version");
      const finalTargets = await json(e.endpoint, "/json/list");
      const finalTarget = finalTargets.filter((t: any) => t.id === e.targetId && t.type === "page");
      if (finalVersion.webSocketDebuggerUrl !== version.webSocketDebuggerUrl || finalTarget.length !== 1 ||
          finalTarget[0].webSocketDebuggerUrl !== candidates[0].webSocketDebuggerUrl) f.target = false;
      else {
        const finalWindow = await visibleCdpCommand(ws.href, "Browser.getWindowForTarget", { targetId: e.targetId });
        if (finalWindow.windowId !== e.cdpWindowId || !cdpOnly && ["left", "top", "width", "height", "windowState"].some(k => finalWindow.bounds[k] !== w.bounds[k])) {
          f.target = false; f.window = false; f.sameWindow = false;
        }
      }
    }
  } catch { f.process = false; f.window = false; f.sameWindow = false; e.verificationStage = e.verificationStage ? `${e.verificationStage}_FAILED` : "CDP_OR_NATIVE_VERIFICATION_FAILED"; /* fail closed */ }
  if(options.passiveObservation){
    const observed=classifyVisibleSession(f)===null&&Boolean(e.processStartedAt&&e.profile&&e.guiSessionId&&e.windowId);
    // Native active-window/geometry correlation is not active-tab proof.
    const observation=result(e,{...f,window:false,sameWindow:false},correlationId,capability);
    return {...observation,ok:false,status:observed?"PASSIVE_NATIVE_WINDOW_OBSERVED":"PASSIVE_NATIVE_OBSERVATION_UNAVAILABLE",
      reason:observed?"ACTIVE_TAB_NOT_VERIFIED":observation.reason,visibility_verified:false,user_interaction_ready:false,native_gui_ready:false};
  }
  const base = result(e, f, correlationId, capability);
  const verdict = !cdpOnly && options.background && base.ok ? { ...base, status: "BACKGROUND_TARGET_BOUND", states: base.states.filter(s => s !== "VISIBLE_WINDOW_VERIFIED" && s !== "USER_INTERACTION_READY"), native_gui_ready: false, visibility_verified: false, user_interaction_ready: false } : base;
  if (verdict.ok && (!e.processStartedAt || (!cdpOnly && (!e.profile || !e.guiSessionId)))) return invalidate(verdict, "VISIBILITY_UNKNOWN");
  if (verdict.ok && options.expected && !(cdpOnly ? sameCdpRuntime : sameVisibleRuntime)(options.expected, e)) return invalidate(verdict, "TARGET_BELONGS_TO_ANOTHER_SESSION");
  if (verdict.ok && options.expected &&
      (options.expected.targetId !== e.targetId ||
        options.expected.cdpWindowId !== e.cdpWindowId ||
        (!cdpOnly && options.expected.windowId !== e.windowId))) return invalidate(verdict, "VISIBLE_TARGET_IDENTITY_CHANGED");
  return verdict;
}
// Read-only candidate narrowing. CDP visibility is never authorization: each
// selected candidate still requires the complete native verifier. A page with
// unknown visibility stays a candidate for native verification; malformed socket
// identity still aborts the inventory.
export async function foregroundDiscoveryCandidates(targets: unknown[], port: number, signal: AbortSignal,
    probe: typeof visibleCdpCommand = visibleCdpCommand): Promise<string[]> {
  const pages = targets.filter((target: any) => target?.type === "page") as {id: string; webSocketDebuggerUrl: string}[];
  if (pages.length > 128 || new Set(pages.map(t => t.id)).size !== pages.length) throw Error("Invalid page inventory");
  const sockets = pages.map(t => {
    const socket = new URL(t.webSocketDebuggerUrl);
    if (!/^[A-Fa-f0-9]{32}$/.test(t.id) || socket.protocol !== "ws:" ||
        !["127.0.0.1", "localhost", "[::1]"].includes(socket.hostname) || Number(socket.port) !== port ||
        socket.pathname !== "/devtools/page/" + t.id || socket.username || socket.password || socket.search || socket.hash)
      throw Error("Invalid page socket");
    return socket.href;
  });
  const visible: string[] = [], unknown: string[] = [];
  for (let offset = 0; offset < sockets.length; offset += 8) {
    signal.throwIfAborted();
    const batch = await Promise.allSettled(sockets.slice(offset, offset + 8).map(async socket => probe(socket, "Runtime.evaluate",
      { expression: "document.visibilityState === 'visible'", returnByValue: true }, false, signal)));
    signal.throwIfAborted();
    batch.forEach((entry, i) => {
      const id = pages[offset + i].id;
      const reply = entry.status === "fulfilled" ? entry.value : null;
      if (!reply || reply.exceptionDetails || typeof reply.result?.value !== "boolean") unknown.push(id);
      else if (reply.result.value) visible.push(id);
    });
  }
  return [...visible, ...unknown];
}
export async function selectVisibleTarget(ports: number[], targetId?: string, correlationId?: string, background = false, capability?: BrowserCapability): Promise<VisibleSessionResult> {
  const probes: VisibleSessionResult[] = [];
  const correlation = correlationId ?? randomUUID();
  const mode = capability ?? (platform() === "win32" ? "cdp" : "native-gui");
  const controller = new AbortController();
  const signal = controller.signal;
  const unknown = (port?: number, id?: string): VisibleSessionResult => ({
    ok: false, status: "WEB_CDP_SESSION_UNAVAILABLE", reason: "SESSION_UNAVAILABLE", states: [],
    evidence: { host: hostname(), os: platform(), runtimeOwner: "console-mcp", endpoint: port === undefined ? "" : `http://127.0.0.1:${port}`,
      targetId: id ?? null, interactiveUser: null, userId: null, guiSessionId: null, browserPid: null,
      processStartedAt: null, profile: null, display: null, windowId: null, cdpWindowId: null, browserInstance: null, verifiedAt: null },
    capability: mode, correlationId: correlation, visibility_verified: false, user_interaction_ready: false, page_authentication_observation: "NOT_CHECKED",
  });
  let pending = unknown(ports[0], targetId);
  const scan = async () => {
    for (const port of new Set(ports)) {
      if (signal.aborted) return;
      pending = unknown(port, targetId);
      let ids = targetId ? [targetId] : [];
      if (!targetId) {
        try {
          const targets = await json(pending.evidence.endpoint, "/json/list", signal);
          if (platform() === "linux" && port === 9224 && mode === "native-gui" && !background) {
            try { ids = await foregroundDiscoveryCandidates(targets, port, signal); }
            catch {
              if (signal.aborted) return;
              probes.push(invalidate(pending, "VISIBILITY_UNKNOWN"));
              continue;
            }
            if (!ids.length) {
              probes.push(invalidate(pending, "PAGE_NOT_VISIBLE"));
              continue;
            }
          } else {
            ids = [...new Set<string>(targets.filter((target: any) => target.type === "page" && typeof target.id === "string").map((target: any) => target.id))];
          }
        } catch {
          if (signal.aborted) return;
          probes.push(pending);
          continue;
        }
      }
      for (const id of ids.length ? ids : [undefined]) {
        if (signal.aborted) return;
        pending = unknown(port, id);
        const probe = await inspectVisibleTarget({ port, targetId: id, correlationId: correlation, background, capability: mode, signal });
        if (signal.aborted) return;
        probes.push(probe);
      }
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<void>(resolve => {
    timer = setTimeout(() => { controller.abort(); resolve(); }, 20000);
  });
  try {
    await Promise.race([scan(), deadline]);
    const fallback = probes.find(probe => probe.states.includes("CDP_CONNECTED")) ?? probes[0] ?? pending;
    if (signal.aborted) {
      const expired = invalidate(pending, "VISIBLE_DISCOVERY_TIMEOUT");
      return withDiscoveryDiagnostic(expired, [...probes, expired]);
    }
    return withDiscoveryDiagnostic(resolveVisibleCandidates(probes, fallback, targetId), probes);
  } finally {
    clearTimeout(timer);
  }
}

function withDiscoveryDiagnostic(session: VisibleSessionResult, probes: VisibleSessionResult[]): VisibleSessionResult {
  const eligible = probes.filter(probe => probe.ok);
  return { ...session, discovery_diagnostic: {
    inspected_count: probes.length, eligible_count: eligible.length,
    distinct_window_ids: [...new Set(eligible.map(probe => probe.evidence.windowId))],
    distinct_cdp_window_ids: [...new Set(eligible.map(probe => probe.evidence.cdpWindowId))],
    candidates: probes.map(probe => ({ target_id: probe.evidence.targetId, endpoint: probe.evidence.endpoint,
      window_id: probe.evidence.windowId, cdp_window_id: probe.evidence.cdpWindowId,
      verified_at: probe.evidence.verifiedAt, accepted: probe.ok, reason: probe.reason })),
  } };
}

// A scan is a sequence of native observations, not an atomic desktop snapshot.
export function resolveVisibleCandidates(probes: VisibleSessionResult[], fallback: VisibleSessionResult, targetId?: string): VisibleSessionResult {
  const eligible = probes.filter(p => p.ok);
  if (eligible.length === 1) return eligible[0];
  const first = eligible[0];
  if (!targetId && first?.evidence.windowId && eligible.every(candidate =>
      candidate.evidence.windowId === first.evidence.windowId &&
      candidate.evidence.cdpWindowId === first.evidence.cdpWindowId &&
      sameVisibleRuntime(candidate.evidence, first.evidence))) return first;
  if (eligible.length > 1) {
    // Linux proofs require _NET_ACTIVE_WINDOW. Different foreground windows in
    // one runtime therefore came from changing snapshots, not simultaneous sessions.
    const changed = !targetId && first.evidence.os === "linux" &&
      eligible.every(candidate => sameVisibleRuntime(candidate.evidence, first.evidence)) &&
      new Set(eligible.map(candidate => candidate.evidence.windowId)).size > 1;
    return withDiscoveryDiagnostic({ ...invalidate(fallback, changed ? "VISIBLE_DISCOVERY_CHANGED" : "AMBIGUOUS_VISIBLE_SESSIONS"),
      resolution_candidates: eligible.map(({ reason, evidence }) => ({ reason, evidence })),
    }, probes);
  }
  return fallback;
}
