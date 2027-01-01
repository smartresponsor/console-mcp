import {request} from "node:http";
import {Readable} from "node:stream";
import {isDeepStrictEqual} from "node:util";
import {isAbsolute} from "node:path";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StreamableHTTPClientTransport} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {type Tool,type CallToolResult} from "@modelcontextprotocol/sdk/types.js";



const route="/mcp/repo";
function unixFetch(socketPath:string,expected:URL):typeof fetch {
 return async(input,init)=>{
  const req=new Request(input,init);
  if(req.url!==expected.href)throw Error("endpoint drift");
  const body=req.body?Buffer.from(await req.arrayBuffer()):undefined;
  return new Promise<Response>((resolve,reject)=>{
   const headers=Object.fromEntries(req.headers);
   if(body)headers["content-length"]=String(body.length);
   const wire=request({socketPath,path:route,method:req.method,headers,signal:req.signal},res=>{
    const responseHeaders=new Headers();
    for(const [k,v] of Object.entries(res.headers))if(v!==undefined)for(const item of Array.isArray(v)?v:[v])responseHeaders.append(k,item);
    const status=res.statusCode??500;
    if(status>=300&&status<400){res.destroy();reject(Error("redirect denied"));return;}
    const noBody=[204,205,304].includes(status)||req.method==="HEAD";
    if(noBody)res.resume();
    resolve(new Response(noBody?null:Readable.toWeb(res) as ReadableStream<Uint8Array>,{status,headers:responseHeaders}));
   });
   wire.on("error",reject);wire.end(body);
  });
 };
}
import {createServer} from "node:http";
import {lstatSync,realpathSync,chmodSync} from "node:fs";
import {dirname} from "node:path";
import {Server} from "@modelcontextprotocol/sdk/server/index.js";
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {CallToolRequestSchema,ListToolsRequestSchema} from "@modelcontextprotocol/sdk/types.js";
import {projectGit,outwardToInternal} from "./git-projection.js";
export async function startGitFacade(config:{backend:string;frontend:string;ownerUid:number;backendGid:number;tunnelGid:number;token:string;expectedTools:Tool[]}) {
 if(config.backend===config.frontend||config.backendGid===config.tunnelGid||config.ownerUid===process.getuid?.()||process.getuid?.()===0||process.getgid?.()!==config.tunnelGid||!(process.getgroups?.()??[]).includes(config.backendGid))throw Error("GIT_IDENTITY_INVALID");
 const parent=(p:string,uid:number,gid:number)=>{
  const d=dirname(p),s=lstatSync(d);
  if(!isAbsolute(p)||realpathSync(d)!==d||!s.isDirectory()||s.uid!==uid||s.gid!==gid||(s.mode&0o777)!==0o710)throw Error("GIT_SOCKET_PARENT_INVALID");
 };
 const verifyBackend=()=>{parent(config.backend,config.ownerUid,config.backendGid);const s=lstatSync(config.backend);if(!s.isSocket()||s.uid!==config.ownerUid||s.gid!==config.backendGid||(s.mode&0o777)!==0o660)throw Error("GIT_BACKEND_SOCKET_INVALID");};
 verifyBackend();parent(config.frontend,process.getuid!(),config.tunnelGid);
 if(!/^([a-f0-9]{64})$/.test(config.token))throw Error("GIT_TOKEN_FORMAT");
 const url=new URL("http://localhost"+route);
 const localFetch=unixFetch(config.backend,url);
 const client=new Client({name:"git-facade",version:"1"});
 const transport=new StreamableHTTPClientTransport(url,{requestInit:{headers:{Authorization:"Bearer "+config.token},redirect:"error"},reconnectionOptions:{maxRetries:0,initialReconnectionDelay:100,maxReconnectionDelay:100,reconnectionDelayGrowFactor:1},fetch:async(input,init)=>{verifyBackend();return localFetch(input,{...init,redirect:"error"});}});
 try {
 await client.connect(transport);
 if(client.getServerVersion()?.name!=="git-facade")throw Error("GIT_BACKEND_IDENTITY");
 const actual=await client.listTools();
 const sort=(ts:Tool[])=>[...ts].sort((a,b)=>a.name.localeCompare(b.name));
 if(actual.nextCursor||!isDeepStrictEqual(sort(actual.tools),sort(config.expectedTools)))throw Error("GIT_CANONICAL_SCHEMA_DRIFT");
 const tools=projectGit(actual.tools);
 const server=createServer({headersTimeout:5000,requestTimeout:15000},async(req,res)=>{
  if(req.url!=="/mcp/git"||req.method!=="POST"){res.writeHead(404).end();return;}
  const mcp=new Server({name:"git-facade",title:"Git Facade",version:"1.0.0"},{capabilities:{tools:{}}});
  mcp.setRequestHandler(ListToolsRequestSchema,async()=>({tools}));
  mcp.setRequestHandler(CallToolRequestSchema,async(r,x)=>{
   const name=outwardToInternal.get(r.params.name);
   if(!name)return {isError:true,content:[{type:"text",text:"GIT_TOOL_NOT_ADMITTED"}]};
   try{return await client.callTool({name,arguments:r.params.arguments??{}},undefined,{signal:x.signal,timeout:180000}) as CallToolResult;}
   catch{return {isError:true,content:[{type:"text",text:"GIT_CALL_UNCONFIRMED: reconcile before retrying"}]};}
  });
  try{const t=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});await mcp.connect(t);await t.handleRequest(req,res);}
  catch{if(!res.headersSent)res.writeHead(500);res.end();}
  finally{await mcp.close().catch(()=>{});}
 });
 server.maxConnections=32;
 const mask=process.umask(0o177);
 try{await new Promise<void>((r,j)=>{server.once("error",j);server.listen(config.frontend,r);});}finally{process.umask(mask);}
 try{const s=lstatSync(config.frontend);if(!s.isSocket()||s.uid!==process.getuid?.()||s.gid!==config.tunnelGid)throw Error("GIT_FRONTEND_SOCKET_INVALID");chmodSync(config.frontend,0o660);parent(config.frontend,process.getuid!(),config.tunnelGid);}
 catch(e){server.close();throw e;}
 return {close:async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));await client.close();}};
 }catch(e){await client.close();throw e;}
}
