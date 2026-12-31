/* Local operator only. Never invoke from MCP or record its stdin. */
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

const refuse = (code = 'IDRAC_AUTH_REFUSED') => { throw new Error(code); };
const port = 9223;
export function exactEndpoint(address, tag, id) {
  if (!/^(10\.(?:\d{1,3}\.){2}\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})$/.test(address)
      || address.split('.').some(part => Number(part)>255 || String(Number(part))!==part)
      || !/^[A-Z0-9]{7}$/.test(tag) || !/^[A-F0-9]{32}$/.test(id)) refuse('IDRAC_AUTH_IDENTITY_INVALID');
  return { address, tag, id, origin: 'https://' + address, url: 'https://' + address + '/login.html?console' };
}
// Bind the exact login route once. /console is a special launcher workflow,
 // whereas ordinary web authentication begins at / or /login.html.
export function selectLoginView(entries, expected) {
  const urls=new Set([expected.origin+'/',expected.origin+'/login.html',expected.origin+'/login.html?console']);
  const matches=entries.filter(t=>t.id===expected.id && urls.has(t.url));
  if(matches.length!==1) refuse('IDRAC_AUTH_TARGET_CHANGED');
  const view={...expected,url:matches[0].url};
  selectTarget(entries,view);
  return view;
}
export function selectTarget(entries, expected) {
  const matches = entries.filter(t => t.type==='page' && t.id===expected.id && t.url===expected.url &&
    t.title.toLowerCase().startsWith('idrac-'+expected.tag.toLowerCase()+' - idrac8 - login') &&
    t.webSocketDebuggerUrl===`ws://127.0.0.1:${port}/devtools/page/${expected.id}`);
  if(matches.length!==1) refuse('IDRAC_AUTH_TARGET_CHANGED');
  return matches[0].webSocketDebuggerUrl;
}
export function certificateAccepted(state, pin) {
  if (!state || !['secure','insecure','neutral','insecure-broken'].includes(state.securityState)) return false;
  const certificate=state.certificateSecurityState?.certificate?.[0];
  if (pin) return typeof certificate==='string' && /^[a-f0-9]{64}$/i.test(pin) &&
    createHash('sha256').update(Buffer.from(certificate,'base64')).digest('hex')===pin.toLowerCase() &&
    ['', 'net::ERR_CERT_AUTHORITY_INVALID', 'ERR_CERT_AUTHORITY_INVALID','net::ERR_CERT_COMMON_NAME_INVALID','ERR_CERT_COMMON_NAME_INVALID'].includes(state.certificateSecurityState?.certificateNetworkError ?? '');
  return state.securityState==='secure' && !state.certificateSecurityState?.certificateNetworkError;
}
// Executed only in the verified document. Validate before writing, do not return
// field values, do not follow a navigation, do not retry a failed/uncertain login.
export function loginFields(spec, username, password, submit) {
  if (window!==window.top || location.href!==spec.url ||
      !document.title.toLowerCase().startsWith('idrac-'+spec.tag.toLowerCase()+' - idrac8 - login') ||
      !document.body.innerText.includes('IDRAC-'+spec.tag) ||
      !document.body.innerText.includes('PowerEdge')) return false;
  const unique=s=>{const a=document.querySelectorAll(s);return a.length===1?a[0]:null;};
  const user=unique('input#user[name="user"][type="text"]');
  const pass=unique('input#password[name="password"][type="password"]');
  const domain=unique('select#domainDisp');
  const button=unique('a#btnOK');
  const ready=element=>element && element.isConnected && !element.disabled && !element.readOnly &&
    element.getClientRects().length>0 && getComputedStyle(element).visibility==='visible';
  if(![user,pass,domain,button].every(ready) || domain.value!=='This iDRAC' ||
      pass.value!=='' || (user.value!=='' && user.value!==username) ||
      user.form!==pass.form || (pass.form && new URL(pass.form.action, location.href).origin!==spec.origin)) return false;
  if(!submit)return true;
  if(typeof password!=='string'||!password||password.length>128||/[\r\n\0]/.test(password))return false;
  const setter=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;
  setter.call(user,username); setter.call(pass,password);
  if(user.value!==username||pass.value!==password){setter.call(pass,'');return false;}
  // Native iDRAC submit control, with same verified top-level document.
  try { button.click(); } catch { setter.call(pass,''); return false; }
  return true;
}
// Verify the same exact device and session without returning document contents.
// Nested same-origin frames are permitted; unknown frames and credential
// fields/echoes are a hard refusal.
export function authenticatedProof(origin,secret,tag) {
  if(window!==window.top||location.origin!==origin||/expired|error/i.test(location.pathname)||!secret)return false;
  let logout=false,dashboard=false,device=false;
  const check=(doc,href)=>{
    if(new URL(href).origin!==origin||Array.from(doc.querySelectorAll('input[type=password]')).some(x=>x.value||x.getClientRects().length)||href.includes(secret)||doc.documentElement?.innerHTML.includes(secret)||
      Array.from(doc.querySelectorAll('input,textarea')).some(n=>String(n.value??'').includes(secret)))return false;
    const text=doc.body?.innerText??'';
    const title=doc.title??'';
    logout||=/\b(log\s*out|logout|sign\s*out)\b/i.test(text)||Array.from(doc.querySelectorAll('[title*=logout i],[id*=logout i]')).some(x=>x.getClientRects().length);
    dashboard||=/system summary|server overview|virtual console|idrac settings/i.test(text);
    device||=(title+' '+text).toUpperCase().includes(String(tag).toUpperCase())&&/iDRAC|PowerEdge/i.test(title+' '+text);
    for(const frame of doc.querySelectorAll('iframe,frame')){
      try{if(!frame.contentDocument||!check(frame.contentDocument,frame.contentWindow.location.href))return false;}catch{return false;}
    }
    return true;
  };
  return check(document,location.href)&&logout&&dashboard&&device;
}
export function selectAuthenticatedTarget(entries,spec) {
  const matches=entries.filter(t=>t.id===spec.id&&t.type==='page'&&
    new URL(t.url).origin===spec.origin&&t.webSocketDebuggerUrl===`ws://127.0.0.1:${port}/devtools/page/${spec.id}`);
  if(matches.length!==1)refuse('IDRAC_AUTH_TARGET_CHANGED');
  return matches[0].webSocketDebuggerUrl;
}
// The warning is specific to iDRAC8's native Continue screen. Selecting Keep
// Password is a separate explicit owner choice, never a password-change action.
export function defaultPasswordWarning(origin,tag,continueApproved) {
  if(window!==window.top||location.origin!==origin)return 'none';
  const text=document.body?.innerText??'';
  if(!/default password|SEC0701/i.test(text))return 'none';
  const unique=s=>{const a=document.querySelectorAll(s);return a.length===1?a[0]:null;};
  const keep=unique('input#keeppassword[type=radio]'),change=unique('input#changepassword[type=radio]'),next=unique('a#login_continue');
  const visible=x=>x&&x.isConnected&&!x.disabled&&x.getClientRects().length>0&&getComputedStyle(x).visibility==='visible';
  if(!(document.title+' '+text).toUpperCase().includes(tag.toUpperCase())||
     ![keep,change,next].every(visible)||next.innerText.trim()!=='Continue'||
     Array.from(document.querySelectorAll('input[type=password]')).some(x=>!!x.value))return 'none';
  if(!continueApproved)return 'pending';
  try {keep.click();if(!keep.checked||change.checked)return 'pending';next.click();return 'continued';}
  catch{return 'pending';}
}
// A bounded diagnostic returns only an enum; never expose contents, URL,
 // input values, cookies, request bodies, or the credential itself.
