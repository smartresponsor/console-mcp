import assert from "node:assert/strict";
import {verifyWindowsDesktopTarget,verifyDesktopTarget} from "../dist/tool/window.js";
const target="ABCDEF0123456789ABCDEF0123456789";
const proof={ok:true,status:"VISIBLE_TARGET_BOUND",capability:"native-gui",native_gui_ready:true,visibility_verified:true,user_interaction_ready:true,cdp_ready:true,
  evidence:{os:"win32",endpoint:"http://127.0.0.1:9223",targetId:target,userId:"S-1-fixture",guiSessionId:"7",browserPid:123,windowId:"456",browserInstance:"/devtools/browser/fixture",processStartedAt:"fixture",verifiedAt:"fixture"}};
let seen=0;
const good=await verifyWindowsDesktopTarget(target,async args=>{seen++;assert.deepEqual(args,{port:9223,targetId:target,background:false,capability:"native-gui"});return proof});
assert.equal(good.ok,true);
for(const bad of [{...proof,capability:"cdp"},{...proof,native_gui_ready:false},{...proof,visibility_verified:false},
 {...proof,evidence:{...proof.evidence,targetId:"other"}},{...proof,evidence:{...proof.evidence,endpoint:"http://127.0.0.1:9224"}},
 {...proof,evidence:{...proof.evidence,os:"linux"}},{...proof,evidence:{...proof.evidence,windowId:null}}]){
 const result=await verifyWindowsDesktopTarget(target,async()=>bad);
 assert.equal(result.ok,false);assert.equal(result.visibility_verified,false);assert.equal(result.user_interaction_ready,false);
}
const blocked=await verifyWindowsDesktopTarget(target,async()=>({...proof,ok:false,status:"WEB_WINDOW_NOT_VISIBLE"}));
assert.equal(blocked.status,"WEB_WINDOW_NOT_VISIBLE");assert.equal(blocked.native_gui_ready,false);
assert.equal((await verifyWindowsDesktopTarget("invalid",async()=>{seen++;return proof})).ok,false);
assert.equal(seen,1);
assert.equal((await verifyWindowsDesktopTarget(target,async()=>{throw Error("unavailable")})).ok,false);
console.log("WINDOWS_NATIVE_TARGET_ROUTING_AND_DENIAL_PASS");
if(process.platform==="win32"&&process.env.CONSOLE_NATIVE_TARGET_ID){
 const live=await verifyDesktopTarget(process.env.CONSOLE_NATIVE_TARGET_ID);
 console.log("WINDOWS_NATIVE_TARGET_LIVE_RECEIPT "+JSON.stringify(live));
 assert.notEqual(live.status,"DESKTOP_VERIFY_UNSUPPORTED");
 if(live.ok){assert.equal(live.status,"VISIBLE_TARGET_BOUND");assert.equal(live.visibility_verified,true)}
 else {assert.equal(live.visibility_verified,false);assert.equal(live.user_interaction_ready,false)}
}
