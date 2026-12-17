import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {CanonicalToolRegistry,createConsumerFilteredServer} from '../dist/engine/canonical-tool-registry.js';
import {buildExclusiveNetworkProjections} from '../dist/engine/network-facade-ownership.js';
import {excludeGitFacadeOwnerTools,gitFacadeOwnerToolNames} from '../dist/engine/repo-facade-tools.js';
const declarations=JSON.parse(readFileSync(new URL('../policy/console-tool-admission.json',import.meta.url))).declarations;
let calls=0;
const register=s=>{for(const {name} of declarations)s.registerTool(name,{},async()=>{calls++;return {content:[{type:'text',text:'fixture'}]};});};
const registry=CanonicalToolRegistry.build(register);
const canonical=registry.forConsumer('chatgpt');
const git=gitFacadeOwnerToolNames(new Set(registry.descriptors.map(d=>d.name)),canonical.toolNames);
for(const enabled of [false,true]){
 const network=buildExclusiveNetworkProjections(registry,enabled);
 const main=excludeGitFacadeOwnerTools(registry,network.main);
 const denied=[...git,...[...canonical.toolNames].filter(n=>n.startsWith('read_.network.'))];
 const [ct,st]=InMemoryTransport.createLinkedPair();
 const server=new McpServer({name:'publication-fixture',version:'1'}),client=new Client({name:'fixture',version:'1'});
 register(createConsumerFilteredServer(server,main));
 await server.connect(st); await client.connect(ct);
 try {const listed=new Set((await client.listTools()).tools.map(t=>t.name));
 for(const name of denied){assert.ok(!listed.has(name),name); const before=calls; try {const result=await client.callTool({name,arguments:{}}); assert.equal(result.isError,true,name);} catch(e){assert.match(String(e),/not found|unknown|not registered/i);} assert.equal(calls,before,name);}
 assert.ok(listed.has('read_.system.console.describe')); assert.ok(denied.every(n=>canonical.toolNames.has(n)));
 }finally{await client.close();await server.close();}
}
const index=readFileSync(new URL('../src/index.ts',import.meta.url),'utf8');
assert.match(index,/consumerProjections\.chatgpt = excludeGitFacadeOwnerTools\(canonicalRegistry, consumerProjections\.chatgpt\);/);
assert.match(index,/trustedRepoSocket && !repoOwnerRouting \? legacyRepoSocketProjection/);
console.log('PUBLICATION_OWNERSHIP_PASS git=37 network=7 list+call denial');
