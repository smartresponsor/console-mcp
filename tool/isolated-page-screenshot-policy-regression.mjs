import assert from "node:assert/strict";
import { isIsolatedPageScreenshot, hasIsolatedScreenshotProof, isIsolatedDomRead, hasIsolatedCdpProof } from "../src/service/isolated-page-screenshot-policy.ts";
const targetId = "a".repeat(32);
const input = {browserSession:"isolated",screenshot:true,targetId};
const route = (name="read_.web.page.capture",args=input,platform="linux",port=9223,lease=true) => isIsolatedPageScreenshot(name,args,platform,port,lease);
assert.equal(route(),true);
for(const args of [{...input,screenshot:false},{...input,targetId:undefined},{...input,targetId:"bad"},{...input,browserSession:"visible"},{...input,browserSession:"background"},{...input,browserSession:"grants"},{...input,workflowFence:{}},{...input,actionEvidenceId:"id"}]) assert.equal(route("read_.web.page.capture",args),false);
for(const name of ["write.web.page.click","write.web.form.fill","read_.web.page.capture.dom","write.engine.chat.prompt.screenshot"]) assert.equal(route(name),false);
assert.equal(route(undefined,input,"linux",9224),false);
assert.equal(route(undefined,input,"linux",9223,false),false);
assert.equal(route(undefined,input,"win32"),false);
const evidence={endpoint:"http://127.0.0.1:9223",runtimeOwner:"console-mcp",targetId,browserInstance:"/devtools/browser/abcd-1234",browserPid:123,processStartedAt:"123",profile:"/var/lib/console-mcp-browser/edge-profile",verificationStage:"ISOLATED_CDP_SOCKET_VERIFIED",verifiedAt:"fixture"};
const proof={ok:true,cdp_ready:true,evidence};
assert.equal(hasIsolatedScreenshotProof(proof,targetId),true);
for(const patch of [{endpoint:"http://127.0.0.1:9224"},{targetId:"b".repeat(32)},{verificationStage:"VISIBILITY_UNKNOWN"},{profile:"/other"},{browserPid:null},{processStartedAt:null},{browserInstance:null},{verifiedAt:null},{runtimeOwner:"other"}]) assert.equal(hasIsolatedScreenshotProof({...proof,evidence:{...evidence,...patch}},targetId),false);
assert.equal(hasIsolatedScreenshotProof({...proof,ok:false},targetId),false);
assert.equal(hasIsolatedScreenshotProof({...proof,cdp_ready:false},targetId),false);
console.log("ISOLATED_PAGE_SCREENSHOT_POLICY_PASS");

const exactDom = {targetId};
const domRoute = (name="read_.web.page.capture.dom",args=exactDom,platform="linux",port=9223,lease=true) => isIsolatedDomRead(name,args,platform,port,lease);
assert.equal(domRoute(),true);
assert.equal(domRoute(undefined,{...exactDom,browserSession:"isolated"}),true);
for(const args of [{...exactDom,screenshot:true},{targetId:undefined},{targetId:"bad"},
  {...exactDom,browserSession:"visible"},{...exactDom,browserSession:"background"},
  {...exactDom,browserSession:"grants"},{...exactDom,workflowFence:{}},{...exactDom,workflowControl:{}},
  {...exactDom,actionEvidenceId:"id"}]) assert.equal(domRoute(undefined,args),false);
for(const name of ["read_.web.page.capture","read_.web.page.capture.form","write.web.page.click","write.web.form.fill","write.web.form.submit"])
  assert.equal(domRoute(name),false);
assert.equal(domRoute(undefined,exactDom,"linux",9224),false);
assert.equal(domRoute(undefined,exactDom,"linux",9223,false),false);
assert.equal(domRoute(undefined,exactDom,"win32"),false);
assert.equal(hasIsolatedCdpProof(proof,targetId),true);
for(const patch of [{endpoint:"http://127.0.0.1:9224"},{targetId:"b".repeat(32)},
  {verificationStage:"ISOLATED_CDP_PROCESS_UNVERIFIED"},{profile:"/other"},{browserPid:null},
  {processStartedAt:null},{browserInstance:null},{verifiedAt:null},{runtimeOwner:"other"}])
  assert.equal(hasIsolatedCdpProof({...proof,evidence:{...evidence,...patch}},targetId),false);
assert.equal(hasIsolatedCdpProof({...proof,ok:false},targetId),false);
assert.equal(hasIsolatedCdpProof({...proof,cdp_ready:false},targetId),false);
console.log("ISOLATED_EXACT_DOM_POLICY_PASS");
