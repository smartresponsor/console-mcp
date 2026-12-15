import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {createHash} from "node:crypto";
import {mkdtemp,readFile,writeFile,mkdir,rm,realpath} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {chromium} from "playwright";
import {draftBrowserSessionInput,submitBrowserSession} from "../dist/tool/chatgpt-chat-open.js";
import {verifyExactAttachmentSelection} from "../dist/service/browser-session-executor.js";
const tmp=await realpath(await mkdtemp(path.join(os.tmpdir(),"exact-attachment-fixture-"))),profile=path.join(tmp,"edge");
await mkdir(profile,{mode:0o700});
const shared=await realpath(await mkdtemp(path.join(process.env.CONSOLE_ATTACHMENT_FIXTURE_SHARED_ROOT??os.tmpdir(),".exact-attachment-shared-")));
const executable=process.env.CONSOLE_MCP_EDGE_EXECUTABLE??(process.platform==="win32"?path.join(process.env["ProgramFiles(x86)"]??"C:\\Program Files (x86)","Microsoft","Edge","Application","msedge.exe"):"/usr/bin/microsoft-edge");
const edge=spawn(executable,["--headless=new","--no-sandbox","--disable-background-networking","--disable-component-update","--no-first-run","--remote-debugging-address=127.0.0.1","--remote-debugging-port=0","--user-data-dir="+profile,"about:blank"],{stdio:"ignore"});
let browser;
try{
 let port;for(let i=0;i<100;i++){try{port=Number((await readFile(path.join(profile,"DevToolsActivePort"),"utf8")).split("\n")[0]);break}catch{await new Promise(r=>setTimeout(r,100))}}
 assert.ok(port>1024);browser=await chromium.connectOverCDP("http://127.0.0.1:"+port);
 const context=browser.contexts()[0],page=context.pages()[0];
 await context.route("**/*",r=>r.request().url()==="https://chatgpt.com/api/auth/session"?r.fulfill({json:{user:{name:"synthetic"},expires:"2099-01-01T00:00:00Z"}}):r.fulfill({contentType:"text/html",body:'<main><form><textarea id="prompt-textarea" rows="4"></textarea><input type="file" accept="text/plain,.md" id="file"><button data-testid="send-button" type="submit">Send</button></form></main>'}));
 await page.goto("https://chatgpt.com/");await page.bringToFront();
 await page.evaluate(()=>{window.attaches=0;window.sent=0;const form=document.querySelector("form"),input=document.querySelector("#file");input.onchange=()=>{window.attaches++;for(const old of form.querySelectorAll('[data-testid="attachment-chip"]'))old.remove();const c=document.createElement("div");c.dataset.testid="attachment-chip";c.textContent=input.files[0].name;form.append(c)};form.onsubmit=e=>{e.preventDefault();window.sent++}});
 const target=(await(await fetch("http://127.0.0.1:"+port+"/json/list")).json()).find(x=>x.url==="https://chatgpt.com/");assert.ok(target);
 const text="Synthetic exact file",sha256=createHash("sha256").update(text).digest("hex"),fileName="prompt-"+sha256+".md",filePath=path.join(shared,fileName),sizeBytes=Buffer.byteLength(text);
 await writeFile(filePath,text);
 const policy={allowedRoots:[shared],deniedPath:{denyBasenames:[],denyExtensions:[],denyPathFragments:[],allowlist:[]}};
 const input={ports:[port],expectedTargetId:target.id,expectedRoot:true,timeoutMs:10000,draftText:"Read fixture attachment.",allowOverwrite:false,confirmDraft:true,attachment:{filePath,sha256,sizeBytes}};
 const bad=await draftBrowserSessionInput({...input,attachment:{...input.attachment,sha256:"0".repeat(64)}},policy);assert.equal(bad.mutation_attempted,false);assert.equal(await page.evaluate(()=>window.attaches),0);
 const draft=await draftBrowserSessionInput(input,policy);
 assert.equal(draft.ok,true,JSON.stringify(draft));assert.equal(draft.attachment_selection_receipt.sha256,sha256);
 assert.equal(draft.attachment_selection_receipt.browser_file_bytes_verified,true);assert.equal(draft.server_upload_verified,false);
 const blocked=await submitBrowserSession({ports:[port],expectedTargetId:target.id,expectedRoot:true,timeoutMs:10000,expectedDraftHash:draft.exact_draft_sha256,expectedDraftLength:draft.exact_draft_length,confirmSubmit:true});
 assert.equal(blocked.mutation_attempted,false);assert.equal(await page.evaluate(()=>window.sent),0);
 const before=await page.evaluate(()=>window.attaches);
 assert.equal((await draftBrowserSessionInput(input,policy)).mutation_attempted,false);assert.equal(await page.evaluate(()=>window.attaches),before);
 await page.locator("#file").setInputFiles({name:fileName,mimeType:"text/plain",buffer:Buffer.alloc(sizeBytes,88)});
 const mismatch=await verifyExactAttachmentSelection({ports:[port],targetId:target.id,expectedRoot:true,timeoutMs:10000,attachment:{fileName,sha256,sizeBytes}});
 assert.equal(mismatch.status,"EXACT_ATTACHMENT_BYTES_MISMATCH",JSON.stringify(mismatch));
 console.log("EXACT_ATTACHMENT_BROWSER_BYTES_RECEIPT_AND_SUBMIT_DENIAL_PASS");
}finally{
 if(browser){try{const session=await browser.newBrowserCDPSession();await session.send("Browser.close")}catch{};await browser.close().catch(()=>{});}
 if(edge.exitCode===null)edge.kill("SIGTERM");
 await new Promise(r=>setTimeout(r,500));await rm(tmp,{recursive:true,force:true,maxRetries:10,retryDelay:250});await rm(shared,{recursive:true,force:true,maxRetries:10,retryDelay:250});
}
