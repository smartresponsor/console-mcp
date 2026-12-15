import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync, symlinkSync, linkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { resolveCheckDefinition, executeNamedCheck, registerRunCheckTool } from '../dist/tool/run-check.js';

const root=realpathSync(mkdtempSync(path.join(tmpdir(),'scanner-binding-')));
const previous={...process.env};
try {
  const runtime=path.join(root,'runtime'),workspace=path.join(root,'workspace'),repo=path.join(workspace,'repo'),bin=path.join(root,'bin');
  for(const dir of [runtime,workspace,repo,bin,path.join(runtime,'tool'),path.join(repo,'tool')])mkdirSync(dir);
  const single='tool/security-scan.ps1',fleet='tool/security-scan-fleet.ps1',checks=JSON.parse(readFileSync('policy/allowed-check.json','utf8'));
  const sources={[single]:readFileSync(single),[fleet]:readFileSync(fleet)};
  for(const [file,data] of Object.entries(sources)){
    writeFileSync(path.join(runtime,file),data);
    // A target-controlled script must not be executed, even if it exits zero.
    writeFileSync(path.join(repo,file),"Write-Output 'TARGET_SCRIPT_EXECUTED'; exit 0\n");
  }
  const policy={allowedRoots:[workspace],workspaceRoot:workspace,transcriptDir:path.join(root,'transcripts'),allowedChecks:checks};
  const resolve=(name,base=runtime,target=repo,p=policy)=>resolveCheckDefinition(p,base,target,name);
  const staticName='security_static_scan',fleetName='security_fleet_scan';
  const a=await resolve(staticName),b=await resolve(fleetName,runtime,workspace);
  assert.deepEqual(a.args.slice(-3),[path.join(runtime,single),'-Repository',repo]);
  assert.deepEqual(b.args.slice(-3),[path.join(runtime,fleet),'-Root',workspace]);
  assert.equal(a.timeoutMs,600000);assert.equal(b.timeoutMs,1800000);
  for(const [name,file] of [[staticName,single],[fleetName,fleet]]){
    assert.equal(checks.checks[name].runtimeAssetSha256[file],createHash('sha256').update(sources[file]).digest('hex'));
  }
  assert.deepEqual(await resolve('composer_validate'),checks.checks.composer_validate);
  const invalid=structuredClone(policy);
  delete invalid.allowedChecks.checks[staticName];
  writeFileSync(path.join(repo,'composer.json'),JSON.stringify({scripts:{[staticName]:'exit 0'}}));
  await assert.rejects(resolve(staticName,runtime,repo,invalid),/SCANNER_RUNTIME_POLICY_INVALID/);
  for(const alter of [
    p=>delete p.allowedChecks.checks[staticName].runtimeAssetSha256,
    p=>p.allowedChecks.checks[staticName].runtimeAssetSha256[single]='0'.repeat(64),
    p=>p.allowedChecks.checks[staticName].args.push('-NoHistory'),
    p=>p.allowedChecks.checks[staticName].command='sh',
    p=>p.allowedChecks.checks[fleetName].runtimeAssetSha256['tool/other.ps1']='0'.repeat(64),
  ]){
    const changed=structuredClone(policy);alter(changed);
    await assert.rejects(async()=>{
      await resolve(staticName,runtime,repo,changed);
      await resolve(fleetName,runtime,repo,changed);
    },/SCANNER_RUNTIME_(?:POLICY_INVALID|ASSET_DRIFT)/);
  }
  await assert.rejects(resolve(staticName,'relative'),/SCANNER_RUNTIME_ROOT_INVALID/);
  await assert.rejects(executeNamedCheck(policy,runtime,root,staticName),/outside the allowed roots/);
  writeFileSync(path.join(runtime,single),'drift');
  await assert.rejects(resolve(staticName),/SCANNER_RUNTIME_ASSET_DRIFT/);
  await assert.rejects(resolve(fleetName),/SCANNER_RUNTIME_ASSET_DRIFT/);
  writeFileSync(path.join(runtime,single),sources[single]);
  rmSync(path.join(runtime,fleet));
  await assert.rejects(resolve(fleetName),/ENOENT/);
  if(process.platform==='linux'){
    const external=path.join(root,'external.ps1');writeFileSync(external,sources[fleet]);
    symlinkSync(external,path.join(runtime,fleet));
    await assert.rejects(resolve(fleetName),/SCANNER_RUNTIME_ASSET_UNSAFE/);
    rmSync(path.join(runtime,fleet));
    linkSync(external,path.join(runtime,fleet));
    await assert.rejects(resolve(fleetName),/SCANNER_RUNTIME_ASSET_UNSAFE/);
    rmSync(path.join(runtime,fleet));
  }
  writeFileSync(path.join(runtime,fleet),sources[fleet]);
  if(process.platform==='linux'){
    const git=(...args)=>{const r=spawnSync('git',args,{cwd:repo,encoding:'utf8'});assert.equal(r.status,0,r.stderr);};
    git('init','-q');git('-c','user.name=Fixture','-c','user.email=fixture@invalid.example','-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','--allow-empty','-qm','fixture');
    git('remote','add','origin','https://github.com/smartresponsor/scanner-fixture.git');
    writeFileSync(path.join(bin,'gitleaks'),'#!/bin/sh\nprintf "%s\\n" "INF 1 commits scanned"\n',{mode:0o700});
    writeFileSync(path.join(bin,'semgrep'),'#!/bin/sh\nprintf "%s\\n" \'{"results":[],"errors":[],"paths":{"scanned":["fixture.py"]}}\'\n',{mode:0o700});
    process.env.PATH=bin+path.delimiter+previous.PATH;
    process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION='disabled';
    delete process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
    const one=await executeNamedCheck(policy,runtime,repo,staticName);
    assert.equal(one.status,'PASS',JSON.stringify(one));
    assert.equal(JSON.parse(one.stdout).repository,repo);
    assert.ok(!one.stdout.includes('TARGET_SCRIPT_EXECUTED'));
    const many=await executeNamedCheck(policy,runtime,workspace,fleetName);
    assert.equal(many.status,'PASS',JSON.stringify(many));
    assert.equal(JSON.parse(many.stdout).repository_count,1);
    assert.equal(JSON.parse(many.stdout).root,workspace);
    assert.ok(!many.stdout.includes('TARGET_SCRIPT_EXECUTED'));
    process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION='required';
    await assert.rejects(executeNamedCheck(policy,runtime,repo,staticName),/DEPLOYMENT_PRODUCER_NOT_ADMITTED/);
    // The actual registered async entrypoint must resolve the same assets
    // and reject drift before dispatching a worker or touching the target.
    const handlers=new Map();
    registerRunCheckTool({registerTool(name,_config,handler){handlers.set(name,handler);}},policy,runtime,{mode:'none'});
    writeFileSync(path.join(runtime,single),'drift');
    await assert.rejects(handlers.get('write.repo.gate.check.start')({workspacePath:repo,checkName:staticName}),/SCANNER_RUNTIME_ASSET_DRIFT/);
    await assert.rejects(handlers.get('write.repo.gate.check.start')({workspacePath:repo,checkName:fleetName}),/SCANNER_RUNTIME_ASSET_DRIFT/);
  }
  console.log('SCANNER_RUNTIME_BINDING_PASS (fixed source, explicit scope, pinned child, deny drift, no target execution)');
} finally {
  for(const name of Object.keys(process.env))if(!(name in previous))delete process.env[name];
  Object.assign(process.env,previous);
  rmSync(root,{recursive:true,force:true});
}
