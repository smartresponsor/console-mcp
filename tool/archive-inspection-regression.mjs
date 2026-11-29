import assert from 'node:assert/strict';
import {deflateRawSync} from 'node:zlib';
import {mkdtemp,writeFile,readFile,unlink,rmdir,symlink} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {inspectZip,crc32} from '../dist/service/archive-inspection.js';
import {registerArchiveInspectionTools} from '../dist/tool/archive-inspection.js';
function fixture(name='safe/file.txt',method=8,content=Buffer.from('preserve source')){
  const filename=Buffer.from(name), packed=method===8?deflateRawSync(content):content,crc=crc32(content);
  const local=Buffer.alloc(30);local.writeUInt32LE(0x04034b50);local.writeUInt16LE(method,8);local.writeUInt32LE(crc,14);local.writeUInt32LE(packed.length,18);local.writeUInt32LE(content.length,22);local.writeUInt16LE(filename.length,26);
  const central=Buffer.alloc(46);central.writeUInt32LE(0x02014b50);central.writeUInt16LE(method,10);central.writeUInt32LE(crc,16);central.writeUInt32LE(packed.length,20);central.writeUInt32LE(content.length,24);central.writeUInt16LE(filename.length,28);
  const end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50);end.writeUInt16LE(1,8);end.writeUInt16LE(1,10);end.writeUInt32LE(46+filename.length,12);end.writeUInt32LE(local.length+filename.length+packed.length,16);
  return Buffer.concat([local,filename,packed,central,filename,end]);
}
function descriptorFixture(signed){
 const bytes=fixture('safe.txt'),oldOffset=bytes.readUInt32LE(bytes.length-6);
 const central=Buffer.from(bytes.subarray(oldOffset,bytes.length-22));
 const end=Buffer.from(bytes.subarray(bytes.length-22));
 const local=Buffer.from(bytes.subarray(0,oldOffset));
 const descriptor=Buffer.alloc(signed?16:12),at=signed?4:0;
 if(signed)descriptor.writeUInt32LE(0x08074b50,0);
 for(let i=0;i<3;i++)descriptor.writeUInt32LE(central.readUInt32LE(16+i*4),at+i*4);
 local.writeUInt16LE(8,6);local.fill(0,14,26);central.writeUInt16LE(8,8);
 end.writeUInt32LE(oldOffset+descriptor.length,16);
 return {bytes:Buffer.concat([local,descriptor,central,end]),offset:oldOffset,at};
}
for(const signed of [true,false]){
 const d=descriptorFixture(signed);assert.equal(inspectZip(d.bytes,true).verified,true);
 const bad=Buffer.from(d.bytes);bad[d.offset+d.at]^=1;
 assert.throws(()=>inspectZip(bad,true),/data descriptor/);
 assert.throws(()=>inspectZip(bad,false),/data descriptor/);
 const missing=Buffer.concat([d.bytes.subarray(0,d.offset),d.bytes.subarray(d.offset+(signed?16:12))]);
 missing.writeUInt32LE(d.offset,missing.length-6);assert.throws(()=>inspectZip(missing,true),/data descriptor/);
}
assert.equal(crc32(Buffer.from('123456789')),0xcbf43926);
for(const method of [0,8])assert.equal(inspectZip(fixture('safe.txt',method),true).verified,true);
for(const name of ['../escape','/absolute','C:alternate','a\\b','bad\0file'])assert.equal(inspectZip(fixture(name),true).ok,false);
const broken=fixture();broken[30+Buffer.byteLength('safe/file.txt')]^=0x7f;
assert.throws(()=>inspectZip(broken,true));
assert.throws(()=>inspectZip(Buffer.alloc(10),true));
const mismatch=fixture();mismatch[30]^=1;assert.throws(()=>inspectZip(mismatch,true),/mismatch/);
const encrypted=fixture();encrypted.writeUInt16LE(1,6);encrypted.writeUInt16LE(1,encrypted.length-22-46-Buffer.byteLength('safe/file.txt')+8);assert.throws(()=>inspectZip(encrypted,true),/Encrypted/);
const large=fixture();const cd=large.readUInt32LE(large.length-6);large.writeUInt32LE(40*1024*1024,cd+24);assert.throws(()=>inspectZip(large,true));
const root=await mkdtemp(path.join(tmpdir(),'archive-proof-')),file=path.join(root,'fixture.zip'),denied=path.join(root,'.env');
try{
 const bytes=fixture();await writeFile(file,bytes);await writeFile(denied,'private sentinel');
 const tools=new Map();const policy={allowedRoots:[root],maxFileBytes:1024*1024,deniedPath:{denyBasenames:['.env'],denyExtensions:[],denyPathFragments:[],allowlist:[]}};
 registerArchiveInspectionTools({registerTool:(name,definition,handler)=>tools.set(name,handler)},policy,{mode:'bearer',bearerToken:'fixture'});
 for(const name of ['read_.archive.zip.inspect','read_.archive.zip.verify'])assert.equal(JSON.parse((await tools.get(name)({archivePath:file})).content[0].text).ok,true);
 await assert.rejects(()=>tools.get('read_.file.metadata.inspect')({filePath:denied,sha256:true}),/policy/);
 await assert.rejects(()=>tools.get('read_.file.metadata.inspect')({filePath:path.dirname(root),sha256:true}),/outside/);
 const meta=JSON.parse((await tools.get('read_.file.metadata.inspect')({filePath:file,sha256:true})).content[0].text);
 assert.equal(meta.sha256,createHash('sha256').update(bytes).digest('hex'));assert.equal(meta.sizeBytes,bytes.length);
 await assert.rejects(()=>tools.get('read_.file.metadata.inspect')({filePath:root,sha256:false}),/Regular file/);
 if(process.platform==='linux'){
  const fifo=path.join(root,'fixture.fifo'),alias=path.join(root,'alias');
  try{
   execFileSync('/usr/bin/mkfifo',[fifo]);await assert.rejects(()=>tools.get('read_.file.metadata.inspect')({filePath:fifo,sha256:false}),/Regular file/);
   await symlink(denied,alias);await assert.rejects(()=>tools.get('read_.file.metadata.inspect')({filePath:alias,sha256:true}),/policy/);
  }finally{await unlink(fifo).catch(()=>{});await unlink(alias).catch(()=>{});}
 }
 policy.maxFileBytes=1;await assert.rejects(()=>tools.get('read_.archive.zip.verify')({archivePath:file}),/read limit/);
 assert.deepEqual(await readFile(file),bytes);assert.equal(await readFile(denied,'utf8'),'private sentinel');
 console.log('ARCHIVE_INSPECTION_REGRESSION_PASS: stored/deflate CRC, hostile paths, corruption, header mismatch, encryption, size limits, policy and preserved files');
}finally{await unlink(file);await unlink(denied);await rmdir(root);}
