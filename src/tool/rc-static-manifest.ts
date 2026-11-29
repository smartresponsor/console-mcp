import {createHash} from "node:crypto";
import {constants} from "node:fs";
import {lstat,open,realpath} from "node:fs/promises";
import path from "node:path";
import {assertReadablePath} from "../Policy/PathGuard.js";
import type {ConsolePolicy} from "../Policy/ConsolePolicy.js";
type Family="npm"|"composer";
type ManifestStatus="valid"|"not_present"|"unsafe_or_unreadable"|"oversized"|"invalid_json"|"invalid_scripts";
export type RcManifestCheck={family:Family,status:ManifestStatus,scriptCount:number,sha256:string|null};
export async function readRcBoundedFile(workspace:string,file:string,policy:ConsolePolicy,limit:number,complete:boolean):Promise<Buffer>{
 const target=path.resolve(file),relative=path.relative(workspace,target);
 if(relative.startsWith(".."+path.sep)||relative===".."||path.isAbsolute(relative))throw Error("RC_FILE_SCOPE");
 if(assertReadablePath(target,policy.deniedPath,policy.allowedRoots)!==target||await realpath(target)!==target)throw Error("RC_FILE_ALIAS");
 const observed=await lstat(target);
 if(!observed.isFile()||observed.isSymbolicLink()||observed.nlink!==1)throw Error("RC_FILE_TYPE");
 if(complete&&observed.size>limit)throw Error("RC_FILE_SIZE");
 const handle=await open(target,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  const before=await handle.stat();
  const same=(a:typeof before,b:typeof before)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeMs===b.mtimeMs&&a.ctimeMs===b.ctimeMs&&a.nlink===1&&b.nlink===1&&a.isFile()&&b.isFile();
  if(!same(observed,before))throw Error("RC_FILE_DRIFT");
  const bytes=Buffer.alloc(Math.min(before.size,limit));let length=0;
  while(length<bytes.length){const r=await handle.read(bytes,length,bytes.length-length,length);if(!r.bytesRead)break;length+=r.bytesRead;}
  if(length!==bytes.length||!same(before,await handle.stat())||!same(before,await lstat(target))||await realpath(target)!==target)throw Error("RC_FILE_DRIFT");
  return bytes;
 }finally{await handle.close();}
}
export async function inspectRcManifest(workspace:string,policy:ConsolePolicy,family:Family):Promise<{check:RcManifestCheck,scripts:string[]}>{
 const result=(status:ManifestStatus,scripts:string[]=[],sha256:string|null=null)=>({check:{family,status,scriptCount:scripts.length,sha256},scripts});
 const file=path.join(workspace,family==="npm"?"package.json":"composer.json");
 try{await lstat(file);}catch(e){return result((e as NodeJS.ErrnoException).code==="ENOENT"?"not_present":"unsafe_or_unreadable");}
 let bytes:Buffer;
 try{bytes=await readRcBoundedFile(workspace,file,policy,1024*1024,true);}
 catch(e){return result((e as Error).message==="RC_FILE_SIZE"?"oversized":"unsafe_or_unreadable");}
 let value:unknown;
 try{value=JSON.parse(bytes.toString("utf8").replace(/^\uFEFF/,""));}catch{return result("invalid_json");}
 if(!value||typeof value!=="object"||Array.isArray(value))return result("invalid_json");
 const scripts=(value as Record<string,unknown>).scripts;
 if(scripts!==undefined&&(!scripts||typeof scripts!=="object"||Array.isArray(scripts)))return result("invalid_scripts");
 const entries=Object.entries(scripts??{});
 const validCommand=(v:unknown)=>typeof v==="string"&&v.trim().length>0&&v.length<=65536;
 if(entries.length>512||entries.some(([key,v])=>!/^[A-Za-z0-9_.:@/-]{1,128}$/.test(key)||
  !(validCommand(v)||(family==="composer"&&Array.isArray(v)&&v.length>0&&v.length<=128&&v.every(validCommand)))))return result("invalid_scripts");
 return result("valid",entries.map(([key])=>key).sort(),createHash("sha256").update(bytes).digest("hex"));
}
