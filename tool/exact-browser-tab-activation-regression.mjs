import assert from 'node:assert/strict';
import {activateExactForegroundTab,recoverNativeForeground} from '../dist/service/visible-browser-tools.js';
const A='A'.repeat(32),B='B'.repeat(32),instance='/devtools/browser/one';
const e={host:'node',os:'linux',runtimeOwner:'console-mcp',interactiveUser:'alex',userId:1000,guiSessionId:'2',browserPid:123,processStartedAt:'1',profile:'/profile',display:':0',windowId:'0x100001',cdpWindowId:42,endpoint:'http://127.0.0.1:9224',browserInstance:instance,targetId:A,verifiedAt:null};
const old={ok:false,status:'WEB_PAGE_NOT_FOREGROUND',reason:'PAGE_NOT_VISIBLE',states:['CDP_CONNECTED','CDP_TARGET_BOUND','GUI_SESSION_IDENTIFIED'],evidence:e,correlationId:'focus-test',visibility_verified:false,user_interaction_ready:false};
const ready={...old,ok:true,status:'VISIBLE_TARGET_BOUND',reason:'VERIFIED',visibility_verified:true,user_interaction_ready:true,evidence:{...e,verifiedAt:'now'}};
const signal=new AbortController().signal;let commands=[],active=true;
const read=async(port,route)=>{assert.equal(port,9224);assert.equal(route,'/json/version');return {webSocketDebuggerUrl:'ws://127.0.0.1:9224'+instance}};
const command=async(url,method,params,native)=>{assert.equal(url,'ws://127.0.0.1:9224'+instance);assert.deepEqual(params,{targetId:A});assert.equal(native,false);commands.push(method);return {windowId:42}};
await activateExactForegroundTab(e,A,()=>active,signal,read,command);
assert.deepEqual(commands,['Browser.getWindowForTarget','Target.activateTarget']);
for(const v of [{...e,targetId:B},{...e,windowId:null},{...e,endpoint:'http://127.0.0.1:9223'},{...e,browserInstance:'/devtools/browser/other'}]){
 commands=[];await assert.rejects(activateExactForegroundTab(v,A,()=>active,signal,read,command));assert.equal(commands.length,0);
}
commands=[];await assert.rejects(activateExactForegroundTab(e,A,()=>active,signal,read,async()=>{commands.push('get');return {windowId:43}}));assert.deepEqual(commands,['get']);
active=false;commands=[];await assert.rejects(activateExactForegroundTab(e,A,()=>active,signal,read,command));assert.equal(commands.length,0);active=true;
const prior=process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY;process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY='true';
try{
 let probes=0,activated=0,focus=0;
 const inspect=async()=>++probes===1?old:ready;
 const act=async(p,id)=>{assert.equal(p.windowId,e.windowId);assert.equal(id,A);activated++};
 const result=await recoverNativeForeground(old,A,undefined,()=>true,async()=>{focus++;throw Error('must not focus OS')},inspect,act);
 assert.equal(result,ready);assert.equal(activated,1);assert.equal(focus,0);assert.equal(probes,2);
 const blocked=await recoverNativeForeground(old,A,undefined,()=>true,async()=>{throw Error('must not focus OS')},async()=>({...old,evidence:{...e,windowId:'0x2'}}),act);
 assert.equal(blocked.ok,false);assert.equal(blocked.evidence.verificationStage,'EXACT_TAB_PRECONDITION_UNVERIFIED');assert.equal(activated,1);
}finally{if(prior===undefined)delete process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY;else process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY=prior}
console.log('EXACT_BROWSER_TAB_ACTIVATION_PASS');
