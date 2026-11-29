import assert from "node:assert/strict";
import {Readable} from "node:stream";
import {inspectVirtualSerial} from "../dist/tool/network-serial-virtual.js";
const req={deviceId:"virtual-serial-fixture",profile:"status-only",baudRate:9600,authorized:true,dtr:false,rts:false};
let opens=0;
const fixture=()=>{opens++;return Readable.from(["model=test password=hunter2 token=abc123\nready\n"]);};
for(const invalid of [{...req,authorized:false},{...req,dtr:true},{...req,rts:true},
  {...req,profile:"configure"},{...req,baudRate:230400},{...req,deviceId:"/dev/ttyUSB0"},
  {...req,command:"show running-config"}])
  assert.equal((await inspectVirtualSerial(invalid,fixture)).status,"SERIAL_REQUEST_DENIED");
assert.equal(opens,0);
assert.equal((await inspectVirtualSerial(req,fixture,{maxBytes:9999})).status,"SERIAL_LIMITS_INVALID");
assert.equal(opens,0);
const ok=await inspectVirtualSerial(req,fixture);
assert.equal(ok.status,"SERIAL_VIRTUAL_READ_OK");
assert.match(ok.output,/password=\[REDACTED\]/);
assert.match(ok.output,/token=\[REDACTED\]/);
assert.doesNotMatch(ok.output,/hunter2|abc123/);
assert.equal((await inspectVirtualSerial(req,()=>Readable.from(["x".repeat(4097)]))).status,"SERIAL_OUTPUT_LIMIT_EXCEEDED");
const controller=new AbortController();
let release;
const held=inspectVirtualSerial(req,()=>Readable.from((async function*(){
  await new Promise(resolve=>{release=resolve;});
  yield "ok";
})()),{signal:controller.signal,timeoutMs:1000});
await new Promise(resolve=>setTimeout(resolve,15));
assert.equal((await inspectVirtualSerial(req,fixture)).status,"SERIAL_DEVICE_BUSY");
const cancelStarted=performance.now();
controller.abort();
assert.equal((await held).status,"SERIAL_CANCELLED");
assert.ok(performance.now()-cancelStarted<150,"cancellation must settle promptly even with blocked iterator");
assert.equal((await inspectVirtualSerial(req,fixture)).status,"SERIAL_DEVICE_BUSY","cancel must not release unsettled iterator");
release();
const waitFree=async()=>{
  const end=performance.now()+1000;
  while(performance.now()<end){
    const result=await inspectVirtualSerial(req,fixture);
    if(result.ok)return;
    assert.equal(result.status,"SERIAL_DEVICE_BUSY");
    await new Promise(r=>setTimeout(r,10));
  }
  assert.fail("fixture did not release after actual teardown");
};
await waitFree();
const timeoutStarted=performance.now();
const deadline=await inspectVirtualSerial(req,()=>Readable.from((async function*(){
  await new Promise(resolve=>setTimeout(resolve,250));
  yield "late";
})()),{timeoutMs:5});
assert.equal(deadline.status,"SERIAL_TIMEOUT");
assert.ok(performance.now()-timeoutStarted<150,"timeout must settle before blocked iterator finishes");
assert.equal((await inspectVirtualSerial(req,fixture)).status,"SERIAL_DEVICE_BUSY","timeout must retain ownership");
await waitFree();
let closeDone;
const slowClose=()=>new Readable({
  read(){this.push("ready");this.push(null);},
  destroy(_error,callback){closeDone=()=>callback(null);}
});
const closePending=await inspectVirtualSerial(req,slowClose,{timeoutMs:25});
assert.equal(closePending.status,"SERIAL_TIMEOUT","no successful output without teardown");
assert.equal(typeof closeDone,"function");
assert.equal((await inspectVirtualSerial(req,fixture)).status,"SERIAL_DEVICE_BUSY");
closeDone();
await waitFree();
// No callback: bounded caller response, permanent quarantine of this
// in-process fixture identity. A restart is not automatic recovery.
const neverCloses=()=>new Readable({
 read(){this.push("ready");this.push(null);},
 destroy(_error,_callback){}
});
const started=performance.now();
assert.equal((await inspectVirtualSerial(req,neverCloses,{timeoutMs:25})).status,"SERIAL_TIMEOUT");
assert.ok(performance.now()-started<500);
assert.equal((await inspectVirtualSerial(req,fixture)).status,"SERIAL_DEVICE_BUSY");
console.log("NETWORK_VIRTUAL_SERIAL_ACCEPTANCE_PASS retained lease until actual iterator/close completion");
