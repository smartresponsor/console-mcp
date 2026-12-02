import {createHash} from 'node:crypto';
function stale(message) {const e=new Error(message);e.webStatus='WEB_APPROVAL_STALE';throw e;}
export function normalizeSubmitControl(body={}) {
 const text=String(body.text??'').trim(),selector=String(body.selector??'').trim();
 if(text.length>500 || selector.length>500 || (text && selector)) stale('Specify one bounded submit locator.');
 const nth=body.nth??null;
 if(nth!==null && (!Number.isSafeInteger(nth)||nth<0)) stale('Invalid submit index.');
 return {text,selector,nth};
}
// Only a structural/semantic observation, not a proof of server-side behavior.
export async function controlFingerprint(handle) {
 const value=await handle.evaluate(node=>{
  if(!node.isConnected) return null;
  const path=[];
  for(let n=node;n;n=n.parentElement) {
   const parent=n.parentElement;
   path.unshift([n.localName,parent?Array.prototype.indexOf.call(parent.children,n):0]);
  }
  const form=node.form??node.closest('form');
  return {path,tag:node.localName,type:node.getAttribute('type'),role:node.getAttribute('role'),
    id:node.id,name:node.getAttribute('name'),label:node.getAttribute('aria-label'),
    text:(node.innerText??'').trim().slice(0,1000), disabled:node.matches(':disabled'),
    formAction:node.getAttribute('formaction')??form?.action??null,
    formMethod:node.getAttribute('formmethod')??form?.method??null};
 });
 if(!value||value.disabled) stale('Submit control disconnected or disabled.');
 return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export async function bindSubmitControl(page,descriptor) {
 let locator;
 if(descriptor.selector) locator=page.locator(descriptor.selector);
 else if(descriptor.text) {
  locator=page.getByRole('button',{name:descriptor.text,exact:true});
  if(await locator.count()===0) locator=page.getByRole('link',{name:descriptor.text,exact:true});
  if(await locator.count()===0) locator=page.getByText(descriptor.text,{exact:true});
  } else {
  // HTML's implicit submit default applies only to form-associated controls.
  // Use CSS :enabled and actual form association, including form= references.
  locator=page.locator('button:enabled, input[type="submit"]:enabled').filter({visible:true});
  const handles=await locator.elementHandles();
  const eligible=[];
  try {
   for(const handle of handles) if(await handle.evaluate(n=>Boolean(n.form && n.type==='submit'))) eligible.push(handle);
   const count=eligible.length,index=descriptor.nth??0;
   if(count<=index || (descriptor.nth===null && count!==1)) stale('Submit target missing or ambiguous; select an explicit control.');
   const handle=eligible[index],binding={descriptor,count,fingerprint:await controlFingerprint(handle)};
   // The selected handle is retained; release all other observations.
   eligible.splice(index,1);
   for(const h of handles) if(h!==handle) await h.dispose().catch(()=>{});
   return {handle,binding};
  } catch(e) {for(const h of handles) await h.dispose().catch(()=>{});throw e;}
 }
 const count=await locator.count(), index=descriptor.nth??0;
 if(count<=index || (descriptor.nth===null && count!==1)) stale('Submit target missing or ambiguous; select an explicit control.');
 const handle=await locator.nth(index).elementHandle({timeout:2000});
 if(!handle) stale('Submit target unavailable.');
 try { return {handle,binding:{descriptor,count,fingerprint:await controlFingerprint(handle)}}; }
 catch(e) {await handle.dispose().catch(()=>{});throw e;}
}
export async function assertSubmitControl(page,selected) {
 const current=await bindSubmitControl(page,selected.binding.descriptor);
 try {
  if(JSON.stringify(current.binding)!==JSON.stringify(selected.binding) ||
      !(await selected.handle.evaluate((node,other)=>node===other,current.handle))) stale('Reviewed submit control changed.');
 } finally {await current.handle.dispose().catch(()=>{});}
}
