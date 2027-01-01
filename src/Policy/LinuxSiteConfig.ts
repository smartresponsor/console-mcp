import path from "node:path";
import { constants, lstatSync, openSync, closeSync, fstatSync, readSync, realpathSync, type Stats } from "node:fs";

export const LINUX_SITE_CONFIG_PATH = "/etc/console-mcp/site.json";
export type LinuxSiteConfig = Readonly<{
  schemaVersion: 1;
  platform: "linux";
  profile: "headless" | "desktop";
  workspaceRoot: string;
  deploymentRoot: string;
  stateRoot: string;
  ownerUid: number;
  sharedGid: number;
  serviceUid: number;
  desktop?: Readonly<{username: string; profileRoot: string; nodeExecutable: string; visibleServiceUid?: number}>;
  uploadRoot?: string;
  messagingRoot?: string;
  linkedinInboxRoot?: string;
}>;

function deny(): never { throw new Error("SITE_CONFIGURATION_INVALID"); }
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) deny();
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, required: string[], optional: string[] = []): void {
  if (required.some(k => !Object.hasOwn(value,k)) || Object.keys(value).some(k => !required.includes(k) && !optional.includes(k))) deny();
}
function positiveUid(v: unknown): number {
  if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 1 || v >= 4294967295) deny();
  return v;
}
function canonical(v: unknown): string {
  if (typeof v !== "string" || !path.posix.isAbsolute(v) || path.posix.normalize(v) !== v ||
      v.split("/").filter(Boolean).length < 2 || v.endsWith("/") || /[\u0000-\u001f\u007f]/.test(v)) deny();
  return v;
}
export function withinSiteRoot(root: string, candidate: string): boolean {
  return candidate===root || candidate.startsWith(root+"/");
}
export function decodeLinuxSiteConfig(value: unknown): LinuxSiteConfig {
  const o=record(value);
  keys(o,["schemaVersion","platform","profile","workspaceRoot","deploymentRoot","stateRoot","ownerUid","sharedGid","serviceUid"],["desktop","uploadRoot","messagingRoot","linkedinInboxRoot"]);
  if(o.schemaVersion!==1||o.platform!=="linux"||!(o.profile==="headless"||o.profile==="desktop")) deny();
  const workspaceRoot=canonical(o.workspaceRoot), deploymentRoot=canonical(o.deploymentRoot), stateRoot=canonical(o.stateRoot);
  if (withinSiteRoot(workspaceRoot,stateRoot)||withinSiteRoot(stateRoot,workspaceRoot)||
      withinSiteRoot(deploymentRoot,stateRoot)||withinSiteRoot(stateRoot,deploymentRoot)) deny();
  const ownerUid=positiveUid(o.ownerUid),sharedGid=positiveUid(o.sharedGid),serviceUid=positiveUid(o.serviceUid);
  // Do not grant owner or root authority to a headless service.
  if (o.profile==="headless"&&(ownerUid===serviceUid||withinSiteRoot(workspaceRoot,deploymentRoot)||withinSiteRoot(deploymentRoot,workspaceRoot))) deny();
  let desktop: LinuxSiteConfig["desktop"];
  if(o.profile==="desktop"){
    const d=record(o.desktop);keys(d,["username","profileRoot","nodeExecutable"],["visibleServiceUid"]);
    if(typeof d.username!=="string"||!/^[a-z_][a-z0-9_-]{0,31}$/.test(d.username))deny();
    const profileRoot=canonical(d.profileRoot);
    if (withinSiteRoot(workspaceRoot,profileRoot)||withinSiteRoot(profileRoot,workspaceRoot)) deny();
    const nodeExecutable=canonical(d.nodeExecutable);
    const visibleServiceUid=d.visibleServiceUid===undefined?undefined:positiveUid(d.visibleServiceUid);
    if(visibleServiceUid===ownerUid||visibleServiceUid===serviceUid)deny();
    desktop=Object.freeze({username:d.username,profileRoot,nodeExecutable,...(visibleServiceUid?{visibleServiceUid}:{})});
  } else if(Object.hasOwn(o,"desktop")) deny();
  const uploadRoot=o.uploadRoot===undefined?undefined:canonical(o.uploadRoot);
  if(uploadRoot!==undefined&&(!withinSiteRoot(workspaceRoot,uploadRoot)||uploadRoot===workspaceRoot||uploadRoot.split("/").some(p=>p.toLowerCase()===".git")))deny();
  const messagingRoot=o.messagingRoot===undefined?undefined:canonical(o.messagingRoot);
  if(messagingRoot!==undefined&&messagingRoot!==workspaceRoot+"/messaging")deny();
  const linkedinInboxRoot=o.linkedinInboxRoot===undefined?undefined:canonical(o.linkedinInboxRoot);
  if(linkedinInboxRoot!==undefined&&linkedinInboxRoot!==workspaceRoot+"/mcp/linkedin-mcp/inbox")deny();
  return Object.freeze({schemaVersion:1,platform:"linux",profile:o.profile,workspaceRoot,deploymentRoot,stateRoot,ownerUid,sharedGid,serviceUid,...(desktop?{desktop}:{}),...(uploadRoot?{uploadRoot}:{}),...(messagingRoot?{messagingRoot}:{}),...(linkedinInboxRoot?{linkedinInboxRoot}:{})});
}

