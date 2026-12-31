import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { exactEndpoint, selectTarget, selectLoginView, certificateAccepted, loginFields, postLoginObservation, authenticatedProof, defaultPasswordWarning, selectAuthenticatedTarget } from './windows-idrac-owner-login.mjs';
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

test('ordinary web login and console shortcut selected by exact target and route',()=>{
  for(const suffix of ['/', '/login.html','/login.html?console']){
    const t={...fake,url:spec.origin+suffix};
    const view=selectLoginView([t],spec);
    assert.equal(view.url,t.url);
    assert.equal(selectTarget([t],view),fake.webSocketDebuggerUrl);
    assert.throws(()=>selectTarget([{...t,url:spec.origin+'/login.html?other'}],view));
  }
  for(const suffix of ['/login.html?next=other','/console','/login.html#other'])
    assert.throws(()=>selectLoginView([{...fake,url:spec.origin+suffix}],spec));
  assert.throws(()=>selectLoginView([{...fake,url:'https://example.invalid/login.html'}],spec));
  assert.throws(()=>selectLoginView([{...fake,title:'wrong device'}],spec));
});
test('post-login diagnostics expose fixed codes only, not document or credential contents',()=>{
  globalThis.window={};window.top=window;
  globalThis.location={origin:spec.origin};
  const hidden={getClientRects:()=>[]},visible={getClientRects:()=>[1]};
  let fields=[hidden];
  globalThis.document={body:{innerText:'synthetic private response'},querySelectorAll:()=>fields};
  globalThis.getComputedStyle=()=>({visibility:'visible'});
  try{
    assert.equal(postLoginObservation(spec.origin),'IDRAC_AUTH_POSTLOGIN_PROOF_MISSING');
    fields=[hidden,visible];
    assert.equal(postLoginObservation(spec.origin),'IDRAC_AUTH_LOGIN_FORM_REMAINS');
    document.body.innerText='Login failed: synthetic private response';
    assert.equal(postLoginObservation(spec.origin),'IDRAC_AUTH_LOGIN_REJECTED');
    document.body.innerText='Account is locked';
    assert.equal(postLoginObservation(spec.origin),'IDRAC_AUTH_ACCOUNT_LOCKED');
    location.origin='https://example.invalid';
    assert.equal(postLoginObservation(spec.origin),'IDRAC_AUTH_TARGET_CHANGED');
  }finally{for(const key of ['window','location','document','getComputedStyle'])delete globalThis[key];}
});

test('verified dashboard keeps the exact target and refuses echoes or visible password fields',()=>{
  const target={...fake,url:spec.origin+'/start.html'};
  assert.equal(selectAuthenticatedTarget([target],spec),fake.webSocketDebuggerUrl);
  assert.throws(()=>selectAuthenticatedTarget([{...target,url:'https://wrong.invalid/start.html'}],spec));
  globalThis.window={};window.top=window;
  globalThis.location={origin:spec.origin,href:target.url,pathname:'/start.html'};
  let fields=[],frames=[];
  const body={innerText:'System Summary iDRAC TEST123 Logout'};
  globalThis.document={title:'idrac-TEST123 - iDRAC8',body,documentElement:{innerHTML:'dashboard markup'},
    querySelectorAll:s=>s==='input[type=password]'?fields:s==='iframe,frame'?frames:[]};
  try{
    assert.equal(authenticatedProof(spec.origin,'synthetic-secret',spec.tag),true);
    assert.equal(authenticatedProof(spec.origin,'synthetic-secret','WRONG00'),false);
    fields=[{value:'',getClientRects:()=>[1]}];
    assert.equal(authenticatedProof(spec.origin,'synthetic-secret',spec.tag),false);
    fields=[{value:'synthetic-secret',getClientRects:()=>[]}];
    assert.equal(authenticatedProof(spec.origin,'synthetic-secret',spec.tag),false);
    fields=[];
    document.documentElement.innerHTML='synthetic-secret';
    assert.equal(authenticatedProof(spec.origin,'synthetic-secret',spec.tag),false);
    document.documentElement.innerHTML='dashboard markup';
    frames=[{contentDocument:null}];
    assert.equal(authenticatedProof(spec.origin,'synthetic-secret',spec.tag),false);
  }finally{for(const key of ['window','location','document'])delete globalThis[key];}
});
test('default-password warning needs exact controls and explicit Keep Password approval',()=>{
  let clicks=0;
  const visible=()=>({isConnected:true,getClientRects:()=>[1],checked:false});
  const keep=visible(),change=visible(),next={...visible(),innerText:'Continue'};
  change.checked=true;keep.click=()=>{clicks++;keep.checked=true;change.checked=false};
  next.click=()=>{clicks++};
  const map=new Map([['input#keeppassword[type=radio]',keep],['input#changepassword[type=radio]',change],['a#login_continue',next]]);
  globalThis.window={};window.top=window;
  globalThis.location={origin:spec.origin};
  globalThis.getComputedStyle=()=>({visibility:'visible'});
  globalThis.document={title:fake.title,body:{innerText:'Default password warning'},querySelectorAll:s=>map.has(s)?[map.get(s)]:[]};
  try{
    assert.equal(defaultPasswordWarning(spec.origin,spec.tag,false),'pending');assert.equal(clicks,0);
    assert.equal(defaultPasswordWarning(spec.origin,'WRONG00',true),'none');assert.equal(clicks,0);
    assert.equal(defaultPasswordWarning(spec.origin,spec.tag,true),'continued');assert.equal(clicks,2);
  }finally{for(const key of ['window','location','document','getComputedStyle'])delete globalThis[key];}
});
