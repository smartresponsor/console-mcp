// Outbound status-only publisher. No server, tool dispatch or browser calls.
import fs from "node:fs";
import net from "node:net";

type Role="console"|"worker";
type Snapshot={protocol:number;state:string;generation:string|null;activeCount:number;drained:boolean};
type SnapshotReader=()=>Snapshot;

const BASE="/run/console-mcp-diagnostic";
const GEN=/^[a-f0-9]{32}$/;
const validGeneration=(value:unknown):value is string=>typeof value==="string"&&value.length===32&&GEN.test(value);
const CHALLENGE=/^\{"generation":"([a-f0-9]{32})","nonce":"([a-f0-9]{64})","protocol":1,"role":"(console|worker)"\}\n$/;
const GID=1001;
const MAX=1024;
const roles=new Set(["console","worker"]);
function need(ok:unknown,reason:string):asserts ok {if(!ok)throw new Error(reason);}
function stamp(s:fs.BigIntStats){return [s.dev,s.ino,s.uid,s.gid,s.mode,s.nlink].map(String).join(":");}
function pin(generation:string,role:Role){
  need(validGeneration(generation)&&roles.has(role),"DIAG_SCOPE");
  const dir=BASE+"/"+generation;
  const path=dir+"/"+role+".sock";
  const values=[];
  for(const p of ["/","/run",BASE,dir]){
    const s=fs.lstatSync(p,{bigint:true});
    need(s.isDirectory()&&s.uid===0n&&(s.mode&0o022n)===0n,"DIAG_PARENT");
    if(p===dir)need(s.gid===BigInt(GID)&&(s.mode&0o7777n)===0o710n,"DIAG_DIRECTORY");
    // Directory link counts are not relevant to pathname custody.
    values.push([s.dev,s.ino,s.uid,s.gid,s.mode].map(String).join(":"));
  }
  const s=fs.lstatSync(path,{bigint:true});
  need(s.isSocket()&&s.uid===0n&&s.gid===BigInt(GID)&&(s.mode&0o7777n)===0o620n&&s.nlink===1n,"DIAG_SOCKET");
  values.push(stamp(s));
  return {path,identity:values.join("|")};
}
export function responseForChallenge(raw:Buffer,role:Role,generation:string,snapshot:SnapshotReader){
  need(Buffer.isBuffer(raw)&&raw.length<=MAX&&roles.has(role)&&validGeneration(generation),"DIAG_FRAME");
  // Canonical fixed grammar rejects duplicate keys, unknown fields and commands.
  const match=CHALLENGE.exec(raw.toString("latin1"));
  need(match&&match[0].length===raw.length&&match[1]===generation&&match[3]===role,"DIAG_CHALLENGE");
  const state=snapshot();
  need(state&&state.protocol===1&&state.state==="quiescing"&&state.generation===generation&&Number.isSafeInteger(state.activeCount)&&state.activeCount>=0&&state.drained===(state.activeCount===0),"DIAG_SNAPSHOT");
  const response=Buffer.from(JSON.stringify({protocol:1,generation,role,nonce:match[2],state:"quiescing",activeCount:state.activeCount,drained:state.drained})+"\n");
  need(response.length<=MAX,"DIAG_FRAME");
  return response;
}
function once(role:Role,generation:string,snapshot:SnapshotReader):Promise<boolean>{
  return new Promise<boolean>(resolve=>{
    let before:ReturnType<typeof pin>;
    try{before=pin(generation,role);}catch{resolve(false);return;}
    const s=net.createConnection({path:before.path});
    let settled=false,answered=false,buffer=Buffer.alloc(0);
    const timer=setTimeout(()=>finish(false),1500);timer.unref();
    function finish(ok:boolean){
      if(settled)return;
      settled=true;clearTimeout(timer);s.destroy();resolve(ok);
    }
    s.on("error",()=>finish(false));
    s.on("close",()=>finish(answered));
    s.on("data",chunk=>{
      if(answered){finish(false);return;}
      if(buffer.length+chunk.length>MAX){finish(false);return;}
      buffer=Buffer.concat([buffer,chunk]);
      if(!buffer.includes(10))return;
      try{
        need(pin(generation,role).identity===before.identity,"DIAG_SOCKET_DRIFT");
        const reply=responseForChallenge(buffer,role,generation,snapshot);
        need(pin(generation,role).identity===before.identity,"DIAG_SOCKET_DRIFT");
        answered=true;
        s.end(reply);
      }catch{finish(false);}
    });
    s.unref();
  });
}
// snapshot() must synchronously sample the existing runtime ingress/drain state.
// The caller normalizes activeHandlers or activeOperations to activeCount.
// Only the real managed runtime should invoke this helper.
export function startMaintenanceDiagnosticPublisher(role:Role,snapshot:SnapshotReader):()=>void {
  need(roles.has(role)&&typeof snapshot==="function","DIAG_SCOPE");
  let inFlight=false,stopped=false;
  const tick=async()=>{
    if(inFlight||stopped)return;
    try{
      const s=snapshot();
      if(s?.state!=="quiescing"||!validGeneration(s.generation))return;
      inFlight=true;
      await once(role,s.generation,snapshot);
    }catch{}finally{inFlight=false;}
  };
  const timer=setInterval(()=>void tick(),1000);timer.unref();
  void tick();
  return ()=>{stopped=true;clearInterval(timer);};
}
