import { AsyncLocalStorage } from "node:async_hooks";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type { VisibleSessionEvidence } from "./visible-browser-session.js";
import { getMcpRequestContext } from "../Infrastructure/Diagnostics/RequestContext.js";

const execute = promisify(execFile);
const names = new Set(["write.web.auth.login.preview", "write.web.auth.login"]);
export const isWindowsWebAuthTool = (name: string) => names.has(name);
type Admission = { targetId: string; instance: string; scope: string };
const local = new AsyncLocalStorage<Admission>();
export function withWindowsWebAuthAdmission<T>(e: VisibleSessionEvidence, run: () => Promise<T>): Promise<T> {
  const ctx = getMcpRequestContext();
  if (process.platform !== "win32" || e.os !== "win32" || e.runtimeOwner !== "console-mcp" ||
      e.endpoint !== "http://127.0.0.1:9223" || !e.targetId || !e.browserInstance ||
      !e.verifiedAt || !ctx?.workflowAuthenticated || !ctx.browserBindingScope)
    return run();
  return local.run({targetId:e.targetId,instance:e.browserInstance,scope:ctx.browserBindingScope},run);
}
export function windowsWebAuthQuarantined(): boolean {
  if (process.platform !== "win32") return false;
  const root=process.env.LOCALAPPDATA;
  if(!root) return false;
  try { lstatSync(join(root,"SmartResponse-ConsoleWebAuth","auth-quarantine")); return true; }
  catch(e){return (e as NodeJS.ErrnoException).code!=="ENOENT";}
}
type Request = { credentialRef:string; expectedOrigin:string; expectedTargetId:string; keepDefaultPassword?:boolean };
type Reply = {ok:boolean;status:string;approvalReceiptId?:string;automatic_retry_allowed:false};
type ProviderReply = {ok:boolean;status:string;policyHash?:string;origin?:string};
type Provider = (mode:"preview"|"login",input:Request,admission:Admission,policyHash?:string)=>Promise<ProviderReply>;
const fixed=(status:string,ok=false):Reply=>({ok,status,automatic_retry_allowed:false});
function approvedOrigin(value:string):boolean {
  try {
    const u=new URL(value),p=u.hostname.split(".").map(Number);
    return u.origin===value && u.protocol==="https:" && !u.port && p.length===4 &&
      p.every(n=>Number.isInteger(n)&&n>=0&&n<=255) &&
      (p[0]===10 || p[0]===192&&p[1]===168 || p[0]===172&&p[1]>=16&&p[1]<=31);
  } catch{return false;}
}
export function exactRequest(input:Request):boolean {
  return /^[A-Za-z0-9_-]{1,64}$/.test(input.credentialRef) && /^[A-Fa-f0-9]{32}$/.test(input.expectedTargetId) && approvedOrigin(input.expectedOrigin) && (input.keepDefaultPassword===undefined || typeof input.keepDefaultPassword==="boolean");
}
const allowedStatuses = new Set(["WEB_AUTH_PROFILE_READY","WEB_AUTHENTICATED_VERIFIED","WEB_AUTH_WINDOWS_ONLY","WEB_AUTH_PROVIDER_DENIED",
  "WEB_AUTH_PROFILE_NOT_ENROLLED","WEB_AUTH_PROFILE_CUSTODY","WEB_AUTH_PROFILE_INVALID","WEB_AUTH_ORIGIN_INVALID","WEB_AUTH_APPROVAL_STALE",
  "WEB_AUTH_BROWSER_NOT_VERIFIED","WEB_AUTH_PREFLIGHT_DENIED","WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED",
  "WEB_AUTH_LOGIN_FORM_REMAINS_RECONCILIATION_REQUIRED","WEB_AUTH_LOGIN_REJECTED_RECONCILIATION_REQUIRED",
  "WEB_AUTH_ACCOUNT_LOCKED_RECONCILIATION_REQUIRED","WEB_AUTH_POSTLOGIN_PROOF_MISSING_RECONCILIATION_REQUIRED",
  "WEB_AUTH_TARGET_DISAPPEARED_RECONCILIATION_REQUIRED","WEB_AUTH_FORM_REJECTED_RECONCILIATION_REQUIRED",
  "WEB_AUTH_DEFAULT_PASSWORD_WARNING_RECONCILIATION_REQUIRED"]);
