import { createHash } from "node:crypto";
import { lstatSync,realpathSync,readFileSync } from "node:fs";
import { dirname,isAbsolute,resolve } from "node:path";
import type { BearerAuthConfig } from "./ConsoleAuth.js";
import type { PrivateTunnel } from "./PrivateTunnel.js";
import { PRIVATE_SCOPE } from "./PrivateTunnel.js";
import { readConsoleSystemdCredential } from "./LocalSystemdCredential.js";
import { consoleWebDomainToolNames, consoleWebArtifactImportToolName } from "../../service/browser-web-contract.js";
import { getToolAdmissionDeclaration } from "../../engine/tool-admission.js";

// Browser domain consumer is a separate principal, not a public facade or Loop.
export const BROWSER_ATOMIC_READ_TOOLS=Object.freeze([
  "read_.system.console.health",
  "read_.web.browser.status",
  "read_.web.browser.inventory",
  "read_.web.browser.targets",
  "read_.web.page.capture.dom",
  "read_.web.page.capture.form",
] as const);

// The native service consumes a versioned Browser-owned contract artifact,
// never a mutable checkout or an unpinned replacement selected by a tool.
export function requireProtectedBrowserContract(env:NodeJS.ProcessEnv):void{
  for(const key of ["BROWSER_MCP_CORE_DOMAIN_DEFINITIONS","BROWSER_MCP_CAPABILITY_CONTRACT"]){
    const file=env[key+"_PATH"];
    const expected=env[key+"_SHA256"];
    if(!file||!isAbsolute(file)||resolve(file)!==file||!expected||!/^[a-f0-9]{64}$/.test(expected)||realpathSync(file)!==file)
      throw Error("BROWSER_CONSUMER_CONTRACT_CONFIGURATION");
    for(let p=file;;p=dirname(p)){
      const st=lstatSync(p);
      if(st.uid!==0||st.isSymbolicLink()||(st.mode&0o022)!==0||(p===file?!st.isFile()||st.nlink!==1||st.size>256*1024:!st.isDirectory()))
        throw Error("BROWSER_CONSUMER_CONTRACT_CUSTODY");
      if(dirname(p)===p)break;
    }
    if(createHash("sha256").update(readFileSync(file)).digest("hex")!==expected)
      throw Error("BROWSER_CONSUMER_CONTRACT_PIN");
  }
}

export const BROWSER_FIXTURE_TOOL="write.web.node.fixture.action";
export function loadBrowserConsumer(env:NodeJS.ProcessEnv,privateTunnel:PrivateTunnel|null,
    mainPort:number,isolatedProbe:boolean,loop:{port:number;authConfig:BearerAuthConfig}|null,siteProfile?:string):
    {port:number;authConfig:BearerAuthConfig;fixtureTest:boolean;mode:"read"|"node-router"|"native-desktop"}|null {
  const selected=env.CONSOLE_MCP_BROWSER_CONSUMER;
  const mode=env.CONSOLE_MCP_BROWSER_CONSUMER_MODE??"read";
  if(!["read","node-router","native-desktop"].includes(mode))throw Error("BROWSER_CONSUMER_MODE_INVALID");
  const suppliedPort=env.CONSOLE_MCP_BROWSER_CONSUMER_PORT;
  const fixtureToken=env.CONSOLE_MCP_BROWSER_CONSUMER_TEST_TOKEN;
  const fixtureTest=env.CONSOLE_MCP_BROWSER_FIXTURE_TEST==="1";
  if((selected===undefined||selected===""||selected==="0")&&!suppliedPort&&!fixtureToken&&!fixtureTest&&mode==="read")return null;
  if(selected!=="1"||(mode==="native-desktop"?(Boolean(privateTunnel)||fixtureTest||(!isolatedProbe&&siteProfile!=="desktop")||env.CONSOLE_MCP_AUTH_MODE!=="bearer"):
     (!privateTunnel||!privateTunnel.scopes.includes(PRIVATE_SCOPE.readScope)||((fixtureTest||mode==="node-router")&&!privateTunnel.scopes.includes(PRIVATE_SCOPE.writeScope))))||
     process.platform!=="linux"||!suppliedPort||!/^\d{4,5}$/.test(suppliedPort))throw Error("BROWSER_CONSUMER_PROFILE_INVALID");
  const port=Number(suppliedPort);
  if(port<1024||port>65535||[3333,3334,3335,3336,mainPort,loop?.port].includes(port)||
     (isolatedProbe&&port<49152))throw Error("BROWSER_CONSUMER_PORT_INVALID");
  if(!isolatedProbe&&fixtureToken)throw Error("BROWSER_CONSUMER_CREDENTIAL_CUSTODY");
  const token=isolatedProbe?fixtureToken:readConsoleSystemdCredential(env,"console-browser-token","BROWSER_CONSUMER_CREDENTIAL_CUSTODY");
  if(!token||!/^[0-9a-f]{64}$/.test(token))throw Error("BROWSER_CONSUMER_CREDENTIAL_INVALID");
  if(privateTunnel?.authConfig.bearerTokens.includes(token)||loop?.authConfig.bearerTokens.includes(token)||env.CONSOLE_MCP_BEARER_TOKEN===token||env.CONSOLE_MCP_BEARER_TOKEN_PREVIOUS===token)throw Error("BROWSER_CONSUMER_CREDENTIAL_REUSE_DENIED");
  if(!isolatedProbe)requireProtectedBrowserContract(env);
  return {port,authConfig:{mode:"bearer",bearerTokens:[token]},fixtureTest,mode:mode as "read"|"node-router"|"native-desktop"};
}

export function browserAtomicReadToolNames():Set<string>{
  const names=new Set<string>(BROWSER_ATOMIC_READ_TOOLS);
  for(const name of names){
    const d=getToolAdmissionDeclaration(name);
    if(!name.startsWith("read_.")||(d.kind!=="atomic"&&name!=="read_.system.console.health"))
      throw Error("BROWSER_CONSUMER_NONATOMIC_TOOL");
  }
  return names;
}

export function browserConsumerToolNames(fixtureTest:boolean,mode:"read"|"node-router"|"native-desktop"="read"):Set<string>{
 const names=browserAtomicReadToolNames();
 if(mode!=="read")for(const name of [...consoleWebDomainToolNames,consoleWebArtifactImportToolName]){const d=getToolAdmissionDeclaration(name);if(!["atomic","domainCapability"].includes(d.kind)||d.lifecycle!=="admitted"||!d.consumers.includes("runner"))throw Error("BROWSER_NATIVE_ADMISSION_INVALID");names.add(name);}
 if(fixtureTest){const d=getToolAdmissionDeclaration(BROWSER_FIXTURE_TOOL);if(d.kind!=="atomic"||d.lifecycle!=="experimental")throw Error("BROWSER_FIXTURE_ADMISSION_INVALID");names.add(BROWSER_FIXTURE_TOOL);}
 return names;
}
