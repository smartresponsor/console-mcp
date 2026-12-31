import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { exactEndpoint, selectTarget, certificateAccepted, loginFields } from './windows-idrac-owner-login.mjs';
const id='A'.repeat(32),spec=exactEndpoint('192.168.0.11','TEST123',id);
const fake={id,type:'page',url:spec.url,title:'idrac-TEST123 - iDRAC8 - Login',
  webSocketDebuggerUrl:'ws://127.0.0.1:9223/devtools/page/'+id};
test('exact private address, service tag, target, URL and socket',()=>{
  for(const url of ['8.8.8.8','192.168.0.256','192.168.00.11','192.168.0.11@evil.invalid'])
    assert.throws(()=>exactEndpoint(url,'TEST123',id));
  assert.equal(selectTarget([fake],spec),fake.webSocketDebuggerUrl);
  for(const field of ['id','url','title','webSocketDebuggerUrl','type'])
    assert.throws(()=>selectTarget([{...fake,[field]:'incorrect'}],spec));
  assert.throws(()=>selectTarget([fake,fake],spec));
});
test('valid TLS or explicit exact pin; never trust missing or revoked certificate evidence',()=>{
  assert.equal(certificateAccepted(null,''),false);
  assert.equal(certificateAccepted({securityState:'secure'},''),true);
  assert.equal(certificateAccepted({securityState:'insecure'},''),false);
  const cert=Buffer.from('fixture certificate');
  const pin=createHash('sha256').update(cert).digest('hex');
  const state={securityState:'insecure',certificateSecurityState:{certificate:[cert.toString('base64')]}};
  assert.equal(certificateAccepted(state,pin),true);
  assert.equal(certificateAccepted(state,'0'.repeat(64)),false);
  assert.equal(certificateAccepted({...state,certificateSecurityState:{...state.certificateSecurityState,certificateNetworkError:'ERR_CERT_REVOKED'}},pin),false);
});
test('only the exact iDRAC native form may submit once, no password in result',()=>{
  class Input { #value=''; get value(){return this.#value;} set value(v){this.#value=v;} }
  const form={action:spec.origin+'/login'};
  const fields=['input#user[name="user"][type="text"]','input#password[name="password"][type="password"]','select#domainDisp','a#btnOK'];
  const make=()=>Object.assign(new Input(),{isConnected:true,getClientRects:()=>[1],form});
  const user=make(),pass=make(),domain=make(),button=make();
  domain.value='This iDRAC'; let clicks=0;button.click=()=>{clicks++;};
  const m=new Map(fields.map((f,i)=>[f,[user,pass,domain,button][i]]));
  globalThis.window={};window.top=window;
  globalThis.location={href:spec.url};
  globalThis.document={title:fake.title,body:{innerText:'IDRAC-TEST123 | PowerEdge R730xd'},querySelectorAll:s=>m.has(s)?[m.get(s)]:[]};
  globalThis.getComputedStyle=()=>({visibility:'visible'});
  globalThis.HTMLInputElement=Input;
  try{
    assert.equal(loginFields(spec,'fixture','synthetic',false),true);assert.equal(clicks,0);assert.equal(pass.value,'');
    location.href='https://bad.invalid/';assert.equal(loginFields(spec,'fixture','synthetic',true),false);location.href=spec.url;
    pass.disabled=true;assert.equal(loginFields(spec,'fixture','synthetic',true),false);pass.disabled=false;
    pass.form={action:'https://bad.invalid/'};assert.equal(loginFields(spec,'fixture','synthetic',true),false);pass.form=form;
    assert.equal(loginFields(spec,'fixture','synthetic\n',true),false); assert.equal(clicks,0);
    assert.equal(loginFields(spec,'fixture','synthetic',true),true);assert.equal(clicks,1);
    assert.equal(loginFields(spec,'fixture','synthetic',true),false);assert.equal(clicks,1);
  }finally{for(const key of ['window','location','document','getComputedStyle','HTMLInputElement'])delete globalThis[key];}
});
