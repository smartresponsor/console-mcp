import assert from "node:assert/strict";
import { mkdtemp, writeFile, symlink, rm } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { parseLinuxSiteConfig, decodeLinuxSiteConfig, readProtectedLinuxSiteConfig, withinSiteRoot, assertSiteRuntimeBinding, linuxSiteConfig, LINUX_SITE_CONFIG_PATH } from "../dist/Policy/LinuxSiteConfig.js";

const sites=[
 {schemaVersion:1,platform:"linux",profile:"desktop",workspaceRoot:"/home/alex/smartresponse",deploymentRoot:"/opt/console-mcp-deploy/releases/"+"a".repeat(40),stateRoot:"/var/lib/console-mcp",ownerUid:1000,sharedGid:1001,serviceUid:993,desktop:{username:"alex",profileRoot:"/home/alex/.config/console-mcp-edge-visible",nodeExecutable:"/usr/bin/node",visibleServiceUid:992},uploadRoot:"/home/alex/smartresponse/var/artifacts/uploads",messagingRoot:"/home/alex/smartresponse/messaging",linkedinInboxRoot:"/home/alex/smartresponse/mcp/linkedin-mcp/inbox"},
 {schemaVersion:1,platform:"linux",profile:"headless",workspaceRoot:"/home/ubuntu/smartresponse",deploymentRoot:"/opt/console-mcp",stateRoot:"/var/lib/console-mcp",ownerUid:1000,sharedGid:1000,serviceUid:997},
 {schemaVersion:1,platform:"linux",profile:"headless",workspaceRoot:"/srv/projects/actual",deploymentRoot:"/opt/releases/console",stateRoot:"/srv/console/state",ownerUid:3287,sharedGid:4191,serviceUid:2771}
];
for(const fixture of sites){
 const cfg=parseLinuxSiteConfig(JSON.stringify(fixture));
 assert.deepEqual(cfg,fixture);
 assert(Object.isFrozen(cfg));
 if(cfg.desktop)assert(Object.isFrozen(cfg.desktop));
 assert(withinSiteRoot(cfg.workspaceRoot,cfg.workspaceRoot+"/repo"));
 assert(!withinSiteRoot(cfg.workspaceRoot,cfg.workspaceRoot+"-sibling"));
 const facts={deploymentRoot:cfg.deploymentRoot,workspaceRoot:cfg.workspaceRoot,stateRoot:cfg.stateRoot,transcriptDir:cfg.stateRoot+"/transcript",uid:cfg.serviceUid,euid:cfg.serviceUid};
 assert.doesNotThrow(()=>assertSiteRuntimeBinding(cfg,facts));
 for(const patch of [{uid:cfg.ownerUid},{euid:0},{workspaceRoot:cfg.workspaceRoot+"-sibling"},{deploymentRoot:"/tmp/redirect"},{transcriptDir:cfg.stateRoot+"-sibling/transcript"}])assert.throws(()=>assertSiteRuntimeBinding(cfg,{...facts,...patch}),/SITE_CONFIGURATION_INVALID/);
}
const control=sites[1];
const invalid=[
 {...control,schemaVersion:2},{...control,platform:"win32"},{...control,ownerUid:0},{...control,sharedGid:-1},
 {...control,serviceUid:1000},{...control,workspaceRoot:"/"},{...control,workspaceRoot:"/home/ubuntu/../other"},
 {...control,workspaceRoot:"/home/ubuntu//smartresponse"},{...control,workspaceRoot:"//home/ubuntu"},
 {...control,deploymentRoot:control.workspaceRoot+"/src"},{...control,stateRoot:control.workspaceRoot+"/state"},
 {...control,desktop:sites[0].desktop},{...control,uploadRoot:"/etc/console-mcp"},
 {...control,uploadRoot:control.workspaceRoot},{...control,uploadRoot:control.workspaceRoot+"/a/.git"},
 {...control,messagingRoot:control.workspaceRoot+"/anything"},{...control,linkedinInboxRoot:"/tmp/redirect/inbox"}, {...control,token:"secret-fixture"},
 {...control,ownerUid:"1000"}, {...control,serviceUid:1.5},{...control,profile:"desktop"},
 {...sites[0],desktop:{...sites[0].desktop,profileRoot:sites[0].workspaceRoot+"/profile"}},
 {...sites[0],desktop:{...sites[0].desktop,visibleServiceUid:sites[0].ownerUid}}
];
for(const item of invalid){
 assert.throws(()=>decodeLinuxSiteConfig(item),/SITE_CONFIGURATION_INVALID/);
}
assert.throws(()=>parseLinuxSiteConfig(JSON.stringify(control).replace('"ownerUid":1000','"ownerUid":1000,"ownerUid":3000')),/SITE_CONFIGURATION_INVALID/);
assert.throws(()=>parseLinuxSiteConfig(JSON.stringify(control).replace('"ownerUid":1000','"ownerUid":1000,"owner\\u0055id":3000')),/SITE_CONFIGURATION_INVALID/);
assert.throws(()=>parseLinuxSiteConfig(JSON.stringify(sites[0]).replace('"username":"alex"','"username":"alex","username":"other"')),/SITE_CONFIGURATION_INVALID/);

