import assert from "node:assert/strict";
import { discoverSymfonyConsole, hasSymfonyEnvironmentArgument } from "../src/tool/symfony-console-discovery.ts";
const success = {ok:true,exitCode:0,stdout:"list List commands\nchatgpt-loop:contract Describe\n",stderr:""};
const unsupported = {ok:false,exitCode:1,stdout:"",stderr:'The "--env" option does not exist.'};
async function exercise(env, allow, replies) {
  const calls = [];
  const run = args => {calls.push(args); return Promise.resolve(replies.shift());};
  return {calls, promise:discoverSymfonyConsole(run,env,allow)};
}
const framework = await exercise("prod",false,[success]);
assert.equal((await framework.promise).supportsEnvironment,true);
assert.equal(framework.calls.length,1);
assert.ok(framework.calls[0].includes("--env=prod"));
const standalone = await exercise("dev",true,[unsupported,success]);
const discovered = await standalone.promise;
assert.equal(discovered.supportsEnvironment,false);
assert.ok(discovered.commands.has("chatgpt-loop:contract"));
assert.equal(standalone.calls.length,2);
assert.ok(!standalone.calls[1].some(a=>a.startsWith("--env")));
for (const [env,allow,error] of [["prod",true,unsupported],["test",true,unsupported],["dev",false,unsupported],["dev",true,{...unsupported,exitCode:255}],["dev",true,{...unsupported,stderr:"unrelated failure"}]]) {
  const x = await exercise(env,allow,[error]);
  await assert.rejects(x.promise,/COMMAND_DISCOVERY_FAILED/);
  assert.equal(x.calls.length,1);
}
const failedRetry = await exercise("dev",true,[unsupported,{...unsupported,stderr:"second failure"}]);
await assert.rejects(failedRetry.promise,/COMMAND_DISCOVERY_FAILED/);
assert.equal(failedRetry.calls.length,2);
for(const arg of ["--env","--env=prod","-e","-eprod","-e=prod"]) assert.ok(hasSymfonyEnvironmentArgument([arg]));
assert.ok(!hasSymfonyEnvironmentArgument(["--task=hello","--no-ansi"]));
console.log("SYMFONY_CONSOLE_DISCOVERY_REGRESSION_PASS");
