import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {performance} from 'node:perf_hooks';
import {setTimeout as delay} from 'node:timers/promises';

const TOOL='write.web.page.click';
const INERT={content:[{type:'text',text:'{"ok":true,"probe_only":true}'}]};
const enumValue=value=>typeof value==='string'&&/^[A-Z][A-Z0-9_]{0,95}$/.test(value)?value:null;
const flag=value=>typeof value==='boolean'?value:null;

// Only fixed diagnostic fields may leave the probe. Never log browser data,
// arbitrary upstream errors, URLs, request bodies, credentials or lock paths.
export function summarize(stage,body,handlerEntries,attempt=1){
    return {gate:'interaction-lease',stage,attempt,ok:flag(body?.ok),
        status:enumValue(body?.status),reason:enumValue(body?.reason),
        mutationAttempted:flag(body?.mutation_attempted),outcomeUnknown:flag(body?.outcome_unknown),
        automaticRetryAllowed:flag(body?.automatic_retry_allowed),
        visibilityVerified:flag(body?.visibility_verified),handlerEntries};
}
function decode(reply){
    try{
        const body=JSON.parse(reply?.content?.[0]?.text);
        if(body&&typeof body==='object'&&!Array.isArray(body)&&typeof body.ok==='boolean')return body;
    }catch{}
    return {ok:false,reason:'LEASE_PROBE_INVALID_RESPONSE'};
}
function fail(stage,body,entries,attempt,log){
    const diagnostic=summarize(stage,body,entries,attempt);
    log(diagnostic);
    throw new Error('LEASE_PROBE_FAILED:'+stage+':'+(diagnostic.reason??diagnostic.status??'UNCLASSIFIED'));
}
function reportDefault(value){console.log(JSON.stringify(value));}
function assertSuccess(stage,body,entries,expected,attempt,log){
    if(body.ok!==true||body.probe_only!==true||entries!==expected||
       body.outcome_unknown===true)fail(stage,body,entries,attempt,log);
}
// This is a new inert diagnostic sample, not retry authority for a user
// operation. Retry only a structured, proven pre-handler external flock
// denial. Never retry local in-process busy, unknown effects, recovery
// barriers, lost leases, visibility drift or a handler that actually ran.
export function isExternalContention(body,entries,before){
    return body?.ok===false&&body.reason==='CROSS_PROCESS_LEASE_BUSY'&&
        body.mutation_attempted===false&&body.outcome_unknown===false&&entries===before;
}
export async function probeInteractionLease({enforce,targetId,log=reportDefault,
    wait=delay,clock=()=>performance.now()}){
    const handlers=new Map();
    const g=enforce({registerTool(n,c,h){handlers.set(n,h)}});
    let entered,release,entries=0;
    const inside=new Promise(r=>entered=r);
    const pending=new Promise(r=>release=r);
    // Inert handler; no CDP or native input is ever issued.
    g.registerTool(TOOL,{},async()=>{
        entries++;
        if(entries===1){entered();await pending;}
        return structuredClone(INERT);
    });
    const invoke=async()=>decode(await handlers.get(TOOL)({browserSession:'visible',targetId}));
    let first,timer,initial,initialAttempt=0;
    try{
        // One bounded initial admission window. Resample only a completed
        // structured external flock denial with zero actual handler entries.
        // Never resample an in-flight request or an ambiguous timeout.
        const admissionEnd=clock()+15000;
        for(initialAttempt=1;initialAttempt<=3;initialAttempt++){
            const remaining=admissionEnd-clock();
            if(remaining<=0)fail('initial-admission',{ok:false,reason:'LEASE_PROBE_HANDLER_TIMEOUT'},entries,initialAttempt,log);
            first=invoke();
            const result=await Promise.race([
                inside.then(()=>({entered:true})),
                first.then(body=>({body})),
                new Promise(r=>{timer=setTimeout(()=>r({timeout:true}),remaining);})
            ]);
            clearTimeout(timer);
            if(result.entered&&clock()<admissionEnd)break;
            const body=result.body??{ok:false,reason:'LEASE_PROBE_HANDLER_TIMEOUT'};
            if(!isExternalContention(body,entries,0)||initialAttempt===3||clock()>=admissionEnd)
                fail('initial-admission',body,entries,initialAttempt,log);
            log(summarize('initial-external-contention',body,entries,initialAttempt));
            await wait(Math.min(500,Math.max(0,admissionEnd-clock())));
        }
        const denied=await invoke();
        if(denied.ok!==false||denied.reason!=='VISIBLE_SESSION_BUSY'||
           denied.mutation_attempted!==false||denied.outcome_unknown!==false||entries!==1)
            fail('concurrent-denial',denied,entries,1,log);
        log(summarize('concurrent-denial',denied,entries));
    }finally{
        clearTimeout(timer);
        // Always settle the originally entered inert handler and await the
        // wrapper's release path, even when the concurrency assertion fails.
        release();
        if(first)initial=await first;
    }
    assertSuccess('initial-completion',initial,entries,1,initialAttempt,log);
    log(summarize('initial-completion',initial,entries,initialAttempt));
    const end=clock()+5000;
    for(let attempt=1;attempt<=3;attempt++){
        const before=entries;
        const again=await invoke();
        if(again.ok===true){
            assertSuccess('reacquisition',again,entries,2,attempt,log);
            log({gate:'interaction-lease',ok:true,acquired:true,concurrentDenied:true,
                released:true,handler:'inert-no-browser-mutation',initialAdmissionAttempts:initialAttempt,reacquisitionAttempts:attempt});
            return;
        }
        if(!isExternalContention(again,entries,before)||attempt===3||clock()>=end)
            fail('reacquisition',again,entries,attempt,log);
        log(summarize('reacquisition-external-contention',again,entries,attempt));
        await wait(Math.min(500,Math.max(0,end-clock())));
        if(clock()>=end)fail('reacquisition',again,entries,attempt,log);
    }
}
async function main(){
    const {enforceVisibleBrowserTools}=await import('/home/alex/smartresponse/mcp/console-mcp/dist/service/visible-browser-tools.js');
    const {inspectVisibleTarget}=await import('/home/alex/smartresponse/mcp/console-mcp/dist/service/visible-browser-session.js');
    const targetId=readFileSync('/opt/console-mcp-deploy/target-id','utf8').trim();
    const registry=JSON.parse(readFileSync('/opt/console-mcp-deploy/registry.json','utf8'));
    const proof=await inspectVisibleTarget({port:registry.targetPort,targetId,capability:'native-gui',correlationId:'deployment-visibility'});
    if(proof.ok!==true||proof.visibility_verified!==true||proof.user_interaction_ready!==true){
        reportDefault({gate:'exact-target-visibility',ok:false,status:enumValue(proof.status),reason:enumValue(proof.reason)});
        throw new Error('LEASE_PROBE_NATIVE_VISIBILITY_FAILED');
    }
    reportDefault({gate:'exact-target-visibility',ok:true,targetId,windowId:proof.evidence.windowId});
    await probeInteractionLease({enforce:enforceVisibleBrowserTools,targetId});
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))await main();
