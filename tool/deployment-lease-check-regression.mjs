import assert from 'node:assert/strict';
import test from 'node:test';
import {probeInteractionLease,summarize,isExternalContention} from '../ops/ubuntu/deployment/lease-check.mjs';
const targetId='a'.repeat(32);
const response=body=>({content:[{type:'text',text:JSON.stringify(body)}]});
const denial=(reason,extra={})=>({ok:false,reason,mutation_attempted:false,outcome_unknown:false,automatic_retry_allowed:false,...extra});
function fixture({initial,initialDenials=[],concurrent=denial('VISIBLE_SESSION_BUSY'),again=[],badConcurrent=false,postInitial}={}){
    const logs=[],waits=[];
    let calls=0,entered=0,released=false,tick=0;
    const enforce=server=>({registerTool(n,c,handler){
        server.registerTool(n,c,async input=>{
            assert.equal(input.targetId,targetId);
            calls++;
            if(calls<=initialDenials.length)return response(initialDenials[calls-1]);
            const call=calls-initialDenials.length;
            if(call===1){
                if(initial)return response(initial);
                entered++;
                const result=await handler(input);
                released=true;
                return postInitial?response(postInitial):result;
            }
            if(call===2){
                if(badConcurrent){entered++;return handler(input);}
                return response(concurrent);
            }
            assert.equal(released,true,'reacquisition must wait for release');
            const next=again[call-3];
            if(next?.enter){entered++;await handler(input);return response(next.body);}
            if(next)return response(next);
            entered++;return handler(input);
        });
    }});
    const run=()=>probeInteractionLease({enforce,targetId,log:d=>logs.push(d),clock:()=>tick,
        wait:async ms=>{waits.push(ms);tick+=ms;}});
    return {run,logs,waits,get calls(){return calls;},get entered(){return entered;},get released(){return released;}};
}
test('success requires real initial/concurrent/reacquire sequence',async()=>{
    const f=fixture();await f.run();
    assert.equal(f.calls,3);assert.equal(f.entered,2);
    assert.equal(f.logs.at(-1).reacquisitionAttempts,1);assert.equal(f.logs.at(-1).released,true);
});
test('external pre-handler contention admits bounded fresh inert sample',async()=>{
    const f=fixture({again:[denial('CROSS_PROCESS_LEASE_BUSY')]});await f.run();
    assert.equal(f.calls,4);assert.equal(f.entered,2);assert.equal(f.waits.length,1);
    assert.equal(f.logs.find(x=>x.stage==='reacquisition-external-contention').reason,'CROSS_PROCESS_LEASE_BUSY');
    assert.equal(f.logs.at(-1).reacquisitionAttempts,2);
});
test('external contention exhaustion is a failure',async()=>{
    const f=fixture({again:Array(3).fill(denial('CROSS_PROCESS_LEASE_BUSY'))});
    await assert.rejects(f.run(),/reacquisition:CROSS_PROCESS_LEASE_BUSY/);
    assert.equal(f.calls,5);assert.equal(f.entered,1);assert.equal(f.waits.length,2);
    assert.equal(f.logs.at(-1).ok,false);
});
for(const reason of ['VISIBLE_SESSION_BUSY','CROSS_PROCESS_LEASE_UNAVAILABLE','CROSS_PROCESS_LEASE_RECOVERY_REQUIRED','VISIBLE_TARGET_IDENTITY_CHANGED','PAGE_NOT_VISIBLE','POST_OPERATION_VISIBILITY_UNKNOWN','SESSION_UNAVAILABLE']){
    test('never resample '+reason,async()=>{
        const f=fixture({again:[denial(reason)]});await assert.rejects(f.run(),new RegExp(reason));
        assert.equal(f.calls,3);assert.equal(f.entered,1);assert.equal(f.waits.length,0);
        assert.equal(f.logs.at(-1).reason,reason);
    });
}
test('external busy with unknown effect is terminal',async()=>{
    const f=fixture({again:[denial('CROSS_PROCESS_LEASE_BUSY',{outcome_unknown:true})]});
    await assert.rejects(f.run(),/CROSS_PROCESS_LEASE_BUSY/);assert.equal(f.calls,3);
});
test('external busy without explicit no-effect proof is terminal',async()=>{
    const f=fixture({again:[{ok:false,reason:'CROSS_PROCESS_LEASE_BUSY'}]});
    await assert.rejects(f.run(),/CROSS_PROCESS_LEASE_BUSY/);assert.equal(f.calls,3);
});
test('external busy after handler entry is terminal',async()=>{
    const f=fixture({again:[{enter:true,body:denial('CROSS_PROCESS_LEASE_BUSY')}]});
    await assert.rejects(f.run(),/CROSS_PROCESS_LEASE_BUSY/);assert.equal(f.calls,3);assert.equal(f.entered,2);
});
test('initial denial retains its reason',async()=>{
    const f=fixture({initial:denial('CROSS_PROCESS_LEASE_RECOVERY_REQUIRED')});
    await assert.rejects(f.run(),/initial-admission:CROSS_PROCESS_LEASE_RECOVERY_REQUIRED/);
    assert.equal(f.calls,1);assert.equal(f.entered,0);
});
test('initial external contention permits bounded fresh inert admission',async()=>{
    const f=fixture({initialDenials:[denial('CROSS_PROCESS_LEASE_BUSY')]});await f.run();
    assert.equal(f.calls,4);assert.equal(f.entered,2);assert.equal(f.waits.length,1);
    assert.equal(f.logs.at(-1).initialAdmissionAttempts,2);
    assert.equal(f.logs.find(x=>x.stage==='initial-external-contention').handlerEntries,0);
});
test('initial contention exhaustion never admits handler',async()=>{
    const f=fixture({initialDenials:Array(3).fill(denial('CROSS_PROCESS_LEASE_BUSY'))});
    await assert.rejects(f.run(),/initial-admission:CROSS_PROCESS_LEASE_BUSY/);
    assert.equal(f.calls,3);assert.equal(f.entered,0);assert.equal(f.waits.length,2);
});
test('initial ambiguous external denial fails without resampling',async()=>{
    for(const body of [denial('CROSS_PROCESS_LEASE_BUSY',{outcome_unknown:true}),
        denial('CROSS_PROCESS_LEASE_BUSY',{mutation_attempted:true}),{ok:false,reason:'CROSS_PROCESS_LEASE_BUSY'},
        denial('VISIBLE_SESSION_BUSY'),denial('CROSS_PROCESS_LEASE_UNAVAILABLE'),denial('CROSS_PROCESS_LEASE_RECOVERY_REQUIRED')]){
        const f=fixture({initial:body});await assert.rejects(f.run(),/initial-admission/);
        assert.equal(f.calls,1);assert.equal(f.entered,0);assert.equal(f.waits.length,0);
    }
});
test('bad concurrency denial still releases original handler',async()=>{
    const f=fixture({concurrent:denial('CROSS_PROCESS_LEASE_BUSY')});
    await assert.rejects(f.run(),/concurrent-denial:CROSS_PROCESS_LEASE_BUSY/);
    assert.equal(f.calls,2);assert.equal(f.released,true);
});
test('unexpected concurrent entry fails without leaving first pending',async()=>{
    const f=fixture({badConcurrent:true});
    await assert.rejects(f.run(),/concurrent-denial/);assert.equal(f.released,true);assert.equal(f.entered,2);
});
test('first post-operation denial retains reason and never reacquires',async()=>{
    const f=fixture({postInitial:denial('POST_OPERATION_VISIBILITY_UNKNOWN',{outcome_unknown:true})});
    await assert.rejects(f.run(),/initial-completion:POST_OPERATION_VISIBILITY_UNKNOWN/);
    assert.equal(f.calls,2);assert.equal(f.released,true);
});
test('a fabricated success without inert handler invocation is denied',async()=>{
    const f=fixture({again:[{ok:true,probe_only:true}]});
    await assert.rejects(f.run(),/reacquisition/);assert.equal(f.calls,3);assert.equal(f.entered,1);
});
test('diagnostic allowlists fixed fields without arbitrary payload',()=>{
    const d=summarize('reacquisition',{ok:false,status:'https://secret.invalid',reason:'CROSS_PROCESS_LEASE_BUSY',secret:'token',evidence:{url:'private'}},1);
    assert.equal(d.status,null);assert.equal(d.reason,'CROSS_PROCESS_LEASE_BUSY');
    assert.equal(Object.hasOwn(d,'secret'),false);assert.equal(Object.hasOwn(d,'evidence'),false);
    assert.equal(isExternalContention(denial('CROSS_PROCESS_LEASE_BUSY'),1,1),true);
    assert.equal(isExternalContention(denial('CROSS_PROCESS_LEASE_BUSY'),2,1),false);
});

