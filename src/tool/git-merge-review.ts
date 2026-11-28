import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdtemp, mkdir, realpath, lstat, writeFile, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { buildSafeEnv, resolveCommandExecutable } from "../Infrastructure/Process/ProcessRuntime.js";
import { assertAllowedRoot } from "../Policy/PathGuard.js";
import type { ConsolePolicy } from "../Policy/ConsolePolicy.js";

const exec = promisify(execFile);
const sha = /^[0-9a-f]{40}$/i;
async function absent(p:string):Promise<void>{
  try { await lstat(p); } catch(e) {
    if((e as NodeJS.ErrnoException).code==="ENOENT")return;
    throw e;
  }
  throw new Error("MERGE_REVIEW_EXTERNAL_OBJECT_LAYOUT_UNSUPPORTED");
}

/** Built-in-only preview, never authorization to merge.
 * Source discovery uses native Git ownership checks. The merge itself never
 * reads repository-local config, hooks, or info/attributes. Commit-tree
 * attributes still apply with Git's built-in drivers only.
 * No hostile concurrent filesystem writer or disk quota guarantee. */
export async function inspectReadOnlyMerge(policy:ConsolePolicy, workspace:string,targetSha:string):Promise<Record<string,unknown>>{
  if(!sha.test(targetSha))throw new Error("MERGE_REVIEW_SHA_REQUIRED");
  if(process.platform!=="linux")throw new Error("MERGE_REVIEW_PLATFORM_UNVERIFIED");
  const cwd=assertAllowedRoot(await realpath(assertAllowedRoot(workspace,policy.allowedRoots)),policy.allowedRoots);
  const git=resolveCommandExecutable("git");
  const env=Object.fromEntries(Object.entries(buildSafeEnv()).filter(([k])=>! /^(?:GIT_|SSH_|GPG_|CONSOLE_MCP_GIT_EXECUTABLE)/i.test(k)));
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null",GIT_OPTIONAL_LOCKS:"0",GIT_NO_REPLACE_OBJECTS:"1",GIT_NO_LAZY_FETCH:"1",GIT_TERMINAL_PROMPT:"0",GIT_PROTOCOL_FROM_USER:"0",GIT_ATTR_NOSYSTEM:"1",GIT_PAGER:"cat",LC_ALL:"C"});
  const run=(dir:string,args:string[])=>exec(git,args,{cwd:dir,env,encoding:"utf8",timeout:20000,maxBuffer:2*1024*1024,windowsHide:true});
  const discover=async(args:string[])=>{
    try{return (await run(cwd,["--no-optional-locks","-c","safe.directory=","rev-parse",...args])).stdout.trim();}
    catch(e){
      if(/dubious ownership/i.test(String((e as {stderr?:string}).stderr)))throw new Error("GIT_OWNERSHIP_UNSAFE");
      throw new Error("MERGE_REVIEW_SOURCE_UNAVAILABLE");
    }
  };
  const top=await discover(["--show-toplevel"]);
  if(top!==cwd)throw new Error("MERGE_REVIEW_REPOSITORY_ROOT_REQUIRED");
  const head=await discover(["--verify","HEAD"]);
  if(!sha.test(head))throw new Error("MERGE_REVIEW_HEAD_INVALID");
  const common=await discover(["--path-format=absolute","--git-common-dir"]);
  if(!path.isAbsolute(common)||await realpath(common)!==common||assertAllowedRoot(common,policy.allowedRoots)!==common||!(await lstat(common)).isDirectory())throw new Error("MERGE_REVIEW_COMMON_DIR_UNSAFE");
  const objects=path.join(common,"objects");
  if(await realpath(objects)!==objects||!(await lstat(objects)).isDirectory()||/[\r\n]/.test(objects))throw new Error("MERGE_REVIEW_OBJECT_DIR_UNSAFE");
  // No inherited alternate chains or shallow history reinterpretation.
  await absent(path.join(objects,"info","alternates"));
  await absent(path.join(objects,"info","http-alternates"));
  await absent(path.join(common,"shallow"));
  const branch=await discover(["--abbrev-ref","HEAD"]);
  const temp=await mkdtemp(path.join(os.tmpdir(),"cmcp-merge-review-"));
  try{
    const isolated=path.join(temp,"review.git");
    await run(temp,["init","--bare","--quiet","--template=","--object-format=sha1",isolated]);
    const info=path.join(isolated,"objects","info");
    await mkdir(info,{recursive:true});
    await writeFile(path.join(info,"alternates"),objects+"\n",{flag:"wx",mode:0o600});
    const local=(args:string[])=>run(temp,["--git-dir="+isolated,"-c","core.hooksPath=/dev/null","-c","core.attributesFile=/dev/null","-c","protocol.allow=never",...args]);
    for(const commit of [head,targetSha]){
      try{
        const exact=(await local(["rev-parse","--verify",commit+"^{commit}"])).stdout.trim();
        if(exact.toLowerCase()!==commit.toLowerCase())throw new Error("not exact");
      }catch{throw new Error("MERGE_REVIEW_COMMIT_UNAVAILABLE");}
    }
    let output:string,conflict=false;
    try{output=(await local(["merge-tree","--write-tree","--name-only","--no-messages",head,targetSha])).stdout;}
    catch(e){
      const err=e as {code?:number;stdout?:string};
      if(err.code!==1)throw new Error("MERGE_REVIEW_FAILED");
      output=String(err.stdout??"");conflict=true;
    }
    const tree=output.split(/\r?\n/)[0].trim();
    if(!sha.test(tree))throw new Error("MERGE_REVIEW_OUTPUT_INVALID");
    if(await discover(["--verify","HEAD"])!==head||await discover(["--path-format=absolute","--git-common-dir"])!==common)throw new Error("MERGE_REVIEW_SOURCE_DRIFT");
    return {ok:true,status:conflict?"MERGE_CONFLICT":"MERGE_CLEAN",head,target:targetSha.toLowerCase(),branch:branch==="HEAD"?null:branch,tree,detail:conflict?"Built-in merge conflict; inspect source paths separately.":null,reviewMode:"isolated_builtin_only",temporaryTree:true,executionAuthorized:false,sourceConfigUsed:false};
  }finally{await rm(temp,{recursive:true,force:true});}
}
