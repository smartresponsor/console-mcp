// Platform-independent response contract for draft Infrastructure Diagnostics.
// No executable commands, registry side effects, or MCP registration.
export type InfraStatus = "complete" | "partial" | "unavailable" | "unsupported" | "permission_denied" | "timeout" | "no_data";
export type InfraPlatform = "linux" | "windows";
export type InfraRecord = Record<string, unknown>;
export type InfraObservation = {
  ok: boolean; status: InfraStatus; targetId: "local"; vantage: "local";
  technology: InfraPlatform; source: string; collectedAt: string;
  data: InfraRecord; warnings: string[]; truncated: boolean;
};
export function normalizedObservation(platform: InfraPlatform, source: string, status: InfraStatus, data: InfraRecord, truncated=false, warnings: string[]=[]): InfraObservation {
  return { ok: status==="complete" || status==="partial", status, targetId:"local", vantage:"local",
    technology:platform, source, collectedAt:new Date().toISOString(), data, warnings, truncated };
}
const record = (v:unknown):InfraRecord|null => v !== null && typeof v==="object" && !Array.isArray(v) ? v as InfraRecord : null;
const rows = (v:unknown):InfraRecord[] => Array.isArray(v) ? v.map(record).filter((v):v is InfraRecord=>v!==null) : [];
const str=(v:unknown):string|null=>typeof v==="string"?v:null;
const num=(v:unknown):number|null=>typeof v==="number"&&Number.isFinite(v)?v:null;
const winUnsigned=(v:unknown,max=Number.MAX_SAFE_INTEGER):number|null=>
 typeof v==="number"&&Number.isSafeInteger(v)&&v>=0&&v<=max?v:null;
const winAddressStates=["Invalid","Tentative","Duplicate","Deprecated","Preferred"] as const;
const winAddressState=(v:unknown):string|null=>
 typeof v==="number" && Number.isInteger(v) && v>=0 && v<winAddressStates.length
 ? winAddressStates[v] : str(v);
const winServiceStartType=(v:unknown):string|null=>
 typeof v==="number" && Number.isSafeInteger(v) && v>=0 ? String(v)
 : typeof v==="string" && v.trim().length>0 ? v : null;
