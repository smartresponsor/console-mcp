import assert from "node:assert/strict";
import { requiresOwnerBaseline, baselineProvenanceMatches, captureOwnerBaseline } from "../dist/engine/preservation-baseline.js";
import { linuxSiteConfig } from "../dist/Policy/LinuxSiteConfig.js";
const site=linuxSiteConfig();
const protectedPath=site?site.workspaceRoot+"/mcp":"/tmp/fixture/mcp";
const legacy = "a".repeat(64);
const versioned = "preservation-v3:" + legacy;
if (process.platform === "linux" && site) {
  assert.equal(requiresOwnerBaseline(protectedPath), true);
  assert.equal(baselineProvenanceMatches(protectedPath, legacy), false);
  assert.equal(baselineProvenanceMatches(protectedPath, versioned), true);
  assert.equal(baselineProvenanceMatches(protectedPath, "preservation-v1:" + legacy), false);
  assert.equal(baselineProvenanceMatches(protectedPath, "preservation-v2:" + legacy), false);
  if (process.getuid() === site.serviceUid) {
    assert.equal(requiresOwnerBaseline("/tmp/native-fixture"), true);
    assert.equal(baselineProvenanceMatches("/tmp/native-fixture", legacy), false);
  }
  if (!process.env.CONSOLE_MCP_PRESERVATION_SOCKET) {
    await assert.rejects(captureOwnerBaseline(protectedPath), /PRESERVATION_CONFIGURATION/);
  }
}
if(process.platform==="linux"&&!site){
 assert.equal(requiresOwnerBaseline(protectedPath),false);
 const old=process.env.CONSOLE_MCP_PRESERVATION_SOCKET;
 process.env.CONSOLE_MCP_PRESERVATION_SOCKET="/run/fixture.sock";
 try{assert.throws(()=>requiresOwnerBaseline(protectedPath),/SITE_CONFIGURATION_REQUIRED/);}
 finally{if(old===undefined)delete process.env.CONSOLE_MCP_PRESERVATION_SOCKET;else process.env.CONSOLE_MCP_PRESERVATION_SOCKET=old;}
}
console.log("M5_PROVIDER_POLICY_GREEN");
