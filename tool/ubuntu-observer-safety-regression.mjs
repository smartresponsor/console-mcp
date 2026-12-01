import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
const root=process.cwd(), temp=await mkdtemp(path.join(tmpdir(),'observer-safety-'));
try {
 const bin=path.join(temp,'bin'), scripts=path.join(temp,'scripts'), log=path.join(temp,'calls');
 await mkdir(bin); await mkdir(scripts);
 const deployment=path.join(temp,'deployment');await mkdir(deployment,{mode:0o700});
 const lock=path.join(deployment,'lock');await writeFile(lock,'',{mode:0o600});
 for(const name of ['watchdog.sh','runtime-maintenance.sh']) await copyFile(path.join(root,'ops/ubuntu/script',name),path.join(scripts,name));
 // Only fixture copies receive an isolated root and test UID; production has no override.
 const watchdog=path.join(scripts,'watchdog.sh');
 await writeFile(watchdog,(await readFile(watchdog,'utf8')).replace('deployment_base=/opt/console-mcp-deploy','deployment_base='+JSON.stringify(deployment)).replace('uid=0','uid=os.getuid()'));
 const mock=async(name,body)=>writeFile(path.join(bin,name),'#!/bin/bash\n'+body,{mode:0o755});
 await mock('systemctl',`echo "systemctl $*" >> "$CALL_LOG"\nif [[ "$1" == show ]]; then if [[ "$*" == *ActiveState* ]]; then echo "$FIXTURE_STATE"; else echo success; fi; fi\n`);
 await mock('curl',`printf '%s' "$FIXTURE_HTTP"\n`);
 await mock('node',`echo "node $*" >> "$CALL_LOG"\nif [[ -e /proc/$$/fd/9 ]]; then echo 'deployment descriptor leaked' >> "$CALL_LOG"; exit 9; fi\n`);
 await mock('runuser',`shift 3; exec "$@"\n`);
 const env={...process.env,PATH:bin+':'+process.env.PATH,CALL_LOG:log,CONSOLE_MCP_ROOT:temp,CONSOLE_MCP_WATCHDOG_RETRY_DELAY_SECONDS:'0'};
 for(const [state,http,label] of [['inactive','000','ADMINISTRATIVELY_PAUSED'],['inactive','200','ADMINISTRATIVELY_PAUSED'],['failed','000','CRASHED'],['active','000','DEGRADED'],['active','200','HEALTHY']]) {
  for(const optIn of ['false','true']) {
   await writeFile(log,'');
   const r=spawnSync('bash',[path.join(scripts,'watchdog.sh')],{env:{...env,FIXTURE_STATE:state,FIXTURE_HTTP:http,CONSOLE_MCP_WATCHDOG_ALLOW_RESTARTS:optIn,CONSOLE_MCP_WATCHDOG_ALLOW_BROWSER_CLEANUP:'false'},encoding:'utf8'});
   assert.equal(r.status,0,r.stderr); assert.match(r.stderr,new RegExp('state='+label));
   const calls=await readFile(log,'utf8');
   assert.equal(calls.includes('systemctl restart'),state==='active'&&http==='000'&&optIn==='true');
   assert.doesNotMatch(calls,/engine-browser-target-reaper|plugin-settings-cleanup|engine-cli/);
   assert.match(calls,new RegExp('--mcp-state='+label));
   assert.match(calls,new RegExp('--mcp-ok='+(label==='HEALTHY')));
  }
 }
 // Real kernel lock and durable journal deny the entire watchdog invocation.
 const dangerous={...env,FIXTURE_STATE:'active',FIXTURE_HTTP:'000',CONSOLE_MCP_WATCHDOG_ALLOW_RESTARTS:'true',CONSOLE_MCP_WATCHDOG_ALLOW_BROWSER_CLEANUP:'true'};
 const assertDeferred=async (args,pattern,command='bash')=>{
   await writeFile(log,'');
   const r=spawnSync(command,args,{env:dangerous,encoding:'utf8'});
   assert.equal(r.status,0,r.stderr);assert.match(r.stdout,pattern);
   assert.equal(await readFile(log,'utf8'),'','no systemctl or maintenance effects');
 };
 await assertDeferred(['-x',lock,'bash',watchdog],/deployment lock busy/,'/usr/bin/flock');
 const registry=path.join(deployment,'registry.json'),journal=path.join(deployment,'transaction.json');
 const reg={candidate:'a'.repeat(40),rollback:'b'.repeat(40),sourceSHA:'a'.repeat(40)};
 await writeFile(registry,JSON.stringify(reg),{mode:0o600});
 await assertDeferred([watchdog],/journal requires reconciliation/);
 for(const raw of [JSON.stringify({...reg,phase:'pending'}),JSON.stringify({...reg,phase:'committed',candidate:'c'.repeat(40)}),'invalid JSON','{"phase":"committed","phase":"pending"}']){
   await writeFile(journal,raw,{mode:0o600});await assertDeferred([watchdog],/journal requires reconciliation/);
 }
 await writeFile(journal,JSON.stringify({...reg,phase:'committed'}),{mode:0o600});
 await writeFile(log,'');
 const resumed=spawnSync('bash',[watchdog],{env:{...dangerous,FIXTURE_HTTP:'200',CONSOLE_MCP_WATCHDOG_ALLOW_BROWSER_CLEANUP:'false'},encoding:'utf8'});
 assert.equal(resumed.status,0,resumed.stderr);assert.match(await readFile(log,'utf8'),/ubuntu-runtime-maintenance-cli/);
 const paired={...reg,browsingPair:{},checkpoint:'20261201T030000Z-'+'a'.repeat(32),checkpointManifestSha256:'d'.repeat(64)};
 await writeFile(registry,JSON.stringify(paired));
 await writeFile(journal,JSON.stringify({...reg,phase:'committed',binding:{checkpoint:paired.checkpoint,checkpointManifestSha256:'e'.repeat(64)}}));
 await assertDeferred([watchdog],/journal requires reconciliation/);
 await writeFile(journal,JSON.stringify({...reg,phase:'committed',binding:{checkpoint:paired.checkpoint,checkpointManifestSha256:paired.checkpointManifestSha256}}));
 await writeFile(log,'');
 const pairedResumed=spawnSync('bash',[watchdog],{env:{...dangerous,FIXTURE_HTTP:'200',CONSOLE_MCP_WATCHDOG_ALLOW_BROWSER_CLEANUP:'false'},encoding:'utf8'});
 assert.equal(pairedResumed.status,0,pairedResumed.stderr);
 const pairedCalls=await readFile(log,'utf8');assert.match(pairedCalls,/ubuntu-runtime-maintenance-cli/);assert.doesNotMatch(pairedCalls,/descriptor leaked/);
 await rm(registry);await rm(journal);await rm(lock);
 await assertDeferred([watchdog],/authority unavailable/);
 await writeFile(lock,'',{mode:0o600});
 // Shared lease rollout keeps observation and denies autonomous restarts.
 await writeFile(log,'');
 const guarded=spawnSync('bash',[path.join(scripts,'watchdog.sh')],{env:{...env,FIXTURE_STATE:'active',FIXTURE_HTTP:'000',CONSOLE_MCP_WATCHDOG_ALLOW_RESTARTS:'true',CONSOLE_MCP_WATCHDOG_ALLOW_BROWSER_CLEANUP:'false',CONSOLE_MCP_VISIBLE_OS_LEASES:'required'},encoding:'utf8'});
 assert.equal(guarded.status,0,guarded.stderr);
 assert.match(guarded.stderr,/restart deferred/);
 const guardedCalls=await readFile(log,'utf8');
 assert.doesNotMatch(guardedCalls,/systemctl restart/);
 assert.match(guardedCalls,/ubuntu-runtime-maintenance-cli/);
 for(const cleanup of ['false','true']) {
  await writeFile(log,'');
  const r=spawnSync('bash',[path.join(scripts,'runtime-maintenance.sh'),'true','true','123'],{env:{...env,CONSOLE_MCP_WATCHDOG_ALLOW_BROWSER_CLEANUP:cleanup},encoding:'utf8'});
  assert.equal(r.status,0,r.stderr);
  const calls=await readFile(log,'utf8'); assert.equal(calls.includes('engine-browser-target-reaper'),cleanup==='true');
 }
 console.log('Observer safety: PASS (inactive/failed preserved, opt-in degraded recovery, independent cleanup authorization)');
} finally {await rm(temp,{recursive:true,force:true});}
