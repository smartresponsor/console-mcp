import test from 'node:test';
import assert from 'node:assert/strict';
import { WindowsWebAuth, exactRequest } from '../dist/service/windows-web-auth.js';
import { registerWindowsWebAuthTools } from '../dist/tool/windows-web-auth.js';
const id='A'.repeat(32);
const req={credentialRef:'fixture',expectedOrigin:'https://192.168.0.11',expectedTargetId:id};
const proof={targetId:id,instance:'/devtools/browser/fixture',scope:'test-consumer'};
const valid={ok:true,status:'WEB_AUTH_PROFILE_READY',origin:req.expectedOrigin,policyHash:'1'.repeat(64)};
test('no secret is accepted by the registered MCP schema',()=>{
 const m=new Map(); registerWindowsWebAuthTools({registerTool:(name,config,handler)=>m.set(name,{config,handler})},{mode:'bearer'});
 assert.deepEqual([...m.keys()],['write.web.auth.login.preview','write.web.auth.login']);
 for(const {config} of m.values()){
  const base={...req,browserSession:'visible',...(config.inputSchema.shape.approved?{approved:true,approvalReceiptId:'00000000-0000-4000-8000-000000000000'}:{})};
  assert.equal(config.inputSchema.safeParse(base).success,true);
  assert.equal(config.inputSchema.safeParse({...base,password:'synthetic'}).success,false);
  assert.equal(config.inputSchema.safeParse({...base,browserSession:'isolated'}).success,false);
 }
});
test('exact scoped receipt; no cross-consumer, replay, wrong origin or target',async()=>{
 let calls=0;const a=new WindowsWebAuth(async(mode,input,p,h)=>{calls++;return mode==='preview'?valid:{ok:true,status:'WEB_AUTHENTICATED_VERIFIED'};});
 assert.equal(exactRequest({...req,expectedOrigin:'http://192.168.0.11'}),false);
 assert.equal(exactRequest({...req,expectedOrigin:'https://example.com'}),false);
 assert.equal(exactRequest({...req,credentialRef:'../unsafe'}),false);
 assert.equal((await a.preview(req,undefined)).ok,false);assert.equal(calls,0);
 const r=await a.preview(req,proof);assert.equal(r.ok,true);assert.equal(calls,1);assert.ok(r.approvalReceiptId);
 for(const [q,p,approved] of [[req,{...proof,scope:'other'},true],[req,{...proof,instance:'other'},true],[{...req,expectedOrigin:'https://192.168.0.12'},proof,true],[req,proof,false]]){
  assert.equal((await a.login(q,p,r.approvalReceiptId,approved)).ok,false);
 }
 assert.equal(calls,1);
 assert.equal((await a.login(req,proof,r.approvalReceiptId,true)).status,'WEB_AUTHENTICATED_VERIFIED');assert.equal(calls,2);
 assert.equal((await a.login(req,proof,r.approvalReceiptId,true)).ok,false);assert.equal(calls,2);
});
test('stale, denied and uncertain results fail closed',async()=>{
 let now=0;let calls=0;const a=new WindowsWebAuth(async mode=>{calls++;return mode==='preview'?valid:{ok:false,status:'WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED'};},()=>now);
 let r=await a.preview(req,proof);now=120001;assert.equal((await a.login(req,proof,r.approvalReceiptId,true)).ok,false);
 r=await a.preview(req,proof);const result=await a.login(req,proof,r.approvalReceiptId,true);assert.equal(result.status,'WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED');assert.equal(result.automatic_retry_allowed,false);
 assert.equal((await a.login(req,proof,r.approvalReceiptId,true)).ok,false);assert.equal(calls,3);
});

test('default password warning continuation is bound to explicit receipt choice',async()=>{
 let calls=0;const a=new WindowsWebAuth(async mode=>{calls++;return mode==='preview'?valid:{ok:true,status:'WEB_AUTHENTICATED_VERIFIED'};});
 let r=await a.preview(req,proof);
 assert.equal((await a.login({...req,keepDefaultPassword:true},proof,r.approvalReceiptId,true)).ok,false);
 assert.equal(calls,1);
 r=await a.preview({...req,keepDefaultPassword:true},proof);
 assert.equal((await a.login(req,proof,r.approvalReceiptId,true)).ok,false);
 assert.equal((await a.login({...req,keepDefaultPassword:true},proof,r.approvalReceiptId,true)).status,'WEB_AUTHENTICATED_VERIFIED');
});
