import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {verifyExactAttachmentServerReadback as verify} from "../dist/Consumer/ChatGpt/Attachment/ChatGptAttachmentServerReceipt.js";
const body=Buffer.from("independent synthetic server bytes"),sha256=createHash("sha256").update(body).digest("hex"),now=Date.now();
const b={target_id:"t",chat_id:null,frame_id:"frame",loader_id:"loader",selection_id:"selection",file_name:"prompt-"+sha256+".md",
 sha256,size_bytes:body.length,selected_at_ms:now-3000};
// Synthetic protocol paths, NOT asserted ChatGPT production endpoints.
const c={uploadAckUrl:"https://chatgpt.com/fixture-upload",readbackUrlForFile:id=>"https://chatgpt.com/fixture-files/"+id};
const common={target_id:b.target_id,chat_id:b.chat_id,frame_id:b.frame_id,loader_id:b.loader_id,selection_id:b.selection_id,
 status:200,redirected:false,authenticated_session_verified:true,network_response_verified:true,from_disk_cache:false,from_service_worker:false,from_prefetch_cache:false};
const ack={...common,request_id:"upload",method:"POST",url:c.uploadAckUrl,started_at_ms:now-2900,completed_at_ms:now-2000,
 server_file_id:"file-fixture",server_file_name:b.file_name,server_size_bytes:b.size_bytes,server_upload_complete:true};
const get={...common,request_id:"download",method:"GET",url:c.readbackUrlForFile(ack.server_file_id),started_at_ms:now-1500,completed_at_ms:now-500,
 server_file_id:ack.server_file_id,body,response_body_complete:true};
const good=verify(b,ack,get,c,now);
assert.equal(good.server_upload_verified,true);assert.equal(good.submitted,false);assert.equal(good.sha256,sha256);assert.equal(Object.hasOwn(good,"body"),false);
for(const bad of [{...get,body:Buffer.alloc(body.length,0)},{...get,server_file_id:"foreign"},{...get,loader_id:"foreign"},
 {...get,selection_id:"foreign"},{...get,from_service_worker:true},{...get,from_disk_cache:true},{...get,from_prefetch_cache:true},
 {...get,redirected:true},{...get,authenticated_session_verified:false},{...get,network_response_verified:false},
 {...get,request_id:"upload"},{...get,url:"https://other.invalid/file-fixture"},{...get,started_at_ms:ack.started_at_ms},
 {...get,response_body_complete:false},{...get,status:206},{...get,body:undefined}]){
 const r=verify(b,ack,bad,c,now);assert.equal(r.ok,false);assert.equal(r.server_upload_verified,false);assert.equal(r.submitted,false);
}
assert.equal(verify(b,{...ack,server_upload_complete:false},get,c,now).ok,false);
assert.equal(verify(b,ack,get,c,now+180000).ok,false);
assert.equal(verify(b,ack,get,{...c,readbackUrlForFile:()=>"https://chatgpt.com/foreign"},now).ok,false);
console.log("EXACT_ATTACHMENT_INDEPENDENT_SERVER_READBACK_RECEIPT_CONTRACT_PASS");
