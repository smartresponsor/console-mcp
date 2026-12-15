import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ConsoleAuthConfig } from "../Security/Auth/ConsoleAuth.js";
import { buildConsoleMutationToolRegistration, buildConsoleToolRegistration, textResult } from "./common.js";
import { assertConsoleToolCatalogContains } from "./catalog.js";
import { inspectVisibleTarget, type VisibleSessionResult } from "../service/visible-browser-session.js";

const windowId = z.string().regex(/^0x[0-9a-fA-F]{1,16}$/);
const targetId = z.string().regex(/^[A-Fa-f0-9]{32}$/);
const empty = z.object({}).strict();
const specific = z.object({ windowId }).strict();
const mutation = z.object({ windowId, approved: z.literal(true) }).strict();
const names = ["read_.window.inventory", "read_.window.inspect", "read_.window.inspect.focus", "read_.window.target.verify", "write.window.activate", "write.window.arrange.all"] as const;
type Operation = "window-inventory" | "window-inspect" | "window-inspect-focus" | "window-activate";

async function requestDesktop(operation: Operation, selected?: string): Promise<Record<string, unknown>> {
  if (process.platform === "win32") {
    try {
      const script = fileURLToPath(new URL("../../tool/visible-browser-native-windows.ps1", import.meta.url));
      const stdout = await new Promise<string>((resolve, reject) => execFile("powershell.exe",
        ["-NoProfile", "-NonInteractive", "-File", script, "-Operation", operation, ...(selected ? ["-WindowId", selected] : []), ...(operation === "window-activate" ? ["-Approved"] : [])],
        { timeout: 16000, maxBuffer: 1024 * 1024 }, (error, output) => error ? reject(error) : resolve(output)));
      const reply = JSON.parse(stdout);
      if (!reply || typeof reply !== "object" || Array.isArray(reply) || typeof reply.ok !== "boolean") throw new Error("Invalid native reply");
      return { ...reply, visibility_verified: false, user_interaction_ready: false };
    } catch { return { ok: false, status: "WINDOW_AGENT_UNAVAILABLE", visibility_verified: false }; }
  }
  if (process.platform !== "linux") return { ok: false, status: "WINDOW_PLATFORM_UNSUPPORTED" };
  const body = { version: 1, operation, requestId: randomUUID(), ...(selected ? { windowId: selected } : {}) };
  const script = fileURLToPath(new URL("../../ops/ubuntu/script/desktop-agent-client.py", import.meta.url));
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile("/usr/bin/python3", [script], { timeout: 16000, maxBuffer: 65536 },
        (error, output) => error ? reject(error) : resolve(output));
      child.stdin?.end(JSON.stringify(body));
    });
    const result: unknown = JSON.parse(stdout);
    if (!result || typeof result !== "object" || Array.isArray(result)) throw new Error("Invalid reply");
    const reply = result as Record<string, unknown>;
    if (reply.requestId !== body.requestId) throw new Error("Mismatched request");
    delete reply.requestId;
    return reply;
  } catch {
    return { ok: false, status: "WINDOW_AGENT_UNAVAILABLE", visibility_verified: false };
  }
}

