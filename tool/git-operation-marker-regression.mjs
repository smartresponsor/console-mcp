import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {isGitOperationInProgress} from '../dist/tool/git-inspection.js';
const temp=mkdtempSync(path.join(tmpdir(),'git-marker-proof-'));
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_')));
Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'});
const git=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'),'-c','commit.gpgsign=false','-C',cwd,...args],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
try{
 const repo=path.join(temp,'repo');mkdirSync(repo);
 git(repo,'init','-b','fixture');
 git(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--allow-empty','-m','fixture');
 const linked=path.join(temp,'linked');git(repo,'worktree','add','--detach',linked,'HEAD');
 for(const cwd of [repo,linked]){
  const marker=path.resolve(cwd,git(cwd,'rev-parse','--git-path','MERGE_HEAD'));
  assert.equal(isGitOperationInProgress(cwd,['MERGE_HEAD']),false);
  writeFileSync(marker,'fixture');
  assert.equal(isGitOperationInProgress(cwd,['MERGE_HEAD']),true);
  rmSync(marker);
  assert.equal(isGitOperationInProgress(cwd,['MERGE_HEAD']),false);
  if(process.platform==='linux'){
   symlinkSync(path.join(temp,'missing'),marker);
   assert.throws(()=>isGitOperationInProgress(cwd,['MERGE_HEAD']),/GIT_OPERATION_STATE_UNVERIFIABLE/);
   rmSync(marker);
  }
 }
 assert.throws(()=>isGitOperationInProgress(path.join(temp,'nonexistent'),['MERGE_HEAD']),/GIT_OPERATION_STATE_UNVERIFIABLE/);
 console.log('GIT_MARKER_REGRESSION_PASS normal and linked markers, absence, missing repository and Linux symlink denial');
}finally{rmSync(temp,{recursive:true,force:true});}
