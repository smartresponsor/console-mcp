import assert from 'node:assert/strict';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {enforceVisibleBrowserTools} from '../dist/service/visible-browser-tools.js';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {z} from 'zod';
const t='A'.repeat(32), instance='/devtools/browser/visible-instance', isolated='/devtools/browser/isolated-instance';
const e={host:'node',os:'linux',runtimeOwner:'console-mcp',interactiveUser:'alex',userId:1000,guiSessionId:'2',browserPid:123,processStartedAt:'1',profile:'/profile',display:':0',windowId:'0x100001',cdpWindowId:42,endpoint:'http://127.0.0.1:9224',browserInstance:instance,targetId:t,verifiedAt:null};
const old={ok:false,status:'WEB_PAGE_NOT_FOREGROUND',reason:'PAGE_NOT_VISIBLE',states:['CDP_CONNECTED','CDP_TARGET_BOUND','GUI_SESSION_IDENTIFIED'],evidence:e,correlationId:'focus-test',visibility_verified:false,user_interaction_ready:false,cdp_ready:true};
const absent={...old,reason:'BROWSER_TARGET_STALE',states:['CDP_CONNECTED'],evidence:{...e,endpoint:'http://127.0.0.1:9223',browserInstance:isolated}};
const p=mkdtempSync(join(tmpdir(),'gold-sdk-fixture-'));
const keys=['CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY','CONSOLE_MCP_VISIBLE_OS_LEASES','CONSOLE_MCP_VISIBLE_LEASE_ROOT','CONSOLE_MCP_BROWSER_CONSUMER_MODE','BROWSER_MCP_REMOTE_DEBUGGING_PORT'];
const prior=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
try {
 process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY='true';process.env.CONSOLE_MCP_VISIBLE_OS_LEASES='required';process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=p;delete process.env.CONSOLE_MCP_BROWSER_CONSUMER_MODE;process.env.BROWSER_MCP_REMOTE_DEBUGGING_PORT='9223';
 for(const [label,session,other,enabled,expected,count] of [
 ['explicit','visible',absent,true,'EXACT_TAB_PRECONDITION_UNVERIFIED',1],
 ['unique',undefined,absent,true,'EXACT_TAB_PRECONDITION_UNVERIFIED',1],
 ['ambiguous',undefined,{...absent,reason:'PAGE_NOT_VISIBLE',states:['CDP_CONNECTED','BROWSER_TARGET_EXISTS']},true,'EXACT_FOREGROUND_SELECTION_UNVERIFIED',0],
 ['unknown',undefined,{...absent,reason:'SESSION_UNAVAILABLE',states:[]},true,'EXACT_FOREGROUND_SELECTION_UNVERIFIED',0],
 ['disabled',undefined,absent,false,undefined,0],
 ['isolated','isolated',absent,true,undefined,0]
 ]) {
   if(enabled)process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY='true';else delete process.env.CONSOLE_MCP_EXACT_FOREGROUND_RECOVERY;
   let inspect=0,dispatched=0;
   const srv=new McpServer({name:'test',version:'1'}),client=new Client({name:'test-client',version:'1'});const [a,b]=InMemoryTransport.createLinkedPair();
   try{
    enforceVisibleBrowserTools(srv,{select:async([port])=>port===9224?old:other,readVersion:async(port)=>({webSocketDebuggerUrl:'ws://127.0.0.1:'+port+(port===9224?instance:isolated)}),inspect:async()=>{inspect++;return {...old,evidence:{...e,windowId:'0x2'}}}})
     .registerTool('write.web.browser.bind',{inputSchema:z.object({targetId:z.string(),browserSession:z.enum(['visible','isolated']).optional()})},async()=>{dispatched++;throw Error('must not dispatch')});
    await Promise.all([srv.connect(a),client.connect(b)]);
    const r=await client.callTool({name:'write.web.browser.bind',arguments:{targetId:t,...(session?{browserSession:session}:{})}});
    const d=JSON.parse(r.content[0].text);
    if(expected)assert.equal(d.evidence?.verificationStage,expected,label);else assert.notEqual(d.evidence?.verificationStage,'EXACT_TAB_PRECONDITION_UNVERIFIED',label);
    const tr=d.foreground_dispatch;
    assert.equal(tr.revision,'exact-bind-dispatch-v2',label);
    assert.equal(tr.session,session??'omitted',label);assert.equal(tr.legacy_opt_in,enabled,label);
    assert.equal(tr.exact_target_argument,true,label);assert.equal(tr.atomic_discovery,true,label);
    assert.equal(tr.phase,count===1?'recovery_returned':label==='ambiguous'||label==='unknown'?'recovery_selection':'discovery_denied',label);
    if(count===1)assert.equal(tr.recovery_stage,expected,label);
    assert.equal(inspect,count,label);assert.equal(dispatched,0,label);assert.equal(d.ok,false,label);
    console.log(label,'PASS');
   }finally{await client.close();await srv.close();}
 }
}finally{for(const k of keys){if(prior[k]===undefined)delete process.env[k];else process.env[k]=prior[k]}rmSync(p,{recursive:true,force:true});}

