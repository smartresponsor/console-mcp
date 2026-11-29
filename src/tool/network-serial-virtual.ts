/** Hardware-independent, fixed-profile, bounded virtual serial acceptance harness.
 * No COM/TTY open, subprocess, or DTR/RTS signaling is implemented here. */
import { Readable } from "node:stream";
import { OfflineSerialLeaseCoordinator } from "./network-serial-session-lease.js";
const DEVICE = "virtual-serial-fixture";
const leases = new OfflineSerialLeaseCoordinator();
type Request = {deviceId:string; profile:string; baudRate:number; authorized:true; dtr:false; rts:false};
type Result = {ok:boolean;status:string;deviceId?:string;output?:string;bytesRead?:number};
function allowed(value:unknown): value is Request {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const x=value as Record<string,unknown>;
  const keys=Object.keys(x);
  return keys.length===6 && keys.every(k=>["deviceId","profile","baudRate","authorized","dtr","rts"].includes(k)) &&
    x.deviceId===DEVICE && x.profile==="status-only" && (x.baudRate===9600 || x.baudRate===115200) &&
    x.authorized===true && x.dtr===false && x.rts===false;
}
export async function inspectVirtualSerial(
  request:unknown, factory:()=>Readable,
  options:{timeoutMs?:number; maxBytes?:number; signal?:AbortSignal}={}
):Promise<Result> {
  if (!allowed(request)) return {ok:false,status:"SERIAL_REQUEST_DENIED"};
  const timeoutMs=options.timeoutMs ?? 2000;
  const maxBytes=options.maxBytes ?? 4096;
  if (!Number.isInteger(timeoutMs) || timeoutMs<1 || timeoutMs>5000 ||
      !Number.isInteger(maxBytes) || maxBytes<1 || maxBytes>4096)
    return {ok:false,status:"SERIAL_LIMITS_INVALID"};
  if (options.signal?.aborted) return {ok:false,status:"SERIAL_CANCELLED"};
  const lease=await leases.run(request.deviceId,async signal=>{
    if(signal.aborted)throw Error("cancelled");
    const stream=factory();
    if(!(stream instanceof Readable))return {ok:false,status:"SERIAL_FIXTURE_INVALID"} as Result;
    // The task retains the lease until iteration AND stream teardown settle.
    // Returning promptly to the caller is not evidence of resource release.
    let streamFailed=false;
    const onError=()=>{streamFailed=true;};
    stream.on("error",onError);
    const closed=new Promise<void>(resolve=>{
      if(stream.closed)resolve();
      else stream.once("close",resolve);
    });
    const interrupt=()=>stream.destroy(new Error("SERIAL_INTERRUPTED"));
    signal.addEventListener("abort",interrupt,{once:true});
    let result:Result={ok:false,status:"SERIAL_FIXTURE_FAILED"};
    try {
      if(signal.aborted)interrupt();
      let count=0;
      const chunks:Buffer[]=[];
      for await(const chunk of stream){
        if(signal.aborted)throw Error("cancelled");
        const buf=Buffer.isBuffer(chunk)?Buffer.from(chunk):Buffer.from(String(chunk),"utf8");
        count+=buf.length;
        if(count>maxBytes){result={ok:false,status:"SERIAL_OUTPUT_LIMIT_EXCEEDED"};break;}
        chunks.push(buf);
      }
      if(result.status!=="SERIAL_OUTPUT_LIMIT_EXCEEDED"&&!signal.aborted&&!streamFailed){
        const content=Buffer.concat(chunks,count).toString("utf8")
          .replace(/\b(password|token|api[_-]?key|secret)\s*[:=]\s*[^\s,;]+/gi,"$1=[REDACTED]");
        result={ok:true,status:"SERIAL_VIRTUAL_READ_OK",deviceId:request.deviceId,output:content,bytesRead:count};
      }
    } catch { result={ok:false,status:"SERIAL_FIXTURE_FAILED"}; }
    finally {
      signal.removeEventListener("abort",interrupt);
      stream.destroy();
      await closed;
      stream.removeListener("error",onError);
    }
    if(result.status==="SERIAL_OUTPUT_LIMIT_EXCEEDED")return result;
    return signal.aborted||streamFailed?{ok:false,status:"SERIAL_FIXTURE_FAILED"} as Result:result;
  },{timeoutMs,signal:options.signal});
  if(lease.ok)return lease.value;
  const status=lease.status==="SERIAL_LEASE_BUSY"?"SERIAL_DEVICE_BUSY":
    lease.status==="SERIAL_LEASE_TIMEOUT"?"SERIAL_TIMEOUT":
    lease.status==="SERIAL_LEASE_CANCELLED"?"SERIAL_CANCELLED":"SERIAL_FIXTURE_FAILED";
  return {ok:false,status};
}
