import { desktopSite } from "../Policy/LinuxSiteConfig.js";
import { resolveWebFailureReason } from "../Consumer/Web/WebFailureReason.js";
/** Native GNOME/X11 focus for an exact authenticated visible Edge target. */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { inspectVisibleTarget, visibleCdpCommand } from "../service/visible-browser-session.js";
const run = promisify(execFile);
const site=desktopSite();
const id = process.argv[2];
if (!/^[a-f0-9]{32}$/i.test(id ?? "") || (!site || process.getuid?.() !== site.ownerUid || process.geteuid?.() !== site.ownerUid) || process.env.CONSOLE_MCP_DESKTOP_LOCAL !== "1") process.exit(64);
const deny = (reason: string) => ({ ok: false, status: resolveWebFailureReason({ reason }).reasonCode, reason, visibility_verified: false, user_interaction_ready: false, mutation_attempted: false });
const cmd = async (name: string, args: string[]) => (await run(name, args, { timeout: 2500, maxBuffer: 65536 })).stdout;
try {
  const proof = await inspectVisibleTarget({ port: 9224, capability: "native-gui", targetId: id, background: true });
  if (!proof.ok || proof.evidence.userId !== site?.ownerUid || proof.evidence.profile !== site?.desktop.profileRoot || proof.evidence.display !== process.env.DISPLAY || !proof.evidence.browserPid) {
    console.log(JSON.stringify(deny(proof.reason ?? "UNVERIFIED_BROWSER"))); process.exit(0);
  }
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- Fixed loopback CDP endpoint; no user-controlled URL or remote transport.
  const version = await (await fetch("http://127.0.0.1:9224/json/version", { signal: AbortSignal.timeout(2000) })).json() as {webSocketDebuggerUrl: string};
  if (new URL(version.webSocketDebuggerUrl).pathname !== proof.evidence.browserInstance) throw new Error("BROWSER_INSTANCE_CHANGED");
  const root = await cmd("xprop", ["-root", "_NET_CLIENT_LIST"]);
  const ids = root.match(/0x[0-9a-f]+/gi) ?? [];
  const windows: string[] = []; let ownerWindowCount = 0;
  for (const window of ids) {
    const props = await cmd("xprop", ["-id", window, "_NET_WM_PID", "_NET_WM_STATE"]);
    if (Number(props.match(/_NET_WM_PID.*= (\d+)/)?.[1]) !== proof.evidence.browserPid) continue;
    ownerWindowCount++;
    if (/_NET_WM_STATE_HIDDEN/.test(props)) continue;
    if (/Map State: IsViewable/.test(await cmd("xwininfo", ["-id", window]))) windows.push(window);
  }
  if (ownerWindowCount !== 1 || windows.length !== 1) { console.log(JSON.stringify(deny("AMBIGUOUS_NATIVE_WINDOWS"))); process.exit(0); }
  // The exact target and the one owner-PID window have to survive a fresh identity proof.
  const fresh = await inspectVisibleTarget({ port: 9224, capability: "native-gui", targetId: id, background: true, expected: proof.evidence });
  if (!fresh.ok || fresh.evidence.cdpWindowId !== proof.evidence.cdpWindowId) throw new Error("TARGET_IDENTITY_CHANGED");
  const owner = await cmd("xprop", ["-id", windows[0], "_NET_WM_PID", "_NET_WM_STATE"]);
  if (Number(owner.match(/_NET_WM_PID.*= (\d+)/)?.[1]) !== proof.evidence.browserPid || /_NET_WM_STATE_HIDDEN/.test(owner)) throw new Error("WINDOW_IDENTITY_CHANGED");
  await cmd("/usr/bin/python3", [site!.deploymentRoot+"/ops/ubuntu/script/native-window-activate.py", windows[0]]);
  // nosemgrep: typescript.react.security.react-insecure-request.react-insecure-request -- Fixed loopback CDP endpoint; no user-controlled URL or remote transport.
  const targets = await (await fetch("http://127.0.0.1:9224/json/list", { signal: AbortSignal.timeout(2000) })).json() as Array<{id:string;type?:string;webSocketDebuggerUrl?:string}>;
  const matches = targets.filter((t: {id: string; type?: string}) => t.id === id && t.type === "page");
  const target = matches.length === 1 ? matches[0] : undefined;
  if (!target?.webSocketDebuggerUrl) throw new Error("TARGET_STALE");
  const targetSocket = new URL(target.webSocketDebuggerUrl);
  if (targetSocket.protocol !== "ws:" || targetSocket.hostname !== "127.0.0.1" || targetSocket.port !== "9224" || targetSocket.pathname !== "/devtools/page/" + id || targetSocket.search || targetSocket.hash || targetSocket.username || targetSocket.password) throw new Error("TARGET_SOCKET_CHANGED");
  await visibleCdpCommand(targetSocket.href, "Page.bringToFront");
  const verified = await inspectVisibleTarget({ port: 9224, capability: "native-gui", targetId: id, expected: { ...proof.evidence, windowId: windows[0] } });
  console.log(JSON.stringify(verified));
} catch { console.log(JSON.stringify(deny("NATIVE_FOCUS_UNVERIFIED"))); }
