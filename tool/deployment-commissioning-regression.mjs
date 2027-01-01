import { linuxSiteConfig } from "../dist/Policy/LinuxSiteConfig.js";
import assert from "node:assert/strict";
import {deploymentAdmissionRequired,assertDeploymentProducerSupported} from "../dist/Infrastructure/Process/DeploymentCommissioning.js";
import * as legacy from "../dist/Infrastructure/Process/DeploymentAdmission.js";
import {assertManagedExecutionAdmission} from "../dist/Infrastructure/Process/ManagedExecutionAdmission.js";
import {createRuntimeToolIngress,requiredIngressAllows} from "../dist/service/runtime-tool-ingress.js";
const saved=process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION;
const routing=process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
const set=value=>{if(value===undefined)delete process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION;else process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION=value;};
let marker={state:"open"},effects=0;
const gate=createRuntimeToolIngress(()=>marker,true,deploymentAdmissionRequired);
const invoke=name=>gate.invoke(name,()=>++effects,[]);
try{
  delete process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;
  assert.equal(legacy.deploymentAdmissionRequired,deploymentAdmissionRequired);
  assert.equal(legacy.assertDeploymentProducerSupported,assertDeploymentProducerSupported);
  for(const value of [undefined,"disabled"]){
    set(value);
    assert.equal(deploymentAdmissionRequired(),false);
    assertManagedExecutionAdmission(process.cwd(),"npm",true);
    const before=effects;
    assert.equal(await invoke("write.fixture"),before+1);
  }
  for(const value of ["","bad",...(process.platform==="linux"?[]:["required"])]){
    set(value);
    assert.throws(deploymentAdmissionRequired,/CONFIGURATION_INVALID/);
    assert.throws(()=>assertManagedExecutionAdmission(process.cwd(),"git"),/CONFIGURATION_INVALID/);
    assert.equal((await invoke("write.fixture")).structuredContent.status,"DEPLOYMENT_ADMISSION_CONFIGURATION_INVALID");
  }
  if(process.platform==="linux"){
    set("required");
    assert.equal(deploymentAdmissionRequired(),true);
    assert.throws(()=>assertManagedExecutionAdmission(process.cwd(),"git"),/PRODUCER_NOT_ADMITTED/);
    const before=effects;
    for(const name of ["read_.repo.workspace.status","write.repo.patch.apply","write.engine.worker.tick.extra"]){
      assert.equal(requiredIngressAllows(name),false);
      assert.equal((await invoke(name)).structuredContent.status,"DEPLOYMENT_PRODUCER_NOT_ADMITTED");
    }
    assert.equal(effects,before);
    assert.equal(await invoke("read_.system.console.describe"),before+1);
    assert.equal(await invoke("write.engine.worker.tick"),before+2);
    marker={state:"quiescing",generation:"a".repeat(32)};
    assert.equal((await invoke("write.engine.worker.tick")).structuredContent.status,"RUNTIME_INGRESS_QUIESCED");
    assert.equal(await invoke("read_.system.console.health"),before+3);
    set("disabled");
    marker={state:"open"};
    const site=linuxSiteConfig();
    process.env.CONSOLE_MCP_REPO_OWNER_ROUTING="1";
    const workspace=site?.workspaceRoot??"/tmp/fixture/workspace";
    assert.throws(()=>assertManagedExecutionAdmission(workspace,"npm"),site?/MANAGED_INDIRECT_WRITER_ISOLATION_REQUIRED/:/SITE_CONFIGURATION_REQUIRED/);
    assert.throws(()=>assertManagedExecutionAdmission(workspace,"git",true),site?/MANAGED_ASYNC_EXECUTION_ISOLATION_REQUIRED/:/SITE_CONFIGURATION_REQUIRED/);
  }
  assert.equal(gate.snapshot().activeHandlers,0);
  console.log("DEPLOYMENT_COMMISSIONING_COMPATIBILITY_PASS");
}finally{
  set(saved);
  if(routing===undefined)delete process.env.CONSOLE_MCP_REPO_OWNER_ROUTING;else process.env.CONSOLE_MCP_REPO_OWNER_ROUTING=routing;
}
