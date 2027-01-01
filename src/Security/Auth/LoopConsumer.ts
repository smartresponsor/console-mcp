import type { BearerAuthConfig } from "./ConsoleAuth.js";
import type { PrivateTunnel } from "./PrivateTunnel.js";
import { PRIVATE_SCOPE } from "./PrivateTunnel.js";
import { readConsoleSystemdCredential } from "./LocalSystemdCredential.js";
import { getToolAdmissionDeclaration } from "../../engine/tool-admission.js";

export const LOOP_ATOMIC_TOOLS = Object.freeze([
  "read_.system.console.health",
  "read_.browser.chatgpt.composer.preflight",
  "write.browser.session.input.draft",
  "write.browser.session.submit",
  "read_.browser.chatgpt.answer.settle",
  "read_.browser.session.control.inventory",
  "write.browser.session.control.copy",
  "write.browser.session.control.activate",
] as const);

export function loadLoopConsumer(env: NodeJS.ProcessEnv, privateTunnel: PrivateTunnel | null,
                                 mainPort: number, isolatedProbe: boolean): { port: number; authConfig: BearerAuthConfig } | null {
  const selected=env.CONSOLE_MCP_LOOP_CONSUMER;
  const suppliedPort=env.CONSOLE_MCP_LOOP_CONSUMER_PORT;
  const fixtureToken=env.CONSOLE_MCP_LOOP_CONSUMER_TEST_TOKEN;
  if ((selected===undefined||selected===""||selected==="0")&&!suppliedPort&&!fixtureToken) return null;
  if (selected!=="1"||!privateTunnel||!privateTunnel.scopes.includes(PRIVATE_SCOPE.writeScope)||
      process.platform!=="linux"||!suppliedPort||!/^\d{4,5}$/.test(suppliedPort))
    throw Error("LOOP_CONSUMER_PROFILE_INVALID");
  const port=Number(suppliedPort);
  if (port<1024||port>65535||[3333,3334,3335,3336,mainPort].includes(port)||
      (isolatedProbe&&port<49152)) throw Error("LOOP_CONSUMER_PORT_INVALID");
  if (!isolatedProbe&&fixtureToken) throw Error("LOOP_CONSUMER_CREDENTIAL_CUSTODY");
  const token=isolatedProbe?fixtureToken:readConsoleSystemdCredential(env,"console-loop-token","LOOP_CONSUMER_CREDENTIAL_CUSTODY");
  if (!token||!/^[0-9a-f]{64}$/.test(token)) throw Error("LOOP_CONSUMER_CREDENTIAL_INVALID");
  if (privateTunnel.authConfig.bearerTokens.includes(token)) throw Error("LOOP_CONSUMER_CREDENTIAL_REUSE_DENIED");
  return {port,authConfig:{mode:"bearer",bearerTokens:[token]}};
}

/** Exact canonical atomic projection; no legacy recipe, runner cycle, or facade handlers. */
export function loopAtomicToolNames(): Set<string> {
  const names=new Set<string>(LOOP_ATOMIC_TOOLS);
  for(const name of names) {
    const declaration=getToolAdmissionDeclaration(name);
    if (declaration.kind!=="atomic"&&name!=="read_.system.console.health")
      throw Error("LOOP_CONSUMER_NONATOMIC_TOOL");
  }
  return names;
}