async function arrangeWindows(apply:boolean,selected?:string[]):Promise<Record<string,unknown>>{
  if(process.platform!=="win32")return {ok:false,status:"WINDOW_PLATFORM_UNSUPPORTED"};
  const script=fileURLToPath(new URL("../../tool/window-arrange-all.ps1",import.meta.url));
  try{
    const stdout=await new Promise<string>((resolve,reject)=>execFile("powershell.exe",["-NoProfile","-NonInteractive","-File",script,...(apply?["-Apply"]:[]),...(selected?.length?["-WindowIds",selected.join(",")]:[])],{timeout:30000,maxBuffer:65536},(error,out)=>error?reject(error):resolve(out)));
    const reply=JSON.parse(stdout);
    if(!reply || typeof reply!=="object" || Array.isArray(reply) || typeof reply.ok!=="boolean")throw new Error('Invalid native arrangement reply');
    return {...reply,visibility_verified:false,user_interaction_ready:false};
  }catch{return {ok:false,status:"WINDOW_ARRANGEMENT_FAILED"};}
}
// Reuse the existing Windows native admission, never the default CDP-only
// capability. No window activation, tab selection or keyboard/mouse input.
export async function verifyWindowsDesktopTarget(id: string, inspect: typeof inspectVisibleTarget = inspectVisibleTarget): Promise<Record<string, unknown>> {
  const denied = { ok:false, status:"DESKTOP_VERIFY_UNAVAILABLE", visibility_verified:false, user_interaction_ready:false, native_gui_ready:false };
  if(!/^[A-Fa-f0-9]{32}$/.test(id))return denied;
  try {
    const proof: VisibleSessionResult = await inspect({port:9223,targetId:id,background:false,capability:"native-gui"});
    const e=proof.evidence;
    if(proof.ok!==true)return {...proof,ok:false,visibility_verified:false,user_interaction_ready:false,native_gui_ready:false};
    if(proof.status!=="VISIBLE_TARGET_BOUND"||proof.capability!=="native-gui"||proof.native_gui_ready!==true||
       proof.visibility_verified!==true||proof.user_interaction_ready!==true||proof.cdp_ready!==true||
       e?.os!=="win32"||e.endpoint!=="http://127.0.0.1:9223"||e.targetId!==id||
       !e.userId||!e.guiSessionId||!e.browserPid||!e.windowId||!e.browserInstance||!e.processStartedAt||!e.verifiedAt)
      return {...denied,status:"DESKTOP_VERIFY_IDENTITY_MISMATCH"};
    return proof;
  }catch{return denied;}
}
export async function verifyDesktopTarget(id: string): Promise<Record<string, unknown>> {
  const denied = { ok: false, status: "DESKTOP_VERIFY_UNAVAILABLE", visibility_verified: false, user_interaction_ready: false };
  if (process.platform === "win32") return verifyWindowsDesktopTarget(id);
  if (process.platform !== "linux") return { ...denied, status: "DESKTOP_VERIFY_UNSUPPORTED" };
  const body = { version: 1, operation: "verify", requestId: randomUUID(), targetId: id };
  const script = fileURLToPath(new URL("../../ops/ubuntu/script/desktop-agent-client.py", import.meta.url));
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile("/usr/bin/python3", [script], { timeout: 16000, maxBuffer: 65536 },
        (error, output) => error ? reject(error) : resolve(output));
      child.stdin?.end(JSON.stringify(body));
    });
    const reply: unknown = JSON.parse(stdout);
    if (!reply || typeof reply !== "object" || Array.isArray(reply)) return denied;
    const proof = reply as Record<string, unknown>;
    if (proof.requestId !== body.requestId || typeof proof.ok !== "boolean") return denied;
    delete proof.requestId;
    if (proof.ok !== true || proof.visibility_verified !== true || proof.user_interaction_ready !== true)
      return { ...proof, ok: false, visibility_verified: false, user_interaction_ready: false };
    return proof;
  } catch { return denied; }
}
export function registerWindowTools(server: McpServer, auth: ConsoleAuthConfig): void {
  assertConsoleToolCatalogContains(names);
  server.registerTool("read_.window.target.verify", {
    description: "Read-only native foreground admission for an exact supervised browser target on Linux or Windows. No activation or input.",
    inputSchema: z.object({ targetId }).strict(), ...buildConsoleToolRegistration(auth),
  }, async ({ targetId }) => textResult(await verifyDesktopTarget(targetId)));
  server.registerTool("write.window.arrange.all",{
    description:"Tile up to 32 owned visible Windows windows, optionally selected by exact IDs. Defaults to dry-run; apply requires approval. No tab activation or input injection.",
    inputSchema:z.object({approved:z.boolean().default(false),windowIds:z.array(windowId).min(1).max(32).optional()}).strict(),...buildConsoleMutationToolRegistration(auth),
  },async({approved,windowIds})=>textResult(await arrangeWindows(approved,windowIds)));
  server.registerTool("read_.window.inventory", {
    description: "List native GUI windows with hexadecimal OS window ID, process, geometry and visibility. Does not require a browser target to be visible.",
    inputSchema: empty, ...buildConsoleToolRegistration(auth),
  }, async () => textResult(await requestDesktop("window-inventory")));
  server.registerTool("read_.window.inspect", {
    description: "Inspect native OS window properties for an exact hexadecimal OS window ID.",
    inputSchema: specific, ...buildConsoleToolRegistration(auth),
  }, async ({ windowId }) => textResult(await requestDesktop("window-inspect", windowId)));
  server.registerTool("read_.window.inspect.focus", {
    description: "Inspect native foreground window and keyboard input focus as separate IDs.",
    inputSchema: empty, ...buildConsoleToolRegistration(auth),
  }, async () => textResult(await requestDesktop("window-inspect-focus")));
  server.registerTool("write.window.activate", {
    description: "Request activation of an exact visible native Window ID and verify the resulting active window. No mouse or keyboard injection.",
    inputSchema: mutation, ...buildConsoleMutationToolRegistration(auth),
  }, async ({ windowId }) => textResult(await requestDesktop("window-activate", windowId)));
}
