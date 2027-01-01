import type { BearerAuthConfig } from "./ConsoleAuth.js";
import type { PrivateTunnel } from "./PrivateTunnel.js";
import { PRIVATE_SCOPE } from "./PrivateTunnel.js";
import { readConsoleSystemdCredential } from "./LocalSystemdCredential.js";
import { declarationVisibleToConsumer, getToolAdmissionDeclaration } from "../../engine/tool-admission.js";

// Exact atomic inventory from smartresponsor/loop-facade manifest at cb756f5.
// This projection does not implement orchestration or grant browser action authority.
export const LOOP_FACADE_ATOMIC_TOOLS = Object.freeze([
  "read_.browser.chatgpt.composer.preflight",
  "write.browser.session.input.draft",
  "write.browser.session.submit",
  "read_.browser.chatgpt.message.capture",
  "read_.browser.chatgpt.answer.settle",
  "read_.browser.chatgpt.tab.bind",
  "read_.browser.chatgpt.watch.probe",
  "read_.browser.session.control.inventory",
  "write.browser.session.control.copy",
  "write.browser.session.control.activate",
] as const);
type LocalConsumer={port:number;authConfig:BearerAuthConfig};
export function loadPrivateLoopFacade(env:NodeJS.ProcessEnv,privateTunnel:PrivateTunnel|null,
  mainPort:number,isolatedProbe:boolean,consumers:readonly (LocalConsumer|null)[]):LocalConsumer|null{
  const selected=env.CONSOLE_MCP_PRIVATE_LOOP_FACADE;
  const suppliedPort=env.CONSOLE_MCP_PRIVATE_LOOP_FACADE_PORT;
  const fixtureToken=env.CONSOLE_MCP_PRIVATE_LOOP_FACADE_TEST_TOKEN;
  if((selected===undefined||selected===""||selected==="0")&&!suppliedPort&&!fixtureToken)return null;
  if(selected!=="1"||!privateTunnel||!privateTunnel.scopes.includes(PRIVATE_SCOPE.readScope)||
    !privateTunnel.scopes.includes(PRIVATE_SCOPE.writeScope)||process.platform!=="linux"||
    !suppliedPort||!/^\d{5}$/.test(suppliedPort))throw Error("PRIVATE_LOOP_FACADE_PROFILE_INVALID");
  const port=Number(suppliedPort);
  if(port<49152||port>65535||[mainPort,...consumers.map(c=>c?.port)].includes(port))
    throw Error("PRIVATE_LOOP_FACADE_PORT_INVALID");
  if(!isolatedProbe&&fixtureToken)throw Error("PRIVATE_LOOP_FACADE_CREDENTIAL_CUSTODY");
  const token=isolatedProbe?fixtureToken:readConsoleSystemdCredential(env,"console-loop-facade-token","PRIVATE_LOOP_FACADE_CREDENTIAL_CUSTODY");
  if(!token||!/^[0-9a-f]{64}$/.test(token))throw Error("PRIVATE_LOOP_FACADE_CREDENTIAL_INVALID");
  if(privateTunnel.authConfig.bearerTokens.includes(token)||consumers.some(c=>c?.authConfig.bearerTokens.includes(token)))
    throw Error("PRIVATE_LOOP_FACADE_CREDENTIAL_REUSE_DENIED");
  return {port,authConfig:{mode:"bearer",bearerTokens:[token]}};
}
export function privateLoopFacadeToolNames():Set<string>{
 const names=new Set<string>(LOOP_FACADE_ATOMIC_TOOLS);
 for(const name of names){
   const d=getToolAdmissionDeclaration(name);
   if(d.kind!=="atomic"||d.lifecycle!=="admitted"||
      !declarationVisibleToConsumer(d,"runner")||!declarationVisibleToConsumer(d,"chatgpt"))
     throw Error("PRIVATE_LOOP_FACADE_TOOL_ADMISSION_INVALID");
 }
 return names;
}
