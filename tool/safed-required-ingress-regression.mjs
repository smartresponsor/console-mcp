import assert from "node:assert/strict";
import {createRuntimeToolIngress,requiredIngressAllows} from "../dist/service/runtime-tool-ingress.js";
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {InMemoryTransport} from "@modelcontextprotocol/sdk/inMemory.js";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {z} from "zod";
let marker={state:"open"},required=true,effects=0;
const gate=createRuntimeToolIngress(()=>marker,true,()=>required);
const config={description:"inert fixture",inputSchema:z.object({}).strict()};
const allowed=["read_.system.console.health","read_.system.console.describe","read_.release.runtime.status","read_.release.transaction.status","write.engine.worker.tick"];
const denied=["write.release.transaction.activate","write.repo.patch.apply","read_.repo.workspace.status","read_.browser.chatgpt.message.capture","write.engine.chat.adopt","write.engine.worker.tick.extra","read_.system.console.health.extra","read_.unknown"];
const server=new McpServer({name:"required",version:"1"}),wrapped=gate.wrap(server);
for(const name of [...allowed,...denied])wrapped.registerTool(name,config,async()=>{effects++;return {content:[{type:"text",text:"inert"}]};});
const [ct,st]=InMemoryTransport.createLinkedPair();
const client=new Client({name:"required-fixture",version:"1"});
await server.connect(st);await client.connect(ct);
try{
 for(const name of allowed){assert.equal(requiredIngressAllows(name),true);assert.notEqual((await client.callTool({name,arguments:{}})).isError,true);}
 assert.equal(effects,allowed.length);
 for(const name of denied){assert.equal(requiredIngressAllows(name),false);const r=await client.callTool({name,arguments:{}});assert.equal(r.isError,true);assert.equal(r.structuredContent.status,"DEPLOYMENT_PRODUCER_NOT_ADMITTED");assert.equal(r.structuredContent.mutation_attempted,false);}
 assert.equal(effects,allowed.length);
 marker={state:"quiescing",generation:"a".repeat(32)};
 for(const name of allowed.slice(1))assert.equal((await client.callTool({name,arguments:{}})).structuredContent.status,"RUNTIME_INGRESS_QUIESCED");
 assert.notEqual((await client.callTool({name:allowed[0],arguments:{}})).isError,true);
 marker={state:"open"};required=false;
 assert.notEqual((await client.callTool({name:denied[0],arguments:{}})).isError,true);
 assert.equal(effects,allowed.length+2);
 const invalid=createRuntimeToolIngress(()=>({state:"open"}),true,()=>{throw Error("bad config");});
 assert.equal((await invalid.invoke("write.fixture",()=>{throw Error("unexpected execution");},[])).structuredContent.status,"DEPLOYMENT_ADMISSION_CONFIGURATION_INVALID");
 assert.equal(gate.snapshot().activeHandlers,0);
}finally{await client.close();await server.close();}
console.log("REQUIRED_INGRESS_REGRESSION_PASS explicit control-plane allowlist, unknown reads/writes denied, maintenance precedence, legacy mode preserved");
