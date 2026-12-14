import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {chromium} from "playwright";
import {buildExactBoundSubmitExpression} from "../dist/tool/chatgpt-message-capture.js";
import {createChatGptPromptDraft} from "../dist/Consumer/ChatGpt/Draft/ChatGptPromptDraft.js";
const hash=s=>createHash("sha256").update(s,"utf8").digest("hex");
const url="https://chatgpt.com/c/fixture", prompt="Execution ticket\n\nVerify fixture";
const browser=await chromium.launch({executablePath:"/usr/bin/microsoft-edge",headless:true,args:["--no-sandbox","--disable-background-networking","--no-first-run"]});
try{
 const page=await browser.newPage();
 await page.route("**/*",route=>route.fulfill({contentType:"text/html",body:'<main><div data-message-author-role="assistant">Prior answer</div><form><textarea id="prompt-textarea"></textarea><button data-testid="send-button" type="submit">Send</button></form></main>'}));
 await page.goto(url);await page.bringToFront();
 async function setup(wrong=false){await page.evaluate(({prompt,wrong})=>{window.count=0;const form=document.querySelector("form"), composer=document.querySelector("textarea");composer.value=prompt;form.onsubmit=e=>{e.preventDefault();window.count++;const node=document.createElement("div");node.setAttribute("data-message-author-role","user");node.style.whiteSpace="pre-wrap";node.textContent=wrong?"Wrong":composer.value;document.querySelector("main").insertBefore(node,form);composer.value=""}}, {prompt,wrong});}
 await setup();
 const stale=await page.evaluate(buildExactBoundSubmitExpression(url,hash("Wrong"),prompt.length));assert.equal(stale.status,"EXACT_SUBMIT_DRAFT_MISMATCH");assert.equal(stale.mutation_attempted,false);
 const wrongChat=await page.evaluate(buildExactBoundSubmitExpression("https://chatgpt.com/c/other",hash(prompt),prompt.length));assert.equal(wrongChat.mutation_attempted,false);
 const good=await page.evaluate(buildExactBoundSubmitExpression(url,hash(prompt),prompt.length));assert.equal(good.status,"EXACT_BOUND_DRAFT_SUBMITTED",JSON.stringify(good));assert.equal(good.fresh_user_message,true);
 const again=await page.evaluate(buildExactBoundSubmitExpression(url,hash(prompt),prompt.length));assert.equal(again.mutation_attempted,false);assert.equal(await page.evaluate(()=>window.count),1);
 await page.reload();await setup(true);
 const bad=await page.evaluate(buildExactBoundSubmitExpression(url,hash(prompt),prompt.length));assert.equal(bad.status,"EXACT_SUBMIT_USER_MESSAGE_MISMATCH");assert.equal(bad.outcome_unknown,true);assert.equal(await page.evaluate(()=>window.count),1);
 // The draft adapter accepts only a matching bound target and an exact actual snapshot.
 const target={id:"target",chat_id:"fixture",url,web_socket_debugger_url:"ws://fixture",port:9224};
 let writes=0,reads=0,changed=false;
 const deps={resolveTarget:async()=>({ok:true,target}),readInputSnapshot:async()=>({ok:true,href:changed?"https://chatgpt.com/c/other":url,text:reads++>=2?prompt:"",visibleCandidateCount:1}),safeEvaluateInTarget:async()=>({ok:true,href:url}),safeSendDevToolsCommand:async()=>{writes++;return {ok:true}},buildComposerFocusExpression:()=>"",compactChatGptTarget:x=>x,redactInputSnapshot:x=>x,normalizeTimeout:()=>1000};
 const draft=createChatGptPromptDraft(deps);
 const input={targetId:"target",expectedChatId:"fixture",prompt,allowOverwrite:false};
 assert.equal((await draft.draftInput({...input,expectedChatId:"other"})).mutation_attempted,false);assert.equal(writes,0);
 reads=0;changed=true;assert.equal((await draft.draftInput(input)).status,"EXACT_DRAFT_BINDING_UNVERIFIED");assert.equal(writes,0);
 reads=0;changed=false;const d=await draft.draftInput(input);assert.equal(d.status,"EXACT_DRAFT_WRITTEN",JSON.stringify(d));assert.equal(d.exact_draft_sha256,hash(prompt));assert.equal(writes,1);
 console.log("EXACT_BOUND_DRAFT_SUBMIT_REAL_EDGE_PASS");
}finally{await browser.close()}