const provider:Provider=async (mode,input,proof,hash)=>{
  const script=fileURLToPath(new URL("../../ops/windows/runtime/windows-web-auth-provider.ps1",import.meta.url));
  const args=["-NoProfile","-NonInteractive","-File",script,"-Mode",mode,"-CredentialRef",input.credentialRef,"-Origin",input.expectedOrigin,
    "-TargetId",input.expectedTargetId,"-ExpectedBrowserInstance",proof.instance];
  if(hash)args.push("-ExpectedPolicyHash",hash);
  if(mode==="login"&&input.keepDefaultPassword===true)args.push("-KeepDefaultPassword");
  let stdout:string;
  try {stdout=(await execute("pwsh",args,{windowsHide:true,timeout:45000,maxBuffer:8192})).stdout;}
  catch(e){stdout=String((e as {stdout?:unknown}).stdout??"");}
  try {
    const r=JSON.parse(stdout) as ProviderReply;
    if(!allowedStatuses.has(r.status) || typeof r.ok!=="boolean")throw Error();
    return {ok:r.ok,status:r.status,policyHash:r.policyHash,origin:r.origin};
  }catch{return {ok:false,status:mode==="login"?"WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED":"WEB_AUTH_PROVIDER_DENIED"};}
};
type Receipt={request:Request;admission:Admission;policyHash:string;expiry:number};
export class WindowsWebAuth {
  private receipts=new Map<string,Receipt>();
  constructor(private readonly invoke:Provider=provider,private readonly now=Date.now){}
  async preview(input:Request,proof:Admission|undefined):Promise<Reply>{
    if(!proof||proof.targetId!==input.expectedTargetId||!exactRequest(input))return fixed("WEB_AUTH_ADMISSION_REQUIRED");
    for(const [id,r] of this.receipts)if(r.expiry<=this.now())this.receipts.delete(id);
    if(this.receipts.size>=64)return fixed("WEB_AUTH_RECEIPT_CAPACITY");
    const p=await this.invoke("preview",input,proof);
    if(!p.ok||p.status!=="WEB_AUTH_PROFILE_READY"||p.origin!==input.expectedOrigin||!p.policyHash||!/^[a-f0-9]{64}$/.test(p.policyHash))return fixed(p.status);
    const id=randomUUID();
    this.receipts.set(id,{request:{...input},admission:{...proof},policyHash:p.policyHash,expiry:this.now()+120000});
    return {...fixed("WEB_AUTH_APPROVAL_READY",true),approvalReceiptId:id};
  }
  async login(input:Request,proof:Admission|undefined,id:string,approved:boolean):Promise<Reply>{
    const r=this.receipts.get(id);
    if(!approved||!proof||!exactRequest(input)||!r||r.expiry<=this.now()||
      JSON.stringify(r.admission)!==JSON.stringify(proof)||r.request.credentialRef!==input.credentialRef||
      r.request.expectedOrigin!==input.expectedOrigin||r.request.expectedTargetId!==input.expectedTargetId||
      !!r.request.keepDefaultPassword!==!!input.keepDefaultPassword)return fixed("WEB_AUTH_APPROVAL_REQUIRED");
    this.receipts.delete(id);
    const p=await this.invoke("login",input,proof,r.policyHash);
    return fixed(p.status,p.ok&&p.status==="WEB_AUTHENTICATED_VERIFIED");
  }
}
const auth=new WindowsWebAuth();
export const previewWindowsWebAuth=(input:Request)=>auth.preview(input,local.getStore());
export const loginWindowsWebAuth=(input:Request,id:string,approved:boolean)=>auth.login(input,local.getStore(),id,approved);
