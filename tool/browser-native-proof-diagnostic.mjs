import { inspectVisibleTarget } from '../dist/service/visible-browser-session.js';
import { readFile } from 'node:fs/promises';
const endpoint='http://127.0.0.1:9224';
let targets=[];
try { const res=await fetch(endpoint+'/json/list',{signal:AbortSignal.timeout(3000)});targets=(await res.json()).filter(t=>t.type==='page'&&/^[a-f0-9]{32}$/i.test(t.id)); }
catch(e){console.log(JSON.stringify({status:'CDP_UNAVAILABLE',error:e instanceof Error?e.name:'ERROR'}));process.exit(2)}
if(targets.length===0){console.log(JSON.stringify({status:'NO_PAGE_TARGET'}));process.exit(2)}
let pinnedId=null;
try { const candidate=(await readFile('/opt/console-mcp-deploy/target-id','utf8')).trim(); if(/^[a-f0-9]{32}$/i.test(candidate))pinnedId=candidate; }catch{}
const picked=targets.find(t=>t.id===pinnedId)??targets[0];
const result=await inspectVisibleTarget({port:9224,targetId:picked.id,capability:'native-gui'});
const repeat=await inspectVisibleTarget({port:9224,targetId:picked.id,capability:'native-gui',expected:result.evidence});
const stable=result.ok&&repeat.ok&&result.evidence.browserInstance===repeat.evidence.browserInstance&&result.evidence.windowId===repeat.evidence.windowId&&result.evidence.browserPid===repeat.evidence.browserPid;
const e=result.evidence??{};
console.log(JSON.stringify({status:result.status,reason:result.reason,ok:result.ok,cdp_ready:result.cdp_ready,visibility_verified:result.visibility_verified,
states:result.states,diagnosticStage:e.x11Diagnostic?.stage??e.verificationStage??null,
identity:{browserPid:e.browserPid??null,userId:e.userId??null,guiSessionId:e.guiSessionId??null,windowPresent:!!e.windowId,cdpWindowPresent:Number.isInteger(e.cdpWindowId),
sameProfile:e.profile==='/home/alex/.config/console-mcp-edge-visible',browserInstancePresent:!!e.browserInstance},
targetCount:targets.length,releaseTargetReadable:!!pinnedId,releaseTargetFound:!!pinnedId&&picked.id===pinnedId,repeatedNativeProof:repeat.ok,exactTargetIdentityStable:stable,readOnly:true,noBrowserMutations:true}));
