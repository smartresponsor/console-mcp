import {readFile,readlink} from "node:fs/promises";

export type ProcessIdentity = {platform:"linux";pid:number;bootId:string;pidNamespace:string;startTicks:string};
export type ProcessObservation = "alive"|"exited"|"absent"|"reused"|"unknown";
const validPid=(pid:number)=>Number.isSafeInteger(pid)&&pid>0;
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context(){
  const bootId=(await readFile("/proc/sys/kernel/random/boot_id","utf8")).trim();
  const pidNamespace=await readlink("/proc/self/ns/pid");
  if(!uuid.test(bootId)||!/^pid:\[\d+\]$/.test(pidNamespace))throw new Error("PROCESS_CONTEXT_UNVERIFIED");
  return {bootId,pidNamespace};
}
async function snapshot(pid:number){
  const text=await readFile("/proc/"+pid+"/stat","utf8");
  const end=text.lastIndexOf(")");
  if(end<0||!text.startsWith(String(pid)+" ("))throw new Error("PROCESS_STAT_INVALID");
  const fields=text.slice(end+2).trim().split(/\s+/);
  if(!/^[A-Za-z]$/.test(fields[0]??"")||!/^\d+$/.test(fields[19]??""))throw new Error("PROCESS_STAT_INVALID");
  return {startTicks:fields[19],state:fields[0]};
}
export async function captureProcessIdentity(pid:number):Promise<ProcessIdentity|null>{
  if(process.platform!=="linux"||!validPid(pid))return null;
  try{
    const first=await context(),s=await snapshot(pid),last=await context();
    if(first.bootId!==last.bootId||first.pidNamespace!==last.pidNamespace||["Z","X","x"].includes(s.state))return null;
    return {platform:"linux",pid,...first,startTicks:s.startTicks};
  }catch{return null;}
}
export function classifyProcessSnapshot(identity:ProcessIdentity,ctx:{bootId:string;pidNamespace:string},snapshot:{startTicks:string;state:string}|null):ProcessObservation{
  if(ctx.bootId!==identity.bootId||ctx.pidNamespace!==identity.pidNamespace)return "unknown";
  if(snapshot===null)return "absent";
  if(snapshot.startTicks!==identity.startTicks)return "reused";
  return ["Z","X","x"].includes(snapshot.state)?"exited":"alive";
}
export async function observeProcessIdentity(pid:number,identity:unknown):Promise<ProcessObservation>{
  if(process.platform!=="linux"||!validPid(pid)||!identity||typeof identity!=="object")return "unknown";
  const i=identity as Partial<ProcessIdentity>;
  if(i.platform!=="linux"||i.pid!==pid||typeof i.bootId!=="string"||!uuid.test(i.bootId)||typeof i.pidNamespace!=="string"||!/^pid:\[\d+\]$/.test(i.pidNamespace)||typeof i.startTicks!=="string"||!/^\d+$/.test(i.startTicks))return "unknown";
  try{
    const ctx=await context();
    if(ctx.bootId!==i.bootId||ctx.pidNamespace!==i.pidNamespace)return "unknown";
    let s;
    try{s=await snapshot(pid);}
    catch(e){return (e as NodeJS.ErrnoException).code==="ENOENT"?"absent":"unknown";}
    return classifyProcessSnapshot(i as ProcessIdentity,ctx,s);
  }catch{return "unknown";}
}
