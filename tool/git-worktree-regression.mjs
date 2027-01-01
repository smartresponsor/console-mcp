import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile, readFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { createGitWorktree, removeGitWorktree, inspectCreatedWorktreeOwnership } from "../dist/tool/git-worktree.js";

test("guarded worktree creation preserves source branch and dirty files", async () => {
 const fixture=await mkdtemp(path.join(tmpdir(),"console-worktree-"));
 const source=path.join(fixture,"repository");
 const policy={workspaceRoot:path.join(fixture,"workspace-root"),allowedRoots:[fixture]};
 const git=(args)=>execFileSync("git",args,{cwd:source,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
 try{
  await mkdir(source);
  git(["init","-b","master"]);
  git(["config","user.name","Fixture"]);
  git(["config","user.email","fixture@example.test"]);
  await writeFile(path.join(source,"tracked.txt"),"tracked\n");
  // Seed this disposable fixture without inheriting host commit hooks.
  git(["add","tracked.txt"]);
  const fixtureCommit=git(["-c","commit.gpgsign=false","commit-tree",git(["write-tree"]),"-m","fixture"]);
  git(["update-ref","HEAD",fixtureCommit]);
  const sourceText=await readFile(new URL("../src/tool/git-worktree.ts",import.meta.url),"utf8");
  assert.doesNotMatch(sourceText,/safe\.directory|--global|--system/);
  const trustSnapshot=()=>["--local","--global"].map(scope=>{
   const q=spawnSync("git",["config",scope,"--get-all","safe.directory"],{cwd:source,encoding:"utf8"});
   assert.ok(q.status===0||q.status===1,"Git config read must not swallow errors");
   return {scope,status:q.status,stdout:q.stdout};
  });
  const trustBefore=trustSnapshot();
  const sha=git(["rev-parse","HEAD"]);
  await writeFile(path.join(source,"untracked.txt"),"preserve\n");
  const input={workspacePath:source,worktreePath:".worktrees/isolation-test",branchName:"feature/isolation-test",startPoint:"HEAD"};
  const preview=await createGitWorktree(policy,{...input,confirmCreate:false});
  assert.equal(preview.status,"CONFIRM_GIT_WORKTREE_CREATE_REQUIRED");
  const output=await createGitWorktree(policy,{...input,confirmCreate:true});
  assert.equal(output.ok,true,JSON.stringify(output));
  assert.equal(output.actualHead,sha);
  assert.equal(output.destinationOwnership.ok,true);
  if(process.platform!=="win32")assert.equal(output.destinationOwnership.verified,true);
  assert.equal(git(["branch","--show-current"]),"master");
  assert.equal(git(["rev-parse","HEAD"]),sha);
  assert.match(git(["status","--porcelain=v1"]),/untracked\.txt/);
  const destination=path.join(fixture,".worktrees","isolation-test");
  const removal = {workspacePath:source,worktreePath:input.worktreePath,confirmRemove:true};
  if (process.platform === "win32") {
   assert.ok(git(["worktree","list","--porcelain"]).split(/\r?\n/).includes(
    `worktree ${destination.replaceAll(path.sep,"/")}`
   ));
  }
  const unrelated = path.join(fixture,".worktrees","isolation-test-other");
  await mkdir(unrelated);
  const other = await removeGitWorktree(policy,{...removal,worktreePath:".worktrees/isolation-test-other"});
  assert.equal(other.status,"GIT_WORKTREE_NOT_REGISTERED_OR_LOCKED");
  const alias = path.join(fixture,".worktrees","alias");
  await symlink(destination,alias,"junction");
  const linked = await removeGitWorktree(policy,{...removal,worktreePath:".worktrees/alias"});
  assert.equal(linked.status,"GIT_WORKTREE_SYMLINK_REJECTED");
  git(["worktree","lock",destination]);
  const locked = await removeGitWorktree(policy,removal);
  assert.equal(locked.status,"GIT_WORKTREE_NOT_REGISTERED_OR_LOCKED");
  git(["worktree","unlock",destination]);
  await writeFile(path.join(destination,"temporary.txt"),"untracked");
  const refused=await removeGitWorktree(policy,{workspacePath:source,worktreePath:".worktrees/isolation-test",confirmRemove:true});
  assert.equal(refused.status,"GIT_WORKTREE_DIRTY");
  await rm(path.join(destination,"temporary.txt"));
  const plan=await removeGitWorktree(policy,{workspacePath:source,worktreePath:".worktrees/isolation-test",confirmRemove:false});
  assert.equal(plan.status,"CONFIRM_GIT_WORKTREE_REMOVE_REQUIRED");
  const removed=await removeGitWorktree(policy,{workspacePath:source,worktreePath:".worktrees/isolation-test",confirmRemove:true});
  assert.equal(removed.status,"GIT_WORKTREE_REMOVED");
  assert.equal(git(["branch","--show-current"]),"master");
  assert.match(git(["branch","--list","feature/isolation-test"]),/feature\/isolation-test/);
  assert.deepEqual(trustSnapshot(),trustBefore,"worktree lifecycle must not persist trust");
 }finally{await rm(fixture,{recursive:true,force:true});}
});

test("created worktree ownership is verified against the executing identity", async () => {
 const fixture = await mkdtemp(path.join(tmpdir(), "console-worktree-owner-"));
 try {
  const result = inspectCreatedWorktreeOwnership(fixture);
  assert.equal(result.ok, true);
  assert.equal(result.verified,process.platform!=="win32"&&typeof process.geteuid==="function");
  if (typeof process.geteuid === "function" && process.platform !== "win32") {
   assert.equal(result.ownerUid, process.geteuid());
   assert.equal(result.executorUid, process.geteuid());
  }
 } finally {
  await rm(fixture, {recursive:true, force:true});
 }
});

test("Gold rejects inherited registration ACL before creating refs or worktree", {
 skip: process.env.CONSOLE_GOLD_OWNER_WORKTREE_TEST !== "1"
}, async () => {
 const { chmod, lstat } = await import("node:fs/promises");
 const { ownerWorkspaceRoot } = await import("../dist/Infrastructure/Process/GitOwnershipContract.js");
 const { assertOwnerRepositoryMutationRoot } = await import("../dist/Infrastructure/Process/RepositoryMutationContract.js");
 const SMARTRESPONSE_ROOT=ownerWorkspaceRoot();
 const fixture = await mkdtemp(path.join(SMARTRESPONSE_ROOT, "mcp", ".worktrees", "owner-acl-regression-"));
 const source = path.join(fixture, "source");
 const registry = path.join(source, ".git", "worktrees");
 const destination = path.join(fixture, ".worktrees", "acl-test");
 const git = (...args) => execFileSync("git", args, {cwd:source,encoding:"utf8",stdio:["ignore","pipe","pipe"]}).trim();
 const acl = (...args) => execFileSync("/usr/bin/setfacl",args);
 const policy = {workspaceRoot:SMARTRESPONSE_ROOT, allowedRoots:[SMARTRESPONSE_ROOT]};
 const input = {workspacePath:source, worktreePath:".worktrees/acl-test",
   branchName:"fixture/acl-test", startPoint:"HEAD", confirmCreate:true};
 try {
  acl("-b","-k","--",fixture);
  await chmod(fixture,0o2750);
  await mkdir(source,{mode:0o2750});
  git("init","-b","master");
  git("config","core.sharedRepository","0");
  git("config","user.name","Fixture");
  git("config","user.email","fixture@example.test");
  await chmod(path.join(source,".git"),0o2700);
  await writeFile(path.join(source,"seed.txt"),"seed\n");
  git("add","seed.txt");
  git("update-ref","HEAD",git("commit-tree",git("write-tree"),"-m","seed"));
  const before=git("show-ref");
  const registered=git("worktree","list","--porcelain");
  await mkdir(registry,{mode:0o2700});
  acl("-m","d:u::rwx,d:g::rwx,d:o::---","--",registry);
  await assert.rejects(createGitWorktree(policy,input),/GIT_MUTATION_DEFAULT_ACL_UNSAFE/);
  assert.equal(git("show-ref"),before);
  assert.equal(git("worktree","list","--porcelain"),registered);
  await assert.rejects(lstat(destination),{code:"ENOENT"});
  acl("-k","--",registry);
  const result=await createGitWorktree(policy,input);
  assert.equal(result.status,"GIT_WORKTREE_CREATED",JSON.stringify(result));
  assert.equal(assertOwnerRepositoryMutationRoot(destination),true);
  assert.equal(git("branch","--show-current"),"master");
 } finally { await rm(fixture,{recursive:true,force:true}); }
});
