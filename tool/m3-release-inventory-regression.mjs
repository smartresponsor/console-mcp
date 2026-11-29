import assert from "node:assert/strict";
import {mkdtemp,mkdir,writeFile,rm,symlink,link,readFile} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {inventory} from "./runtime-release-provenance.mjs";
import {resolveVersion,digest} from "./runtime-version-store.mjs";
const tmp=await mkdtemp(path.join(os.tmpdir(),"m3-version-inventory-"));
try{
 const root=path.join(tmp,"version");await mkdir(path.join(root,"dist"),{recursive:true});
 const entry=path.join(root,"dist/index.js");await writeFile(entry,"export const fixture=true;\n");
 const lock=path.join(root,"package-lock.json");await writeFile(lock,"{}");
 const manifest=path.join(root,"version.json");
 const seal={schema:2,commit:"a".repeat(40),entry:"dist/index.js",
  provenance:{node:process.version,lockfileSha256:digest(await readFile(lock)),installer:"npm-ci-omit-dev-ignore-scripts"},
  files:await inventory(root)};
 const bytes=JSON.stringify(seal);await writeFile(manifest,bytes);
 const reference={manifest,sha256:digest(bytes)};
 assert.equal((await resolveVersion(reference)).commit,seal.commit);
 await writeFile(entry,"altered");await assert.rejects(resolveVersion(reference),/artifact_hash_mismatch/);
 await writeFile(entry,"export const fixture=true;\n");
 const extra=path.join(root,"extra.js");await writeFile(extra,"x");await assert.rejects(resolveVersion(reference),/release_inventory_mismatch/);await rm(extra);
 await link(manifest,path.join(tmp,"hard-manifest"));
 await assert.rejects(resolveVersion(reference),/unsafe_manifest_file/);await rm(path.join(tmp,"hard-manifest"));
 if(process.platform!=="win32"){
  const alias=path.join(tmp,"alias");await symlink(root,alias,"dir");
  await assert.rejects(resolveVersion({...reference,manifest:path.join(alias,"version.json")}),/manifest_root_alias/);
  const external=path.join(tmp,"external.json");await writeFile(external,bytes);await rm(manifest);await symlink(external,manifest);
  await assert.rejects(resolveVersion(reference),/unsafe_manifest_file/);
  await rm(manifest);await writeFile(manifest,bytes);
  await rm(entry);await symlink(lock,entry);
  await assert.rejects(resolveVersion(reference),/artifact_escape/);
 }
 console.log("M3_RELEASE_INVENTORY_PASS regular manifest, alias, hardlink, changed and extra payload rejection");
}finally{await rm(tmp,{recursive:true,force:true});}
