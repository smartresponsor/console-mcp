import {randomUUID,createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,lstat,open,link,unlink,realpath} from 'node:fs/promises';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
const run=promisify(execFile);
const win=process.platform==='win32';
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
async function winCheck(operation,directory,source='',destination='') {
 const systemRoot=process.env.SystemRoot;
 if(!systemRoot||!path.isAbsolute(systemRoot))throw Error('ACTION_EVIDENCE_WINDOWS_ROOT');
 const ps=path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
 const script=fileURLToPath(new URL('./action-evidence-windows.ps1',import.meta.url));
 const args=['-NoProfile','-NonInteractive','-File',script,'-Operation',operation,'-Directory',directory];
 if(operation==='publish')args.push('-SourceName',source,'-DestinationName',destination);
 if(operation==='check-record')args.push('-SourceName',source);
 await run(ps,args,{timeout:20000,windowsHide:true,maxBuffer:65536});
}
const hash=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
async function dirSync(p) {
 if(win)return; // Windows publication uses same-directory WRITE_THROUGH move.
 const fd=await open(p,constants.O_RDONLY|constants.O_DIRECTORY|constants.O_NOFOLLOW);
 try {await fd.sync();} finally {await fd.close();}
}
async function safeDir(p,create=false) {
 if(create) await mkdir(p,{mode:0o700}).catch(e=>{if(e.code!=='EEXIST')throw e;});
 if(win){await winCheck('check',p);return;}
 const st=await lstat(p);
 if(!st.isDirectory()||st.isSymbolicLink()||st.uid!==process.getuid()||(st.mode&0o022)!==0||await realpath(p)!==p) throw Error('ACTION_EVIDENCE_CUSTODY');
}
async function publish(directory,name,record) {
 const tmp=path.join(directory,'.'+randomUUID()+'.tmp'),dest=path.join(directory,name);
 const fd=await open(tmp,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
 try {
  try {await fd.writeFile(JSON.stringify(record)+'\n');await fd.sync();}finally{await fd.close();}
  // Atomic no-replace publication, then durable directory entry.
  if(win) await winCheck('publish',directory,path.basename(tmp),name);
  else {await link(tmp,dest);await dirSync(directory);}
 }finally{await unlink(tmp).catch(()=>{});}
}
export async function beginActionEvidence({root,kind,before,binding,correlation,receiptId=null,actionId=null}) {
 if(!win&&(process.platform!=='linux'||typeof process.getuid!=='function'))throw Error('ACTION_EVIDENCE_PLATFORM_UNADMITTED');
 if(!['click','submit'].includes(kind)||typeof root!=='string'||!path.isAbsolute(root))throw Error('ACTION_EVIDENCE_SCOPE');
 root=path.resolve(root);await safeDir(root);
 const dir=path.join(root,'action-evidence');await safeDir(dir,true);await dirSync(root);
 const id=actionId??randomUUID();
 if(typeof id!=='string'||!idPattern.test(id))throw Error('ACTION_EVIDENCE_SCOPE');
 const record={schemaVersion:1,id,kind,phase:'intent',createdAt:new Date().toISOString(),
  identitySha256:hash([before.targetId,before.browserSessionId]),revisionSha256:hash([before.pageRevision,before.formRevision,before.reviewHash]),
  bindingSha256:hash(binding),correlationSha256:hash(correlation??null),receiptSha256:hash(receiptId),automaticRetryAllowed:false};
 await publish(dir,id+'.intent.json',record);
 return {id,dir,intentSha256:hash(record)};
}
export async function finishActionEvidence(action,disposition) {
 if(!action||!['verified','uncertain','validation_failed','not_attempted'].includes(disposition))throw Error('ACTION_EVIDENCE_DISPOSITION');
 await safeDir(action.dir);
 const record={schemaVersion:1,id:action.id,intentSha256:action.intentSha256,phase:'terminal',disposition,
  completedAt:new Date().toISOString(),automaticRetryAllowed:false};
 await publish(action.dir,action.id+'.terminal.json',record);
 return {actionEvidenceId:action.id,actionEvidenceSha256:hash(record)};
}

async function readRecord(directory,name) {
 const member=path.join(directory,name);
 const prior=await lstat(member);
 if(win)await winCheck('check-record',directory,name);
 if(!prior.isFile()||prior.isSymbolicLink()||prior.nlink!==1)throw Error('ACTION_EVIDENCE_RECORD_CUSTODY');
 const f=await open(member,constants.O_RDONLY|(win?0:constants.O_NOFOLLOW|constants.O_NONBLOCK));
 try {
  const st=await f.stat();
  if(!st.isFile()||(!win&&(st.uid!==process.getuid()||(st.mode&0o077)!==0))||st.size>16384||st.nlink!==1||st.ino!==prior.ino||st.dev!==prior.dev) throw Error('ACTION_EVIDENCE_RECORD_CUSTODY');
  return JSON.parse(await f.readFile('utf8'));
 } finally {await f.close();}
}
// Read-only reconciliation; no automatic recovery or mutation authority.
export async function inspectActionEvidence(root,id) {
 if((!win&&process.platform!=='linux')||typeof root!=='string'||!path.isAbsolute(root)||typeof id!=='string'||!(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))) throw Error('ACTION_EVIDENCE_SCOPE');
 root=path.resolve(root);await safeDir(root);const directory=path.join(root,'action-evidence');await safeDir(directory);
 const intent=await readRecord(directory,id+'.intent.json');
 const hex=v=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
 if(intent.id!==id||intent.schemaVersion!==1||intent.phase!=='intent'||!['click','submit'].includes(intent.kind)||intent.automaticRetryAllowed!==false||
    !['identitySha256','revisionSha256','bindingSha256','correlationSha256','receiptSha256'].every(k=>hex(intent[k]))) throw Error('ACTION_EVIDENCE_INTENT_INVALID');
 let terminal;
 try {terminal=await readRecord(directory,id+'.terminal.json');}
 catch(e){if(e.code==='ENOENT')return {id,disposition:'uncertain',terminalPresent:false,automaticRetryAllowed:false};throw e;}
 if(terminal.id!==id||terminal.schemaVersion!==1||terminal.phase!=='terminal'||terminal.intentSha256!==hash(intent)||terminal.automaticRetryAllowed!==false||
   !['verified','uncertain','validation_failed','not_attempted'].includes(terminal.disposition))throw Error('ACTION_EVIDENCE_TERMINAL_INVALID');
 return {id,disposition:terminal.disposition,terminalPresent:true,automaticRetryAllowed:false};
}
