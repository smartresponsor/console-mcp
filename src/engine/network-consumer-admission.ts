import {randomUUID} from "node:crypto";
import type {IncomingMessage,ServerResponse} from "node:http";
import {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {StreamableHTTPServerTransport} from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {authorizeRequest,type BearerAuthConfig} from "../Security/Auth/ConsoleAuth.js";
import {runWithMcpRequestContext} from "../Infrastructure/Diagnostics/RequestContext.js";
import {CanonicalToolRegistry,createConsumerFilteredServer} from "./canonical-tool-registry.js";
import {registerNetworkHostTools} from "../tool/network-host-tools.js";

export const networkConsumerPath="/internal/network/mcp";
const passiveNames=new Set(["host.interfaces","host.routes","host.neighbors","serial.inventory"].map(n=>"read_.network."+n));

/** Candidate only. Owner supplies a dedicated credential and a private listener;
 * no environment fallback, public routing, or tunnel credentials are accepted here. */
export function composeNetworkConsumer(token:string,otherBearerTokens:readonly string[],transcriptDir:string,wrap:(server:McpServer)=>McpServer = server=>server){
  if(typeof token!=="string"||token.length<32||token.length>16384||/\s/.test(token)||otherBearerTokens.includes(token))throw Error("Independent Network credential required");
  const auth:BearerAuthConfig={mode:"bearer",bearerTokens:[token]};
  const register=(server:McpServer)=>registerNetworkHostTools(server,auth);
  const registry=CanonicalToolRegistry.build(register);
  const projection=registry.forConsumerIncluding("chatgpt",passiveNames);
  function reject(res:ServerResponse,code:number){res.writeHead(code,{"content-type":"application/json",...(code===401?{"www-authenticate":"Bearer"}:{})});res.end(JSON.stringify({error:code===401?"Unauthorized":"Request denied"}));}
  async function handle(req:IncomingMessage,res:ServerResponse){
    if(req.url!==networkConsumerPath)return reject(res,404);
    const decision=await authorizeRequest(req,auth,transcriptDir);
    if(!decision.authorized)return reject(res,401);
    if(req.method!=="POST")return reject(res,405);
    const server=new McpServer({name:"console-network-consumer",version:"1"});
    register(createConsumerFilteredServer(wrap(server),projection));
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
    let closed=false;
    const close=async()=>{if(closed)return;closed=true;await server.close();};
    res.once("close",()=>{void close().catch(()=>{});});
    try{
      await server.connect(transport);
      await runWithMcpRequestContext(randomUUID(),()=>transport.handleRequest(req,res));
    }catch{
      if(!res.headersSent)reject(res,500);else res.end();
    }finally{await close();}
  }
  return {handle,projection};
}