test('real Linux flock contention and recovery barrier remain authoritative',{skip:process.platform!=='linux'},async()=>{
    const {acquireVisibleProcessLease}=await import('../src/service/visible-browser-process-lock.ts');
    const {mkdtempSync,rmSync}=await import('node:fs');
    const {join}=await import('node:path');
    const root=mkdtempSync(join('/tmp','deployment-lease-check-fixture-'));
    const previous=process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;
    process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=root;
    const held=[];
    const acquire=async key=>{
        const lease=await acquireVisibleProcessLease(key,'browser',null);
        if(lease.ok)held.push(lease);
        return lease;
    };
    try{
        for(const recovery of [false,true]){
            const key='deployment-inert-fixture:'+recovery;
            let local=false,first=true,external,waits=0;
            const logs=[];
            const enforce=server=>({registerTool(n,c,handler){
                server.registerTool(n,c,async input=>{
                    if(local)return response(denial('VISIBLE_SESSION_BUSY'));
                    local=true;
                    let lease;
                    try{
                        lease=await acquire(key);
                        if(!lease.ok)return response(denial(lease.reason));
                        return await handler(input);
                    }finally{
                        if(lease?.ok){
                            await lease.release();
                            if(first){
                                first=false;
                                external=await acquire(key);
                                assert.equal(external.ok,true);
                                if(recovery){
                                    await external.armRecoveryBarrier();
                                    await external.release();
                                }
                            }
                        }
                        local=false;
                    }
                });
            }});
            const run=()=>probeInteractionLease({enforce,targetId,log:d=>logs.push(d),wait:async()=>{
                waits++;await external.release();
            }});
            if(recovery){
                await assert.rejects(run(),/CROSS_PROCESS_LEASE_RECOVERY_REQUIRED/);
                assert.equal(waits,0);
                assert.equal(logs.at(-1).reason,'CROSS_PROCESS_LEASE_RECOVERY_REQUIRED');
            }else{
                await run();
                assert.equal(waits,1);
                assert.equal(logs.at(-1).reacquisitionAttempts,2);
            }
        }
    }finally{
        for(const lease of held)await lease.release();
        if(previous===undefined)delete process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT;
        else process.env.CONSOLE_MCP_VISIBLE_LEASE_ROOT=previous;
        rmSync(root,{recursive:true,force:true});
    }
});
