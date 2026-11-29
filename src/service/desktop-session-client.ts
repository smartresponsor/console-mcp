
export type DesktopAgentStatus = {
  ok: boolean;
  status: string;
  desktopEligible: boolean;
  visibilityVerified: false;
  userInteractionReady: false;
};

/**
 * Status-only IPC probe. Transport reachability never proves GUI visibility.
 * The system-service caller must have independently authorized socket access.
 */
export async function inspectDesktopSessionAgent(uid: number, timeoutMs = 1000): Promise<DesktopAgentStatus> {
  const unavailable = (status: string): DesktopAgentStatus => ({
    ok: false, status, desktopEligible: false,
    visibilityVerified: false, userInteractionReady: false,
  });
  if (!Number.isSafeInteger(uid) || uid <= 0 || uid > 2147483647) return unavailable("DESKTOP_AGENT_INVALID_UID");
  if (!Number.isInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 3000) return unavailable("DESKTOP_AGENT_INVALID_TIMEOUT");

  try {
    const { execFile } = await import("node:child_process");
    const { fileURLToPath } = await import("node:url");
    const { randomUUID } = await import("node:crypto");
    if (uid !== 1000) return unavailable("DESKTOP_AGENT_INVALID_UID");
    const stdout = await new Promise<string>((resolve, reject) => {
      const child = execFile("/usr/bin/python3", [fileURLToPath(new URL("../../ops/ubuntu/script/desktop-agent-client.py", import.meta.url))],
        { timeout: timeoutMs, maxBuffer: 65536 }, (error, output) => error ? reject(error) : resolve(output));
      child.stdin?.end(JSON.stringify({ version: 1, operation: "status", requestId: randomUUID() }));
    });
    const body = JSON.parse(stdout);
    const eligible = body.ok === true && body.status === "DESKTOP_SESSION_ELIGIBLE";
    return { ok: eligible, status: body.status, desktopEligible: eligible, visibilityVerified: false, userInteractionReady: false };
  } catch { return unavailable("DESKTOP_AGENT_UNAVAILABLE"); }
}

type PassiveRequest={version:2;operation:"observe-passive";requestId:string;targetId:string;budgetMs:number};
type PassiveTransport=(request:PassiveRequest,timeout:number)=>Promise<unknown>;
function passiveDenied(reason:string){return {ok:false,status:"PASSIVE_NATIVE_OBSERVATION_UNAVAILABLE",reason,visibility_verified:false,user_interaction_ready:false,execution_authorized:false};}
async function passiveTransport(request:PassiveRequest,timeout:number):Promise<unknown>{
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
