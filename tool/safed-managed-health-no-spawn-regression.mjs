import assert from "node:assert/strict";
import {mkdir,mkdtemp,writeFile,chmod,rm,readFile} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import {spawnSync} from "node:child_process";
if(process.platform!=="linux"){console.log("LINUX_FIXTURE_ONLY");process.exit(0);}
const root=await mkdtemp(path.join(os.tmpdir(),"health-no-spawn-"));
try{
 const marker=path.join(root,"spawned"),fake=path.join(root,"pwsh");
 await writeFile(fake,'#!/bin/sh\nprintf spawned > "$HEALTH_TEST_MARKER"\nprintf "7.0\\n"\n');await chmod(fake,0o700);
 for(const mode of ["systemd","smoke-test","required"]){
  const env={PATH:root+":/usr/bin:/bin",HOME:root,HEALTH_TEST_MARKER:marker,CONSOLE_MCP_MANAGED_RUNTIME:mode==="required"?"fixture":mode,...(mode==="required"?{CONSOLE_MCP_DEPLOYMENT_ADMISSION:"required"}:{})};
  const q=spawnSync(process.execPath,["--input-type=module","-e",'await import("./dist/tool/health.js"); await new Promise(r=>setTimeout(r,200));'],{cwd:process.cwd(),env,encoding:"utf8",timeout:10000});
  assert.equal(q.status,0,q.stderr);
  await assert.rejects(readFile(marker),e=>e.code==="ENOENT");
 }
 await rm(fake);
 await mkdir(fake);
 const staticReport = spawnSync(process.execPath,["--input-type=module","-e",`
   import { registerHealthTool } from "./dist/tool/health.js";
   let run;
   registerHealthTool({ registerTool(_name,_config,handler) { run=handler; } }, { loaded:true }, { mode:"bearer" });
   console.log((await run()).content[0].text);
 `],{ cwd:process.cwd(), env:{ PATH:root, HOME:root, CONSOLE_MCP_MANAGED_RUNTIME:"systemd" }, encoding:"utf8", timeout:10000 });
 assert.ifError(staticReport.error);
 assert.equal(staticReport.status,0,staticReport.stderr);
 const health=JSON.parse(staticReport.stdout);
 assert.equal(health.powershell.available,false,"A directory named pwsh does not provide PowerShell.");
 assert.equal(health.powershell.command,null);
 console.log("MANAGED_HEALTH_NO_SPAWN_PASS");
}finally{await rm(root,{recursive:true,force:true});}
