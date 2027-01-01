import {readFileSync} from "node:fs";
import {requireLinuxSiteConfig} from "../Policy/LinuxSiteConfig.js";
import {readGitCredential} from "./git-private-credential.js";
import {startGitFacade} from "./git-facade-runtime.js";
async function main(){
 const site=requireLinuxSiteConfig();
 const gid=(name:string)=>{const v=process.env[name]??"";if(!/^[1-9][0-9]{0,9}$/.test(v)||Number(v)>2147483647)throw Error("GIT_GROUP_INVALID");return Number(v);};
 const r=await startGitFacade({backend:"/run/git-owner/mcp.sock",frontend:"/run/git-facade/mcp.sock",ownerUid:site.ownerUid,backendGid:gid("GIT_BACKEND_GID"),tunnelGid:gid("GIT_TUNNEL_GID"),token:readGitCredential("git-facade.service"),expectedTools:JSON.parse(readFileSync(new URL("../../policy/git-facade-canonical.json",import.meta.url),"utf8"))});
 process.stderr.write("GIT_FACADE_READY\n");
 const stop=()=>void r.close().then(()=>process.exit(0));process.once("SIGTERM",stop);process.once("SIGINT",stop);
}
main().catch(()=>{process.stderr.write("GIT_FACADE_START_FAILED\n");process.exitCode=1;});
