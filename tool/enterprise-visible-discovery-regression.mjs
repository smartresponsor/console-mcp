import assert from 'node:assert/strict';
import { foregroundDiscoveryCandidates } from '../dist/service/visible-browser-session.js';
const target = i => { const id=i.toString(16).padStart(32,'0'); return {id,type:'page',webSocketDebuggerUrl:'ws://127.0.0.1:9224/devtools/page/'+id}; };
const pages=Array.from({length:34},(_,i)=>target(i+1));
const signal=new AbortController().signal;
let inFlight=0,maxInFlight=0,calls=0;
const selected=await foregroundDiscoveryCandidates(pages,9224,signal,async (url,method,params,focus)=>{
 assert.equal(method,'Runtime.evaluate'); assert.equal(focus,false); assert.equal(params.expression,"document.visibilityState === 'visible'");
 calls++;inFlight++;maxInFlight=Math.max(inFlight,maxInFlight);
 await new Promise(r=>setImmediate(r));inFlight--;
 return {result:{value:url.endsWith(pages[23].id)}};
});
assert.deepEqual(selected,[pages[23].id]);assert.equal(calls,34);assert.ok(maxInFlight<=8);
assert.deepEqual(await foregroundDiscoveryCandidates(pages,9224,signal,async()=>({result:{value:false}})),[]);
assert.deepEqual(await foregroundDiscoveryCandidates(pages,9224,signal,async()=>({result:{value:'visible'}})),pages.map(p=>p.id));
const mixed=await foregroundDiscoveryCandidates(pages,9224,signal,async url=>{
 if(url.endsWith(pages[0].id))throw Error('CDP verification timeout');
 if(url.endsWith(pages[13].id))return {exceptionDetails:{}};
 return {result:{value:url.endsWith(pages[23].id)}};
});
assert.deepEqual(mixed,[pages[23].id,pages[0].id,pages[13].id]);
await assert.rejects(foregroundDiscoveryCandidates([pages[0],pages[0]],9224,signal,async()=>({})),/inventory/);
await assert.rejects(foregroundDiscoveryCandidates([{...pages[0],webSocketDebuggerUrl:'ws://example.invalid:9224/devtools/page/'+pages[0].id}],9224,signal,async()=>({})),/socket/);
await assert.rejects(foregroundDiscoveryCandidates(Array.from({length:129},(_,i)=>target(i+1)),9224,signal,async()=>({})),/inventory/);
const aborted=new AbortController();aborted.abort();
await assert.rejects(foregroundDiscoveryCandidates(pages,9224,aborted.signal,async()=>{throw Error('must not probe')}));
console.log('ENTERPRISE_VISIBLE_DISCOVERY_PASS: bounded concurrency, negative evidence, identity, abort');
