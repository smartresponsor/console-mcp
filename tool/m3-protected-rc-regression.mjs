import assert from "node:assert/strict";
import {mkdtemp,writeFile,readFile,rm,stat} from "node:fs/promises";
import {execFileSync} from "node:child_process";
import path from "node:path";
import os from "node:os";
import {executeRcDiagnose} from "../dist/tool/rc.js";
import {planRcValidation} from "../dist/tool/rc-validation-admission.js";
const root=await mkdtemp(path.join(os.tmpdir(),"m3-rc-denial-"));
try{
 const packageJson=JSON.stringify({scripts:{build:"node -e \"require('fs').writeFileSync('executed','bad')\"",prebuild:"node -e \"require('fs').writeFileSync('preexecuted','bad')\"","smoke:public":"node -e \"require('fs').writeFileSync('publicexecuted','bad')\""}},null,2)+"\n";
 await writeFile(path.join(root,"package.json"),packageJson);await writeFile(path.join(root,"composer.json"),JSON.stringify({scripts:{test:"touch composerexecuted"}}));
 execFileSync("git",["init","-q",root]);
 const policy={workspaceRoot:path.dirname(root),maxStatusLines:200,allowedRoots:[root],deniedPath:{denyBasenames:[],denyExtensions:[],denyPathFragments:[],allowlist:[]},maxFileBytes:1048576,maxSearchResults:50,gitExecutable:"git"};
 const env={dirty_policy:"allow_existing_readonly",validation_profile:"node_package",allowed_paths:["package.json"],forbidden_paths:[],repair_limit:1,repair_apply_approved:true,repair_patch:"diff --git a/package.json b/package.json\n--- a/package.json\n+++ b/package.json\n@@ -1 +1 @@\n-x\n+y\n",repair_expected_changed_files:["package.json"],commit_message:"fixture",advisor_mode:"off",commit_policy:"commit_on_green",push_policy:"none",pr_policy:"none",active_capabilities:[],inactive_capabilities:[]};
 for(const mode of ["validate","full","repair"]){
  const r=await executeRcDiagnose(policy,root,null,null,mode,100,30,env,false,5000);
  assert.equal(r.ok,false,JSON.stringify(r));assert.ok(r.readiness?.blockers.includes("rc_execution_review_required"),JSON.stringify(r));
  assert.ok(r.validation_results.commands.length>=3);assert.ok(r.validation_results.commands.every(c=>c.label.startsWith("npm:")&&!c.process_ok&&c.exit_code===null));
  if(mode==="repair"){assert.equal(r.repair_execution.controlled_loop.enabled,false);assert.equal(r.repair_execution.controlled_loop.apply_result.skipped,true);}
 }
 for(const n of ["executed","preexecuted","publicexecuted","composerexecuted"])await assert.rejects(stat(path.join(root,n)),{code:"ENOENT"});
 assert.equal(await readFile(path.join(root,"package.json"),"utf8"),packageJson);
 assert.deepEqual(planRcValidation("symfony_host",{composer_json:true,package_json:true,composer_scripts:["test"],package_scripts:["build"]}).map(x=>x.label),["composer_validate","composer:test"]);
 assert.deepEqual(planRcValidation("node_package",{composer_json:false,package_json:true,composer_scripts:[],package_scripts:[]}),[]);
 console.log("M3_PROTECTED_RC_DENIAL_PASS no execution, no implicit repair, profile isolation");
}finally{await rm(root,{recursive:true,force:true});}
