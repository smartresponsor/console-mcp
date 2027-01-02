import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, readFile, readdir, realpath, rm, unlink } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { z } from "zod";

export const CHUNK_BYTES = 256 * 1024;
const MAX_BYTES = 100 * 1024 * 1024; // existing upload worker hard safety ceiling
const DEFAULT_BYTES = 25 * 1024 * 1024;
const TTL_MS = 24 * 60 * 60 * 1000;
const MAX_ACTIVE = 4;
const MAX_TRACKED = 64;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const hash = /^[a-f0-9]{64}$/i;
const filename = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.pdf$/i;
const b64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
export const artifactImportShape = {
  approved:z.literal(true), approvalText:z.literal("IMPORT"),
  operation:z.enum(["single","begin","append","status","commit","abort"]).optional(),
  filename:z.string().regex(filename).optional(),
  encoded:z.string().min(1).max(8*1024*1024).optional(),
  expectedSha256:z.string().regex(hash),
  transferId:z.string().regex(uuid).optional(),
  size:z.number().int().min(1).max(MAX_BYTES).optional(),
  offset:z.number().int().min(0).max(MAX_BYTES).optional(),
  chunkSha256:z.string().regex(hash).optional(),
};
const schema=z.object(artifactImportShape).strict();
export type ArtifactRequest=z.infer<typeof schema>;
const fail=(code:string):never=>{throw new Error("WEB_ARTIFACT_"+code);};
export function parseArtifactRequest(raw:unknown):ArtifactRequest {
  const parsed=schema.safeParse(raw); if(!parsed.success)return fail("TRANSFER_ARGUMENTS_INVALID");
  const x=parsed.data,op=x.operation??"single";
  const common=["approved","approvalText","expectedSha256"];
  const specific={single:["filename","encoded"],begin:["transferId","filename","size"],append:["transferId","offset","encoded","chunkSha256"],status:["transferId"],commit:["transferId"],abort:["transferId"]}[op];
  const keys=[...common,...specific,...(x.operation===undefined?[]:["operation"])];
  if(Object.keys(x).length!==keys.length||keys.some(k=>!Object.hasOwn(x,k)))return fail("TRANSFER_ARGUMENTS_INVALID");
  if(op==="append"&&(x.encoded!.length>Math.ceil(CHUNK_BYTES/3)*4||!b64.test(x.encoded!)))return fail("CHUNK_ENCODING_INVALID");
  return x;
}
export function configuredArtifactMaxBytes(env:NodeJS.ProcessEnv=process.env):number {
  const raw=env.BROWSER_MCP_MAX_UPLOAD_BYTES;
  if(raw===undefined||raw==="")return DEFAULT_BYTES;
  if(!/^\d+$/.test(raw)||!Number.isSafeInteger(Number(raw))||Number(raw)<1024||Number(raw)>MAX_BYTES)return fail("TRANSFER_LIMIT_INVALID");
  return Number(raw);
}
type Manifest={version:1,id:string,owner:string,filename:string,sha256:string,size:number,createdAt:number,chunkBytes:number};
const digest=(b:Buffer|string)=>createHash("sha256").update(b).digest("hex");
// Recover only the sibling temporary hard link created by our own atomic
// publication if the process died after link() and before unlink().
async function recoverPrivateLink(p:string,st:Awaited<ReturnType<typeof lstat>>,dir:string){
  if(st.nlink===1)return;
  if(st.nlink!==2)return fail("TRANSFER_CUSTODY");
  const matches=[];
  for(const n of await readdir(dir)){
    if(!/^\.tmp-[0-9a-f-]{36}\.partial$/i.test(n))continue;
    const candidate=join(dir,n),t=await lstat(candidate);
    if(t.isFile()&&!t.isSymbolicLink()&&t.dev===st.dev&&t.ino===st.ino&&t.uid===st.uid&&t.nlink===2)matches.push(candidate);
  }
  if(matches.length!==1)return fail("TRANSFER_CUSTODY");
  await unlink(matches[0]);
  if((await lstat(p)).nlink!==1)return fail("TRANSFER_CUSTODY");
}
const privateFile=async(p:string)=>{
  const st=await lstat(p);if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)!==0)return fail("TRANSFER_CUSTODY");
  await recoverPrivateLink(p,st,dirname(p));return st;
};
const privateDir=async(p:string)=>{
  const st=await lstat(p);if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid?.()||(st.mode&0o077)!==0||await realpath(p)!==p)return fail("TRANSFER_CUSTODY");
};
const exists=async(p:string)=>{try{await lstat(p);return true;}catch(e){if((e as NodeJS.ErrnoException).code==="ENOENT")return false;throw e;}};
const loadManifest=async(dir:string):Promise<Manifest>=>{
  await privateDir(dir);const path=join(dir,"manifest.json"),st=await privateFile(path);
  if(st.size>4096)return fail("TRANSFER_CUSTODY");
  const m=JSON.parse(await readFile(path,"utf8")) as Manifest;
  if(m.version!==1||!uuid.test(m.id)||!hash.test(m.owner)||!filename.test(m.filename)||!hash.test(m.sha256)||
    !Number.isSafeInteger(m.size)||m.size<1||m.size>MAX_BYTES||!Number.isSafeInteger(m.createdAt)||m.chunkBytes!==CHUNK_BYTES||basename(dir)!==".mcpp-transfer-"+m.id)return fail("TRANSFER_CUSTODY");
  return m;
};
async function publishPrivate(dir:string,name:string,data:Buffer){
  const p=join(dir,".tmp-"+randomUUID()+".partial"),dst=join(dir,name);
  const fd=await open(p,"wx",0o600);
  try{try{await fd.writeFile(data);await fd.sync();}finally{await fd.close();}await link(p,dst);}
  finally{await unlink(p).catch(()=>{});}
}
const partName=(i:number)=>"part-"+i.toString().padStart(6,"0")+".part";
async function nextOffset(dir:string,m:Manifest){
  const count=Math.ceil(m.size/CHUNK_BYTES);let n=0, gap=false;
  for(let i=0;i<count;i++){
    const p=join(dir,partName(i));
    if(!await exists(p)){gap=true;continue;}
    if(gap)return fail("TRANSFER_SEQUENCE_INVALID");
    const st=await privateFile(p),expected=Math.min(CHUNK_BYTES,m.size-n);
    if(st.size!==expected)return fail("CHUNK_SIZE_MISMATCH");
    n+=st.size;
  }
  return n;
}
async function verifyFinal(p:string,m:Manifest){
  const st=await lstat(p);
  if(!st.isFile()||st.isSymbolicLink()||st.uid!==process.getuid?.()||st.size!==m.size||(st.mode&0o027)!==0)return fail("TRANSFER_FINAL_CUSTODY");
  const fd=await open(p,constants.O_RDONLY|constants.O_NOFOLLOW),h=createHash("sha256");
  try{for await(const b of fd.createReadStream({autoClose:false}))h.update(b);if(h.digest("hex")!==m.sha256)return fail("TRANSFER_FINAL_HASH_MISMATCH");}
  finally{await fd.close();}
  await recoverPrivateLink(p,st,join(dirname(p),".mcpp-transfer-"+m.id));
}
// One managed Console owner per native node. Serialise local filesystem
// transactions across stateless MCP requests. Atomic no-replace publications
// make restart after an interrupted chunk/commit safe; no external action.
let queue:Promise<unknown>=Promise.resolve();
export function transferPdfArtifact(raw:unknown,uploadRoot:string,ownerScope:string,env=process.env):Promise<Record<string,unknown>>{
  const go=()=>perform(raw,uploadRoot,ownerScope,env);
  const p=queue.then(go,go);queue=p.catch(()=>{});return p;
}
async function perform(raw:unknown,uploadRoot:string,ownerScope:string,env:NodeJS.ProcessEnv):Promise<Record<string,unknown>>{
  const x=parseArtifactRequest(raw),op=x.operation;
  if(!op||op==="single"||!ownerScope)return fail("TRANSFER_ARGUMENTS_INVALID");
  const id=x.transferId!.toLowerCase(),sha=x.expectedSha256.toLowerCase(),scope=digest(ownerScope);
  const root=await realpath(resolve(uploadRoot));if(root!==resolve(uploadRoot))return fail("UPLOAD_ROOT_UNSAFE");
  const dir=join(root,".mcpp-transfer-"+id),limit=configuredArtifactMaxBytes(env);
  if(op==="begin"&&!await exists(dir)){
    if(x.size!>limit)return fail("SIZE_INVALID");
    const tracked=(await readdir(root,{withFileTypes:true})).filter(e=>e.name.startsWith(".mcpp-transfer-"));
    let active=0,reserved=0,retained=0;
    for(const e of tracked){
      if(!e.isDirectory()||!uuid.test(e.name.slice(".mcpp-transfer-".length)))return fail("TRANSFER_CUSTODY");
      try{const d=join(root,e.name),m=await loadManifest(d);
        if(Date.now()-m.createdAt>TTL_MS){await rm(d,{recursive:true,force:false});continue;}
        retained++;
        if(!await exists(join(d,"aborted"))&&!await exists(join(root,m.id+"-"+m.filename))){active++;reserved+=m.size;}
      }catch{return fail("TRANSFER_CUSTODY");}
    }
    if(retained>=MAX_TRACKED)return fail("TRANSFER_TRACKED_LIMIT");
    if(active>=MAX_ACTIVE||reserved+x.size!>MAX_ACTIVE*limit)return fail("TRANSFER_QUOTA");
    await mkdir(dir,{mode:0o700});
    const m:Manifest={version:1,id,owner:scope,filename:x.filename!,sha256:sha,size:x.size!,createdAt:Date.now(),chunkBytes:CHUNK_BYTES};
    await publishPrivate(dir,"manifest.json",Buffer.from(JSON.stringify(m)));
  }
  if(!await exists(dir))return fail("TRANSFER_NOT_FOUND");
  const m=await loadManifest(dir);
  if(m.id!==id||m.owner!==scope||m.sha256!==sha)return fail("TRANSFER_BINDING");
  if(op==="begin"&&(m.filename!==x.filename||m.size!==x.size))return fail("TRANSFER_BINDING");
  if(m.size>limit)return fail("SIZE_INVALID");
  const targetName=id+"-"+m.filename,target=join(root,targetName);
  const common={ok:true,transferId:id,sha256:sha,size:m.size,chunkBytes:CHUNK_BYTES,automatic_retry_allowed:false};
  if(await exists(target)){
    if(op==="abort")return fail("TRANSFER_ALREADY_COMMITTED");
    await verifyFinal(target,m);
    return {...common,status:"WEB_ARTIFACT_IMPORTED",artifactRef:targetName,mime:"application/pdf",nextOffset:m.size,state:"committed",mutation_attempted:false};
  }
  if(await exists(join(dir,"aborted"))){
    if(op==="abort"||op==="status")return {...common,status:"WEB_ARTIFACT_TRANSFER_ABORTED",state:"aborted",nextOffset:0,mutation_attempted:false};
    return fail("TRANSFER_ABORTED");
  }
  if(Date.now()-m.createdAt>TTL_MS)return fail("TRANSFER_EXPIRED");
  let next=await nextOffset(dir,m);
  if(op==="status"||op==="begin")return {...common,status:"WEB_ARTIFACT_TRANSFER_READY",state:"receiving",nextOffset:next,mutation_attempted:op==="begin"};
  if(op==="abort"){
    await publishPrivate(dir,"aborted",Buffer.from("aborted"));
    for(const e of await readdir(dir))if(/^part-\d{6}\.part$|^\.tmp-[0-9a-f-]+\.partial$/.test(e))await unlink(join(dir,e));
    return {...common,status:"WEB_ARTIFACT_TRANSFER_ABORTED",state:"aborted",nextOffset:0,mutation_attempted:true};
  }
  if(op==="append"){
    const at=x.offset!,bytes=Buffer.from(x.encoded!,"base64");
    if(at%CHUNK_BYTES!==0||at>=m.size||bytes.length!==Math.min(CHUNK_BYTES,m.size-at)||bytes.toString("base64")!==x.encoded)return fail("CHUNK_SIZE_MISMATCH");
    if(digest(bytes)!==x.chunkSha256!.toLowerCase())return fail("CHUNK_HASH_MISMATCH");
    const name=partName(at/CHUNK_BYTES),p=join(dir,name);
    if(at<next){await privateFile(p);if(digest(await readFile(p))!==x.chunkSha256!.toLowerCase())return fail("CHUNK_REPLAY_CONFLICT");return {...common,status:"WEB_ARTIFACT_CHUNK_ACCEPTED",state:"receiving",nextOffset:next,mutation_attempted:false};}
    if(at!==next)return fail("TRANSFER_OFFSET_MISMATCH");
    if(at===0&&bytes.subarray(0,5).toString("ascii")!=="%PDF-")return fail("TYPE_INVALID");
    await publishPrivate(dir,name,bytes);next+=bytes.length;
    return {...common,status:"WEB_ARTIFACT_CHUNK_ACCEPTED",state:"receiving",nextOffset:next,mutation_attempted:true};
  }
  if(op!=="commit"||next!==m.size)return fail("TRANSFER_INCOMPLETE");
  const temp=join(dir,".tmp-"+randomUUID()+".partial"),fd=await open(temp,"wx",0o600),h=createHash("sha256");
  try{
    try{for(let at=0;at<m.size;at+=CHUNK_BYTES){const part=join(dir,partName(at/CHUNK_BYTES));await privateFile(part);const b=await readFile(part);if(b.length!==Math.min(CHUNK_BYTES,m.size-at))return fail("CHUNK_SIZE_MISMATCH");if(at===0&&b.subarray(0,5).toString("ascii")!=="%PDF-")return fail("TYPE_INVALID");h.update(b);await fd.writeFile(b);}await fd.sync();}
    finally{await fd.close();}
    if(h.digest("hex")!==sha)return fail("HASH_MISMATCH");
    await chmod(temp,0o640);await link(temp,target);
  }finally{await unlink(temp).catch(()=>{});}
  // Final path is published only after digest matches. A restart before
  // cleanup leaves harmless owner-private parts; status can recover receipt.
  for(let at=0;at<m.size;at+=CHUNK_BYTES)await unlink(join(dir,partName(at/CHUNK_BYTES))).catch(()=>{});
  return {...common,status:"WEB_ARTIFACT_IMPORTED",artifactRef:targetName,mime:"application/pdf",state:"committed",nextOffset:m.size,mutation_attempted:true};
}
export function verifyArtifactTransferResult(x:ArtifactRequest,v:Record<string,unknown>):boolean {
  if(v.ok!==true)return true;
  if(!x.operation||x.operation==="single")return v.status==="WEB_ARTIFACT_IMPORTED"&&v.sha256===x.expectedSha256.toLowerCase()&&v.mime==="application/pdf"&&typeof v.artifactRef==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}\.pdf$/i.test(v.artifactRef)&&Number.isInteger(v.size)&&Number(v.size)>0&&Number(v.size)<=5*1024*1024;
  if(v.transferId!==x.transferId!.toLowerCase()||v.sha256!==x.expectedSha256.toLowerCase()||v.chunkBytes!==CHUNK_BYTES||!Number.isSafeInteger(v.size)||Number(v.size)<1||Number(v.size)>MAX_BYTES||!Number.isSafeInteger(v.nextOffset)||Number(v.nextOffset)<0||Number(v.nextOffset)>Number(v.size)||(x.operation==="begin"&&v.size!==x.size))return false;
  if(v.status==="WEB_ARTIFACT_IMPORTED")return v.state==="committed"&&v.nextOffset===v.size&&v.mime==="application/pdf"&&typeof v.artifactRef==="string"&&v.artifactRef.startsWith(v.transferId+"-")&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,180}\.pdf$/i.test(v.artifactRef);
  if(v.status==="WEB_ARTIFACT_TRANSFER_ABORTED")return ["abort","status"].includes(x.operation)&&v.state==="aborted"&&v.nextOffset===0;
  if(v.status==="WEB_ARTIFACT_CHUNK_ACCEPTED")return x.operation==="append"&&v.state==="receiving"&&Number(v.nextOffset)>x.offset!;
  return v.status==="WEB_ARTIFACT_TRANSFER_READY"&&["begin","status"].includes(x.operation)&&v.state==="receiving";
}
