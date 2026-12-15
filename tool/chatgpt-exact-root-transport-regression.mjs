import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,mkdir,rm} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {chromium} from "playwright";
import {draftBrowserSessionInput,submitBrowserSession} from "../dist/tool/chatgpt-chat-open.js";
const tmp=await mkdtemp(path.join(os.tmpdir(),"root-exact-fixture-")),profile=path.join(tmp,"edge");
await mkdir(profile,{mode:0o700});
const executable=process.env.CONSOLE_MCP_EDGE_EXECUTABLE??(process.platform==="win32"?path.join(process.env["ProgramFiles(x86)"]??"C:\\Program Files (x86)","Microsoft","Edge","Application","msedge.exe"):"/usr/bin/microsoft-edge");
const edge=spawn(executable,["--headless=new","--no-sandbox","--disable-background-networking","--disable-component-update","--no-first-run","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
let browser;
try{
 let port;
 for(let i=0;i<100;i++){try{port=Number((await readFile(path.join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0]);break}catch{await new Promise(r=>setTimeout(r,100))}}
 assert.ok(port>1024);browser=await chromium.connectOverCDP("http://127.0.0.1:"+port);
 const context=browser.contexts()[0],page=context.pages()[0];
 await context.route("**/*",r=>r.fulfill({contentType:"text/html",body:'<main><form><textarea id="prompt-textarea" rows="4"></textarea><button data-testid="send-button" type="submit">Send</button></form></main>'}));
 const root="https://chatgpt.com/",chat="11111111-1111-1111-1111-111111111111",prompt="Exact root transport.\nSynthetic only.";
 await page.goto(root);await page.bringToFront();
 await page.evaluate(chat=>{window.sent=0;const form=document.querySelector("form"),composer=document.querySelector("textarea");form.onsubmit=e=>{e.preventDefault();window.sent++;const node=document.createElement("div");node.setAttribute("data-message-author-role","user");node.style.whiteSpace="pre-wrap";node.textContent=composer.value;document.querySelector("main").insertBefore(node,form);composer.value="";history.pushState({},"","/c/"+chat)}},chat);
 const t=(await(await fetch("http://127.0.0.1:"+port+"/json/list")).json()).find(x=>x.url===root);assert.ok(t);
 const bound={ports:[port],expectedTargetId:t.id,expectedRoot:true,timeoutMs:10000};
 const d=await draftBrowserSessionInput({...bound,draftText:prompt,allowOverwrite:false,confirmDraft:true});
 assert.equal(d.status,"EXACT_DRAFT_WRITTEN",JSON.stringify(d));assert.equal(d.chat_id,null);
 const hash=createHash("sha256").update(prompt).digest("hex");
 assert.equal(d.exact_draft_sha256,hash);
 const send={...bound,expectedDraftHash:hash,expectedDraftLength:prompt.length,confirmSubmit:true};
 assert.equal((await submitBrowserSession({...send,expectedChatId:chat})).mutation_attempted,false);
 assert.equal((await submitBrowserSession({...send,expectedDraftHash:"0".repeat(64)})).status,"EXACT_SUBMIT_DRAFT_MISMATCH");
 assert.equal(await page.evaluate(()=>window.sent),0);
 const sent=await submitBrowserSession(send);
 assert.equal(sent.status,"EXACT_ROOT_DRAFT_SUBMITTED",JSON.stringify(sent));
 assert.equal(sent.chat_id,chat);assert.equal(sent.target_id,t.id);assert.equal(sent.user_message_hash,hash);
 assert.equal(await page.evaluate(()=>window.sent),1);
 assert.equal((await submitBrowserSession(send)).mutation_attempted,false);
 assert.equal(await page.evaluate(()=>window.sent),1);
 const wrong=await draftBrowserSessionInput({...bound,draftText:prompt,allowOverwrite:false,confirmDraft:true});
 assert.equal(wrong.mutation_attempted,false);
 console.log("EXACT_ROOT_SAME_TARGET_MATERIALIZATION_NO_REPLAY_PASS");
}finally{
 if(browser){try{const session=await browser.newBrowserCDPSession();await session.send("Browser.close")}catch{};await browser.close().catch(()=>{});}
 if(edge.exitCode===null)edge.kill("SIGTERM");
 await new Promise(r=>setTimeout(r,500));
 await rm(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:250});
}
