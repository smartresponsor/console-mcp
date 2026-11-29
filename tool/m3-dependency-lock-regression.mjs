import assert from "node:assert/strict";
import {readFile,realpath,stat} from "node:fs/promises";
import {createHash} from "node:crypto";
import path from "node:path";
const root=process.cwd(),lockBytes=await readFile(path.join(root,"package-lock.json"));
const digest=createHash("sha256").update(lockBytes).digest("hex");
assert.equal(digest,"577d109e05a8357929a313d4b2fd8b5c72c66cdde083316a293b1190d9bb9770");
const lock=JSON.parse(lockBytes),pkg=JSON.parse(await readFile(path.join(root,"package.json"),"utf8"));
for(const key of ["dependencies","devDependencies","optionalDependencies"])assert.deepEqual(pkg[key]??{},lock.packages[""][key]??{});
const modules=await realpath(path.join(root,"node_modules"));
const missing=[];let matched=0;
for(const [relative,entry] of Object.entries(lock.packages)){
 if(!relative)continue;
 assert(relative.startsWith("node_modules/")&&!relative.split("/").includes(".."));
 const file=path.join(root,relative,"package.json");
 try{
  const actual=await realpath(file);
  const rel=path.relative(modules,actual);
  assert(!rel.startsWith(".."+path.sep)&&rel!==".."&&!path.isAbsolute(rel));
  const meta=JSON.parse(await readFile(actual,"utf8"));
  assert.equal(meta.version,entry.version,relative);matched++;
 }catch(e){
  if(e.code==="ENOENT"&&entry.optional===true)missing.push(relative);else throw e;
 }
}
for(const [name,version] of Object.entries({"hono":"4.13.18","@hono/node-server":"2.1.8","fast-uri":"3.1.9","ip-address":"10.7.5","@modelcontextprotocol/sdk":"1.32.2","zod":"4.6.7","body-parser":"2.4.0","proxy-addr":"2.0.8","qs":"6.16.1"}))
 assert.equal(lock.packages["node_modules/"+name].version,version);
console.log(JSON.stringify({status:"M3_LOCK_GRAPH_METADATA_PASS",matched,optionalMissing:missing.length,lockSha256:digest,securityAuditPerformed:false,byteIntegrityAttested:false}));
