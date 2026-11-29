import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,symlinkSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {isGitOperationInProgress} from '../dist/tool/git-inspection.js';
const temp=mkdtempSync(path.join(tmpdir(),'git-marker-proof-'));
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('GIT_')));
Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'});
const git=(cwd,...args)=>execFileSync('git',['-c','core.hooksPath='+ (process.platform==='win32'?'NUL':'/dev/null'),'-c','commit.gpgsign=false','-C',cwd,...args],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const priorExecutable=process.env.CONSOLE_MCP_GIT_EXECUTABLE;
const priorGitDir=process.env.GIT_DIR;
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
 const mainMarker=path.resolve(repo,git(repo,'rev-parse','--git-path','MERGE_HEAD'));
 const linkedMarker=path.resolve(linked,git(linked,'rev-parse','--git-path','MERGE_HEAD'));
 writeFileSync(mainMarker,'fixture');
 assert.equal(isGitOperationInProgress(linked,['MERGE_HEAD']),false);
 rmSync(mainMarker);
 writeFileSync(linkedMarker,'fixture');
 assert.equal(isGitOperationInProgress(repo,['MERGE_HEAD']),false);
 process.env.GIT_DIR=path.dirname(linkedMarker);
 assert.equal(isGitOperationInProgress(repo,['MERGE_HEAD']),false,'inherited GIT_DIR must not redirect operation probe');
 rmSync(linkedMarker);
 if(priorGitDir===undefined)delete process.env.GIT_DIR;else process.env.GIT_DIR=priorGitDir;
 assert.throws(()=>isGitOperationInProgress(repo,['../HEAD']),/GIT_OPERATION_STATE_UNVERIFIABLE/);
 const rebase=path.resolve(linked,git(linked,'rev-parse','--git-path','rebase-merge'));
 mkdirSync(rebase);assert.equal(isGitOperationInProgress(linked,['rebase-merge']),true);rmSync(rebase,{recursive:true});
 writeFileSync(rebase,'invalid');assert.throws(()=>isGitOperationInProgress(linked,['rebase-merge']),/GIT_OPERATION_STATE_UNVERIFIABLE/);rmSync(rebase);
 if(process.platform==='linux'){
  const fake=path.join(temp,'git-deny'),log=path.join(temp,'probe.log');
  writeFileSync(fake,'#!/bin/sh\nprintf "%s\\n" "$@" > '+JSON.stringify(log)+'\nexit 37\n',{mode:0o700});
  process.env.CONSOLE_MCP_GIT_EXECUTABLE=fake;
  assert.throws(()=>isGitOperationInProgress(repo,['MERGE_HEAD']),/GIT_OPERATION_STATE_UNVERIFIABLE/);
  const actual=readFileSync(log,'utf8');
  assert.match(actual,/--absolute-git-dir/);
  assert.doesNotMatch(actual,/safe\.directory=.+/);
 }
 console.log('GIT_MARKER_REGRESSION_PASS actual linked isolation, absence, symlink/type rejection, configured executable denial, inherited Git env isolation');
}finally{
 if(priorExecutable===undefined)delete process.env.CONSOLE_MCP_GIT_EXECUTABLE;else process.env.CONSOLE_MCP_GIT_EXECUTABLE=priorExecutable;
 if(priorGitDir===undefined)delete process.env.GIT_DIR;else process.env.GIT_DIR=priorGitDir;
 rmSync(temp,{recursive:true,force:true});
}
