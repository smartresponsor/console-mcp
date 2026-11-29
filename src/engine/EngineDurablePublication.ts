import {constants} from "node:fs";
import {open,lstat,realpath,rename,link,unlink,type FileHandle} from "node:fs/promises";
import {randomBytes} from "node:crypto";
import path from "node:path";

export async function syncEngineDirectory(dir:string):Promise<void>{
 const fd=await open(dir,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 try{await fd.sync();}finally{await fd.close();}
}
export async function assertEngineOwnedDirectory(dir:string):Promise<string>{
 const resolved=await realpath(dir),s=await lstat(resolved);
 if(!s.isDirectory()||s.uid!==process.getuid?.()||(s.mode&0o022)!==0)throw new Error("ENGINE_ADMISSION_DIRECTORY_CUSTODY");
 return resolved;
}
function same(a:Awaited<ReturnType<FileHandle["stat"]>>,b:Awaited<ReturnType<FileHandle["stat"]>>){
 return a.dev===b.dev&&a.ino===b.ino;
}
export async function assertEngineFileBinding(fd:FileHandle,name:string):Promise<void>{
 const a=await fd.stat(),b=await lstat(name);
 if(!a.isFile()||a.nlink!==1||a.uid!==process.getuid?.()||(a.mode&0o022)!==0||!same(a,b))throw new Error("ENGINE_PUBLICATION_FILE_CUSTODY");
}
export async function readEngineRevision(name:string):Promise<Buffer>{
 const fd=await open(name,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
 try{
  await assertEngineFileBinding(fd,name);
  const a=await fd.stat({bigint:true});
  if(a.size<=0n||a.size>4194304n)throw new Error("ENGINE_PUBLICATION_RECORD_LIMIT");
  const buffer=Buffer.alloc(Number(a.size)+1);
  const result=await fd.read(buffer,0,buffer.length,0);
  const b=await fd.stat({bigint:true});
  await assertEngineFileBinding(fd,name);
  if(result.bytesRead!==Number(a.size)||a.size!==b.size||a.mtimeNs!==b.mtimeNs||a.ctimeNs!==b.ctimeNs)throw new Error("ENGINE_PUBLICATION_REVISION_DRIFT");
  return buffer.subarray(0,result.bytesRead);
 }finally{await fd.close();}
}
export async function durableEngineWrite(name:string,data:string,replace:boolean):Promise<void>{
 const dir=path.dirname(name),tmp=name+".pending."+process.pid+"."+randomBytes(12).toString("hex");
 const fd=await open(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try{
  await fd.writeFile(data,"utf8");await fd.sync();await assertEngineFileBinding(fd,tmp);
  if(replace){
   // The caller holds the engine management lock and has verified revision.
   await rename(tmp,name);
  }else{
   // Exclusive publication, never overwrite an existing request.
   await link(tmp,name);await unlink(tmp);
  }
  await assertEngineFileBinding(fd,name);
  await syncEngineDirectory(dir);
 }finally{await fd.close();}
 // On failure, leave any pending member for explicit reconciliation.
}
export async function durableEngineAppend(name:string,data:string):Promise<void>{
 const fd=await open(name,constants.O_WRONLY|constants.O_APPEND|constants.O_CREAT|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
 try{
  await assertEngineFileBinding(fd,name);
  const bytes=Buffer.from(data,"utf8");
  const result=await fd.write(bytes,0,bytes.length,null);
  if(result.bytesWritten!==bytes.length)throw new Error("ENGINE_EVENT_APPEND_INCOMPLETE");
  await fd.sync();await assertEngineFileBinding(fd,name);
  await syncEngineDirectory(path.dirname(name));
 }finally{await fd.close();}
}
export async function acquireDurableEngineLock(name:string):Promise<FileHandle>{
 const fd=await open(name,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try{
  await fd.writeFile(JSON.stringify({pid:process.pid,created_at:new Date().toISOString()})+"\n");
  await fd.sync();await assertEngineFileBinding(fd,name);await syncEngineDirectory(path.dirname(name));return fd;
 }catch(error){await fd.close();throw error;}
}
export async function releaseDurableEngineLock(name:string,fd:FileHandle):Promise<void>{
 try{await assertEngineFileBinding(fd,name);await unlink(name);await syncEngineDirectory(path.dirname(name));}
 finally{await fd.close();}
}
