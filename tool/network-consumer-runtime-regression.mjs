import {test} from "node:test";
import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {mkdtemp,writeFile,chmod,rm,symlink} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {loadNetworkConsumerRuntime} from "../dist/engine/network-consumer-runtime.js";
import {createRuntimeToolIngress} from "../dist/service/runtime-tool-ingress.js";

test("opt-in owner credential and same canonical ingress fence",async()=>{
 const root=await mkdtemp(join(tmpdir(),"net-consumer-owner-"));
 const file=join(root,"token"),link=join(root,"link");
 const token=randomBytes(32).toString("hex");
 await writeFile(file,token,{mode:0o600});
 await symlink(file,link);
 const env={CONSOLE_MCP_NETWORK_CONSUMER_PORT:"50123",CONSOLE_MCP_NETWORK_CONSUMER_CREDENTIAL_FILE:file};
 let marker={state:"open"};
 const ingress=createRuntimeToolIngress(()=>marker,true);
 const load=(override={},allowed=true,others=[])=>loadNetworkConsumerRuntime({...env,...override},allowed,others,root,ingress);
 try{
  assert.equal(loadNetworkConsumerRuntime({},false,[],root,ingress),undefined);
  assert.throws(()=>load({},false),/denied/);
  assert.throws(()=>load({CONSOLE_MCP_NETWORK_CONSUMER_PORT:"33344"}),/high loopback/);
  assert.throws(()=>load({CONSOLE_MCP_NETWORK_CONSUMER_CREDENTIAL_FILE:link}));
  assert.throws(()=>load({},true,[token]),/Independent/);
  await chmod(file,0o644);assert.throws(()=>load(),/owner-private/);
  await chmod(file,0o600);
  const candidate=load();assert.equal(candidate.port,50123);
  await new Promise(resolve=>candidate.server.listen(0,"127.0.0.1",resolve));
  const url="http://127.0.0.1:"+candidate.server.address().port+"/internal/network/mcp";
  const post=()=>fetch(url,{method:"POST",headers:{authorization:"Bearer "+token,"content-type":"application/json",accept:"application/json, text/event-stream"},body:JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/list"})});
  try{
   assert.equal((await post()).status,200);
   marker={state:"quiescing",generation:"fixture"};
   const blocked=await post();assert.equal(blocked.status,503);assert.equal((await blocked.json()).status,"RUNTIME_INGRESS_QUIESCED");
   assert.equal(ingress.snapshot().activeHandlers,0);
  }finally{candidate.server.closeAllConnections();await new Promise(resolve=>candidate.server.close(resolve));}
 }finally{await rm(root,{recursive:true,force:true});}
});