// JSON syntax is checked first, then decoded key names must be unique in each
// object. JSON.parse alone accepts duplicate authority keys (last wins).
export function parseLinuxSiteConfig(raw:string):LinuxSiteConfig {
  let parsed:unknown;try{parsed=JSON.parse(raw);}catch{deny();}
  const stack:Array<Set<string>|null>=[];
  for(const match of raw.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]:]/gs)){
    const k=match[0];
    if(k==="{")stack.push(new Set());
    else if(k==="[")stack.push(null);
    else if(k==="}"||k==="]")stack.pop();
    else if(k.startsWith('"')&&/^\s*:/.test(raw.slice(match.index!+k.length))){
      const top=stack.at(-1),key=JSON.parse(k);
      if(!top||top.has(key))deny();top.add(key);
    }
  }
  return decodeLinuxSiteConfig(parsed);
}
const sig=(s:Stats)=>[s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink,s.size,s.mtimeMs,s.ctimeMs].join(":");
function trustedAncestor(p:string):Stats {
  const s=lstatSync(p);
  if(!s.isDirectory()||s.isSymbolicLink()||s.uid!==0||(s.mode&0o022)!==0||realpathSync(p)!==p)deny();
  return s;
}
/** Admin-controlled absolute file only; production has no environment or caller path override. */
export function readProtectedLinuxSiteConfig(filePath:string):LinuxSiteConfig {
  canonical(filePath);
  const parents:string[]=[];let p=path.dirname(filePath);
  for(;;){parents.unshift(p);const next=path.dirname(p);if(next===p)break;p=next;}
  const snapshots=parents.map(p=>sig(trustedAncestor(p)));
  const fd=openSync(filePath,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const s=fstatSync(fd),named=lstatSync(filePath);
    if(!s.isFile()||s.uid!==0||s.nlink!==1||(s.mode&0o022)!==0||s.size<1||s.size>16384||sig(s)!==sig(named)||realpathSync(filePath)!==filePath)deny();
    const b=Buffer.alloc(s.size+1);let n=0;
    while(n<b.length){const count=readSync(fd,b,n,b.length-n,null);if(count===0)break;n+=count;}
    if(n!==s.size||sig(fstatSync(fd))!==sig(s)||sig(lstatSync(filePath))!==sig(s)||parents.some((p,i)=>sig(trustedAncestor(p))!==snapshots[i]))deny();
    return parseLinuxSiteConfig(b.subarray(0,n).toString("utf8"));
  }finally{closeSync(fd);}
}
let admittedSite:LinuxSiteConfig|null=null;
export function linuxSiteConfig(required=false):LinuxSiteConfig|null {
  if(process.platform!=="linux"){if(required)deny();return null;}
  if(admittedSite)return admittedSite;
  // Only ENOENT of the file itself under a nonredirected /etc hierarchy means
  // unconfigured. A symlink or ambiguous/untrusted parent is a hard failure.
  try{lstatSync(LINUX_SITE_CONFIG_PATH);}catch(error){
    if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;
    try{trustedAncestor("/etc/console-mcp");}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;}
    if(required||(Boolean(process.env.CONSOLE_MCP_MANAGED_RUNTIME)&&process.env.CONSOLE_MCP_MANAGED_RUNTIME!=="smoke-test")||process.env.CONSOLE_MCP_REPO_OWNER_ROUTING==="1")throw new Error("SITE_CONFIGURATION_REQUIRED");
    return null;
  }
  return admittedSite=readProtectedLinuxSiteConfig(LINUX_SITE_CONFIG_PATH);
}
export function requireLinuxSiteConfig():LinuxSiteConfig {
  const config=linuxSiteConfig(true);if(!config)throw new Error("SITE_CONFIGURATION_REQUIRED");return config;
}
/** Exact identity binding independent of host names; production passes kernel facts. */
export function assertSiteRuntimeBinding(config:LinuxSiteConfig,facts:{deploymentRoot:string;workspaceRoot:string;stateRoot:string;transcriptDir:string;uid:number|undefined;euid:number|undefined}):void {
  if(facts.deploymentRoot!==config.deploymentRoot||facts.workspaceRoot!==config.workspaceRoot||facts.stateRoot!==config.stateRoot||
     !withinSiteRoot(config.stateRoot,facts.transcriptDir)||facts.transcriptDir===config.stateRoot||
     facts.uid!==config.serviceUid||facts.euid!==config.serviceUid)deny();
}
export function assertManagedLinuxSite(config:LinuxSiteConfig,baseDir:string,workspaceRoot:string,transcriptDir:string):void {
  if(realpathSync(baseDir)!==baseDir||realpathSync(config.workspaceRoot)!==config.workspaceRoot||realpathSync(config.stateRoot)!==config.stateRoot)deny();
  assertSiteRuntimeBinding(config,{deploymentRoot:baseDir,workspaceRoot,stateRoot:config.stateRoot,transcriptDir,uid:process.getuid?.(),euid:process.geteuid?.()});
  if(config.profile==="headless"){
    let p=baseDir;for(;;){trustedAncestor(p);const next=path.dirname(p);if(next===p)break;p=next;}
  }
  let parent=transcriptDir;for(;;){try{if(realpathSync(parent)!==parent)deny();break;}catch(e){if((e as NodeJS.ErrnoException).code!=="ENOENT")throw e;const next=path.dirname(parent);if(next===parent)deny();parent=next;}}
}
export function desktopSite(): (LinuxSiteConfig & {desktop:NonNullable<LinuxSiteConfig["desktop"]>}) | null {
  const s=linuxSiteConfig();
  return s?.profile==="desktop"&&s.desktop?s as LinuxSiteConfig & {desktop:NonNullable<LinuxSiteConfig["desktop"]>}:null;
}
