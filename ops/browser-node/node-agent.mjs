// Console execution plane for a single explicitly configured graphical node.
// Only local, read-only atomic operations. No generic CDP, shell, navigation,
// credential entry, clicks, or mutations are exposed to the control plane.
import { createServer } from 'node:https';
import { createHash,timingSafeEqual } from 'node:crypto';
import { readFile,lstat,realpath,stat } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';

const exec=promisify(execFile), hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const id=x=>typeof x==='string'&&/^[a-zA-Z0-9._-]{1,80}$/.test(x);
const targetId=z.string().regex(/^[a-f0-9]{32}$/i);
const obj=x=>x&&typeof x==='object'&&!Array.isArray(x);
const only=(x,keys)=>obj(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const fail=code=>{throw Error(code);};
const canon=x=>typeof x==='string'&&path.isAbsolute(x)&&path.resolve(x)===x;
const ipv4Private=x=>/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$|^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$|^192\.168\.\d{1,3}\.\d{1,3}$/.test(x)&&x.split('.').every(v=>Number(v)<=255);
async function protectedFile(p,privateOwner=false){
 if(!canon(p)||await realpath(p)!==p)fail('NODE_FILE_CUSTODY');
 const f=await lstat(p);
 if(!f.isFile()||f.nlink!==1||f.size>262144||f.mode&0o022||f.uid!==(privateOwner?process.getuid():0)||privateOwner&&(f.mode&0o777)!==0o400)fail('NODE_FILE_CUSTODY');
 for(let d=path.dirname(p);;d=path.dirname(d)){const s=await lstat(d);if(!s.isDirectory()||s.uid!==0||s.mode&0o022)fail('NODE_FILE_CUSTODY');if(path.dirname(d)===d)break;}
 return readFile(p);
}
export async function loadNodeSite(filename){
 if(process.platform!=='linux'||process.getuid()===0)fail('NODE_SERVICE_NONROOT');
 const site=JSON.parse(await protectedFile(filename));
 const keys=['nodeId','hostname','owner','bindHost','listenPort','cdpPort','profileRoot','browserExecutable','display','xauthority','caFile','certFile','keyFile','clientFingerprint','tokenFile'];
 if(!(only(site,keys)||only(site,[...keys,'fixture'])||only(site,[...keys,'native']))||!id(site.nodeId)||site.hostname!==os.hostname()||site.owner!==os.userInfo().username||!ipv4Private(site.bindHost)||
    ![site.listenPort,site.cdpPort].every(p=>Number.isInteger(p)&&p>=1024&&p<=65535)||site.listenPort===site.cdpPort||
    ![site.profileRoot,site.browserExecutable,site.xauthority].every(canon)||!/^:\d{1,3}$/.test(site.display)||!hex(site.clientFingerprint))fail('NODE_SITE_INVALID');
 const home=os.homedir();
 if(!site.profileRoot.startsWith(home+'/')||!site.xauthority.startsWith(home+'/')||await realpath(site.profileRoot)!==site.profileRoot||
    await realpath(site.browserExecutable)!==site.browserExecutable||await realpath(site.xauthority)!==site.xauthority)fail('NODE_SITE_PATH_MISMATCH');
 const xp=await lstat(site.xauthority),bp=await lstat(site.profileRoot),ep=await lstat(site.browserExecutable);
 if(xp.uid!==process.getuid()||!xp.isFile()||xp.mode&0o077||bp.uid!==process.getuid()||!bp.isDirectory()||bp.mode&0o077||ep.uid!==0||ep.mode&0o022)fail('NODE_SITE_PATH_CUSTODY');
 const [ca,cert,key,tokenRaw]=await Promise.all([protectedFile(site.caFile),protectedFile(site.certFile),protectedFile(site.keyFile,true),protectedFile(site.tokenFile,true)]);
 const token=tokenRaw.toString().trim();if(!hex(token))fail('NODE_TOKEN_INVALID');
 if(site.fixture!==undefined){
  if(!only(site.fixture,['path','sha256'])||!canon(site.fixture.path)||!site.fixture.path.startsWith('/opt/')||!hex(site.fixture.sha256)||
     createHash('sha256').update(await protectedFile(site.fixture.path)).digest('hex')!==site.fixture.sha256)fail('NODE_FIXTURE_POLICY_INVALID');
 }
 let nativeToken;
 if(site.native!==undefined){
  if(!only(site.native,['endpoint','tokenFile'])||!/^http:\/\/127\.0\.0\.1:(\d{4,5})\/mcp$/.test(site.native.endpoint)||[site.cdpPort,site.listenPort,3333,3334,3335,3336,3337,8793].includes(Number(new URL(site.native.endpoint).port))||Number(new URL(site.native.endpoint).port)>65535||site.native.tokenFile===site.tokenFile)fail('NODE_NATIVE_CONSOLE_CONFIGURATION');
  nativeToken=(await protectedFile(site.native.tokenFile,true)).toString().trim();if(!hex(nativeToken)||nativeToken===token)fail('NODE_NATIVE_CONSOLE_CREDENTIAL');
 }
 return {...site,ca,cert,key,token,nativeToken};
}
const result=v=>({structuredContent:v,content:[{type:'text',text:JSON.stringify(v)}]});
const base=s=>({node_id:s.nodeId,hostname:s.hostname,execution_authorized:false,mutation_attempted:false});
const displayEnv=s=>({...process.env,DISPLAY:s.display,XAUTHORITY:s.xauthority});
async function run(exe,args,env=process.env){return (await exec(exe,args,{env,timeout:2500,maxBuffer:65536})).stdout.trim();}
function props(raw){return Object.fromEntries(raw.split('\n').filter(l=>l.includes('=')).map(l=>[l.slice(0,l.indexOf('=')),l.slice(l.indexOf('=')+1)]));}
async function localSession(s){
 const out=await run('/usr/bin/loginctl',['list-sessions','--no-legend','--no-pager']);
 const sessions=[];
 for(const row of out.split('\n').filter(Boolean)){
  const sid=row.trim().split(/\s+/)[0];if(!/^[a-zA-Z0-9]+$/.test(sid))continue;
  const p=props(await run('/usr/bin/loginctl',['show-session',sid,'-p','Name','-p','Type','-p','Active','-p','Remote','-p','LockedHint','-p','Display','-p','Class']));
  if(p.Name===s.owner&&p.Type==='x11'&&p.Active==='yes'&&p.Remote==='no'&&p.LockedHint==='no'&&p.Display===s.display&&p.Class==='user')sessions.push(sid);
 }
 if(sessions.length!==1)fail('NODE_X11_SESSION_UNVERIFIED');return sessions[0];
}
async function localBrowser(s){
 const out=await run('/usr/bin/ss',['-H','-ltnp','sport = :'+s.cdpPort]);
 const rows=out.split('\n').filter(Boolean);
 if(rows.length!==1||!rows[0].includes('127.0.0.1:'+s.cdpPort+' '))fail('NODE_CDP_LISTENER_UNVERIFIED');
 const matches=[...rows[0].matchAll(/pid=(\d+)/g)];
 if(new Set(matches.map(m=>m[1])).size!==1)fail('NODE_BROWSER_PID_UNVERIFIED');
 const pid=Number(matches[0][1]),uid=(await stat('/proc/'+pid)).uid;
 if(uid!==process.getuid()||await realpath('/proc/'+pid+'/exe')!==s.browserExecutable)fail('NODE_BROWSER_IDENTITY_UNVERIFIED');
 const unit=props(await run('/usr/bin/systemctl',['--user','show','console-browser-node-edge.service','-p','MainPID','-p','ActiveState','-p','ControlGroup']));
 const cg=(await readFile('/proc/'+pid+'/cgroup','utf8')).split('\n').find(l=>l.startsWith('0::'))?.slice(3);
 if(unit.MainPID!==String(pid)||unit.ActiveState!=='active'||!unit.ControlGroup||!cg)fail('NODE_BROWSER_UNIT_UNVERIFIED');
 if(cg!==unit.ControlGroup){
  // Chromium/Edge can move the unit's reported MainPID into a user application
  // scope. Prove the exact PID-qualified scope and the same user manager parent.
  const scope='app-org.chromium.Chromium-'+pid+'.scope';
  if(cg!==path.join(path.dirname(unit.ControlGroup),scope))fail('NODE_BROWSER_UNIT_UNVERIFIED');
  const scopeInfo=props(await run('/usr/bin/systemctl',['--user','show',scope,'-p','ActiveState','-p','ControlGroup']));
  if(scopeInfo.ActiveState!=='active'||scopeInfo.ControlGroup!==cg)fail('NODE_BROWSER_UNIT_UNVERIFIED');
 }
 let args=(await readFile('/proc/'+pid+'/cmdline','utf8')).split('\0').filter(Boolean);
 // Chromium may rewrite argv into one process-title string. The exact local
 // unit, socket-owned PID, executable and tokenized profile/port are all required.
 if(args.length===1&&args[0].startsWith(s.browserExecutable+' ')&&!/\s/.test(s.profileRoot))args=args[0].split(/ +/);
 if(args[0]!==s.browserExecutable||!args.includes('--user-data-dir='+s.profileRoot)||!args.includes('--remote-debugging-port='+s.cdpPort))fail('NODE_BROWSER_PROFILE_UNVERIFIED');
 const proc=(await readFile('/proc/'+pid+'/stat','utf8')),tail=proc.slice(proc.lastIndexOf(')')+2).split(' ');
 const start=tail[19];if(!/^\d+$/.test(start??''))fail('NODE_BROWSER_START_UNVERIFIED');
 return {pid,start};
}
async function cdpJson(s,p){
 const res=await fetch('http://127.0.0.1:'+s.cdpPort+p,{redirect:'error',signal:AbortSignal.timeout(2500)});
 if(!res.ok)fail('NODE_CDP_UNAVAILABLE');
 const text=await res.text();if(text.length>1024*1024)fail('NODE_CDP_RESPONSE_LIMIT');
 return JSON.parse(text);
}
function exactSocket(s,value,type,target){
 const u=new URL(value);
 if(u.protocol!=='ws:'||!['127.0.0.1','localhost'].includes(u.hostname)||Number(u.port)!==s.cdpPort||u.username||u.password||u.search||u.hash||
   !(type==='browser'?/^\/devtools\/browser\/[a-zA-Z0-9-]{1,128}$/.test(u.pathname):u.pathname==='/devtools/page/'+target))
   fail('NODE_CDP_SOCKET_IDENTITY');
 return 'ws://127.0.0.1:'+s.cdpPort+u.pathname;
}
async function browserState(s){
 const session=await localSession(s),pid=await localBrowser(s),v=await cdpJson(s,'/json/version'),ws=exactSocket(s,v.webSocketDebuggerUrl,'browser');
 const targets=(await cdpJson(s,'/json/list')).filter(t=>t.type==='page'&&/^[a-f0-9]{32}$/i.test(t.id));
 return {session,...pid,ws,targets};
}
async function openCdp(url){
 const ws=new WebSocket(url),pending=new Map();let sequence=0,closed=false;
 let openTimer;
 try{await new Promise((resolve,reject)=>{openTimer=setTimeout(()=>reject(Error('NODE_CDP_TIMEOUT')),3000);ws.addEventListener('open',resolve,{once:true});ws.addEventListener('error',()=>reject(Error('NODE_CDP_ERROR')),{once:true});});}
 catch(e){ws.close();throw e;}finally{clearTimeout(openTimer);}
 ws.addEventListener('message',e=>{try{const m=JSON.parse(e.data);const p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.t);m.error?p.reject(Error('NODE_CDP_REFUSED')):p.resolve(m.result);}}catch{}});
 ws.addEventListener('close',()=>{closed=true;for(const p of pending.values()){clearTimeout(p.t);p.reject(Error('NODE_CDP_CLOSED'));}pending.clear();});
 return {call(method,params={}){if(closed)fail('NODE_CDP_CLOSED');return new Promise((resolve,reject)=>{const id=++sequence,t=setTimeout(()=>{pending.delete(id);reject(Error('NODE_CDP_TIMEOUT'));},3000);pending.set(id,{t,resolve,reject});ws.send(JSON.stringify({id,method,params}));});},close(){ws.close();}};
}
const snapshotExpression=`(()=>{const t=(document.body?.innerText||"").replace(/\\s+/g," ").trim().slice(0,24000),fields=[];for(const e of document.querySelectorAll('input,textarea,select')){if(fields.length>=100)break;const type=(e.type||e.tagName.toLowerCase()).toLowerCase(),label=(e.getAttribute('aria-label')||[...e.labels||[]].map(x=>x.innerText).join(' ')||e.getAttribute('placeholder')||'').slice(0,256);fields.push({tag:e.tagName.toLowerCase(),type,label,id:(e.id||'').slice(0,128),name:(e.name||'').slice(0,128),required:e.required===true,disabled:e.disabled===true,visible:e.getClientRects().length>0});}return {url:location.href,title:document.title,text:t,fields,visibility:document.visibilityState,focused:document.hasFocus()};})()`;
async function foreground(s,pid){
 const active=(await run('/usr/bin/xdotool',['getactivewindow'],displayEnv(s)));
 if(!/^\d+$/.test(active))fail('NODE_ACTIVE_WINDOW_UNVERIFIED');
 const owner=Number(await run('/usr/bin/xdotool',['getwindowpid',active],displayEnv(s)));
 if(owner!==pid)fail('NODE_ACTIVE_WINDOW_MISMATCH');
 const props=await run('/usr/bin/xprop',['-id',active,'_NET_WM_STATE'],displayEnv(s));
 if(props.includes('_NET_WM_STATE_HIDDEN'))fail('NODE_ACTIVE_WINDOW_HIDDEN');
 return active;
}
async function capture(s,requested,view){
 const before=await browserState(s),items=before.targets.filter(t=>t.id===requested);
 if(items.length!==1)fail('NODE_EXACT_TARGET_MISSING');
 const active=await foreground(s,before.pid);
 const socket=exactSocket(s,items[0].webSocketDebuggerUrl,'page',requested);
 const browser=await openCdp(before.ws),page=await openCdp(socket);
 try{
  const t=await browser.call('Target.getTargetInfo',{targetId:requested});
  if(t?.targetInfo?.targetId!==requested||t.targetInfo.type!=='page')fail('NODE_TARGET_IDENTITY');
  const r=await page.call('Runtime.evaluate',{expression:snapshotExpression,returnByValue:true,awaitPromise:false,throwOnSideEffect:true});
  const data=r?.result?.value;if(!obj(data)||data.visibility!=='visible'||data.focused!==true||typeof data.text!=='string'||!Array.isArray(data.fields))fail('NODE_FOREGROUND_TAB_UNVERIFIED');
  if(data.url!==items[0].url||data.title!==items[0].title)fail('NODE_TARGET_REVISION_CHANGED');
  const after=await browserState(s),t2=after.targets.filter(t=>t.id===requested);
  if(after.pid!==before.pid||after.start!==before.start||after.ws!==before.ws||after.session!==before.session||t2.length!==1||t2[0].url!==data.url||await foreground(s,before.pid)!==active)fail('NODE_TARGET_IDENTITY_CHANGED');
  const pageRevision=hash([s.nodeId,before.ws,requested,data.url,data.title,data.text]);
  const formRevision=hash([pageRevision,data.fields]);
  const common={ok:true,status:'NODE_EXACT_READ_CAPTURE',...base(s),targetId:requested,url:data.url,title:data.title,pageRevision,formRevision,captureView:view,
   // Read-only local foreground evidence is intentionally not a mutation grant.
   visibility_verified:false,user_interaction_ready:false,read_foreground_observed:true};
  return view==='dom'?{...common,dom:{text:data.text}}:{...common,fields:data.fields};
 }finally{page.close();browser.close();}
}
// Test-only writes are categorically confined to a pinned local fixture. The
// page contains a CSP denying form submissions and network connections.
const fixtureArgs=z.object({targetId,expectedPageRevision:z.string().regex(/^[a-f0-9]{64}$/),expectedFormRevision:z.string().regex(/^[a-f0-9]{64}$/),operationId:z.string().uuid(),step:z.enum(['fill','preview','submit']),confirmTestAction:z.literal(true)}).strict();
const fixturePhase={fill:['fresh','filled','company'],preview:['filled','previewed','preview'],submit:['previewed','submitted','submit']};
let fixtureBusy=false;const usedFixtureOperations=new Set();
const fixtureText='Northwind Qualification';
async function fixtureAction(s,input){
 let attempted=false,page;
 const denial=status=>({ok:false,status,node_id:s.nodeId,hostname:s.hostname,execution_authorized:false,mutation_attempted:attempted,fixture_test_only:true,external_effect:false,outcome_unknown:attempted,automatic_retry_allowed:false});
 if(!s.fixture||fixtureBusy||usedFixtureOperations.has(input.operationId)||usedFixtureOperations.size>=128)return denial('NODE_FIXTURE_OPERATION_NOT_ADMITTED');
 fixtureBusy=true;
 try{
  const raw=await protectedFile(s.fixture.path);
  if(createHash('sha256').update(raw).digest('hex')!==s.fixture.sha256)fail('NODE_FIXTURE_PIN_MISMATCH');
  const expectedUrl=pathToFileURL(s.fixture.path).href;
  const before=await capture(s,input.targetId,'form');
  if(before.url!==expectedUrl||before.pageRevision!==input.expectedPageRevision||before.formRevision!==input.expectedFormRevision)fail('NODE_FIXTURE_REVISION_OR_ORIGIN_MISMATCH');
  const b=await browserState(s),items=b.targets.filter(t=>t.id===input.targetId&&t.url===expectedUrl);
  if(items.length!==1)fail('NODE_FIXTURE_TARGET_MISMATCH');
  await foreground(s,b.pid);
  page=await openCdp(exactSocket(s,items[0].webSocketDebuggerUrl,'page',input.targetId));
  const [from,to,control]=fixturePhase[input.step];
  const expression=`(()=>{const e=document.getElementById(${JSON.stringify(control)}),state=document.getElementById('fixture-state'),c=document.getElementById('company');if(!e||!state||!c)return null;const r=e.getBoundingClientRect();return {url:location.href,phase:state.dataset.phase,value:c.value,visible:document.visibilityState,focused:document.hasFocus(),disabled:e.disabled===true,x:r.x+r.width/2,y:r.y+r.height/2,w:innerWidth,h:innerHeight};})()`;
  const inspect=async()=>{const r=await page.call('Runtime.evaluate',{expression,returnByValue:true,throwOnSideEffect:true});return r?.result?.value;};
  const pre=await inspect();
  if(!obj(pre)||pre.url!==expectedUrl||pre.phase!==from||pre.visible!=='visible'||pre.focused!==true||pre.disabled!==false||
     pre.value!==(input.step==='fill'?'':fixtureText)||![pre.x,pre.y,pre.w,pre.h].every(Number.isFinite)||pre.x<0||pre.y<0||pre.x>=pre.w||pre.y>=pre.h)fail('NODE_FIXTURE_PRECONDITION');
  // One exact staged action, no arbitrary selector, script, target URL or key.
  usedFixtureOperations.add(input.operationId);attempted=true;
  await page.call('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,x:pre.x,y:pre.y});
  await page.call('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,x:pre.x,y:pre.y});
  if(input.step==='fill')await page.call('Input.insertText',{text:fixtureText});
  const post=await inspect();
  if(!obj(post)||post.url!==expectedUrl||post.phase!==to||post.value!==fixtureText)fail('NODE_FIXTURE_POSTCONDITION');
  const after=await capture(s,input.targetId,'form');
  if(after.url!==expectedUrl||after.pageRevision===before.pageRevision)fail('NODE_FIXTURE_POSTCONDITION');
  return {ok:true,status:'NODE_FIXTURE_STEP_VERIFIED',node_id:s.nodeId,hostname:s.hostname,execution_authorized:false,mutation_attempted:true,fixture_test_only:true,external_effect:false,automatic_retry_allowed:false,step:input.step,phase:to,targetId:input.targetId,pageRevision:after.pageRevision,formRevision:after.formRevision,receipt:hash([s.nodeId,input.operationId,input.step,before.pageRevision,after.pageRevision])};
 }catch(e){return denial(/^[A-Z0-9_]{1,100}$/.test(e.message)?e.message:'NODE_FIXTURE_OPERATION_FAILED');}
 finally{page?.close();fixtureBusy=false;}
}
export const NODE_TOOLS=Object.freeze(['read_.system.console.node.status','read_.web.browser.status','read_.web.browser.inventory','read_.web.browser.targets','read_.web.page.capture.dom','read_.web.page.capture.form']);
const canonicalWebTools=Object.freeze([
  "read_.web.browser.targets",
  "write.web.browser.bind",
  "write.web.target.open",
  "write.web.job.open",
  "read_.web.chatgpt.snapshot",
  "read_.web.page.capture",
  "read_.web.page.capture.dom",
  "read_.web.page.capture.form",
  "read_.web.page.wait",
  "read_.web.form.inspect",
  "read_.web.page.viewport",
  "read_.web.page.element.inspect",
  "write.web.page.scroll",
  "write.web.page.click",
  "read_.web.form.extract",
  "write.web.form.proposal.preview",
  "write.web.form.fill",
  "write.web.form.upload",
  "write.web.form.review.snapshot",
  "write.web.form.submit",
]);
const ARTIFACT_IMPORT='write.web.artifact.import';
const artifactInput=z.object({approved:z.literal(true),approvalText:z.literal('IMPORT'),operation:z.enum(['single','begin','append','status','commit','abort']).optional(),filename:z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}\.pdf$/i).optional(),encoded:z.string().min(1).max(8*1024*1024).optional(),expectedSha256:z.string().regex(/^[a-f0-9]{64}$/i),transferId:z.string().regex(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i).optional(),size:z.number().int().min(1).max(100*1024*1024).optional(),offset:z.number().int().min(0).max(100*1024*1024).optional(),chunkSha256:z.string().regex(/^[a-f0-9]{64}$/i).optional()}).strict();
const validArtifactInput=input=>{
 const result=artifactInput.safeParse(input);if(!result.success)return false;
 const x=result.data,op=x.operation??'single',required={single:['filename','encoded'],begin:['filename','transferId','size'],append:['transferId','offset','encoded','chunkSha256'],status:['transferId'],commit:['transferId'],abort:['transferId']}[op];
 const keys=['approved','approvalText','expectedSha256',...required,...(x.operation===undefined?[]:['operation'])];
 return Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k))&&(op!=='append'||x.encoded.length<=Math.ceil(256*1024/3)*4);
};
const localExpected=Object.freeze([...new Set(['read_.system.console.health','read_.web.browser.status','read_.web.browser.inventory',...canonicalWebTools])]);
export async function invokeNativeConsole(s,name,args,connector=async(endpoint,token)=>{
 const c=new Client({name:'console-browser-node-native-relay',version:'1'});
 try{await c.connect(new StreamableHTTPClientTransport(new URL(endpoint),{requestInit:{headers:{authorization:'Bearer '+token},redirect:'error'}}),{timeout:10000});return c;}
 catch(e){await c.close().catch(()=>{});throw e;}
}){
 const mutation=name.startsWith('write.');let dispatched=false,c;
 const deny=status=>({ok:false,status,node_id:s.nodeId,hostname:s.hostname,native_console:true,mutation_attempted:dispatched&&mutation,outcome_unknown:dispatched&&mutation,automatic_retry_allowed:false});
 if(!s.native||!s.nativeToken||(!localExpected.includes(name)&&name!==ARTIFACT_IMPORT)||Object.hasOwn(args,'nodeId')||(name===ARTIFACT_IMPORT&&!validArtifactInput(args))||(canonicalWebTools.includes(name)&&args.browserSession!=='visible'))return deny('NODE_NATIVE_TOOL_DENIED');
 try{
  c=await connector(s.native.endpoint,s.nativeToken);
  if(c.getServerVersion()?.name!=='console-browser-consumer')fail('NODE_NATIVE_CONSOLE_IDENTITY');
  const tools=(await c.listTools({}, {timeout:10000})).tools;
  const artifact=tools.some(t=>t.name===ARTIFACT_IMPORT),expected=artifact?[...localExpected,ARTIFACT_IMPORT]:localExpected;
  if(tools.length!==expected.length||new Set(tools.map(t=>t.name)).size!==tools.length||tools.some(t=>!expected.includes(t.name)||t.annotations?.readOnlyHint!==t.name.startsWith('read_.')||/definitions could not be loaded/i.test(t.description||'')))fail('NODE_NATIVE_CONSOLE_CATALOG');
  if(name===ARTIFACT_IMPORT&&!artifact)return deny('NODE_NATIVE_ARTIFACT_IMPORT_NOT_CONFIGURED');
  if(name===ARTIFACT_IMPORT&&args.operation&&!tools.some(t=>t.name===ARTIFACT_IMPORT&&Object.hasOwn(t.inputSchema?.properties??{},'operation')))return deny('NODE_NATIVE_ARTIFACT_TRANSFER_NOT_CONFIGURED');
  dispatched=true;
  const r=await c.callTool({name,arguments:args},undefined,{timeout:85000});
  // The canonical Console guard updates its final text after local postcondition
  // proof. Never use an earlier worker structuredContent as a success oracle.
  if(!Array.isArray(r.content)||r.content.length!==1||r.content[0].type!=='text'||r.content[0].text.length>512*1024)fail('NODE_NATIVE_CONSOLE_RESULT');
  const v=JSON.parse(r.content[0].text);
  if(!obj(v)||typeof v.ok!=='boolean'||(r.isError===true&&v.ok===true))fail('NODE_NATIVE_CONSOLE_RESULT');
  return {...v,node_id:s.nodeId,hostname:s.hostname,native_console:true,automatic_retry_allowed:false};
 }catch{return deny(dispatched?'NODE_NATIVE_OUTCOME_UNVERIFIED':'NODE_NATIVE_CONSOLE_UNAVAILABLE');}
 finally{await c?.close().catch(()=>{});}
}
function nodeServer(s){
 const mcp=new McpServer({name:'console-browser-node',version:'1'});
 const read=(name,schema,fn)=>mcp.registerTool(name,{description:'Node-local read-only atomic browser operation; no mutation authority.',inputSchema:schema,annotations:{readOnlyHint:true}},async input=>{
  try{return result(await fn(input));}catch(e){return result({ok:false,status:/^[A-Z0-9_]{1,100}$/.test(e.message)?e.message:'NODE_ATOMIC_UNAVAILABLE',...base(s)});}
 });
 read('read_.system.console.node.status',z.object({}).strict(),async()=>{const ready=s.native?(await invokeNativeConsole(s,'read_.system.console.health',{})).ok===true:false;return {ok:!s.native||ready,status:'CONSOLE_BROWSER_NODE_READY',...base(s),pid:process.pid,scope:s.native?'native-console':s.fixture?'read-plus-fixture':'read-only',fixture_test_authorized:Boolean(s.fixture),native_console_ready:ready};});
 read('read_.web.browser.status',z.object({}).strict(),async()=>{const b=await browserState(s);return {ok:true,status:'NODE_CDP_CONNECTED',...base(s),browser_pid:b.pid,page_target_count:b.targets.length,visibility_verified:false,user_interaction_ready:false};});
 for(const name of ['read_.web.browser.inventory',...(!s.native?['read_.web.browser.targets']:[])])read(name,z.object({}).strict(),async()=>{const b=await browserState(s);return {ok:true,status:'NODE_BROWSER_INVENTORY_READY',...base(s),targets:b.targets.slice(0,100).map(t=>({targetId:t.id,title:t.title,url:t.url})),visibility_verified:false,user_interaction_ready:false};});
 for(const view of s.native?[]:['dom','form'])read('read_.web.page.capture.'+view,z.object({targetId,browserSession:z.literal('visible')}).strict(),input=>capture(s,input.targetId,view));
 if(s.native)for(const name of canonicalWebTools)mcp.registerTool(name,{description:'Existing native Console Web operation; local canonical schema, approval and revision checks enforce admission.',inputSchema:z.object({browserSession:z.literal('visible')}).passthrough(),annotations:{readOnlyHint:name.startsWith('read_.'),idempotentHint:false}},async input=>result(await invokeNativeConsole(s,name,input)));
 if(s.native)mcp.registerTool(ARTIFACT_IMPORT,{description:'Explicitly approved PDF import, including begin/append/status/commit/abort for a bounded resumable transfer into this node’s upload root; no browser or form action.',inputSchema:artifactInput,annotations:{readOnlyHint:false,idempotentHint:false}},async input=>result(await invokeNativeConsole(s,ARTIFACT_IMPORT,input)));
 if(s.fixture)mcp.registerTool('write.web.node.fixture.action',{description:'Perform one exact confirmed action on the pinned local qualification fixture; never submits externally.',inputSchema:fixtureArgs,annotations:{readOnlyHint:false,destructiveHint:false,idempotentHint:false,openWorldHint:false}},async input=>result(await fixtureAction(s,input)));
 return mcp;
}
export function createNodeServer(s){
 return createServer({key:s.key,cert:s.cert,ca:s.ca,requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.2',requestTimeout:20000,headersTimeout:5000},async(req,res)=>{
  const send=(code,v)=>{if(!res.headersSent)res.writeHead(code,{'content-type':'application/json','cache-control':'no-store'});res.end(JSON.stringify(v));};
  if(req.url!=='/mcp')return send(404,{error:'NOT_FOUND'});
  if(req.method!=='POST')return send(405,{error:'POST_REQUIRED'});
  const peer=req.socket.getPeerCertificate(),fp=peer?.fingerprint256?.replaceAll(':','').toLowerCase();
  const a=req.headers.authorization;
  if(!req.socket.authorized||fp!==s.clientFingerprint||typeof a!=='string'||!/^Bearer [a-f0-9]{64}$/.test(a)||!timingSafeEqual(Buffer.from(a.slice(7)),Buffer.from(s.token)))return send(401,{error:'NODE_AUTH_REQUIRED'});
  let body;try{const chunks=[];let n=0;for await(const c of req){n+=c.length;if(n>8*1024*1024+4096)return send(413,{error:'BODY_LIMIT'});chunks.push(c);}body=JSON.parse(Buffer.concat(chunks));if(!obj(body))return send(400,{error:'BAD_REQUEST'});if(n>65536&&!(s.native&&body.method==='tools/call'&&body.params?.name===ARTIFACT_IMPORT&&validArtifactInput(body.params.arguments)))return send(413,{error:'BODY_LIMIT'});}catch{return send(400,{error:'BAD_REQUEST'});}
  const m=nodeServer(s),t=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
  res.once('close',()=>{void t.close().catch(()=>{});void m.close().catch(()=>{});});
  try{await m.connect(t);await t.handleRequest(req,res,body);}catch{if(!res.headersSent)send(500,{error:'NODE_PROTOCOL_FAILURE'});else res.destroy();}
 });
}
if(process.argv[1]&&path.resolve(process.argv[1])===new URL(import.meta.url).pathname){
 try{
  const s=await loadNodeSite(process.argv[2]),server=createNodeServer(s);
  await new Promise((ok,no)=>{server.once('error',no);server.listen(s.listenPort,s.bindHost,ok);});
  for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>server.close(()=>process.exit(0)));
  console.log(JSON.stringify({status:'CONSOLE_BROWSER_NODE_LISTENING',node_id:s.nodeId,mutation_authorized:Boolean(s.native)}));
 }catch(e){console.error('CONSOLE_BROWSER_NODE_START_DENIED:'+(/^[A-Z0-9_]+$/.test(e.message)?e.message:'ENVIRONMENT'));process.exitCode=1;}
}
