import {lstatSync,realpathSync,type Stats} from "node:fs";
import fs from "node:fs";
import path from "node:path";
import {createServer} from "node:http";
import type {ServerResponse} from "node:http";
import type {McpServer} from "@modelcontextprotocol/sdk/server/mcp.js";
import {composeNetworkConsumer} from "./network-consumer-admission.js";

type Ingress={wrap:(server:McpServer)=>McpServer;snapshot:()=>{state:string}};
export function loadNetworkConsumerRuntime(env:NodeJS.ProcessEnv,allowed:boolean,otherBearerTokens:readonly string[],transcriptDir:string,ingress:Ingress){
 const portRaw=env.CONSOLE_MCP_NETWORK_CONSUMER_PORT;
 const file=env.CONSOLE_MCP_NETWORK_CONSUMER_CREDENTIAL_FILE;
 if(portRaw===undefined&&file===undefined)return undefined;
 if(!allowed||process.platform!=="linux"||!portRaw||!/^\d{5}$/.test(portRaw)||!file||!path.isAbsolute(file))throw Error("Network consumer runtime configuration denied");
 const port=Number(portRaw);
 if(port<49152||port>65535)throw Error("Network consumer requires a dedicated high loopback port");
 const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
 let token:string;
 try{
  const st=fs.fstatSync(fd);
  if(!st.isFile()||!((st.uid===process.getuid?.()&&[0o400,0o600].includes(st.mode&0o777))||systemdCredential(file,st,"console-mcp.service",env))||st.nlink!==1||st.size<32||st.size>16385)throw Error("Network consumer credential file not owner-private");
  token=fs.readFileSync(fd,"utf8").trim();
 }finally{fs.closeSync(fd);}
 const candidate=composeNetworkConsumer(token,otherBearerTokens,transcriptDir,ingress.wrap);
 const server=createServer({requestTimeout:15000,headersTimeout:5000},(req,res)=>{
  if(ingress.snapshot().state!=="open"){
   blocked(res);return;
  }
  void candidate.handle(req,res).catch(()=>{if(!res.headersSent)res.writeHead(500);res.end();});
 });
 server.maxConnections=32;
 return {server,port,projection:candidate.projection};
}
function blocked(res:ServerResponse){
 res.writeHead(503,{"content-type":"application/json","connection":"close","cache-control":"no-store"});
 res.end(JSON.stringify({ok:false,status:"RUNTIME_INGRESS_QUIESCED",mutation_attempted:false,automatic_retry_allowed:false}));
}

function systemdCredential(file:string,st:Stats,unit:string,env:NodeJS.ProcessEnv):boolean{
 const directory="/run/credentials/"+unit;
 if(env.CREDENTIALS_DIRECTORY!==directory||file!==directory+"/network-consumer"||st.uid!==0||st.gid!==0||(st.mode&0o777)!==0o440)return false;
 try{
  const parent=lstatSync(directory);
  return parent.isDirectory()&&parent.uid===0&&(parent.mode&0o022)===0&&realpathSync(directory)===directory;
 }catch{return false;}
}
