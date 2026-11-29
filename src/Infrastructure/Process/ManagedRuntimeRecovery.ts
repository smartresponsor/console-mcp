import { lstat, open, type FileHandle } from "node:fs/promises";
import { createConnection } from "node:net";

/** Workspace PID metadata is an observation, never termination authority. */
export async function inspectManagedRuntimeMarker(statePath:string):Promise<"absent"|"present"|"unknown"> {
  try { await lstat(statePath); return "present"; }
  catch(e) { return (e as NodeJS.ErrnoException).code==="ENOENT"?"absent":"unknown"; }
}
export async function stopWithoutNativeOwnership(statePath:string):Promise<Record<string,unknown>> {
  const marker=await inspectManagedRuntimeMarker(statePath);
  return {ok:marker==="absent",stopped:false,termination_confirmed:false,
    ownership_verified:false,marker,statePath,
    status:marker==="absent"?"MANAGED_STATE_NOT_FOUND":"MANAGED_STOP_OWNERSHIP_RECOVERY_REQUIRED",
    recovery_required:marker!=="absent",automatic_retry_allowed:false};
}
/** A refused TCP connection is only a preflight observation, not a port lease. */
export async function observeRuntimePort(host:string,port:number,timeoutMs=1500):Promise<"refused"|"occupied"|"unknown"> {
  if(!["localhost","127.0.0.1","::1"].includes(host)||!Number.isInteger(port)||port<1||port>65535)return "unknown";
  return new Promise(resolve=>{
    let done=false;
    const socket=createConnection({host,port});
    const timer=setTimeout(()=>finish("unknown"),timeoutMs);
    function finish(value:"refused"|"occupied"|"unknown"){
      if(done)return;done=true;clearTimeout(timer);socket.destroy();resolve(value);
    }
    socket.once("connect",()=>finish("occupied"));
    socket.once("error",e=>finish((e as NodeJS.ErrnoException).code==="ECONNREFUSED"?"refused":"unknown"));
    socket.once("close",()=>finish("unknown"));
  });
}
export async function runtimeStartHold(statePath:string,host:string,port:number):Promise<Record<string,unknown>|null> {
  const marker=await inspectManagedRuntimeMarker(statePath);
  if(marker!=="absent")return {ok:false,status:"MANAGED_STATE_RECOVERY_REQUIRED",marker,statePath,recovery_required:true,ownership_verified:false,automatic_retry_allowed:false};
  const portObservation=await observeRuntimePort(host,port);
  if(portObservation!=="refused")return {ok:false,status:"MANAGED_PORT_NOT_PROVEN_FREE",portObservation,ownership_verified:false,automatic_retry_allowed:false};
  return null;
}
/** Reserve only an absent marker; concurrent starts cannot overwrite it.
 * A failed/partial start intentionally leaves a recovery marker.
 * No persisted marker confers permission to signal a process. */
export async function reserveManagedRuntimeStart(statePath:string):Promise<FileHandle> {
  const fd=await open(statePath,"wx",0o600);
  try { await fd.writeFile('{"status":"MANAGED_START_PENDING","ownership_verified":false}\n');await fd.sync();return fd; }
  catch(e){await fd.close();throw e;}
}
export async function recordManagedRuntimeObservation(fd:FileHandle,state:Record<string,unknown>):Promise<void>{
  const data=Buffer.from(JSON.stringify({...state,ownership_verified:false},null,2)+"\n");
  await fd.truncate(0);
  const written=await fd.write(data,0,data.length,0);
  if(written.bytesWritten!==data.length)throw new Error("MANAGED_STATE_WRITE_INCOMPLETE");
  await fd.sync();
}
