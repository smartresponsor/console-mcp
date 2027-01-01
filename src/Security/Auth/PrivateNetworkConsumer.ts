import type { BearerAuthConfig } from "./ConsoleAuth.js";
import type { PrivateTunnel } from "./PrivateTunnel.js";
import { PRIVATE_SCOPE } from "./PrivateTunnel.js";
import { readConsoleSystemdCredential } from "./LocalSystemdCredential.js";
import { declarationVisibleToConsumer, getToolAdmissionDeclaration, listToolAdmissionDeclarations } from "../../engine/tool-admission.js";

// The private Network relay is a separate principal, not a Console facade
// socket or a second implementation of the existing tool handlers.
export const NETWORK_PRIVATE_ATOMIC_TOOLS = Object.freeze([
  "read_.network.host.interfaces",
  "read_.network.host.neighbors",
  "read_.network.host.routes",
  "read_.network.http.probe",
  "read_.network.serial.inventory",
  "read_.network.ssh.capability",
  "read_.network.ssh.inspect",
] as const);

type LocalConsumer = {port:number;authConfig:BearerAuthConfig};
const legacyKeys = [
  "CONSOLE_MCP_NETWORK_TUNNEL_SOCKET", "CONSOLE_MCP_NETWORK_TUNNEL_GID",
  "CONSOLE_MCP_NETWORK_CONSUMER_PORT", "CONSOLE_MCP_NETWORK_CONSUMER_CREDENTIAL_FILE",
  "CONSOLE_MCP_NETWORK_FACADE_ENABLED", "CONSOLE_MCP_NETWORK_FACADE_CUTOVER",
] as const;

export function loadPrivateNetworkConsumer(env:NodeJS.ProcessEnv, privateTunnel:PrivateTunnel|null,
  mainPort:number, isolatedProbe:boolean, loop:LocalConsumer|null, browser:LocalConsumer|null):LocalConsumer|null {
  const selected=env.CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER;
  const suppliedPort=env.CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_PORT;
  const fixtureToken=env.CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_TEST_TOKEN;
  if ((selected===undefined||selected===""||selected==="0")&&!suppliedPort&&!fixtureToken) return null;
  if (selected!=="1"||!privateTunnel||!privateTunnel.scopes.includes(PRIVATE_SCOPE.readScope)||
    process.platform!=="linux"||!suppliedPort||!/^\d{5}$/.test(suppliedPort))
    throw Error("PRIVATE_NETWORK_CONSUMER_PROFILE_INVALID");
  if (legacyKeys.some(k=>Boolean(env[k]?.trim())&&env[k]!=="0"))
    throw Error("PRIVATE_NETWORK_CONSUMER_LEGACY_PROFILE_DENIED");
  const port=Number(suppliedPort);
  if (port<49152||port>65535||[mainPort,loop?.port,browser?.port].includes(port))
    throw Error("PRIVATE_NETWORK_CONSUMER_PORT_INVALID");
  if (!isolatedProbe&&fixtureToken) throw Error("PRIVATE_NETWORK_CONSUMER_CREDENTIAL_CUSTODY");
  const token=isolatedProbe?fixtureToken:readConsoleSystemdCredential(env,"console-network-token","PRIVATE_NETWORK_CONSUMER_CREDENTIAL_CUSTODY");
  if (!token||!/^[0-9a-f]{64}$/.test(token)) throw Error("PRIVATE_NETWORK_CONSUMER_CREDENTIAL_INVALID");
  if (privateTunnel.authConfig.bearerTokens.includes(token)||loop?.authConfig.bearerTokens.includes(token)||
    browser?.authConfig.bearerTokens.includes(token)) throw Error("PRIVATE_NETWORK_CONSUMER_CREDENTIAL_REUSE_DENIED");
  return {port,authConfig:{mode:"bearer",bearerTokens:[token]}};
}

export function privateNetworkConsumerToolNames():Set<string> {
  const names=new Set<string>(NETWORK_PRIVATE_ATOMIC_TOOLS);
  const owned=listToolAdmissionDeclarations().filter(d=>declarationVisibleToConsumer(d,"chatgpt")&&/^(read_|write)\.network\./.test(d.name));
  if(owned.length!==names.size||owned.some(d=>!names.has(d.name))) throw Error("PRIVATE_NETWORK_CONSUMER_MANIFEST_DRIFT");
  for(const name of names){
    const d=getToolAdmissionDeclaration(name);
    if(d.kind!=="atomic"||d.risk!=="read_"||d.lifecycle!=="admitted"||!declarationVisibleToConsumer(d,"runner"))
      throw Error("PRIVATE_NETWORK_CONSUMER_TOOL_ADMISSION_INVALID");
  }
  return names;
}
