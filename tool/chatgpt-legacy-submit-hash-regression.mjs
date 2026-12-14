import assert from "node:assert/strict";
import {chromium} from "playwright";
import {buildHashGuardedSendExpression,createChatGptPromptSubmit} from "../dist/Consumer/ChatGpt/Submit/ChatGptPromptSubmit.js";
import {buildInputSnapshotExpression} from "../dist/service/browser-session-executor.js";
import {hashChatGptArtifactText} from "../dist/Consumer/ChatGpt/ArtifactGuard/ChatGptArtifactGuard.js";
const browser=await chromium.launch({executablePath:"/usr/bin/microsoft-edge",headless:true,args:["--no-sandbox","--disable-background-networking","--no-first-run"]});
try {
 const page=await browser.newPage();const url="https://chatgpt.com/";
 await page.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<main><form><textarea id="prompt-textarea"></textarea><button data-testid="send-button" type="submit">Send</button></form></main>'}));await page.goto(url);await page.bringToFront();
 const prompt="Exact instruction\nwith two lines";
 await page.evaluate(p=>{window.sent=0;const f=document.querySelector("form");f.onsubmit=e=>{e.preventDefault();window.sent++;};document.querySelector("textarea").value=p},prompt);
 const make=()=>buildHashGuardedSendExpression(buildInputSnapshotExpression(),url,prompt);
 await page.evaluate(()=>document.querySelector("textarea").value="Other draft");
 assert.equal((await page.evaluate(make())).mutation_attempted,false);
 await page.evaluate(p=>document.querySelector("textarea").value=p,prompt);
 assert.equal((await page.evaluate(make())).ok,true);assert.equal(await page.evaluate(()=>window.sent),1);
 await page.evaluate(()=>{const n=document.createElement("button");n.type="submit";n.textContent="Other send";document.querySelector("form").append(n)});
 assert.equal((await page.evaluate(make())).mutation_attempted,false);
 const target={id:"t",port:9224,url,web_socket_debugger_url:"ws://fixture"};
 let dispatched=0,actual=prompt,ambiguous=false;
 const deps={resolveTarget:async()=>({ok:true,target}),compactChatGptTarget:x=>x,inspectComposerPreflight:async()=>({overlay:{present:false}}),detectRateLimitForTarget:async()=>({detected:false}),captureMessages:async()=>({user_message_count:0}),normalizeTimeout:()=>1000,buildSubmitControlProbeExpression:()=>"control",buildInputSnapshotExpression:()=>"snapshot",buildPostSubmitProbeExpression:()=>"post",safeEvaluateInTarget:async(_ws,expr)=>{
 if(expr==="control")return {ok:true};if(expr==="snapshot")return {ok:true,visibleCandidateCount:1,href:url,text:actual};
 if(expr==="post")return {submitted:true,user_message_increased:true};
 dispatched++;return ambiguous?{ok:false,status:"timeout"}:{ok:true,mutation_attempted:true};
 },safeSendDevToolsCommand:async()=>{throw Error("must not fall back to coordinate click")}};
 const submit=createChatGptPromptSubmit(deps).submitDraft;
 const input={targetId:"t",confirmSubmit:true,expectedDraftHash:hashChatGptArtifactText(prompt),expectedDraftLength:prompt.length};
 assert.equal((await submit({...input,expectedDraftLength:1})).status,"SESSION_SUBMIT_BLOCKED_DRAFT_MISMATCH");
 assert.equal(dispatched,0);actual="bad";assert.equal((await submit(input)).mutation_attempted,false);actual=prompt;
 assert.equal((await submit(input)).submitted,true);assert.equal(dispatched,1);
 ambiguous=true;const unknown=await submit(input);assert.equal(unknown.outcome_unknown,true);assert.equal(unknown.retry_safe,false);assert.equal(dispatched,2);
 console.log("LEGACY_SUBMIT_HASH_REAL_EDGE_AND_EXECUTOR_PASS");
} finally {await browser.close()}
