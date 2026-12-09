import assert from "node:assert/strict";
import { normalizeInfraData } from "../dist/tool/infrastructure-normalization.js";
import { windowsNeighborInput, windowsStorageInput, windowsFirewallPolicyInput } from "../dist/tool/infrastructure-windows-supplements.js";
for (const schema of [windowsNeighborInput, windowsStorageInput, windowsFirewallPolicyInput]) {
 assert.deepEqual(schema.parse({targetId:"local"}),{targetId:"local"});
 assert.throws(()=>schema.parse({targetId:"remote"}));
}
assert.deepEqual(normalizeInfraData("ipv4.neighbor.list","windows",{records:[{IPAddress:"192.0.2.1",LinkLayerAddress:"aa-bb",InterfaceAlias:"Ethernet",State:"Reachable"}]}),
 {neighbors:[{address:"192.0.2.1",mac:"aa-bb",interface:"Ethernet",state:"Reachable"}]});
const storage=normalizeInfraData("system.storage.io.status","windows",{records:[{Name:"0 C:",DiskReadsPerSec:20,DiskWritesPerSec:10,DiskReadBytesPerSec:8192,DiskWriteBytesPerSec:4096,Timestamp_PerfTime:123,Frequency_PerfTime:1000}]});
assert.equal(storage.devices[0].counterType,"raw-performance-counter");
assert.equal(storage.devices[0].readBytesCounter,8192);
const single = {Name:"0 C:",DiskReadsPerSec:10};
const total = {Name:"_Total",DiskReadsPerSec:35};
const second = {Name:"1 D:",DiskReadsPerSec:25};
const diskReport = records => normalizeInfraData("system.storage.io.status","windows",{records});
const mixed = diskReport([single,total,second]);
assert.deepEqual(mixed.devices.map(item => item.device),["0 C:","1 D:"]);
assert.equal(mixed.devices.reduce((sum,item) => sum+item.readsCompleted,0),35);
assert.equal(mixed.aggregate?.readsCompleted,35);
assert.equal(diskReport([single]).aggregate,undefined);
assert.deepEqual(diskReport([total]).devices,[]);
assert.equal(diskReport([total]).aggregate?.device,"_Total");
assert.equal(diskReport([total,total]).aggregate,undefined);
assert.deepEqual(diskReport([]),{devices:[]});
assert.deepEqual(normalizeInfraData("system.storage.io.status","linux",{disks:[{device:"sda",readsCompleted:4}]}),
 {devices:[{device:"sda",readsCompleted:4,sectorsRead:null,writesCompleted:null,sectorsWritten:null,ioMilliseconds:null,counterType:"cumulative"}]});
assert.deepEqual(normalizeInfraData("firewall.policy.inspect","windows",{records:[{Name:"Domain",Enabled:true,DefaultInboundAction:"Block",DefaultOutboundAction:"Allow"}]}),
 {backend:"Windows Defender Firewall",profiles:[{name:"Domain",enabled:true,inboundPolicy:"Block",outboundPolicy:"Allow"}],verdictUnknown:true});
console.log("Windows supplemental normalization fixtures: PASS");
