import assert from 'node:assert/strict';
import { recoverNativeForeground } from '../dist/service/visible-browser-tools.js';
const A='A'.repeat(32), B='B'.repeat(32);
const evidence={host:'node',os:'linux',runtimeOwner:'console-mcp',interactiveUser:'ubuntu',userId:1000,guiSessionId:'c1',browserPid:123,processStartedAt:'1',profile:'/opt/edge-profile',display:':0',windowId:null,cdpWindowId:42,endpoint:'http://127.0.0.1:9224',browserInstance:'/devtools/browser/one',targetId:A,verifiedAt:null,x11Diagnostic:{stage:'window_mismatch',browserPidWindowCount:1,activeWindowIsBrowser:false}};
const failed={ok:false,status:'WEB_WINDOW_IDENTITY_UNVERIFIED',reason:'WINDOW_NOT_VERIFIED',states:['CDP_CONNECTED','CDP_TARGET_BOUND','GUI_SESSION_IDENTIFIED'],evidence,correlationId:'focus-fixture',visibility_verified:false,user_interaction_ready:false};
const ready={...failed,ok:true,status:'VISIBLE_TARGET_BOUND',reason:'VERIFIED',visibility_verified:true,user_interaction_ready:true,evidence:{...evidence,windowId:'0x100001',verifiedAt:'now'}};
let focusCalls=0,inspections=0,held=true,reply=ready,after=ready;
const focus=async(op,timeout,target,correlation)=>{assert.equal(op,'focus');assert.equal(target,A);assert.equal(correlation,'focus-fixture');focusCalls++;return reply};
const inspect=async(options)=>{inspections++;assert.equal(options.targetId,A);assert.equal(options.expected.windowId,ready.evidence.windowId);return after};
const call=(candidate=failed,target=A,expected=undefined)=>recoverNativeForeground(candidate,target,expected,()=>held,focus,inspect);
const old=process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE;
const oldLegacy=process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY;
try {
 delete process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY;
 process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE='native-desktop';
 assert.equal(await call(),ready); assert.equal(focusCalls,1); assert.equal(inspections,1);
 for(const candidate of [ready,{...failed,reason:'SESSION_LOCKED',status:'WEB_GUI_SESSION_LOCKED'},{...failed,reason:'TARGET_BELONGS_TO_ANOTHER_SESSION',status:'WEB_BROWSER_PROFILE_MISMATCH'},{...failed,states:[]},{...failed,evidence:{...evidence,endpoint:'http://127.0.0.1:9223'}},{...failed,evidence:{...evidence,browserPid:null}}]){const n=focusCalls; assert.equal(await call(candidate),candidate);assert.equal(focusCalls,n);}
 assert.equal(await call(failed,B),failed);
 assert.equal(await call(failed,A,{...ready.evidence,cdpWindowId:43}),failed);
 held=false;assert.equal(await call(),failed);held=true;
 for(const patch of [{browserInstance:'/devtools/browser/other'},{targetId:B},{cdpWindowId:43},{windowId:null},{userId:999}]) {reply={...ready,evidence:{...ready.evidence,...patch}};const n=inspections;assert.equal(await call(),failed);assert.equal(inspections,n);}
 reply=ready;
 after={...ready,evidence:{...ready.evidence,windowId:'0x200001'}};assert.equal(await call(),failed);
 after=ready;assert.equal(await call(failed,A,ready.evidence),ready);
 assert.equal(await call(failed,A,{...ready.evidence,windowId:'0x200001'}),failed);
 process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE='node-router'; const n=focusCalls;assert.equal(await call(),failed);assert.equal(focusCalls,n);
 process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY='true';
 assert.equal(await call(),ready);
 assert.equal(await call({...failed,evidence:{...evidence,cdpWindowId:null}}).then(x=>x.ok),false);
 console.log('NATIVE_FOREGROUND_RECOVERY_REGRESSION_PASS');
} finally { if(old===undefined)delete process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE;else process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE=old; if(oldLegacy===undefined)delete process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY;else process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY=oldLegacy; }

