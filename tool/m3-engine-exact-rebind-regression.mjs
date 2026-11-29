import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {classifyEngineChatTarget} from "../dist/engine/engine-cycle-browser.js";
const chat="22222222-2222-2222-2222-222222222222",url="https://chatgpt.com/c/"+chat;
const exact={ok:true,chat_id:chat,current_url:url,selected:{id:"fixture-target",chat_id:chat,url}};
assert.equal(classifyEngineChatTarget(exact,chat).ok,true);
assert.equal(classifyEngineChatTarget({...exact,selected:{...exact.selected,runtime_href:url,runtime_chat_id:chat}},chat).ok,true);
for(const item of [
 {...exact,ok:false},
 {...exact,chat_id:"different"},
 {...exact,current_url:"https://chatgpt.com/"},
 {...exact,selected:{...exact.selected,chat_id:null}},
 {...exact,selected:{...exact.selected,id:""}},
 {...exact,selected:{...exact.selected,url:"https://chatgpt.com/c/different"}},
 {...exact,selected:{...exact.selected,runtime_href:"https://chatgpt.com/"}},
 {...exact,selected:{...exact.selected,runtime_chat_id:"different"}},
 {...exact,current_url:url+"#settings"},
 {...exact,current_url:url+"?temporary-chat=true"},
 {...exact,current_url:"https://chatgpt.com.evil.invalid/c/"+chat},
 {...exact,current_url:"https://user@chatgpt.com/c/"+chat},
 {...exact,current_url:"https://chatgpt.com/c/%zz"}
])assert.equal(classifyEngineChatTarget(item,chat).ok,false,JSON.stringify(item));
assert.equal(classifyEngineChatTarget({ok:true,selected:{id:"fresh",url:"https://chatgpt.com/"}},null).ok,true);
const source=await readFile(new URL("../src/engine/engine-cycle-browser.ts",import.meta.url),"utf8");
const open=source.slice(source.indexOf("async function openEngineChatPage("));
assert(open.indexOf("ENGINE_CHAT_EXACT_REBIND_REJECTED")<open.indexOf("const fallback = await openChatGptChat("));
assert.match(open,/forceNewTarget: preferredChatId === null/);
for(const stage of ["composer_preflight","prompt_draft"]){
 assert(source.includes('if (rebound.ok !== true || !reboundTargetId) return { ok: false, stage: "'+stage+'"'));
}
console.log("M3_EXACT_REBIND_PASS 13 negative observations, fresh root and recovery guards");
