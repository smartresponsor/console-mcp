import {GIT_FACADE_OWNER_TOOL_NAMES} from "./repo-facade-tools.js";
import type {Tool} from "@modelcontextprotocol/sdk/types.js";
export const internalNames=GIT_FACADE_OWNER_TOOL_NAMES.filter(n=>!n.startsWith("write.repo.documentating.site."));
const outward=(name:string)=>name.replace(/^(read_|write)\.repo\./,"$1.git.");
export const outwardToInternal=new Map(internalNames.map(n=>[outward(n),n]));
if(outwardToInternal.size!==37)throw Error("GIT_MAPPING_COLLISION");
export function projectGit(tools:Tool[]):Tool[]{
 const names=new Set(tools.map(t=>t.name));
 if(tools.length!==37||names.size!==37||internalNames.some(n=>!names.has(n)))throw Error("GIT_CANONICAL_SCHEMA_DRIFT");
 return tools.map(t=>({...t,name:outward(t.name)}));
}
