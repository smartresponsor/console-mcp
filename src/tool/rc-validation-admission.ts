type Profile="auto"|"node_package"|"symfony_host"|"mixed";
type Inventory={composer_json:boolean;package_json:boolean;composer_scripts:string[];package_scripts:string[]};
type Command={label:string;command:string};
export function planRcValidation(profile:Profile,inventory:Inventory):Command[]{
 const result:Command[]=[];
 const composer=profile==="auto"||profile==="symfony_host"||profile==="mixed";
 const npm=profile==="auto"||profile==="node_package"||profile==="mixed";
 if(composer&&inventory.composer_json){
  result.push({label:"composer_validate",command:"composer validate"});
  for(const name of inventory.composer_scripts)result.push({label:"composer:"+name,command:"composer run-script "+JSON.stringify(name)});
 }
 if(npm&&inventory.package_json)
  for(const name of inventory.package_scripts)result.push({label:"npm:"+name,command:"npm run "+JSON.stringify(name)});
 // Returned strings are a diagnostic inventory, never executable commands.
 return result;
}
