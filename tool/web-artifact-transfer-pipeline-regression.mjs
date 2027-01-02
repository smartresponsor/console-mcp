import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,rm,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {invokeNativeConsole} from '../ops/browser-node/node-agent.mjs';
import {browserConsumerToolNames} from '../dist/Security/Auth/BrowserConsumer.js';
import {artifactImportShape,parseArtifactRequest,verifyArtifactTransferResult,transferPdfArtifact,CHUNK_BYTES} from '../dist/service/web-artifact-transfer.js';
assert.ok(process.env.BROWSER_MCP_SOURCE,'Pin tested browser source');
const {createDomainServer}=await import(pathToFileURL(join(resolve(process.env.BROWSER_MCP_SOURCE),'mcp-server/src/console-consumer-service.mjs')).href);
const sha=b=>createHash('sha256').update(b).digest('hex');
const root=await mkdtemp(join(tmpdir(),'mcpp-pdf-pipe-'));
const owner='browser-consumer:synthetic',site={siteId:'fixture',hostname:'control-fixture',consoleEndpoint:'http://127.0.0.1:51000/mcp',consoleToken:'a'.repeat(64),ingressToken:'b'.repeat(64),nativeNodes:['career']};
const local={nodeId:'career',hostname:'career',native:{endpoint:'http://127.0.0.1:51001/mcp'},nativeToken:'c'.repeat(64)};
const localTools=[...browserConsumerToolNames(false,'native-desktop')].map(name=>({name,annotations:{readOnlyHint:name.startsWith('read_.')},...(name==='write.web.artifact.import'?{inputSchema:{properties:artifactImportShape}}:{})}));
let dispatched=0;
const nativeConnector=async()=>({getServerVersion:()=>({name:'console-browser-consumer'}),listTools:async()=>({tools:localTools}),callTool:async({name,arguments:args})=>{
 assert.equal(name,'write.web.artifact.import');dispatched++;let v;
 try{v=await transferPdfArtifact(args,root,owner,{})}catch(e){v={ok:false,status:e.message,automatic_retry_allowed:false}}
 return {content:[{type:'text',text:JSON.stringify(v)}]};
},close:async()=>{}});
const routerConnector=async()=>({health:{pid:1},artifactImport:true,artifactTransfer:true,close:async()=>{},invoke:async(name,args)=>{
 assert.equal(args.nodeId,'career');const {nodeId,...x}=args;const input=parseArtifactRequest(x);
 const v=await invokeNativeConsole(local,name,x,nativeConnector);
 assert.ok(verifyArtifactTransferResult(input,v));return v;
}});
const server=createDomainServer(site,routerConnector),[a,b]=InMemoryTransport.createLinkedPair(),client=new Client({name:'chunk-fixture',version:'1'});
// Valid PDF with a large comment-only content stream; SHA covers exact bytes.
const stream=Buffer.from(('%'+ 'x'.repeat(1021)+'\n').repeat(6600));
let pdf=Buffer.from('%PDF-1.4\n'),off=[0];
const objects=[Buffer.from('<< /Type /Catalog /Pages 2 0 R >>'),Buffer.from('<< /Type /Pages /Kids [3 0 R] /Count 1 >>'),Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources << >> /Contents 4 0 R >>'),Buffer.concat([Buffer.from('<< /Length '+stream.length+' >>\nstream\n'),stream,Buffer.from('\nendstream')])];
for(const [i,o] of objects.entries()){off.push(pdf.length);pdf=Buffer.concat([pdf,Buffer.from((i+1)+' 0 obj\n'),o,Buffer.from('\nendobj\n')]);}
const start=pdf.length;pdf=Buffer.concat([pdf,Buffer.from('xref\n0 5\n0000000000 65535 f \n'+off.slice(1).map(n=>String(n).padStart(10,'0')+' 00000 n \n').join('')+'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n')]);
assert.ok(pdf.length>6*1024*1024);
const expectedSha256=sha(pdf),common={approved:true,approvalText:'IMPORT',nodeId:'career',transferId:randomUUID(),expectedSha256};
const call=async(operation,extra={})=>(await client.callTool({name:'web.artifact.import',arguments:{...common,operation,...extra}})).structuredContent;
try{
 await server.connect(a);await client.connect(b);
 const tools=(await client.listTools()).tools,imp=tools.find(t=>t.name==='web.artifact.import');
 assert.ok(imp.inputSchema.properties.operation);assert.ok(imp.inputSchema.required.includes('nodeId'));
 assert.equal((await call('begin',{filename:'fixture-6mib.pdf',size:pdf.length})).nextOffset,0);
 const old=dispatched;const bad=await call('status',{nodeId:'other'});assert.equal(bad.status,'BROWSER_NATIVE_NODE_DENIED');assert.equal(dispatched,old);
 for(let offset=0;offset<pdf.length;offset+=CHUNK_BYTES){const bytes=pdf.subarray(offset,offset+CHUNK_BYTES);const r=await call('append',{offset,encoded:bytes.toString('base64'),chunkSha256:sha(bytes)});assert.equal(r.status,'WEB_ARTIFACT_CHUNK_ACCEPTED');assert.equal(r.nextOffset,offset+bytes.length);}
 const status=await call('status');assert.equal(status.nextOffset,pdf.length);
 const result=await call('commit');assert.equal(result.status,'WEB_ARTIFACT_IMPORTED');assert.equal(result.sha256,expectedSha256);assert.equal(result.node_id,'career');assert.equal(result.size,pdf.length);
 assert.equal(sha(await readFile(join(root,result.artifactRef))),expectedSha256);
 console.log('BROWSER_SDK_NATIVE_RELAY_OWNER_6MIB_PASS bytes='+pdf.length+' chunks='+Math.ceil(pdf.length/CHUNK_BYTES));
}finally{await client.close().catch(()=>{});await server.close().catch(()=>{});await rm(root,{recursive:true,force:true});}
