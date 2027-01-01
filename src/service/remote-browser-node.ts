import { readFileSync,lstatSync,realpathSync } from "node:fs";
import { request } from "node:https";
import { checkServerIdentity } from "node:tls";
import { dirname,isAbsolute,resolve,join } from "node:path";
type R=Record<string,unknown>;
type Site={nodeId:string;hostname:string;endpoint:string;serverFingerprint:string;credentialPrefix:string;fixtureTest?:true};
type Peer=Site&{ca:Buffer;cert:Buffer;key:Buffer;token:string};
const object=(x:unknown):x is R=>!!x&&typeof x==="object"&&!Array.isArray(x);
const id=(x:unknown):x is string=>typeof x==="string"&&/^[a-zA-Z0-9._-]{1,80}$/.test(x);
const hash=(x:unknown):x is string=>typeof x==="string"&&/^[a-f0-9]{64}$/.test(x);
const only=(x:R,keys:string[])=>Object.keys(x).length===keys.length&&keys.every(k=>Object.hasOwn(x,k));
const NODE_TOOLS=["read_.system.console.node.status","read_.web.browser.status","read_.web.browser.inventory","read_.web.browser.targets","read_.web.page.capture.dom","read_.web.page.capture.form"] as const;
export const REMOTE_BROWSER_READ_TOOLS=NODE_TOOLS.slice(1);
export const REMOTE_FIXTURE_TOOL="write.web.node.fixture.action";
const denied=(status:string,nodeId:string):R=>({ok:false,status,node_id:nodeId,execution_authorized:false,mutation_attempted:false,automatic_retry_allowed:false});
function privateIp(x:string):boolean{
 return (/^10\.\d{1,3}\.\d{1,3}\.\d{1,3}$|^172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}$|^192\.168\.\d{1,3}\.\d{1,3}$/.test(x))&&x.split(".").every(v=>Number(v)<=255);
}
export function validateNodeRegistry(value:unknown):Site[]{
 if(!object(value)||!only(value,["schemaVersion","nodes"])||value.schemaVersion!==1||!Array.isArray(value.nodes)||value.nodes.length>32)throw Error("REMOTE_NODE_REGISTRY_INVALID");
 const names=new Set<string>(),addresses=new Set<string>(),prefixes=new Set<string>(),out:Site[]=[];
 for(const n of value.nodes){
  if(!object(n)||!(only(n,["nodeId","hostname","endpoint","serverFingerprint","credentialPrefix"])||(only(n,["nodeId","hostname","endpoint","serverFingerprint","credentialPrefix","fixtureTest"])&&n.fixtureTest===true))||!id(n.nodeId)||!id(n.hostname)||typeof n.endpoint!=="string"||!hash(n.serverFingerprint)||typeof n.credentialPrefix!=="string"||!/^browser-node-[a-z0-9-]{1,40}$/.test(n.credentialPrefix))throw Error("REMOTE_NODE_REGISTRY_INVALID");
  const u=new URL(n.endpoint);
  if(u.protocol!=="https:"||!privateIp(u.hostname)||!u.port||Number(u.port)<1024||u.pathname!=="/mcp"||u.username||u.password||u.search||u.hash||u.href!==n.endpoint)throw Error("REMOTE_NODE_ENDPOINT_INVALID");
  if(names.has(n.nodeId)||addresses.has(n.endpoint)||prefixes.has(n.credentialPrefix))throw Error("REMOTE_NODE_REGISTRY_DUPLICATE");
  names.add(n.nodeId);addresses.add(n.endpoint);prefixes.add(n.credentialPrefix);
  out.push({nodeId:n.nodeId,hostname:n.hostname,endpoint:n.endpoint,serverFingerprint:n.serverFingerprint,credentialPrefix:n.credentialPrefix,...(n.fixtureTest===true?{fixtureTest:true as const}:{})});
 }
 return out;
}
function protectedRegistry(file:string):R{
 if(!isAbsolute(file)||resolve(file)!==file||realpathSync(file)!==file)throw Error("REMOTE_NODE_REGISTRY_CUSTODY");
 for(let p=file;;p=dirname(p)){const s=lstatSync(p);if(s.uid!==0||s.isSymbolicLink()||s.mode&0o022||(p===file?!s.isFile()||s.nlink!==1||s.size>65536:!s.isDirectory()))throw Error("REMOTE_NODE_REGISTRY_CUSTODY");if(dirname(p)===p)break;}
 const raw=JSON.parse(readFileSync(file,"utf8"));if(!object(raw))throw Error("REMOTE_NODE_REGISTRY_INVALID");return raw;
}
function peerFor(nodeId:string,env:NodeJS.ProcessEnv=process.env):Peer{
 if(!id(nodeId)||env.CONSOLE_MCP_MANAGED_RUNTIME!=="systemd"||env.CREDENTIALS_DIRECTORY!=="/run/credentials/console-mcp.service"||!env.CONSOLE_MCP_BROWSER_NODES_FILE)throw Error("REMOTE_NODE_NOT_CONFIGURED");
 const n=validateNodeRegistry(protectedRegistry(env.CONSOLE_MCP_BROWSER_NODES_FILE)).find(x=>x.nodeId===nodeId);
 if(!n)throw Error("REMOTE_NODE_NOT_REGISTERED");
 const dir=env.CREDENTIALS_DIRECTORY,d=lstatSync(dir);
 if(d.uid!==0||!d.isDirectory()||d.isSymbolicLink()||d.mode&0o022||realpathSync(dir)!==dir)throw Error("REMOTE_NODE_CREDENTIAL_CUSTODY");
 function credential(suffix:string):Buffer{
  const p=join(dir!,n!.credentialPrefix+"-"+suffix),s=lstatSync(p);
  if(!s.isFile()||s.isSymbolicLink()||s.nlink!==1||![0,process.getuid?.()].includes(s.uid)||![0o400,0o440].includes(s.mode&0o777)||s.size>65536||s.size===0)throw Error("REMOTE_NODE_CREDENTIAL_CUSTODY");
  return readFileSync(p);
 }
 const token=credential("token").toString("utf8").trim();
 if(!hash(token))throw Error("REMOTE_NODE_CREDENTIAL_INVALID");
 return {...n,ca:credential("ca"),cert:credential("cert"),key:credential("key"),token};
}
type Out={status:number;value:R|null};
function rpc(p:Peer,method:string,params:R={},version="2024-11-05"):Promise<Out>{
 const u=new URL(p.endpoint),body=JSON.stringify({jsonrpc:"2.0",...(method==="notifications/initialized"?{}:{id:1}),method,params});
 return new Promise((resolve,reject)=>{
  const req=request({protocol:"https:",hostname:u.hostname,port:Number(u.port),path:"/mcp",method:"POST",agent:false,
    ca:p.ca,cert:p.cert,key:p.key,rejectUnauthorized:true,minVersion:"TLSv1.2",
    checkServerIdentity:(host,cert)=>checkServerIdentity(host,cert)??(cert.fingerprint256.replaceAll(":","").toLowerCase()===p.serverFingerprint?undefined:Error("REMOTE_NODE_CERTIFICATE_PIN")),
    headers:{"content-type":"application/json","accept":"application/json, text/event-stream","content-length":Buffer.byteLength(body),authorization:"Bearer "+p.token,"MCP-Protocol-Version":version}},
    res=>{const chunks:Buffer[]=[];let size=0;res.on("data",c=>{size+=c.length;if(size>1024*1024){req.destroy(Error("REMOTE_NODE_RESPONSE_LIMIT"));return;}chunks.push(c);});res.on("end",()=>{try{
      const status=res.statusCode??0,raw=Buffer.concat(chunks).toString("utf8");
      const data=!raw?null:res.headers["content-type"]?.includes("text/event-stream")?JSON.parse(raw.split("\n").filter(l=>l.startsWith("data: ")).at(-1)!.slice(6)):JSON.parse(raw);
      resolve({status,value:object(data)?data:null});
    }catch(e){reject(e);}});res.on("error",reject);});
  const timer=setTimeout(()=>req.destroy(Error("REMOTE_NODE_TIMEOUT")),10000);timer.unref();
  req.on("close",()=>clearTimeout(timer));req.on("error",reject);req.end(body);
 });
}
function unwrap(out:Out):R{
 if(out.status!==200||!object(out.value?.result))throw Error("REMOTE_NODE_PROTOCOL_DENIED");
 return out.value.result;
}
function typedResult(out:Out,p:Site):R{
 const r=unwrap(out),s=r.structuredContent;
 if(!object(s)||s.node_id!==p.nodeId||s.hostname!==p.hostname||s.execution_authorized!==false||s.mutation_attempted!==false)throw Error("REMOTE_NODE_IDENTITY_MISMATCH");
 if(r.isError===true&&s.ok===true)throw Error("REMOTE_NODE_INCONSISTENT_RESULT");
 return s;
}
async function qualifyPeer(p:Peer):Promise<string>{
 const initial=unwrap(await rpc(p,"initialize",{protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"console-node-router",version:"1"}}));
 if(!object(initial.serverInfo)||initial.serverInfo.name!=="console-browser-node"||typeof initial.protocolVersion!=="string")throw Error("REMOTE_NODE_SERVER_MISMATCH");
 const version=initial.protocolVersion;
 if((await rpc(p,"notifications/initialized",{},version)).status!==202)throw Error("REMOTE_NODE_PROTOCOL_DENIED");
 const list=unwrap(await rpc(p,"tools/list",{},version));
 const expected:string[]=[...NODE_TOOLS,...(p.fixtureTest?[REMOTE_FIXTURE_TOOL]:[])];
 if(!Array.isArray(list.tools)||list.tools.length!==expected.length||new Set(list.tools.map(x=>x.name)).size!==expected.length||
    list.tools.some(x=>!expected.includes(x.name)||(x.name===REMOTE_FIXTURE_TOOL?x.annotations?.readOnlyHint!==false:x.annotations?.readOnlyHint!==true)))throw Error("REMOTE_NODE_CATALOG_MISMATCH");
 const h=typedResult(await rpc(p,"tools/call",{name:"read_.system.console.node.status",arguments:{}},version),p);
 if(h.ok!==true||h.scope!==(p.fixtureTest?"read-plus-fixture":"read-only")||(h.fixture_test_authorized===true)!==Boolean(p.fixtureTest))throw Error("REMOTE_NODE_HEALTH_UNVERIFIED");
 return version;
}
export async function invokeRemoteBrowserNode(nodeId:string,tool:string,args:R={}):Promise<R>{
 if(!id(nodeId)||!REMOTE_BROWSER_READ_TOOLS.some(n=>n===tool))return denied("REMOTE_NODE_READ_ATOMIC_ONLY",String(nodeId).slice(0,80));
 const capture=tool==="read_.web.page.capture.dom"||tool==="read_.web.page.capture.form";
 if(capture&&(!only(args,["targetId","browserSession"])||typeof args.targetId!=="string"||! /^[a-f0-9]{32}$/i.test(args.targetId)||args.browserSession!=="visible")||!capture&&Object.keys(args).length!==0)
  return denied("REMOTE_NODE_ARGUMENTS_DENIED",nodeId);
 try{
  const p=peerFor(nodeId),version=await qualifyPeer(p);
  return typedResult(await rpc(p,"tools/call",{name:tool,arguments:args},version),p);
 }catch(e){const msg=e instanceof Error?e.message:"";return denied(/^REMOTE_NODE_[A-Z_]+$/.test(msg)?msg:"REMOTE_NODE_UNAVAILABLE",nodeId);}
}
export async function invokeRemoteFixtureAction(nodeId:string,args:R):Promise<R>{
 let dispatched=false;
 const refusal=(status:string):R=>({ok:false,status,node_id:nodeId,execution_authorized:false,fixture_test_only:true,external_effect:false,mutation_attempted:dispatched,outcome_unknown:dispatched,automatic_retry_allowed:false});
 if(!id(nodeId)||!only(args,["targetId","expectedPageRevision","expectedFormRevision","operationId","step","confirmTestAction"])||
    typeof args.targetId!=="string"||! /^[a-f0-9]{32}$/i.test(args.targetId)||!hash(args.expectedPageRevision)||!hash(args.expectedFormRevision)||
    typeof args.operationId!=="string"||!/^[a-f0-9-]{36}$/i.test(args.operationId)||!["fill","preview","submit"].includes(String(args.step))||args.confirmTestAction!==true)return refusal("REMOTE_FIXTURE_ARGUMENTS_DENIED");
 try{
  const p=peerFor(nodeId);if(!p.fixtureTest)return refusal("REMOTE_FIXTURE_NOT_CONFIGURED");
  const version=await qualifyPeer(p);
  dispatched=true;
  const r=unwrap(await rpc(p,"tools/call",{name:REMOTE_FIXTURE_TOOL,arguments:args},version)),v=r.structuredContent;
  if(!object(v)||v.node_id!==nodeId||v.hostname!==p.hostname||v.execution_authorized!==false||v.fixture_test_only!==true||v.external_effect!==false||
     v.automatic_retry_allowed!==false||typeof v.mutation_attempted!=="boolean")return refusal("REMOTE_FIXTURE_OUTCOME_UNVERIFIED");
  if(v.ok===true&&(r.isError===true||v.mutation_attempted!==true||v.targetId!==args.targetId||v.step!==args.step||
     v.status!=="NODE_FIXTURE_STEP_VERIFIED"||!hash(v.receipt)||!hash(v.pageRevision)||!hash(v.formRevision)))return refusal("REMOTE_FIXTURE_OUTCOME_UNVERIFIED");
  return v;
 }catch(e){const msg=e instanceof Error?e.message:"";return refusal(dispatched?"REMOTE_FIXTURE_OUTCOME_UNVERIFIED":/^REMOTE_NODE_[A-Z_]+$/.test(msg)?msg:"REMOTE_FIXTURE_UNAVAILABLE");}
}
