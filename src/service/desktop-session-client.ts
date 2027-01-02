import { desktopSite } from "../Policy/LinuxSiteConfig.js";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";

export type DesktopAgentStatus = {
  ok: boolean;
  status: string;
  desktopEligible: boolean;
  visibilityVerified: false;
  userInteractionReady: false;
};

export const desktopAgentTransportFailures = new Set([
  "DESKTOP_AGENT_SOCKET_MISSING", "DESKTOP_AGENT_SOCKET_PERMISSION_DENIED", "DESKTOP_AGENT_CONNECTION_REFUSED",
  "DESKTOP_AGENT_IPC_TIMEOUT", "DESKTOP_AGENT_IPC_FAILED", "DESKTOP_AGENT_INVALID_REPLY",
  "DESKTOP_AGENT_PEER_MISMATCH", "DESKTOP_AGENT_CORRELATION_MISMATCH", "DESKTOP_AGENT_SUBPROCESS_FAILED",
  "DESKTOP_AGENT_IDENTITY_MISMATCH",
]);

type DesktopAgentOperation = "status" | "verify" | "verify-background" | "focus";

export async function requestDesktopSessionAgent(operation: DesktopAgentOperation, timeoutMs: number, targetId?: string, requestId: string = randomUUID(), signal?: AbortSignal): Promise<Record<string, unknown>> {
  const failure = (status: string) => ({ ok: false, status, requestId });
  if (!desktopSite()) return failure("DESKTOP_AGENT_NOT_CONFIGURED");
  try {
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile("/usr/bin/python3", [fileURLToPath(new URL("../../ops/ubuntu/script/desktop-agent-client.py", import.meta.url))],
        { timeout: timeoutMs, maxBuffer: 65536, signal }, (error, output) => {
          if (error) reject(error);
          else resolve(output);
        });
      child.stdin?.on("error", reject);
      child.stdin?.end(JSON.stringify({ version: 1, operation, requestId, targetId, budgetMs: Math.min(15000, Math.max(100, timeoutMs - 100)) }));
    });
    let body;
    try { body = JSON.parse(stdout); } catch { return failure("DESKTOP_AGENT_INVALID_REPLY"); }
    if (!body || typeof body !== "object" || Array.isArray(body) || typeof body.ok !== "boolean" || typeof body.status !== "string") {
      return failure("DESKTOP_AGENT_INVALID_REPLY");
    }
    if (body.requestId !== requestId) return failure("DESKTOP_AGENT_CORRELATION_MISMATCH");
    return body;
  } catch (error) {
    if (signal?.aborted || (error as { killed?: boolean }).killed) return failure("DESKTOP_AGENT_IPC_TIMEOUT");
    return failure("DESKTOP_AGENT_SUBPROCESS_FAILED");
  }
}

/** Status-only IPC never proves GUI visibility. */
export async function inspectDesktopSessionAgent(uid: number, timeoutMs = 8000): Promise<DesktopAgentStatus> {
  const site=desktopSite();
  const body = !site ? {status:"DESKTOP_AGENT_NOT_CONFIGURED",ok:false} : uid !== site.ownerUid ? {status: "DESKTOP_AGENT_INVALID_UID", ok: false} : !Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 15000 ? {status: "DESKTOP_AGENT_INVALID_TIMEOUT", ok: false} : await requestDesktopSessionAgent("status", timeoutMs);
  const status = String(body.status);
  const eligible = body.ok === true && status === "DESKTOP_SESSION_ELIGIBLE";
  return { ok: eligible, status, desktopEligible: eligible, visibilityVerified: false, userInteractionReady: false };
}
type PassiveRequest={version:2;operation:"observe-passive";requestId:string;targetId:string;budgetMs:number};
type PassiveTransport=(request:PassiveRequest,timeout:number)=>Promise<unknown>;
function passiveDenied(reason:string){return {ok:false,status:"PASSIVE_NATIVE_OBSERVATION_UNAVAILABLE",reason,visibility_verified:false,user_interaction_ready:false,execution_authorized:false};}
async function passiveTransport(request:PassiveRequest,timeout:number):Promise<unknown>{
  if(!desktopSite()) throw new Error("DESKTOP_AGENT_NOT_CONFIGURED");
  const {execFile}=await import("node:child_process");
  const {fileURLToPath}=await import("node:url");
  return new Promise((resolve,reject)=>{
    const child=execFile("/usr/bin/python3",[fileURLToPath(new URL("../../ops/ubuntu/script/desktop-agent-client.py",import.meta.url))],
      {timeout,maxBuffer:65536},(error,stdout)=>{
        if(error)return reject(error);
        try{resolve(JSON.parse(stdout));}catch(e){reject(e);}
      });
    child.stdin?.on("error",()=>reject(new Error("PASSIVE_IPC_INPUT_FAILED")));
    child.stdin?.end(JSON.stringify(request));
  });
}
export async function inspectDesktopPassiveTarget(targetId:string,budget:number,transport:PassiveTransport=passiveTransport){
  if(process.platform!=="linux")return passiveDenied("PLATFORM_UNSUPPORTED");
  if(!/^[A-Fa-f0-9]{32}$/.test(targetId))return passiveDenied("TARGET_INVALID");
  if(!Number.isFinite(budget)||budget<150)return passiveDenied("DEADLINE_EXHAUSTED");
  const timeout=Math.min(10000,Math.floor(budget)),deadline=performance.now()+timeout;
  const {randomUUID}=await import("node:crypto");
  const request:PassiveRequest={version:2,operation:"observe-passive",requestId:randomUUID(),targetId,budgetMs:Math.floor(deadline-performance.now())-25};
  if(request.budgetMs<100)return passiveDenied("DEADLINE_EXHAUSTED");
  let timer:ReturnType<typeof setTimeout>|undefined;
  try{
    const result=await Promise.race([transport(request,Math.max(1,Math.floor(deadline-performance.now()))),
      new Promise<null>(resolve=>{timer=setTimeout(()=>resolve(null),Math.max(1,deadline-performance.now()));})]);
    if(performance.now()>=deadline||result===null)return passiveDenied("DEADLINE_EXHAUSTED");
    if(typeof result!=="object"||Array.isArray(result))return passiveDenied("INVALID_REPLY");
    const r=result as Record<string,unknown>;
    if(r.requestId!==request.requestId)return passiveDenied("CORRELATION_MISMATCH");
    if(r.ok!==true||r.status!=="PASSIVE_NATIVE_WINDOW_OBSERVED"||r.target_id!==targetId||r.native_window_observed!==true||
       r.visibility_verified!==false||r.user_interaction_ready!==false||r.execution_authorized!==false)return passiveDenied("NATIVE_OBSERVATION_UNVERIFIED");
    return {ok:true,status:"PASSIVE_NATIVE_WINDOW_OBSERVED",target_id:targetId,native_window_observed:true,visibility_verified:false,user_interaction_ready:false,execution_authorized:false};
  }catch{return passiveDenied("IPC_OR_PROTOCOL_UNAVAILABLE");}
  finally{if(timer!==undefined)clearTimeout(timer);}
}
