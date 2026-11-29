import { inspectVisibleTarget } from "../service/visible-browser-session.js";
const id=process.argv[2];
if(!/^[A-Fa-f0-9]{32}$/.test(id??"")||process.getuid?.()!==1000||process.env.CONSOLE_MCP_DESKTOP_LOCAL!=="1")process.exit(64);
const result=await inspectVisibleTarget({port:9224,targetId:id,capability:"native-gui",passiveObservation:true});
console.log(JSON.stringify({ok:result.status==="PASSIVE_NATIVE_WINDOW_OBSERVED",status:result.status,target_id:id,visibility_verified:false,user_interaction_ready:false,execution_authorized:false}));
