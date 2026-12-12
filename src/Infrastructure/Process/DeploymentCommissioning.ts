export function deploymentAdmissionRequired():boolean{
 const setting=process.env.CONSOLE_MCP_DEPLOYMENT_ADMISSION;
 if(setting===undefined||setting==="disabled")return false;
 if(setting!=="required"||process.platform!=="linux")throw new Error("DEPLOYMENT_ADMISSION_CONFIGURATION_INVALID");
 return true;
}
/** Do not silently opt out of the fence on a producer lacking durable custody. */
export function assertDeploymentProducerSupported(producer:string):void{
 if(deploymentAdmissionRequired())throw new Error("DEPLOYMENT_PRODUCER_NOT_ADMITTED:"+producer);
}
