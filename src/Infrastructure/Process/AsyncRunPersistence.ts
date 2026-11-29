import {constants} from "node:fs";
import {open,lstat,realpath,rename,mkdir,type FileHandle} from "node:fs/promises";
import {randomUUID} from "node:crypto";
import path from "node:path";

export async function syncRunDirectory(dir:string):Promise<void>{
 if(process.platform!=="linux")return;
 const fd=await open(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 try{await fd.sync();}finally{await fd.close();}
}
export async function ensureRunDirectory(dir:string):Promise<void>{
 // On Linux sync each newly created directory's parent, including metadata root.
 if(process.platform!=="linux"){await mkdir(dir,{recursive:true});return;}
 const first=await mkdir(dir,{recursive:true,mode:0o700});
 if(await realpath(dir)!==dir)throw new Error("ASYNC_DIRECTORY_ALIAS");
 if(first){
  let current=dir;
  for(;;){
   await syncRunDirectory(current);
   const parent=path.dirname(current);
   if(current===first){await syncRunDirectory(parent);break;}
   if(parent===current)throw new Error("ASYNC_DIRECTORY_BOUNDARY");
   current=parent;
  }
 }
}
export async function assertRunFile(fd:FileHandle,file:string):Promise<void>{
 const a=await fd.stat(),b=await lstat(file);
 if(!a.isFile()||!b.isFile()||a.nlink!==1||a.dev!==b.dev||a.ino!==b.ino||
    (process.platform==="linux"&&(a.uid!==process.getuid?.()||(a.mode&0o022)!==0)))throw new Error("ASYNC_FILE_CUSTODY");
}
export async function openRunFile(file:string,flags:number):Promise<FileHandle>{
 if(process.platform==="linux"&&await realpath(path.dirname(file))!==path.dirname(file))throw new Error("ASYNC_DIRECTORY_ALIAS");
 const fd=await open(file,flags|(process.platform==="linux"?constants.O_NOFOLLOW|constants.O_NONBLOCK:0),0o600);
 try{await assertRunFile(fd,file);return fd;}catch(e){await fd.close();throw e;}
}
export async function atomicRunWrite(file:string,content:string):Promise<void>{
 const temp=file+"."+process.pid+"."+randomUUID()+".tmp";
 const fd=await openRunFile(temp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL);
 try{
  await fd.writeFile(content,"utf8");await fd.sync();await assertRunFile(fd,temp);
  await rename(temp,file);await assertRunFile(fd,file);await syncRunDirectory(path.dirname(file));
 }finally{await fd.close();}
 // Failure retains any temporary evidence for reconciliation.
}
export async function readRunFile(file:string,limit:number):Promise<Buffer>{
 const fd=await openRunFile(file,constants.O_RDONLY);
 try{
  const a=await fd.stat({bigint:true});
  if(a.size<0n||a.size>BigInt(limit))throw new Error("ASYNC_RECORD_LIMIT");
  const bytes=Buffer.alloc(Number(a.size)+1);
  const {bytesRead}=await fd.read(bytes,0,bytes.length,0);
  const b=await fd.stat({bigint:true});
  await assertRunFile(fd,file);
  if(bytesRead!==Number(a.size)||a.size!==b.size||a.mtimeNs!==b.mtimeNs||a.ctimeNs!==b.ctimeNs)throw new Error("ASYNC_RECORD_DRIFT");
  return bytes.subarray(0,bytesRead);
 }finally{await fd.close();}
}
export async function readRunOutput(file:string,offset:number,limit:number):Promise<{bytes:Buffer;offset:number;nextOffset:number;totalBytes:number}>{
 if(!Number.isSafeInteger(offset)||!Number.isSafeInteger(limit)||limit<1||limit>262144)throw new Error("ASYNC_OUTPUT_RANGE");
 const fd=await openRunFile(file,constants.O_RDONLY);
 try{
  const st=await fd.stat();
  if(st.size>16*1024*1024)throw new Error("ASYNC_OUTPUT_LIMIT");
  const start=Math.min(Math.max(0,offset),st.size),bytes=Buffer.alloc(Math.min(limit,st.size-start));
  const {bytesRead}=await fd.read(bytes,0,bytes.length,start);
  await assertRunFile(fd,file);
  const after=await fd.stat();
  if(after.size<st.size||after.size>16*1024*1024||bytesRead!==bytes.length)throw new Error("ASYNC_OUTPUT_DRIFT");
  return {bytes:bytes.subarray(0,bytesRead),offset:start,nextOffset:start+bytesRead,totalBytes:st.size};
 }finally{await fd.close();}
}
