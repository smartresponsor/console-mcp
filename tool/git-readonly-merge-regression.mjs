import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync,existsSync,lstatSync} from "node:fs";
import {createHash} from "node:crypto";
import os from "node:os";
import path from "node:path";
import {inspectReadOnlyMerge} from "../dist/tool/git-merge-review.js";
import {getWorkspaceStatus,registerWorkspaceStatusTool} from "../dist/tool/workspace-status.js";
if(process.platform!=="linux"){console.log("Linux merge-review fixture not admitted on this platform");process.exit(0);}
const parent=mkdtempSync(path.join(os.tmpdir(),"cmcp-merge-regression-"));
const dir=path.join(parent,"repo");mkdirSync(dir);
const env={...Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith("GIT_"))),GIT_CONFIG_NOSYSTEM:"1",GIT_CONFIG_GLOBAL:"/dev/null"};
const git=(...args)=>execFileSync("git",["-c","commit.gpgsign=false","-c","core.hooksPath=/dev/null",...args],{cwd:dir,env,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
const write=(s)=>writeFileSync(path.join(dir,"sample.txt"),s);
const policy={allowedRoots:[parent],workspaceRoot:parent,maxStatusLines:20};
const hash=(p)=>createHash("sha256").update(readFileSync(p)).digest("hex");
const inventory=()=>readdirSync(path.join(dir,".git"),{recursive:true}).sort().filter(n=>lstatSync(path.join(dir,".git",n)).isFile()).map(n=>[n,hash(path.join(dir,".git",n))]);
try{
 git("init","-qb","main");git("config","user.name","Fixture");git("config","user.email","fixture@example.invalid");
 write("base\n");writeFileSync(path.join(dir,".gitattributes"),"sample.txt merge=fixture\n");git("add",".");git("commit","-qm","base");
 const base=git("rev-parse","HEAD");
 git("checkout","-qb","target");write("target\n");git("commit","-qam","target");const target=git("rev-parse","HEAD");
 git("checkout","-q","main");write("head\n");git("commit","-qam","head");const head=git("rev-parse","HEAD");
 const sentinel=path.join(parent,"driver-invoked"),driver=path.join(parent,"driver.sh");
 writeFileSync(driver,'#!/bin/sh\nprintf invoked > "'+sentinel+'"\nexit 0\n',{mode:0o700});
 git("config","merge.fixture.driver",driver);
 // Positive control in disposable source repository only.
 git("merge-tree","--write-tree",head,target);assert.equal(readFileSync(sentinel,"utf8"),"invoked");rmSync(sentinel);
 const before=inventory();
 const conflict=await inspectReadOnlyMerge(policy,dir,target);
 assert.equal(conflict.status,"MERGE_CONFLICT");assert.equal(conflict.head,head);assert.equal(conflict.target,target);assert.equal(conflict.executionAuthorized,false);assert.equal(conflict.sourceConfigUsed,false);assert.equal(conflict.temporaryTree,true);
 assert.equal(existsSync(sentinel),false);assert.deepEqual(inventory(),before);
 assert.equal(git("rev-parse","HEAD"),head);assert.equal(readFileSync(path.join(dir,"sample.txt"),"utf8"),"head\n");
 await assert.rejects(inspectReadOnlyMerge(policy,dir,"main;invalid"),/SHA_REQUIRED/);
 await assert.rejects(inspectReadOnlyMerge(policy,dir,"0".repeat(40)),/COMMIT_UNAVAILABLE/);
 await assert.rejects(inspectReadOnlyMerge({allowedRoots:[path.join(parent,"unrelated")],workspaceRoot:parent},dir,target),/outside the allowed roots/);
 const alternate=path.join(dir,".git","objects","info","alternates");writeFileSync(alternate,path.join(parent,"missing")+"\n");
 try{await assert.rejects(inspectReadOnlyMerge(policy,dir,target),/EXTERNAL_OBJECT_LAYOUT_UNSUPPORTED/);}finally{rmSync(alternate);}
 git("checkout","-qb","independent",base);writeFileSync(path.join(dir,"independent.txt"),"new\n");git("add","independent.txt");git("commit","-qm","independent");
 const independent=git("rev-parse","HEAD");git("checkout","-q","main");
 writeFileSync(path.join(dir,"dirty.txt"),"preserve\n");
 const after=inventory();const clean=await inspectReadOnlyMerge(policy,dir,independent);assert.equal(clean.status,"MERGE_CLEAN");
 assert.deepEqual(inventory(),after);assert.equal(readFileSync(path.join(dir,"dirty.txt"),"utf8"),"preserve\n");
 const status=await getWorkspaceStatus(policy,dir,target);
 assert.equal(status.merge_review.status,"MERGE_CONFLICT");assert.equal(status.status_scan_performed,false);assert.equal(status.branch,"main");assert.deepEqual(inventory(),after);
 const registered=new Map();registerWorkspaceStatusTool({registerTool:(name,config,handler)=>registered.set(name,{config,handler})},policy,{});
 const entry=registered.get("read_.repo.workspace.status");
 assert.equal(entry.config.inputSchema.safeParse({workspacePath:dir,mergeWithSha:target}).success,true);
 const invalid=JSON.parse((await entry.handler({workspacePath:dir,evidenceNonce:"a".repeat(64),mergeWithSha:target})).content[0].text);
 assert.equal(invalid.status,"GIT_OBSERVATION_MODE_CONFLICT");
 assert.equal(existsSync(sentinel),false);
 console.log("ISOLATED_MERGE_REVIEW_PASS clean/conflict, custom driver positive control and isolation, source hashes unchanged, invalid SHA, alternate denial, dirty preservation, observation mode exclusion");
}finally{rmSync(parent,{recursive:true,force:true});}
