import assert from "node:assert/strict";
import fs from "node:fs";
import { mkdtemp, mkdir, rm, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { addGuardedGitRemote, gitRemoteAddInput } from "../dist/tool/infrastructure-rc-git-remote-draft.js";

const fixture = await mkdtemp(path.join(tmpdir(), "git-remote-policy-"));
try {
  const workspace = path.join(fixture, "disposable");
  await mkdir(workspace);
  const git = args => execFileSync("git", args, {cwd:workspace,encoding:"utf8"}).trim();
  git(["init"]);
  const repository = "authorized/example";
  const policy = {workspaceRoot:fixture,allowedRoots:[fixture],repositoryRemotes:{disposable:repository}};
  const input = {workspacePath:workspace,repository,confirmAdd:true};
  const run = patch => addGuardedGitRemote(policy,{...input,...patch});
  assert.equal((await run({repository:"another/example"})).status,"GIT_REMOTE_DESTINATION_NOT_AUTHORIZED");
  for (const identity of ["https://github.com/authorized/example","authorized/example;sh","user@github.com/example","file:///tmp/repo"]) {
    assert.equal(gitRemoteAddInput.safeParse({...input,repository:identity}).success,false);
  }
  const alias = path.join(fixture,"alias");
  await symlink(workspace,alias,"junction");
  assert.equal((await run({workspacePath:alias})).status,"GIT_REPOSITORY_PATH_UNSAFE");
  assert.equal((await run({confirmAdd:false})).status,"CONFIRMATION_REQUIRED");
  assert.equal(git(["remote"]),"");
  git(["config","url.file:///tmp/rewrite.pushInsteadOf","https://github.com/"]);
  assert.equal((await run({})).status,"GIT_REMOTE_DESTINATION_REWRITTEN");
  assert.equal(git(["remote"]),"");
  git(["config","--unset","url.file:///tmp/rewrite.pushInsteadOf"]);
  const results = await Promise.all([run({}),run({})]);
  assert.deepEqual(results.map(result=>result.status),["REMOTE_ADDED","GIT_REMOTE_CONFIG_BUSY"]);
  assert.equal(git(["remote","get-url","--all","origin"]),"https://github.com/authorized/example.git");
  assert.equal((await run({})).status,"REMOTE_ALREADY_CONFIGURED");
  git(["remote","set-url","origin","https://github.com/other/example.git"]);
  assert.equal((await run({})).status,"REMOTE_ALREADY_EXISTS");
  assert.equal(git(["remote","get-url","origin"]),"https://github.com/other/example.git");
} finally {
  await rm(fixture,{recursive:true,force:true});
}

const registry=fs.readFileSync(new URL("../src/tool/git-inspection.ts",import.meta.url),"utf8");
const catalog=JSON.parse(fs.readFileSync(new URL("../policy/console-tool-catalog-write-repo.json",import.meta.url),"utf8"));
assert.ok(registry.includes("registerGitRemoteAddDraft(server, policy, authConfig)"));
const entry=catalog.tools.find(x=>x.canonicalName==="write.repo.git.remote.add");
assert.equal(entry?.risk,"write");
assert.equal(entry?.requiresBranchGuard,true);
assert.equal(entry?.requiresEvidence,true);
const admission=JSON.parse(fs.readFileSync(new URL("../policy/console-tool-admission.json",import.meta.url),"utf8"));
const row=admission.declarations.find(x=>x.name==="write.repo.git.remote.add");
assert.equal(row?.lifecycle,"admitted");
assert.equal(row?.source,"policy/console-tool-catalog-write-repo.json");
assert.equal(admission.declarations.filter(x=>x.name==="write.repo.git.remote.add").length,1);
console.log("RC git remote scope catalog and admission contract: PASS");
