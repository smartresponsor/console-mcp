import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { realpath,open,lstat } from 'node:fs/promises';
import { constants } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import { createHash } from 'node:crypto';
import type { ConsolePolicy } from '../Policy/ConsolePolicy.js';
import type { ConsoleAuthConfig } from '../Security/Auth/ConsoleAuth.js';
import { assertReadablePath } from '../Policy/PathGuard.js';
import { buildConsoleToolRegistration,textResult } from './common.js';
import { inspectZip } from '../service/archive-inspection.js';

async function inspectFile(policy:ConsolePolicy,candidate:string,read:boolean){
  const checked=assertReadablePath(candidate,policy.deniedPath,policy.allowedRoots);
  const canonical=await realpath(checked);
  assertReadablePath(canonical,policy.deniedPath,policy.allowedRoots);
  const before=await lstat(canonical,{bigint:true});
  if(!before.isFile())throw new Error('Regular file within configured read limit required');
  // Linux: prevent final-component symlink and FIFO swap from blocking open.
  // Other platforms retain the pre/post identity checks; this is not a
  // cross-platform atomic directory-walk or hostile same-UID isolation proof.
  const flags=process.platform==='linux'
    ?constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK:constants.O_RDONLY;
  const handle=await open(canonical,flags);
  try{
    const same=(a:BigIntStats,b:BigIntStats)=>a.dev===b.dev&&a.ino===b.ino&&a.mode===b.mode&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
    const verifyPath=async(info:BigIntStats)=>{
      if(await realpath(checked)!==canonical||!same(info,await lstat(canonical,{bigint:true})))throw new Error('File changed during inspection');
      if(process.platform==='linux'){
        const opened=await realpath('/proc/self/fd/'+handle.fd);
        if(opened!==canonical)throw new Error('Opened file identity changed during inspection');
        assertReadablePath(opened,policy.deniedPath,policy.allowedRoots);
      }
    };
    const info=await handle.stat({bigint:true});
    if(!info.isFile()||!same(before,info))throw new Error('File changed during inspection');
    if(read&&info.size>BigInt(Math.min(policy.maxFileBytes,64*1024*1024)))throw new Error('Regular file within configured read limit required');
    if(info.size>BigInt(Number.MAX_SAFE_INTEGER))throw new Error('File size is not safely representable');
    await verifyPath(info);
    const sizeBytes=Number(info.size),bytes=read?Buffer.alloc(sizeBytes):undefined;
    if(bytes){let offset=0;while(offset<bytes.length){const {bytesRead}=await handle.read(bytes,offset,bytes.length-offset,offset);if(!bytesRead)throw new Error('File changed during inspection');offset+=bytesRead;}}
    if(!same(info,await handle.stat({bigint:true})))throw new Error('File changed during inspection');
    await verifyPath(info);
    return {path:canonical,sizeBytes,modifiedAt:info.mtime.toISOString(),bytes};
  }finally{await handle.close();}
}
export function registerArchiveInspectionTools(server:McpServer,policy:ConsolePolicy,auth:ConsoleAuthConfig):void{
  server.registerTool('read_.file.metadata.inspect',{
    description:'Inspect allowed regular-file metadata and optional bounded SHA-256 without changing it.',
    inputSchema:z.object({filePath:z.string().min(1),sha256:z.boolean().default(false)}).strict(),...buildConsoleToolRegistration(auth),
  },async({filePath,sha256})=>{
    const {bytes,...metadata}=await inspectFile(policy,filePath,sha256);
    return textResult({ok:true,...metadata,sha256:bytes?createHash('sha256').update(bytes).digest('hex'):undefined});
  });
  server.registerTool('read_.archive.zip.inspect',{
    description:'Inspect bounded ZIP entries and flag traversal/symlinks without extraction. ZIP64/encryption are refused.',
    inputSchema:z.object({archivePath:z.string().min(1)}).strict(),...buildConsoleToolRegistration(auth),
  },async({archivePath})=>{
    const file=await inspectFile(policy,archivePath,true);
    return textResult({...inspectZip(file.bytes!),path:file.path});
  });
  server.registerTool('read_.archive.zip.verify',{
    description:'Verify bounded ZIP CRC and local/central structure in memory, without extracting or executing entries.',
    inputSchema:z.object({archivePath:z.string().min(1)}).strict(),...buildConsoleToolRegistration(auth),
  },async({archivePath})=>{
    const file=await inspectFile(policy,archivePath,true);
    return textResult({...inspectZip(file.bytes!,true),path:file.path});
  });
}