if(process.platform==="linux"){
 const dir=await mkdtemp(path.join(os.tmpdir(),"site-custody-negative-"));
 try{
  const local=path.join(dir,"site.json"),alias=path.join(dir,"alias.json");
  await writeFile(local,JSON.stringify(control),{mode:0o600});
  await symlink(local,alias);
  // These fixtures are intentionally not in a root-owned, non-writable
  // ancestry. They cannot become the authority even with correct JSON.
  for(const p of [local,alias]) assert.throws(()=>readProtectedLinuxSiteConfig(p),/SITE_CONFIGURATION_INVALID/);
  if(!existsSync(LINUX_SITE_CONFIG_PATH)){
   const original=process.env.CONSOLE_MCP_SITE_CONFIG;
   process.env.CONSOLE_MCP_SITE_CONFIG=local;
   try{assert.equal(linuxSiteConfig(),null);assert.throws(()=>linuxSiteConfig(true),/SITE_CONFIGURATION_REQUIRED/);}
   finally{if(original===undefined)delete process.env.CONSOLE_MCP_SITE_CONFIG;else process.env.CONSOLE_MCP_SITE_CONFIG=original;}
   const launched=spawnSync(process.execPath,["dist/index.js"],{cwd:process.cwd(),env:{
    PATH:process.env.PATH,HOME:dir,CONSOLE_MCP_MANAGED_RUNTIME:"systemd",CONSOLE_MCP_SITE_CONFIG:local,
    CONSOLE_MCP_HOST:"127.0.0.1",CONSOLE_MCP_PORT:"3333",CONSOLE_MCP_ROOT:process.cwd(),
    CONSOLE_MCP_WORKSPACE_ROOT:dir,CONSOLE_MCP_TRANSCRIPT_DIR:dir,
   },encoding:"utf8",timeout:15000});
   assert.notEqual(launched.status,0);
   assert.match(launched.stderr,/SITE_CONFIGURATION_REQUIRED/);
  } else console.log("Missing-file start test skipped: site already exists; do not mutate it");
 }finally{await rm(dir,{recursive:true,force:true});}
}
const python=spawnSync("/usr/bin/python3",["-B","-c","import sys,json;sys.path.insert(0,'ops/ubuntu/script');from site_config import _decode; data=json.load(sys.stdin);\nfor site in data['valid']: assert _decode(json.dumps(site))==site\nfor site in data['invalid']:\n try: _decode(json.dumps(site))\n except (ValueError,PermissionError): pass\n else: raise AssertionError('unexpected site admission')"],{input:JSON.stringify({valid:sites,invalid}),encoding:"utf8"});
if(process.platform==="linux")assert.equal(python.status,0,python.stderr);
console.log("Portable site config regression PASS: GOLD, Control, alternate identities, unknown/missing/redirected authority and cross-language parser parity. Positive configs are fixtures; live root custody is separately qualified.");