export function postLoginObservation(origin) {
  if(window!==window.top||location.origin!==origin) return 'IDRAC_AUTH_TARGET_CHANGED';
  const text=document.body?.innerText??'';
  if(/account.{0,30}locked|too many.{0,30}attempts/i.test(text)) return 'IDRAC_AUTH_ACCOUNT_LOCKED';
  if(/invalid.{0,40}(credentials|username|password)|login failed|authentication failed|incorrect.{0,20}password/i.test(text))
    return 'IDRAC_AUTH_LOGIN_REJECTED';
  const visible=element=>element.getClientRects().length>0 && getComputedStyle(element).visibility==='visible';
  if(Array.from(document.querySelectorAll('input[type=password]')).some(visible))
    return 'IDRAC_AUTH_LOGIN_FORM_REMAINS';
  return 'IDRAC_AUTH_POSTLOGIN_PROOF_MISSING';
}
async function cdp(url) {
  const socket=new WebSocket(url); let n=0;const pending=new Map(); let state; let tlsResolve;
  const tls=new Promise(resolve=>{tlsResolve=resolve;});
  socket.addEventListener('message',event=>{
    let m;try { m=JSON.parse(event.data); } catch{return;}
    if(m.method==='Security.visibleSecurityStateChanged'){state=m.params.visibleSecurityState;tlsResolve(state);}
    if(pending.has(m.id)){const p=pending.get(m.id);pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error('CDP_ERROR')):p.resolve(m.result);}
  });
  await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP_TIMEOUT')),5000);
    socket.addEventListener('open',()=>{clearTimeout(timer);resolve();},{once:true});
    socket.addEventListener('error',()=>{clearTimeout(timer);reject(Error('CDP_ERROR'));},{once:true});});
  const call=(method,params={})=>new Promise((resolve,reject)=>{
    const id=++n;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP_TIMEOUT'));},5000);
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}));});
  return {call, close:()=>socket.close(), tls:()=>state?Promise.resolve(state):Promise.race([tls,new Promise(resolve=>setTimeout(()=>resolve(null),5000))])};
}
async function main() {
  if(process.platform!=='win32' || process.env.DEBUG || process.env.PWDEBUG || process.env.NODE_OPTIONS ||
    process.env.NODE_V8_COVERAGE || process.env.PLAYWRIGHT_TRACE_DIR) refuse('IDRAC_AUTH_LOCAL_WINDOWS_ONLY');
  const [address,tag,id,username,pin='',mode='login',expectedInstance='',authority='operator',keepWarning='no']=process.argv.slice(2);
  if(!['login','preflight','verify'].includes(mode)||!['yes','no'].includes(keepWarning)||(mode==='verify'&&authority!=='operator'))refuse();
  if(!/^[a-zA-Z0-9_.-]{1,32}$/.test(username) || (pin&&!/^[a-f0-9]{64}$/i.test(pin))) refuse();
  const expected=exactEndpoint(address,tag,id);
  const verifyInstance=async()=>{if(expectedInstance){const v=await (await fetch('http://127.0.0.1:9223/json/version',{signal:AbortSignal.timeout(3000)})).json();if(v.webSocketDebuggerUrl!=='ws://127.0.0.1:9223'+expectedInstance)refuse('IDRAC_AUTH_TARGET_CHANGED');}};
  await verifyInstance();
  const inventory=async()=>await (await fetch('http://127.0.0.1:9223/json/list',{signal:AbortSignal.timeout(3000)})).json();
  const entries=await inventory(); const spec=mode==='verify'?expected:selectLoginView(entries,expected);
  const conn=await cdp(mode==='verify'?selectAuthenticatedTarget(entries,spec):selectTarget(entries,spec)); let password='';
  try{
    await conn.call('Security.enable');const security=await conn.tls();
    if(!certificateAccepted(security,pin)){
      if(mode==='preflight'){
        const leaf=security?.certificateSecurityState?.certificate?.[0];
        const fingerprint=typeof leaf==='string'?createHash('sha256').update(Buffer.from(leaf,'base64')).digest('hex'):null;
        process.stdout.write(JSON.stringify({status:'IDRAC_AUTH_TLS_NOT_VERIFIED',securityState:security?.securityState??null,
          certificateSha256ObservedUntrusted:fingerprint})+'\n');
        process.exitCode=1;return;
      }
      refuse('IDRAC_AUTH_TLS_NOT_VERIFIED');
    }
    if(mode==='verify'){
      // Local owner recovery, no login submission, no field writes, no action.
      process.stdout.write('IDRAC_AUTH_PASSWORD_REQUIRED\n');
      for await(const chunk of process.stdin){password+=chunk;if(password.length>128)refuse();}
      if(!password||/[\r\n\0]/.test(password))refuse();
      await verifyInstance();selectAuthenticatedTarget(await inventory(),spec);
      if(!certificateAccepted(await conn.tls(),pin))refuse('IDRAC_AUTH_TLS_NOT_VERIFIED');
      const page=await conn.call('Runtime.evaluate',{expression:'window',returnByValue:false});
      if(!page.result?.objectId)refuse();
      const proof=await conn.call('Runtime.callFunctionOn',{objectId:page.result.objectId,functionDeclaration:authenticatedProof.toString(),
        arguments:[{value:spec.origin},{value:password},{value:spec.tag}],returnByValue:true});
      if(proof.result?.value!==true||proof.exceptionDetails)refuse('IDRAC_AUTH_POSTLOGIN_PROOF_MISSING');
      await verifyInstance();selectAuthenticatedTarget(await inventory(),spec);
      if(!certificateAccepted(await conn.tls(),pin))refuse('IDRAC_AUTH_TLS_NOT_VERIFIED');
      password='';process.stdout.write('IDRAC_AUTHENTICATED_VERIFIED\n');return;
    }
    const win=await conn.call('Runtime.evaluate',{expression:'window',returnByValue:false});
    if (!win.result?.objectId) refuse();
    const run=async (secret,submit)=>{const r=await conn.call('Runtime.callFunctionOn',{
      objectId:win.result.objectId,functionDeclaration:loginFields.toString(),
      arguments:[{value:spec},{value:username},{value:secret},{value:submit}],returnByValue:true});
      return r.result?.value===true && !r.exceptionDetails;};
    if(!await run('',false))refuse('IDRAC_AUTH_FORM_CHANGED');
    if(mode==='preflight'){process.stdout.write('IDRAC_AUTH_PREFLIGHT_READY\n');return;}
    process.stdout.write('IDRAC_AUTH_PASSWORD_REQUIRED\n');
    for await(const chunk of process.stdin){password+=chunk;if(password.length>128)refuse();}
    if(!password || /[\r\n\0]/.test(password))refuse();
    if(selectTarget(await inventory(),spec)!==`ws://127.0.0.1:${port}/devtools/page/${id}`)refuse();
    await verifyInstance();
    if(!certificateAccepted(await conn.tls(),pin))refuse('IDRAC_AUTH_TLS_NOT_VERIFIED');
    if(!await run(password,true))refuse('IDRAC_AUTH_FORM_REJECTED');
    // No DOM, URLs containing session tokens, screenshots, cookies, or credential
    // fields are returned. A same-origin departure from login is only a handoff.
    let observed='IDRAC_AUTH_SUBMITTED_OUTCOME_UNKNOWN',warningContinued=false;
    for(let i=0;i<18;i++){
      await new Promise(resolve=>setTimeout(resolve,1000));
      const t=(await inventory()).find(t=>t.id===id);
      if(!t){observed='IDRAC_AUTH_TARGET_DISAPPEARED';continue;}
      if(new URL(t.url).origin!==spec.origin){observed='IDRAC_AUTH_TARGET_CHANGED';break;}
      if(authority==='mcp'){
        try {
          const fresh=await conn.call('Runtime.evaluate',{expression:'window',returnByValue:false});
          if(fresh.result?.objectId){
            const r=await conn.call('Runtime.callFunctionOn',{objectId:fresh.result.objectId,
              functionDeclaration:authenticatedProof.toString(),arguments:[{value:spec.origin},{value:password},{value:spec.tag}],returnByValue:true});
            if(r.result?.value===true&&!r.exceptionDetails){
              await verifyInstance();selectAuthenticatedTarget(await inventory(),spec);
              if(!certificateAccepted(await conn.tls(),pin))refuse('IDRAC_AUTH_TLS_NOT_VERIFIED');
              password='';process.stdout.write('IDRAC_AUTHENTICATED_VERIFIED\n');return;
            }
          }
        }catch{ /* navigation may replace the document; quarantine stays intact */ }
      }else if(!new URL(t.url).pathname.toLowerCase().includes('login')){
        process.stdout.write('IDRAC_AUTH_SUBMITTED_SAME_ORIGIN_VERIFY_IN_BROWSER\n');return;
      }
      if(authority==='mcp'){
        try {
          if(!warningContinued){
            const page=await conn.call('Runtime.evaluate',{expression:'window',returnByValue:false});
            if(page.result?.objectId){
              const warning=await conn.call('Runtime.callFunctionOn',{objectId:page.result.objectId,functionDeclaration:defaultPasswordWarning.toString(),
                arguments:[{value:spec.origin},{value:spec.tag},{value:keepWarning==='yes'}],returnByValue:true});
              if(warning.result?.value==='pending'){observed='IDRAC_AUTH_DEFAULT_PASSWORD_WARNING';break;}
              if(warning.result?.value==='continued'){warningContinued=true;continue;}
            }
          }
          const d=await conn.call('Runtime.evaluate',{expression:`(${postLoginObservation.toString()})(${JSON.stringify(spec.origin)})`,returnByValue:true});
          const code=d.result?.value;
          if(['IDRAC_AUTH_TARGET_CHANGED','IDRAC_AUTH_LOGIN_REJECTED','IDRAC_AUTH_ACCOUNT_LOCKED','IDRAC_AUTH_LOGIN_FORM_REMAINS','IDRAC_AUTH_POSTLOGIN_PROOF_MISSING'].includes(code)) observed=code;
          if(['IDRAC_AUTH_LOGIN_REJECTED','IDRAC_AUTH_ACCOUNT_LOCKED'].includes(observed)) break;
        } catch { /* neutral diagnostic only; preserve quarantine */ }
      }
    }
    refuse(observed);
  }finally{password='';conn.close();}
}
if(import.meta.url===pathToFileURL(process.argv[1]??'').href) main().catch(e=>{
  const code=/^IDRAC_AUTH_[A-Z_]+$/.test(e.message)?e.message:'IDRAC_AUTH_OUTCOME_UNKNOWN';
  process.stdout.write(code+'\n');process.exitCode=1;
});
