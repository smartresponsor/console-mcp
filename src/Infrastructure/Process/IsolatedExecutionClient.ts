import { assertDeploymentProducerSupported } from "./DeploymentCommissioning.js";
import { createConnection } from "node:net";
import { lstatSync, realpathSync } from "node:fs";
import { managedExecutionRouting } from "./ManagedExecutionAdmission.js";
export type IsolatedKind = "gate-check" | "powershell";
const socketPath="/run/eng16-executor/broker.sock";
export function useIsolatedExecution(workspace:string):boolean {
  return managedExecutionRouting(workspace) && process.env.CONSOLE_MCP_ISOLATED_EXECUTOR==="1";
}
function assertEndpoint():void {
  for(const p of ["/run","/run/eng16-executor",socketPath]){
    const s=lstatSync(p);
    if(s.uid!==0 || realpathSync(p)!==p || (p===socketPath ? !s.isSocket() || (s.mode&0o007)!==0 : !s.isDirectory() || (s.mode&0o022)!==0)) throw new Error("ISOLATED_BROKER_ENDPOINT_UNSAFE");
  }
}
async function requestIsolatedExecution(request:Record<string,unknown>):Promise<Record<string,unknown>> {
  if(typeof request.workspacePath!=="string"||!useIsolatedExecution(request.workspacePath)||realpathSync(request.workspacePath)!==request.workspacePath)throw new Error("ISOLATED_BROKER_WORKSPACE_UNADMITTED");
  if(!["gate-check","powershell"].includes(String(request.kind))||typeof request.runId!=="string"||!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(request.runId))throw new Error("ISOLATED_BROKER_IDENTITY_INVALID");
  assertEndpoint();
  const response=await exchange(socketPath,request);
  // This client has not verified a cgroup/job object or the privileged journal.
  // A broker acknowledgement is not a local termination witness.
  return {...response,containment_verified_by_client:false,...(request.op==="cancel"?{termination_confirmed:false}:{})};
}
/** Testable wire protocol; production path is fixed and checked above. */
export function exchange(endpoint:string,request:Record<string,unknown>,deadlineMs=60000):Promise<Record<string,unknown>> {
  if(!Number.isInteger(deadlineMs)||deadlineMs<1||deadlineMs>60000)return Promise.reject(new Error("ISOLATED_BROKER_DEADLINE_INVALID"));
  let wire:string;
  try{wire=JSON.stringify(request)+"\n";}catch{return Promise.reject(new Error("ISOLATED_BROKER_REQUEST_INVALID"));}
  if(Buffer.byteLength(wire)>16384)return Promise.reject(new Error("ISOLATED_BROKER_REQUEST_LIMIT"));
  return new Promise((resolve,reject)=>{
    const socket=createConnection(endpoint);
    let buffer=Buffer.alloc(0),settled=false;
    // Absolute deadline: a slow trickle cannot extend uncertain dispatch forever.
    const timer=setTimeout(()=>finish(new Error("ISOLATED_BROKER_AMBIGUOUS_RECONCILE")),deadlineMs);
    function finish(error?:Error,value?:Record<string,unknown>){
      if(settled)return;settled=true;clearTimeout(timer);socket.destroy();if(error)reject(error);else resolve(value!);
    }

    socket.on("error",()=>finish(new Error("ISOLATED_BROKER_UNAVAILABLE_OR_AMBIGUOUS")));
    socket.on("connect",()=>socket.write(wire));
    socket.on("data",chunk=>{
      buffer=Buffer.concat([buffer,chunk]);
      if(buffer.length>65536)return finish(new Error("ISOLATED_BROKER_RESPONSE_LIMIT"));
      const end=buffer.indexOf(10);if(end<0)return;
      try {
        const r=JSON.parse(buffer.subarray(0,end).toString("utf8"));
        if(buffer.subarray(end+1).toString("utf8").trim()!==""||!r || typeof r!=="object" || Array.isArray(r) || typeof r.ok!=="boolean" || r.applyAllowed!==false || typeof r.status!=="string" || !r.status || r.status.length>128 ||
           (r.run_id!==undefined && r.run_id!==request.runId) || (r.ok===true && r.run_id!==request.runId))throw new Error("ISOLATED_BROKER_RESPONSE_INVALID");
        finish(undefined,r);
      }catch{finish(new Error("ISOLATED_BROKER_RESPONSE_INVALID"));}
    });
    socket.on("end",()=>finish(new Error("ISOLATED_BROKER_AMBIGUOUS_RECONCILE")));
    socket.on("close",()=>finish(new Error("ISOLATED_BROKER_AMBIGUOUS_RECONCILE")));
  });
}
export async function startIsolatedExecution(workspacePath:string,kind:IsolatedKind,operation:string,timeoutMs:number,approvalId?:string){
  assertDeploymentProducerSupported("isolated_start");
  if(!approvalId)throw new Error("ISOLATED_EXECUTION_APPROVAL_REQUIRED");
  if(kind==="powershell"?!/^(?:tool|bin)\/[A-Za-z0-9_./-]+\.ps1$/.test(operation)||operation.split("/").some(x=>!x||x==="."||x===".."):kind!=="gate-check"||!/^[A-Za-z0-9_.:-]{1,200}$/.test(operation))throw new Error("ISOLATED_EXECUTION_OPERATION_INVALID");
  if(!Number.isInteger(timeoutMs)||timeoutMs<1000||timeoutMs>120000)throw new Error("ISOLATED_EXECUTION_TIMEOUT_UNADMITTED");
  return requestIsolatedExecution({op:"start",runId:approvalId,workspacePath,kind,operation,timeoutMs});
}
export function isolatedLifecycle(op:"status"|"output"|"cancel",workspacePath:string,kind:IsolatedKind,runId:string){
  if(!["status","output","cancel"].includes(op))throw new Error("ISOLATED_LIFECYCLE_OPERATION_INVALID");
  return requestIsolatedExecution({op,workspacePath,kind,runId});
}

/** Legacy broker does not advertise offset/limit pagination. Never silently
 * ignore a requested cursor or claim an unsupported byte range was honored. */
export function assertIsolatedOutputRange(input:{stdoutOffset?:number;stderrOffset?:number;limitBytes?:number}):void{
 if((input.stdoutOffset??0)!==0||(input.stderrOffset??0)!==0||(input.limitBytes!==undefined&&(!Number.isInteger(input.limitBytes)||input.limitBytes<65536||input.limitBytes>262144)))throw new Error("ISOLATED_OUTPUT_PAGINATION_UNSUPPORTED");
}
