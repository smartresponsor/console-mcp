import assert from 'node:assert/strict';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {nativeGitArguments} from '../dist/Infrastructure/Process/GitOwnershipContract.js';
import {getWorkspaceStatus} from '../dist/tool/workspace-status.js';
if(process.platform!=='linux'){console.log('Linux native fsmonitor fixture skipped');process.exit(0);}
const root=await mkdtemp(path.join(tmpdir(),'git-status-fsmonitor-'));
const git=(...args)=>execFileSync('git',['-C',root,...args],{encoding:'utf8',stdio:['ignore','pipe','pipe']});
try{
 git('init','-b','fixture');
 git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','--allow-empty','-m','fixture');
 const hook=path.join(root,'fsmonitor.sh'),sentinel=path.join(root,'hook-executed');
 await writeFile(hook,'#!/bin/sh\nprintf invoked > "'+sentinel+'"\nexit 0\n',{mode:0o700});
 git('config','core.fsmonitor',hook);
 git('status','--short');
 assert.equal(await readFile(sentinel,'utf8'),'invoked','positive control must execute configured fsmonitor');
 await rm(sentinel);
 const index=path.join(root,'.git','index');const before=await readFile(index);const stamp=(await stat(index)).mtimeMs;
 const p={workspaceRoot:path.join(root,'unrelated'),allowedRoots:[root],maxStatusLines:10};
 const result=await getWorkspaceStatus(p,root);
 assert.equal(result.branch,'fixture',JSON.stringify(result));
 await assert.rejects(()=>stat(sentinel),{code:'ENOENT'});
 assert.deepEqual(await readFile(index),before);assert.equal((await stat(index)).mtimeMs,stamp);
 assert.ok(nativeGitArguments(root,['status','--short']).includes('core.fsmonitor=false'));
 assert.ok(!nativeGitArguments(root,['status']).some(x=>x.startsWith('safe.directory=')));
 console.log('GIT_STATUS_FSMONITOR_NATIVE_PASS positive control, no hook, unchanged index and no trust grant');
}finally{await rm(root,{recursive:true,force:true});}
