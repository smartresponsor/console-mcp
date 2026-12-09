import assert from "node:assert/strict";
import {normalizeInfraData,normalizedObservation} from "../dist/tool/infrastructure-normalization.js";
import {resolveInfraPlatform} from "../dist/tool/infrastructure-dispatch-draft.js";

assert.equal(resolveInfraPlatform("linux"),"linux");
assert.equal(resolveInfraPlatform("win32"),"windows");
assert.equal(resolveInfraPlatform("darwin"),null);
assert.deepEqual(normalizeInfraData("ipv4.route.list","linux",{
 routes:[{destination:"default",gateway:"192.0.2.1",interface:"eth0",metric:10}]
}),{routes:[{destination:"default",gateway:"192.0.2.1",interface:"eth0",metric:10}]});
assert.deepEqual(normalizeInfraData("ipv4.route.list","windows",{
 records:[{DestinationPrefix:"0.0.0.0/0",NextHop:"192.0.2.1",InterfaceAlias:"Ethernet",RouteMetric:25}]
}),{routes:[{destination:"0.0.0.0/0",gateway:"192.0.2.1",interface:"Ethernet",metric:25}]});
assert.deepEqual(normalizeInfraData("system.memory.status","linux",{bytes:{MemTotal:1048576,MemAvailable:524288,SwapTotal:0,SwapFree:0}}),
 {totalBytes:1048576,availableBytes:524288,swapTotalBytes:0,swapFreeBytes:0});
assert.deepEqual(normalizeInfraData("system.memory.status","windows",{records:[{TotalVisibleMemorySize:1024,FreePhysicalMemory:512}]}),
 {totalBytes:1048576,availableBytes:524288,swapTotalBytes:null,swapFreeBytes:null});
for (const [totalKiB,freeKiB,totalBytes,availableBytes] of [
  [-1,0,null,0], [8,12,8192,null], [8,0,8192,0], [8,2,8192,2048],
  [1.5,1,null,1024], [Number.MAX_VALUE,3,null,3072],
  [8796093022207,8796093022207,9007199254739968,9007199254739968],
  [8796093022208,8796093022208,null,null], [null,null,null,null],
]) {
  assert.deepEqual(normalizeInfraData("system.memory.status","windows",{
    records:[{TotalVisibleMemorySize:totalKiB,FreePhysicalMemory:freeKiB}],
  }),{totalBytes,availableBytes,swapTotalBytes:null,swapFreeBytes:null});
}
assert.deepEqual(normalizeInfraData("tcp.listener.list","windows",{
 sockets:[{LocalAddress:"0.0.0.0",LocalPort:443,State:"Listen",OwningProcess:123}]
}),{listeners:[{localAddress:"0.0.0.0",localPort:443,state:"Listen",pid:123}]});
const unsupported=normalizedObservation("linux","unsupported host","unsupported",{});
assert.equal(unsupported.ok,false);
assert.equal(unsupported.status,"unsupported");
assert.equal(unsupported.targetId,"local");
for (const [input, expected] of [
  [0,"Invalid"],[1,"Tentative"],[2,"Duplicate"],[3,"Deprecated"],[4,"Preferred"],
  ["Preferred","Preferred"],[99,null],[-1,null],[1.5,null],[false,null],[undefined,null],
]) {
  const item=normalizeInfraData("ipv4.interface.list","windows",{records:[
    {InterfaceAlias:"Fixture",IPAddress:"192.0.2.2",PrefixLength:24,AddressState:input},
  ]}).interfaces[0];
  assert.deepEqual(item,{name:"Fixture",state:expected,mtu:null,addresses:[{address:"192.0.2.2",prefixLength:24}]});
}
assert.equal(normalizeInfraData("ipv4.interface.list","linux",{interfaces:[{name:"fixture",state:"up"}]}).interfaces[0].state,"up");
console.log("cross-platform normalization fixture contracts: PASS");
