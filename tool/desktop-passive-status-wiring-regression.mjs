import assert from "node:assert/strict";
import {inspectDesktopPassiveTarget} from "../dist/service/desktop-session-client.js";
import {inspectStatusPassiveObservation} from "../dist/tool/web-browser-bridge.js";
const target="A".repeat(32);
const success=r=>({requestId:r.requestId,ok:true,status:"PASSIVE_NATIVE_WINDOW_OBSERVED",target_id:target,native_window_observed:true,visibility_verified:false,user_interaction_ready:false,execution_authorized:false});
let calls=0;
const good=async(r,timeout)=>{calls++;assert.equal(r.operation,"observe-passive");assert.equal(r.version,2);assert.ok(r.budgetMs>=100&&r.budgetMs<timeout);return success(r);};
const probe=(id,budget)=>inspectDesktopPassiveTarget(id,budget,good);
const exact={ok:true,complete_inventory:true,endpoint:"http://127.0.0.1:9224",target_id:target};
if(process.platform==="linux"){
 const result=await inspectStatusPassiveObservation(exact,performance.now()+500,probe);
 assert.equal(result.ok,true);assert.equal(result.execution_authorized,false);
 assert.equal(result.visibility_verified,false);assert.equal(calls,1);
 for(const patch of [{ok:false},{complete_inventory:false},{endpoint:"http://127.0.0.1:9223"}])assert.equal(await inspectStatusPassiveObservation({...exact,...patch},performance.now()+500,probe),undefined);
 assert.equal(calls,1);
 const expired=await inspectStatusPassiveObservation(exact,performance.now()-1,probe);assert.equal(expired.ok,false);assert.equal(calls,1);
 for(const patch of [{requestId:"foreign"},{target_id:"B".repeat(32)},{execution_authorized:true},{visibility_verified:true},{user_interaction_ready:true},{native_window_observed:false}]){
  const denied=await inspectDesktopPassiveTarget(target,500,async r=>({...success(r),...patch}));
  assert.equal(denied.ok,false);assert.equal(denied.execution_authorized,false);
 }
 const old=await inspectDesktopPassiveTarget(target,500,async r=>({requestId:r.requestId,ok:false,status:"DESKTOP_SESSION_UNAVAILABLE"}));assert.equal(old.ok,false);
 const started=performance.now();const stalled=await inspectDesktopPassiveTarget(target,200,()=>new Promise(()=>{}));assert.equal(stalled.ok,false);assert.ok(performance.now()-started<1000);
}else{
 const denied=await inspectDesktopPassiveTarget(target,500,good);
 assert.equal(denied.ok,false);assert.equal(denied.reason,"PLATFORM_UNSUPPORTED");
 assert.equal(denied.execution_authorized,false);assert.equal(denied.visibility_verified,false);
 assert.equal(denied.user_interaction_ready,false);assert.equal(calls,0);
 console.log("DESKTOP_PASSIVE_STATUS_WIRING_PLATFORM_DENIAL_VERIFIED",process.platform);
}
console.log("DESKTOP_PASSIVE_STATUS_WIRING_PASS exact port/target gate, remaining budget, correlation, old protocol denial, no interaction authority");
