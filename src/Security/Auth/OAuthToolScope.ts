import type {OAuthAuthConfig} from "./ConsoleAuth.js";
import {getToolAdmissionDeclaration,declarationVisibleToConsumer,type ConsumerName} from "../../engine/tool-admission.js";
const record=(value:unknown):value is Record<string,unknown>=>typeof value==="object"&&value!==null&&!Array.isArray(value);
export function oauthToolCallsAllowed(body:unknown,scopes:readonly string[],config:Pick<OAuthAuthConfig,"readScope"|"writeScope">,
                                      consumer:ConsumerName,projected:ReadonlySet<string>):boolean {
  if(!Array.isArray(scopes)||!scopes.every(x=>typeof x==="string"))return false;
  const requests=Array.isArray(body)?body:[body];
  for(const request of requests){
    if(!record(request)||request.method!=="tools/call")continue;
    const params=request.params;
    if(!record(params)||typeof params.name!=="string"||!projected.has(params.name))return false;
    try{
      const declaration=getToolAdmissionDeclaration(params.name);
      if(!declarationVisibleToConsumer(declaration,consumer))return false;
      if(!scopes.includes(declaration.risk==="write"?config.writeScope:config.readScope))return false;
    }catch{return false;}
  }
  return true;
}
