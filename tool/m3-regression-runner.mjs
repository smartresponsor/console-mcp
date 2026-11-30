import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root=fileURLToPath(new URL("../",import.meta.url));
const suites=[
 ["admin-sandbox-proof","/usr/bin/python3",["-I","-B","tool/m3-admin-sandbox-proof-regression.py"],"linux"],
 ["admin-source-incumbent","/usr/bin/python3",["-I","-B","tool/m3-admin-source-incumbent-regression.py"],"linux"],
 ["release-descriptor-inventory","/usr/bin/python3",["-I","-B","tool/release-descriptor-inventory-regression.py"],"linux"],
 ["paired-activation-admission","/usr/bin/python3",["-I","-B","tool/browsing-pair-activation-admission-regression.py"],"linux"],
 ["paired-canonical-derivation","/usr/bin/python3",["-I","-B","tool/browsing-pair-canonical-derive-regression.py"],"linux"],
 ["paired-deployment-routing","/usr/bin/python3",["-I","-B","tool/browsing-pair-deployment-routing-regression.py"],"linux"],
 ["git-inspection-ownership",process.execPath,["tool/git-inspection-fail-closed-regression.mjs"]],
 ["git-operation-markers",process.execPath,["tool/git-operation-marker-regression.mjs"]],
 ["native-passive-protocol","/usr/bin/python3",["-I","-B","tool/desktop-passive-protocol-regression.py"],"linux"],
 ["passive-status-wiring",process.execPath,["tool/desktop-passive-status-wiring-regression.mjs"]],
 ["browser-status-deadline",process.execPath,["tool/browser-status-deadline-regression.mjs"]],
 ["repository-worker-ipc",process.execPath,["tool/repository-worker-ipc-regression.mjs"]],
 ["durable-process-identity",process.execPath,["tool/durable-process-identity-regression.mjs"]],
 ["async-supervision-startup",process.execPath,["tool/async-supervision-startup-regression.mjs"]],
 ["runtime-tool-ingress",process.execPath,["tool/runtime-tool-ingress-regression.mjs"]],
 ["baseline-replay-hold",process.execPath,["tool/engine-baseline-replay-hold-regression.mjs"],"linux"],
];
let passed=0,skipped=0;
for(const [name,program,args,platform] of suites){
 if(platform&&process.platform!==platform){console.log("M3_SUITE_SKIP",name,"requires",platform);skipped++;continue;}
 console.log("M3_SUITE_START",name);
 const result=spawnSync(program,args,{cwd:root,stdio:"inherit",timeout:120000,windowsHide:true});
 if(result.error||result.status!==0||result.signal){
  console.error("M3_SUITE_FAIL",name,result.error?.message??result.status,result.signal??"");
  process.exit(1);
 }
 console.log("M3_SUITE_PASS",name);passed++;
}
console.log("M3_REGRESSION_PASS",JSON.stringify({passed,skipped,platform:process.platform}));
