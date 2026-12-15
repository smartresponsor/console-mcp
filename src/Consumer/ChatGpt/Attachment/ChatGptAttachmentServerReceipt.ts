// Internal, read-only validation of an independently observed server readback.
// A local File, UI chip, echoed digest or HTTP 2xx alone is NOT upload proof.
// The caller must be a trusted Console-side CDP observer, not an MCP payload.
// No endpoint guessing, file transfer, network request, or Submit here.
import {createHash} from "node:crypto";
type Binding = {target_id:string;chat_id:string|null;frame_id:string;loader_id:string;selection_id:string;
  file_name:string;sha256:string;size_bytes:number;selected_at_ms:number};
type Exchange = {request_id:string;target_id:string;chat_id:string|null;frame_id:string;loader_id:string;
  selection_id:string;url:string;method:string;status:number;started_at_ms:number;completed_at_ms:number;
  redirected:boolean;authenticated_session_verified:boolean;network_response_verified:boolean;
  from_disk_cache:boolean;from_service_worker:boolean;from_prefetch_cache:boolean};
type Acknowledgement = Exchange & {server_file_id:string;server_file_name:string;server_size_bytes:number;server_upload_complete:boolean};
type Readback = Exchange & {server_file_id:string;body:Uint8Array;response_body_complete:boolean};
type Contract = {uploadAckUrl:string;readbackUrlForFile:(id:string)=>string};
const id=(v:unknown):v is string=>typeof v==="string"&&/^[A-Za-z0-9._:-]{1,200}$/.test(v);
const sha=(v:unknown):v is string=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const maxBytes=20*1024*1024;
const deny=(status:string)=>({ok:false,status,server_upload_verified:false,submitted:false,automatic_retry_allowed:false});
function exactOrigin(url:string):boolean {
 try{
   const u=new URL(url);
   return u.protocol==="https:"&&u.hostname==="chatgpt.com"&&u.port===""&&!u.username&&!u.password&&!u.hash;
 }catch{return false;}
}
function bound(e:Exchange,b:Binding){
 return id(e.request_id)&&e.target_id===b.target_id&&e.chat_id===b.chat_id&&e.frame_id===b.frame_id&&
  e.loader_id===b.loader_id&&e.selection_id===b.selection_id&&
  e.authenticated_session_verified===true&&e.network_response_verified===true&&e.redirected===false&&
  e.from_disk_cache===false&&e.from_service_worker===false&&e.from_prefetch_cache===false&&
  Number.isSafeInteger(e.started_at_ms)&&Number.isSafeInteger(e.completed_at_ms)&&e.started_at_ms>=b.selected_at_ms&&
  e.completed_at_ms>=e.started_at_ms&&exactOrigin(e.url);
}
/** Contract is selected by a qualified server-protocol observer in the
 * executor. No ChatGPT production URL/schema is asserted by this module.
 * The readback body must be independently obtained from the server, not the
 * upload request or a client-supplied digest. */
export function verifyExactAttachmentServerReadback(binding:Binding,ack:Acknowledgement,readback:Readback,contract:Contract,now=Date.now()){
 if(!binding||!id(binding.target_id)||!(binding.chat_id===null||id(binding.chat_id))||!id(binding.frame_id)||!id(binding.loader_id)||
   !id(binding.selection_id)||!sha(binding.sha256)||!Number.isSafeInteger(binding.size_bytes)||binding.size_bytes<1||binding.size_bytes>maxBytes||
   !new RegExp("^prompt-"+binding.sha256+"[.](txt|md|markdown)$").test(binding.file_name)||
   !Number.isSafeInteger(binding.selected_at_ms)||now<binding.selected_at_ms||now-binding.selected_at_ms>120000)
   return deny("EXACT_ATTACHMENT_SERVER_BINDING_INVALID");
 if(!ack||!readback||!contract||!bound(ack,binding)||!bound(readback,binding)||
   ack.method!=="POST"||ack.status<200||ack.status>=300||ack.url!==contract.uploadAckUrl||
   ack.server_upload_complete!==true||!id(ack.server_file_id)||ack.server_file_name!==binding.file_name||
   ack.server_size_bytes!==binding.size_bytes||readback.server_file_id!==ack.server_file_id||
   readback.request_id===ack.request_id||readback.method!=="GET"||readback.status!==200||
   readback.started_at_ms<ack.completed_at_ms||readback.completed_at_ms>now||readback.response_body_complete!==true)
   return deny("EXACT_ATTACHMENT_SERVER_EXCHANGE_UNVERIFIED");
 try{if(readback.url!==contract.readbackUrlForFile(ack.server_file_id))return deny("EXACT_ATTACHMENT_SERVER_FILE_BINDING_MISMATCH")}
 catch{return deny("EXACT_ATTACHMENT_SERVER_CONTRACT_UNVERIFIED")}
 if(!(readback.body instanceof Uint8Array)||readback.body.byteLength!==binding.size_bytes||
   createHash("sha256").update(readback.body).digest("hex")!==binding.sha256)
   return deny("EXACT_ATTACHMENT_SERVER_READBACK_BYTES_MISMATCH");
 // Metadata only. Never return raw network body, cookies, tokens, or URLs.
 return {ok:true,status:"EXACT_ATTACHMENT_SERVER_READBACK_VERIFIED",target_id:binding.target_id,chat_id:binding.chat_id,
   selection_id:binding.selection_id,server_file_id:ack.server_file_id,file_name:binding.file_name,
   sha256:binding.sha256,size_bytes:binding.size_bytes,upload_request_id:ack.request_id,readback_request_id:readback.request_id,
   server_upload_verified:true,server_readback_bytes_verified:true,submitted:false,automatic_retry_allowed:false};
}