const winServiceState=(v:unknown):string|null=>{
 const states:Record<number,string>={1:"Stopped",2:"StartPending",3:"StopPending",4:"Running",5:"ContinuePending",6:"PausePending",7:"Paused"};
 return typeof v==="number"?states[v]??null:str(v);
};
export type InfraOperation = "ipv4.interface.list"|"ipv4.route.list"|"tcp.listener.list"|"tcp.connection.list"|"udp.socket.list"|"system.memory.status"|"system.cpu.load.inspect"|"system.service.list"|"system.service.status"|"system.process.detail"|"system.process.list"|"dns.resolver.inspect"|"ipv4.neighbor.list"|"firewall.policy.inspect"|"firewall.chain.list"|"system.storage.io.status"|"system.journal.record.list"|"system.journal.record.detail"|"system.kernel.oom.record.list"|"system.process.fd.list";
export function normalizeInfraData(operation:InfraOperation, platform:InfraPlatform, input:InfraRecord):InfraRecord {
  switch(operation){
    case "ipv4.interface.list": {
      const items=platform==="linux"?rows(input.interfaces):rows(input.records);
      return {interfaces:items.map(v=>platform==="linux"?
        {name:str(v.name),state:str(v.state),mtu:num(v.mtu),addresses:rows(v.addresses).map(a=>({address:str(a.address),prefixLength:num(a.prefixLength)}))}:
        {name:str(v.InterfaceAlias),state:winAddressState(v.AddressState),mtu:null,addresses:[{address:str(v.IPAddress),prefixLength:num(v.PrefixLength)}]})};
    }
    case "ipv4.route.list": {
      const items=platform==="linux"?rows(input.routes):rows(input.records);
      return {routes:items.map(v=>platform==="linux"?
        {destination:str(v.destination),gateway:str(v.gateway),interface:str(v.interface),metric:num(v.metric)}:
        {destination:str(v.DestinationPrefix),gateway:str(v.NextHop),interface:str(v.InterfaceAlias),metric:num(v.RouteMetric)})};
    }
    case "tcp.listener.list": {
      const items=platform==="linux"?rows(input.listeners):rows(input.sockets);
      return {listeners:items.map(v=>platform==="linux"?
        {localAddress:str(v.address),localPort:num(v.port),state:str(v.state),pid:null}:
        {localAddress:str(v.LocalAddress),localPort:num(v.LocalPort),state:str(v.State),pid:num(v.OwningProcess)})};
    }
    case "tcp.connection.list": {
      const items=platform==="linux"?rows(input.connections):rows(input.sockets);
      return {connections:items.map(v=>platform==="linux"?
        {localAddress:str(v.localAddress),localPort:num(v.localPort),remoteAddress:str(v.remoteAddress),remotePort:num(v.remotePort),state:str(v.state),pid:null}:
        {localAddress:str(v.LocalAddress),localPort:num(v.LocalPort),remoteAddress:str(v.RemoteAddress),remotePort:num(v.RemotePort),state:str(v.State),pid:num(v.OwningProcess)})};
    }
    case "udp.socket.list": {
      const items=platform==="linux"?rows(input.sockets):rows(input.sockets);
      return {sockets:items.map(v=>platform==="linux"?
        {localAddress:str(v.address),localPort:num(v.port),pid:null}:
        {localAddress:str(v.LocalAddress),localPort:num(v.LocalPort),pid:num(v.OwningProcess)})};
    }
    case "system.memory.status": {
      if(platform==="linux"){
        const bytes=record(input.bytes)??{};
        return {totalBytes:num(bytes.MemTotal),availableBytes:num(bytes.MemAvailable),swapTotalBytes:num(bytes.SwapTotal),swapFreeBytes:num(bytes.SwapFree)};
      }
      const v=rows(input.records)[0]??{};
      const kibToBytes=(value:unknown)=>typeof value==="number"&&Number.isSafeInteger(value)&&
        value>=0&&value<=Math.floor(Number.MAX_SAFE_INTEGER/1024)?value*1024:null;
      const totalBytes=kibToBytes(v.TotalVisibleMemorySize),freeBytes=kibToBytes(v.FreePhysicalMemory);
      const availableBytes=totalBytes!==null&&freeBytes!==null&&freeBytes>totalBytes?null:freeBytes;
      return {totalBytes,availableBytes,swapTotalBytes:null,swapFreeBytes:null};
    }
    case "system.cpu.load.inspect": {
      if(platform==="linux"){const v=record(input.load)??{};return {load1:num(v.load1),load5:num(v.load5),load15:num(v.load15),utilizationPercent:null};}
      const loads=rows(input.records).map(v=>num(v.LoadPercentage));
      const utilizationPercent=loads.length>0 && loads.every((load):load is number=>load!==null&&load>=0&&load<=100)
        ? loads.reduce((sum,load)=>sum+load,0)/loads.length : null;
      return {load1:null,load5:null,load15:null,utilizationPercent};
    }
    case "dns.resolver.inspect": {
      if(platform==="linux"){const v=record(input.resolver)??{};return {resolverAddresses:Array.isArray(v.servers)?v.servers.filter(x=>typeof x==="string"):[],searchDomains:Array.isArray(v.domains)?v.domains.filter(x=>typeof x==="string"):[]};}
      const addresses=rows(input.interfaces).flatMap(v=>Array.isArray(v.ServerAddresses)?v.ServerAddresses.filter(x=>typeof x==="string"):[]);
      return {resolverAddresses:[...new Set(addresses)],searchDomains:[]};
    }
    case "system.service.status": {
      const v=platform==="linux"?(record(input.service)??{}):(record(input.service)??{});
      return platform==="linux"?{id:str(v.Id),state:str(v.ActiveState),subState:str(v.SubState),pid:num(v.MainPID),startType:str(v.UnitFileState)}:
        {id:str(v.Name),state:winServiceState(v.Status),subState:null,pid:null,startType:winServiceStartType(v.StartType)};
    }
    case "system.process.detail": {
      const v=record(input.process)??{};
      return platform==="linux"?{pid:num(v.pid),ppid:num(v.ppid),name:str(v.name),state:str(v.state),rssBytes:num(v.rssBytes)}:
        {pid:winUnsigned(v.ProcessId,0xffffffff),ppid:winUnsigned(v.ParentProcessId,0xffffffff),name:str(v.Name),state:null,rssBytes:winUnsigned(v.WorkingSetSize)};
    }
    case "system.process.list": {
      const items=platform==="linux"?rows(input.processes):rows(input.records);
      return {processes:items.map(v=>platform==="linux"?{pid:num(v.pid),ppid:num(v.ppid),name:str(v.name),rssBytes:num(v.rssBytes)}:
        {pid:winUnsigned(v.ProcessId,0xffffffff),ppid:winUnsigned(v.ParentProcessId,0xffffffff),name:str(v.Name),rssBytes:winUnsigned(v.WorkingSetSize)})};
    }

    case "ipv4.neighbor.list":
      return {neighbors:rows(platform==="linux"?input.neighbors:input.records).map(v=>platform==="linux"?({address:str(v.address),mac:str(v.mac),interface:str(v.interface),state:str(v.state)}):({address:str(v.IPAddress),mac:str(v.LinkLayerAddress),interface:str(v.InterfaceAlias),state:str(v.State)}))};
    case "firewall.policy.inspect":
      return platform==="linux"?{backend:str(input.backend),baseChains:rows(input.baseChains).map(v=>({chain:str(v.chain),hook:str(v.hook),priority:str(v.priority),policy:str(v.policy)})),verdictUnknown:true}:{backend:"Windows Defender Firewall",profiles:rows(input.records).map(v=>({name:str(v.Name),enabled:v.Enabled===true,inboundPolicy:str(v.DefaultInboundAction),outboundPolicy:str(v.DefaultOutboundAction)})),verdictUnknown:true};
    case "firewall.chain.list":
      return {chainNames:Array.isArray(input.chains)?input.chains.filter(v=>typeof v==="string").slice(0,100):[],ruleCoverage:false};
    case "system.storage.io.status": {
      if(platform==="linux")return {devices:rows(input.disks).map(v=>({device:str(v.device),readsCompleted:num(v.readsCompleted),sectorsRead:num(v.sectorsRead),writesCompleted:num(v.writesCompleted),sectorsWritten:num(v.sectorsWritten),ioMilliseconds:num(v.ioMilliseconds),counterType:"cumulative"}))};
      const samples=rows(input.records).map(v=>({device:str(v.Name),readsCompleted:num(v.DiskReadsPerSec),writesCompleted:num(v.DiskWritesPerSec),readBytesCounter:num(v.DiskReadBytesPerSec),writeBytesCounter:num(v.DiskWriteBytesPerSec),counterType:"raw-performance-counter",timestamp:num(v.Timestamp_PerfTime),frequency:num(v.Frequency_PerfTime)}));
      const totals=samples.filter(sample=>sample.device==="_Total");
      return {devices:samples.filter(sample=>sample.device!=="_Total"),...(totals.length===1?{aggregate:totals[0]}:{})};
    }
    case "system.journal.record.list":
      return {records:rows(input.records).map(v=>({
        cursor:str(v.cursor),timestampUsec:str(v.timestampUsec),priority:str(v.priority),unit:str(v.unit),
        ...(platform==="windows"?{eventId:num(v.eventId),level:num(v.level),timestamp:str(v.timestamp)}:{})
      }))};
    case "system.journal.record.detail": {
      const v=record(input.record)??{};
      return {record:{timestampUsec:platform==="linux"?str(v.timestamp):null,
        timestamp:platform==="windows"?str(v.timestamp):null,
        priority:str(v.severity),unit:str(v.unit),
        cursor:platform==="windows"?str(v.cursor):null,messageRedacted:true}};
    }
    case "system.kernel.oom.record.list":
      return {records:rows(input.records).map(v=>({timestampUsec:str(v.timestamp),event:str(v.event)}))};
    case "system.process.fd.list":
      return {fdNumbers:Array.isArray(input.fdNumbers)?input.fdNumbers.filter(v=>typeof v==="number"&&Number.isSafeInteger(v)&&v>=0).slice(0,100):[],observedCount:num(input.observedCount)};
    case "system.service.list": {
      const items=platform==="linux"?rows(input.services):rows(input.services);
      return {services:items.map(v=>platform==="linux"?
        {id:str(v.unit),state:str(v.active),subState:str(v.sub),startType:null}:
        {id:str(v.Name),state:winServiceState(v.Status),subState:null,startType:winServiceStartType(v.StartType)})};
    }
  }
}
