import {spawn,type ChildProcessWithoutNullStreams} from "node:child_process";
import {constants,closeSync,fstatSync,lstatSync,openSync,readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {performance} from "node:perf_hooks";

const HELPER="/opt/console-mcp-deploy/admission-lock.py";
const HELPER_SHA256="5a7f473529e5dd15cda8fb95efbf2ce0aa56b22e066e9e778efd7348e8e92570";
type Frame={ok:true,status:"ADMISSION_LOCKED"|"ADMISSION_RELEASED",mode:"shared",nonce:string};
type SessionResult<T>={value:T,disposition:"release_confirmed"|"retain_recovery"};
export function deploymentAdmissionRequired():boolean{
 const setting=process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION;
 if(setting===undefined||setting==="disabled")return false;
 if(setting!=="required"||process.platform!=="linux")throw new Error("DEPLOYMENT_ADMISSION_CONFIGURATION_INVALID");
 return true;
}
/** Do not silently opt out of the fence on a producer lacking durable custody. */
export function assertDeploymentProducerSupported(producer:string):void{
 if(deploymentAdmissionRequired())throw new Error("DEPLOYMENT_PRODUCER_NOT_ADMITTED:"+producer);
}
function verifiedHelper():void{
 for(const name of ["/","/opt","/opt/console-mcp-deploy"]){
  const st=lstatSync(name);
  if(!st.isDirectory()||st.uid!==0||(st.mode&0o022)!==0)throw new Error("DEPLOYMENT_ADMISSION_HELPER_PARENT_CUSTODY");
 }
 const fd=openSync(HELPER,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=fstatSync(fd),named=lstatSync(HELPER);
  if(!before.isFile()||before.uid!==0||before.nlink!==1||(before.mode&0o022)!==0||before.size<=0||before.size>65536||before.dev!==named.dev||before.ino!==named.ino)throw new Error("DEPLOYMENT_ADMISSION_HELPER_CUSTODY");
  const raw=readFileSync(fd),after=fstatSync(fd);
  if(raw.length!==before.size||before.size!==after.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||createHash("sha256").update(raw).digest("hex")!==HELPER_SHA256)throw new Error("DEPLOYMENT_ADMISSION_HELPER_HASH");
 }finally{closeSync(fd);}
}
/**
 * Wire session seam for isolated tests. No caller-supplied command is exposed
 * through an MCP route. Only the fixed protected helper is used in production.
 * A callback rejection, helper death or ambiguous disposition never sends RELEASE.
 */
export async function withSharedAdmissionSession<T>(child:ChildProcessWithoutNullStreams,operation:()=>Promise<SessionResult<T>>,handshakeMs=20000):Promise<T>{
 if(!Number.isInteger(handshakeMs)||handshakeMs<1||handshakeMs>60000)throw new Error("DEPLOYMENT_ADMISSION_DEADLINE_INVALID");
 let failed:Error|null=null,closed=false,exitCode:number|null=null,buffer=Buffer.alloc(0),total=0,seen=0;
 const frames:Frame[]=[];
 let notify:()=>void=()=>{};
 const wake=()=>notify();
 const fail=(reason:string)=>{if(!failed)failed=new Error(reason);wake();};
 child.on("error",()=>fail("DEPLOYMENT_ADMISSION_HELPER_ERROR"));
 child.stdin.on("error",()=>fail("DEPLOYMENT_ADMISSION_PIPE_ERROR"));
 child.stderr.resume();
 child.on("close",code=>{closed=true;exitCode=code;wake();});
 child.stdout.on("data",(chunk:Buffer)=>{
  total+=chunk.length;
  if(total>4096){fail("DEPLOYMENT_ADMISSION_PROTOCOL_LIMIT");return;}
  buffer=Buffer.concat([buffer,chunk]);
  for(let i=buffer.indexOf(10);i>=0;i=buffer.indexOf(10)){
   const raw=buffer.subarray(0,i);buffer=buffer.subarray(i+1);
   try{
    const v=JSON.parse(raw.toString("utf8"));
    if(++seen>2||!v||Object.keys(v).sort().join(",")!=="mode,nonce,ok,status"||v.ok!==true||v.mode!=="shared"||!["ADMISSION_LOCKED","ADMISSION_RELEASED"].includes(v.status)||typeof v.nonce!=="string"||!/^[a-f0-9]{48}$/.test(v.nonce))throw new Error();
    frames.push(v);wake();
   }catch{fail("DEPLOYMENT_ADMISSION_FRAME_INVALID");return;}
  }
 });
 async function waitUntil(predicate:()=>boolean,deadline:number){
  while(!predicate()){
   if(failed)throw failed;
   const left=deadline-performance.now();
   if(left<=0)throw new Error("DEPLOYMENT_ADMISSION_RESPONSE_TIMEOUT");
   await new Promise<void>(resolve=>{
    const t=setTimeout(()=>{notify=()=>{};resolve();},Math.ceil(left));
    notify=()=>{clearTimeout(t);notify=()=>{};resolve();};
   });
  }
  if(failed)throw failed;
 }
 async function frame():Promise<Frame>{
  await waitUntil(()=>frames.length>0||closed,performance.now()+handshakeMs);
  const f=frames.shift();
  if(!f)throw new Error("DEPLOYMENT_ADMISSION_HELPER_LOST_FENCE_RETAINED");
  return f;
 }
 let released=false;
 try{
  const hello=await frame();
  if(hello.status!=="ADMISSION_LOCKED"||closed||failed||frames.length!==0)throw new Error("DEPLOYMENT_ADMISSION_HELLO_INVALID");
  // Never race callback with helper failure: a still-running callback could
  // publish work after a misleading early rejection.
  const result=await operation();
  if(failed||closed||frames.length!==0)throw new Error("DEPLOYMENT_ADMISSION_HELPER_LOST_FENCE_RETAINED");
  if(result.disposition!=="release_confirmed")throw new Error("DEPLOYMENT_ADMISSION_RECOVERY_REQUIRED");
  child.stdin.write("RELEASE "+hello.nonce+"\n");
  const ack=await frame();
  if(ack.status!=="ADMISSION_RELEASED"||ack.nonce!==hello.nonce)throw new Error("DEPLOYMENT_ADMISSION_RELEASE_UNCONFIRMED");
  child.stdin.end();
  await waitUntil(()=>closed,performance.now()+handshakeMs);
  if(exitCode!==0||buffer.length!==0||frames.length!==0)throw new Error("DEPLOYMENT_ADMISSION_RELEASE_UNCONFIRMED");
  released=true;
  return result.value;
 }finally{
  // EOF means retain; no release in finally. Kill only this locally owned
  // helper child, never a recovered PID. Its durable marker survives.
  child.stdin.end();
  if(!released&&!closed)child.kill("SIGKILL");
 }
}
export async function withDeploymentSharedAdmission<T>(operation:()=>Promise<SessionResult<T>>):Promise<T>{
 if(!deploymentAdmissionRequired())return (await operation()).value;
 verifiedHelper();
 const child=spawn("/usr/bin/python3",["-I","-B",HELPER,"shared","--max-seconds","2700"],{
  env:{PATH:"/usr/bin:/bin",LC_ALL:"C.UTF-8"},stdio:["pipe","pipe","pipe"],shell:false,windowsHide:true
 });
 return withSharedAdmissionSession(child,operation);
}
