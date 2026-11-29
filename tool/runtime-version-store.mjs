import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, open, rename, realpath, lstat, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

export const digest = bytes => createHash('sha256').update(bytes).digest('hex');
export async function fileDigest(file) {
  const hash=createHash('sha256');
  for await(const chunk of createReadStream(file,{highWaterMark:65536}))hash.update(chunk);
  return hash.digest('hex');
}
export async function readJson(file) { return JSON.parse(await readFile(file, 'utf8')); }

// Same-directory rename is the commit point. Never delete the destination first.
export async function atomicJson(file, value) {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(JSON.stringify(value, null, 2)); await handle.sync(); }
    finally { await handle.close(); }
    await rename(temporary, file);
  } catch (error) { await rm(temporary, { force: true }); throw error; }
}

export async function resolveVersion(reference) {
  if (!reference || !path.isAbsolute(reference.manifest) || !/^[a-f0-9]{64}$/.test(reference.sha256)) throw Error('invalid_version_reference');
  const manifestPath=path.resolve(reference.manifest);
  const parent=path.dirname(manifestPath);
  const parentReal=await realpath(parent);
  if(path.relative(parent,parentReal)!=="")throw Error('manifest_root_alias');
  const observed=await lstat(manifestPath);
  if(!observed.isFile()||observed.isSymbolicLink()||observed.nlink!==1||observed.size>32*1024*1024)throw Error('unsafe_manifest_file');
  const handle=await open(manifestPath,'r');
  let bytes;
  try{
    const before=await handle.stat();
    if(!before.isFile()||before.dev!==observed.dev||before.ino!==observed.ino||before.size!==observed.size||before.nlink!==1)throw Error('unsafe_manifest_file');
    const buffer=Buffer.alloc(before.size+1);let length=0;
    while(length<buffer.length){
      const {bytesRead}=await handle.read(buffer,length,buffer.length-length,length);
      if(!bytesRead)break;
      length+=bytesRead;
    }
    const after=await handle.stat(),entry=await lstat(manifestPath);
    if(length!==before.size||after.size!==before.size||before.mtimeMs!==after.mtimeMs||before.ctimeMs!==after.ctimeMs||
       entry.isSymbolicLink()||entry.dev!==after.dev||entry.ino!==after.ino||entry.nlink!==1||after.nlink!==1)throw Error('unsafe_manifest_file');
    bytes=buffer.subarray(0,length);
  }finally{await handle.close();}
  if (digest(bytes) !== reference.sha256) throw Error('manifest_hash_mismatch');
  const manifest = JSON.parse(bytes);
  if (![1,2].includes(manifest.schema) || !/^[a-f0-9]{40}$/.test(manifest.commit) || !Array.isArray(manifest.files) || !manifest.files.length) throw Error('invalid_manifest');
  const root = parentReal;
  const seen = new Set();
  for (const file of manifest.files) {
    if (typeof file.path !== 'string' || !/^[a-zA-Z0-9_@.+/-]+$/.test(file.path) || file.path.split('/').some(p => !p || p === '.' || p === '..') || path.isAbsolute(file.path) || !/^[a-f0-9]{64}$/.test(file.sha256) || seen.has(file.path)) throw Error('unsafe_artifact');
    seen.add(file.path);
    const target = path.join(root, file.path);
    const entry=await lstat(target);
    if(!entry.isFile()||entry.isSymbolicLink())throw Error('artifact_escape');
    const actual = await realpath(target);
    const relative = path.relative(root, actual);
    if (relative==='..'||relative.startsWith('..'+path.sep)||path.isAbsolute(relative)||path.relative(target,actual)!=='') throw Error('artifact_escape');
    if (await fileDigest(actual) !== file.sha256) throw Error('artifact_hash_mismatch');
  }
  if (!seen.has(manifest.entry)) throw Error('entry_not_verified');
  if(manifest.schema===2){
    if(path.basename(manifestPath)!=='version.json')throw Error('invalid_manifest_filename');
    const {inventory}=await import('./runtime-release-provenance.mjs');
    if(JSON.stringify(await inventory(root))!==JSON.stringify(manifest.files))throw Error('release_inventory_mismatch');
    const lock=manifest.files.find(f=>f.path==='package-lock.json');
    if(!lock || lock.sha256!==manifest.provenance?.lockfileSha256 || manifest.provenance?.installer!=='npm-ci-omit-dev-ignore-scripts' || manifest.provenance.node!==process.version)throw Error('dependency_provenance_missing');
  }
  return { root, entry: path.join(root, manifest.entry), commit: manifest.commit, reference };
}
