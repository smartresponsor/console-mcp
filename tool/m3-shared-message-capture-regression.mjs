import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtemp,rm} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {buildMessageDomExpression,buildConversationStateExpression} from "../dist/tool/chatgpt-message-capture.js";
import {buildCaptureMessagesExpression} from "../dist/service/browser-session-executor.js";
const worker=process.env.CONSOLE_MCP_BROWSER_WORKER_SOURCE;
assert(worker,"exact paired worker required");
const {chromium}=createRequire(worker)("playwright");
const dir=await mkdtemp(path.join(os.tmpdir(),"m3-capture-fixture-"));
let context;
try{
 context=await chromium.launchPersistentContext(dir,{executablePath:"/usr/bin/microsoft-edge",headless:true,args:["--no-sandbox","--disable-background-networking","--no-first-run"]});
 const page=context.pages()[0]??await context.newPage();
 await page.route("**/*",route=>route.abort());
 const examples=[
  ["<main><div data-message-author-role='user'>question</div><div data-message-author-role='assistant'>answer<button>Copy</button></div></main>",["user:question","assistant:answer"]],
  ["<main><section aria-label='Conversation'><div data-user-message-bubble='true'>question <div data-markdown-text-style='assistant-message'>quoted</div></div><div data-markdown-text-style='assistant-message'>answer</div></section></main>",["user:question quoted","assistant:answer"]],
  ["<main><div data-user-message-bubble='true'>question</div><div data-response-body>answer</div><div data-response-body hidden>stale</div></main>",["user:question","assistant:answer"]],
  ["<main><h4>ChatGPT said:</h4><p>unbound heading</p></main>",[]],
  ["<div data-message-author-role='assistant'>outside</div><main></main>",[]],
  ["<main><section aria-label='Conversation'></section><section aria-label='Conversation'></section></main>",[]],
  ["<main><div data-message-author-role='assistant' data-user-message-bubble='true'>conflicting role</div></main>",[]],
  ["<main><div data-message-author-role='user'>question</div><div data-markdown-text-style='assistant-message'>answer</div></main>",["user:question","assistant:answer"]]
 ];
 const simplify=rows=>rows.map(x=>x.role+":"+x.text.replace(/\s+/g," "));
 for(const [html,expected] of examples){
  await page.setContent(html);
  const direct=await page.evaluate(buildMessageDomExpression(30));
  const state=await page.evaluate(buildConversationStateExpression(30));
  const executor=await page.evaluate(buildCaptureMessagesExpression(30));
  assert.deepEqual(simplify(direct),expected);
  assert.deepEqual(state.messages,direct);assert.deepEqual(executor.messages,direct);
  assert.equal(executor.message_count,direct.length);
 }
 await page.setContent("<main><div data-response-body>"+ "x".repeat(13000)+"</div></main>");
 assert.equal((await page.evaluate(buildMessageDomExpression(1)))[0].text.length,12000);
 console.log("M3_SHARED_CAPTURE_REAL_ISOLATED_EDGE_PASS "+examples.length+" layouts; three capture/settle paths agree");
}finally{await context?.close();await rm(dir,{recursive:true,force:true});}
