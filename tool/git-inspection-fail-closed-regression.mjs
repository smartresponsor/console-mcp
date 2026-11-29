import assert from 'node:assert/strict';
import {mkdtemp,mkdir,rm,writeFile,readFile,copyFile,link,symlink} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync,spawnSync} from 'node:child_process';
import {buildGitBranchStatus,registerGitInspectionTools} from '../dist/tool/git-inspection.js';
import {nativeGitArguments} from '../dist/Infrastructure/Process/GitOwnershipContract.js';
import {resolveCommandExecutable} from '../dist/Infrastructure/Process/ProcessRuntime.js';

const temp=await mkdtemp(path.join(tmpdir(),'git-inspection-regression-'));
const repo=path.join(temp,'repo');
const keys=['PATH','GIT_EXECUTABLE','CONSOLE_MCP_GIT_EXECUTABLE','GIT_CONFIG_GLOBAL'];
const saved=Object.fromEntries(keys.map(k=>[k,process.env[k]]));
const win=process.platform==='win32';
const realGit=execFileSync(win?'where.exe':'which',[win?'git.exe':'git'],{encoding:'utf8'}).trim().split(/\r?\n/)[0];
assert.ok(path.isAbsolute(realGit));
const policy={workspaceRoot:temp,allowedRoots:[temp]};
const handlers=new Map();
registerGitInspectionTools({registerTool:(name,_config,fn)=>handlers.set(name,fn)},policy,{});
const call=async(name,args)=>JSON.parse((await handlers.get(name)(args)).content[0].text);
let bin;
const modes=['status','missing-upstream','upstream','ownership','pass'];
const fixtureFor=mode=>path.join(bin,win?'git-fixture-'+mode+'.exe':'git-fixture-'+mode);
function select(mode){process.env.CONSOLE_MCP_GIT_EXECUTABLE=fixtureFor(mode);}
function git(cwd,...args){return execFileSync(realGit,['-c','core.hooksPath='+path.join(temp,'hooks-disabled'),'-c','commit.gpgsign=false',...args],{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
function assertNoGrant(cwd,args){assert.ok(!nativeGitArguments(cwd,args).some(v=>/^safe\.directory=.+/i.test(v)),'positive trust grant forbidden');}
try{
 delete process.env.CONSOLE_MCP_GIT_EXECUTABLE;
 delete process.env.GIT_EXECUTABLE;
 process.env.GIT_CONFIG_GLOBAL=path.join(temp,'private.gitconfig');
 await mkdir(repo);
 let result=await buildGitBranchStatus(policy,repo);
 assert.equal(result.ok,false);assert.equal(result.status,'GIT_STATUS_UNAVAILABLE');
 assert.equal(result.isDirty,null);assert.equal(result.dirtyCount,null);
 assert.ok(result.failures.length>0&&result.failures.every(f=>f.exitCode===128&&/fatal:/i.test(f.stderr)),JSON.stringify(result.failures));
 git(repo,'init','-b','fix/test');
 git(repo,'-c','user.name=Regression','-c','user.email=regression@example.invalid','commit','--allow-empty','-m','fixture');
 result=await buildGitBranchStatus(policy,repo);
 assert.equal(result.ok,true);assert.equal(result.isDirty,false);
 await writeFile(path.join(repo,'untracked.txt'),'fixture\n');
 assert.equal((await buildGitBranchStatus(policy,repo)).isDirty,true);
 bin=path.join(temp,'bin');await mkdir(bin);
 if(win){
  execFileSync('dotnet',['publish',path.join(import.meta.dirname,'git-fixture','GitFixture.csproj'),'-c','Release','-o',bin,'--nologo'],{stdio:'pipe',timeout:90000});
  for(const mode of modes)await copyFile(path.join(bin,'git-fixture.exe'),fixtureFor(mode));
 }else{
  for(const mode of modes){
   const script=`#!/bin/sh
for arg in "$@"; do
 case "$arg" in safe.directory=?*) echo FIXTURE_TRUST_GRANT_FORBIDDEN >&2; exit 96;; esac
done
while [ "$1" = --no-optional-locks ] || [ "$1" = -c ]; do
 if [ "$1" = -c ]; then shift 2; else shift; fi
done
if [ "$1" = push ]; then echo FIXTURE_PUSH_FORBIDDEN >&2; exit 99; fi
case '${mode}' in
status) if [ "$1" = status ]; then echo 'status inspection denied' >&2; exit 37; fi;;
missing-upstream) if [ "$1" = rev-parse ] && [ "$2" = --abbrev-ref ]; then echo "fatal: upstream branch 'refs/heads/fix/test' not stored as a remote-tracking branch" >&2; exit 128; fi;;
upstream) if [ "$1" = rev-parse ] && [ "$2" = --abbrev-ref ]; then echo 'upstream inspection failed' >&2; exit 38; fi;;
ownership) echo 'fatal: detected dubious ownership in repository' >&2; exit 128;;
esac
exec "$GIT_EXECUTABLE" -c safe.directory= "$@"
`;
   await writeFile(fixtureFor(mode),script,{mode:0o700});
  }
 }
 process.env.GIT_EXECUTABLE=realGit;
 select('status');
 result=await buildGitBranchStatus(policy,repo);
 assert.equal(result.ok,false);assert.equal(result.isDirty,null);
 assert.ok(result.failures.some(f=>f.exitCode===37&&f.stderr.includes('status inspection denied')));
 const sync=await call('read_.repo.git.sync.plan',{workspacePath:repo});
 assert.equal(sync.ok,false);assert.equal(sync.status,'GIT_STATUS_UNAVAILABLE');assert.notEqual(sync.nextAction,'already_synced');
 const push=await call('write.repo.git.push.current.set.upstream',{workspacePath:repo,confirmPush:true});
 assert.equal(push.ok,false);assert.ok(push.blocks.includes('git_status_unavailable'));
 select('missing-upstream');
 result=await buildGitBranchStatus(policy,repo);
 assert.equal(result.ok,true);assert.equal(result.upstream,null);assert.equal(result.ahead,null);assert.equal(result.behind,null);
 select('upstream');
 result=await buildGitBranchStatus(policy,repo);
 assert.equal(result.ok,false);assert.ok(result.failures.some(f=>f.inspection==='upstream'&&f.exitCode===38));
 select('ownership');
 result=await buildGitBranchStatus(policy,repo);
 assert.equal(result.status,'GIT_OWNERSHIP_UNSAFE');assert.equal(result.ok,false);assert.equal(result.statusPorcelain,null);
 delete process.env.CONSOLE_MCP_GIT_EXECUTABLE;delete process.env.GIT_EXECUTABLE;
 process.env.PATH=path.join(temp,'nonexistent');
 result=await buildGitBranchStatus(policy,repo);
 if(win&&path.isAbsolute(resolveCommandExecutable('git'))){assert.equal(result.ok,true,'installed fallback Git must remain usable');}
 else{assert.equal(result.ok,false);assert.equal(result.status,'GIT_STATUS_UNAVAILABLE');assert.ok(result.failures.every(f=>f.exitCode===null));}
 if(saved.PATH===undefined)delete process.env.PATH;else process.env.PATH=saved.PATH;
 process.env.GIT_EXECUTABLE=realGit;
 const linked=path.join(temp,'linked');git(repo,'worktree','add','--detach',linked,'HEAD');
 select('pass');
 assert.equal((await call('read_.repo.git.diff',{workspacePath:linked})).ok,true);
 assert.equal((await buildGitBranchStatus(policy,linked)).ok,true);
 const file=path.join(linked,'.git'),gitdir=path.resolve(linked,(await readFile(file,'utf8')).trim().slice('gitdir: '.length));
 const backlink=path.join(gitdir,'gitdir');
 const copied=path.join(temp,'copied');await mkdir(copied);await copyFile(file,path.join(copied,'.git'));
 // Same-UID copied metadata need not be rejected by Git itself. The invariant
 // is that Console adds no ownership exception and preserves native denial.
 async function check(cwd){
  assertNoGrant(cwd,['diff']);assertNoGrant(cwd,['status','--porcelain=v1']);
  const native=spawnSync(realGit,['-c','safe.directory=','diff'],{cwd,encoding:'utf8',timeout:10000});
  assert.ok(native.status!==null,'native probe must complete');
  const response=await call('read_.repo.git.diff',{workspacePath:cwd});
  assert.equal(response.ok,native.status===0,'Console must preserve native Git result');
  select('ownership');const denied=await buildGitBranchStatus(policy,cwd);
  assert.equal(denied.ok,false);assert.equal(denied.status,'GIT_OWNERSHIP_UNSAFE');select('pass');
 }
 await check(linked);await check(copied);
 const hard=path.join(temp,'hard');await mkdir(hard);await link(file,path.join(hard,'.git'));
 await check(linked);await check(hard);await rm(path.join(hard,'.git'));
 if(!win){
  const symbolic=path.join(temp,'symbolic');await mkdir(symbolic);await symlink(file,path.join(symbolic,'.git'));await check(symbolic);
 }
 const alias=path.join(gitdir,'gitdir-alias');
 await link(backlink,alias);await check(linked);await rm(alias);
 if(!win){
  const contents=await readFile(backlink);await rm(backlink);await writeFile(alias,contents);await symlink(alias,backlink);
  try{await check(linked);}finally{await rm(backlink);await rm(alias);await writeFile(backlink,contents);}
 }
 git(repo,'worktree','remove','--force',linked);
 const trust=spawnSync(realGit,['config','--global','--get-all','safe.directory'],{cwd:repo,encoding:'utf8'});
 assert.equal(trust.status,1,'private global config must not acquire trust');
 console.log('GIT_INSPECTION_FAIL_CLOSED_PASS native result parity, configured fixture denial, no positive trust, linked/copy/hardlink/backlink and platform-specific symlink cases');
}finally{
 for(const key of keys){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}
 await rm(temp,{recursive:true,force:true});
}
