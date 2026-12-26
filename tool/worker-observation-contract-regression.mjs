import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {Buffer} from 'node:buffer';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {z} from 'zod';
import {readFileSync} from 'node:fs';
import {
  OfflineWorkerObservations, observationSchema, metadataFrames, MAX_FRAME_BYTES,
  listInput, listOutput, sessionInput, statusOutput, eventInput, eventOutput,
  evidenceInput, evidenceOutput,
} from '../dist/Infrastructure/Worker/worker-observation-contract.js';
import {classifyProcessSnapshot} from '../dist/Infrastructure/Process/ProcessIdentity.js';
import {registerWorkerObservationDraft, WORKER_OBSERVATION_TOOL_NAMES} from '../dist/tool/worker-observation-registration-draft.js';
let tick = 1800000000000;
const create = (key=Buffer.alloc(32, 7)) => new OfflineWorkerObservations(key, ()=>tick);
const binding = (provider='codex',transport='cli') => ({bindingId:randomUUID(),streamGeneration:randomUUID(),sessionRef:randomUUID(),provider,transport});
const fixture = (store,b,scope='owner-A') => {
  store.bind(scope,b);
  let seq=0;
  const event=(kind,details={}) => ({version:1,eventId:randomUUID(),sequence:++seq,observedAt:tick,
    ...b,confidence:'explicit',kind,...details});
  const append=(kind,details={})=>{const e=event(kind,details);assert.equal(store.ingest(scope,e),'accepted');return e;};
  const status=()=>store.status(scope,b.bindingId).session.state;
  return {event,append,status};
};
const processIdentity={platform:'linux',pid:42,bootId:randomUUID(),pidNamespace:'pid:[4026531836]',startTicks:'500'};
const store=create(), b=binding(), f=fixture(store,b), turnRef=randomUUID();
const turn={turnRef};
f.append('session.observed',{state:'bound'});
f.append('process.observed',{state:'alive',processIdentity});
const start=f.append('turn.started',turn);
assert.equal(store.ingest('owner-A',start),'duplicate');
f.append('hook.stop',turn);
assert.equal(f.status().turn,'running','Stop hook not completion');
f.append('turn.progress',turn);
f.append('turn.waiting_input',turn);
assert.equal(f.status().turn,'waiting_input');
f.append('turn.waiting_approval',turn);
assert.equal(f.status().turn,'waiting_approval');
f.append('process.observed',{state:'exited',processIdentity});
assert.equal(f.status().turn,'waiting_approval','process exit not turn completion');
f.append('turn.rate_limited',turn);
assert.equal(f.status().turn,'rate_limited');
const turn2={turnRef:randomUUID()};
f.append('turn.started',turn2);
f.append('turn.settled',{...turn2,proof:'structured_terminal'});
assert.equal(f.status().turn,'settled');
assert.equal(f.status().process,'exited');
assert.equal(Object.hasOwn(f.status(),'taskComplete'),false);
assert.equal(Object.hasOwn(f.status(),'activationAuthorized'),false);
const turn3={turnRef:randomUUID()};
f.append('turn.started',turn3);
f.append('turn.interrupted',turn3);
assert.equal(f.status().turn,'interrupted');
const turn4={turnRef:randomUUID()};f.append('turn.started',turn4);f.append('turn.failed',turn4);
assert.equal(f.status().turn,'failed');
const turn5={turnRef:randomUUID()};f.append('turn.started',turn5);f.append('turn.unsupported',turn5);
assert.equal(f.status().turn,'unsupported');
const unknownTurn={turnRef:randomUUID()};f.append('turn.started',unknownTurn);f.append('turn.unknown',unknownTurn);
assert.equal(f.status().turn,'unknown');

const ctx={bootId:processIdentity.bootId,pidNamespace:processIdentity.pidNamespace};
assert.equal(classifyProcessSnapshot(processIdentity,ctx,{state:'R',startTicks:'500'}),'alive');
assert.equal(classifyProcessSnapshot(processIdentity,ctx,{state:'R',startTicks:'501'}),'reused');
assert.equal(classifyProcessSnapshot(processIdentity,{...ctx,bootId:randomUUID()},{state:'R',startTicks:'500'}),'unknown');
assert.equal(classifyProcessSnapshot(processIdentity,{...ctx,pidNamespace:'pid:[123]'},{state:'R',startTicks:'500'}),'unknown');
assert.equal(classifyProcessSnapshot(processIdentity,ctx,null),'absent');

const browser=fixture(store,binding('chatgpt','browser')), bt={turnRef:randomUUID()};
browser.append('session.observed',{state:'bound'});browser.append('turn.started',bt);
browser.append('turn.unknown',{...bt,confidence:'unknown'});
assert.equal(browser.status().turn,'unknown');
browser.append('turn.settled',{...bt,proof:'browser_exact_stable',confidence:'corroborated'});
assert.equal(browser.status().turn,'settled');
const falseIdle=fixture(store,binding('muse','browser')), ft={turnRef:randomUUID()};
falseIdle.append('session.observed',{state:'bound'});falseIdle.append('turn.started',ft);
falseIdle.append('turn.settled',{...ft,proof:'structured_terminal'});
assert.equal(falseIdle.status().turn,'unknown');assert.equal(falseIdle.status().rebindRequired,true);
const wrong=fixture(store,binding()), wt={turnRef:randomUUID()};
wrong.append('session.observed',{state:'bound'});wrong.append('turn.started',wt);
wrong.append('turn.settled',{turnRef:randomUUID(),proof:'structured_terminal'});
assert.equal(wrong.status().turn,'unknown');
const unsupported=fixture(store,binding('unknown','unknown'));
unsupported.append('session.observed',{state:'unsupported'});
assert.equal(unsupported.status().session,'unsupported');
const unknownProvider=fixture(store,binding('unknown','cli'));
unknownProvider.append('session.observed',{state:'bound'});
assert.equal(unknownProvider.status().session,'unsupported');
unknownProvider.append('turn.started',{turnRef:randomUUID()});
assert.equal(unknownProvider.status().turn,'unknown');
const disconnect=fixture(store,binding()), dt={turnRef:randomUUID()};
disconnect.append('session.observed',{state:'bound'});disconnect.append('turn.started',dt);
disconnect.append('session.observed',{state:'bound',confidence:'unknown'});
assert.equal(disconnect.status().session,'unknown');assert.equal(disconnect.status().turn,'unknown');
assert.equal(disconnect.status().rebindRequired,true);
assert.equal(store.ingest('owner-A',disconnect.event('session.observed',{state:'bound'})),'rejected');
const recheck=fixture(store,binding()), rt={turnRef:randomUUID()};
recheck.append('session.observed',{state:'bound'});recheck.append('turn.started',rt);
recheck.append('diagnostic',{reasonCode:'identity_changed',confidence:'unknown'});
assert.equal(recheck.status().rebindRequired,true);
assert.equal(store.ingest('owner-A',recheck.event('turn.settled',{...rt,proof:'structured_terminal'})),'rejected');

const auth=fixture(store,binding());
auth.append('session.observed',{state:'auth_required'});
assert.equal(auth.status().session,'auth_required');
const badScope=fixture(store,binding(),'owner-B');
badScope.append('session.observed',{state:'bound'});

// Strict metadata and bounded JSONL: no user content, secret values or input paths.
const canary='secret-do-not-emit-CANARY';
for(const e of [{...start,transcript:canary},{...start,sequence:Infinity},{...start,sequence:1.5},
    {...start,sessionRef:'../../private'},{...start,kind:'task.verified_complete'},{...start,provider:'future-v7'}]){
  assert.equal(observationSchema.safeParse(e).success,false);
  assert.equal(store.ingest('owner-A',e),'rejected');
}
const frames=metadataFrames(), line=Buffer.from(JSON.stringify(start)+'\n');
assert.deepEqual(frames.push(line.subarray(0,13)),[]);
assert.equal(frames.finish(),'partial');
assert.deepEqual(frames.push(line.subarray(13)),[{observation:observationSchema.parse(start)}]);
assert.equal(frames.finish(),'empty');
assert.deepEqual(frames.push(Buffer.from(JSON.stringify({...start,stdout:canary})+'\n')),[{diagnostic:'malformed_record'}]);
assert.deepEqual(frames.push(Buffer.from('{"sequence":1e400}\n')),[{diagnostic:'malformed_record'}]);
assert.deepEqual(frames.push(Buffer.concat([Buffer.alloc(MAX_FRAME_BYTES+1,65),Buffer.from('\n'),line])),
  [{diagnostic:'oversize_record'},{observation:observationSchema.parse(start)}]);
assert.deepEqual(frames.push(Buffer.from([0xff,10])),[{diagnostic:'malformed_record'}]);
assert.deepEqual(frames.push(Buffer.from('{"incomplete":')),[]);
assert.equal(frames.finish(),'partial');

// Cursor and evidence isolation, tamper, retention, rotation, explicit errors.
const page=store.read('owner-A',{bindingId:b.bindingId,limit:2});
assert.equal(page.ok,true);
assert.equal(page.events.length,2);assert.equal(page.continuity,'continuous');
const more=store.read('owner-A',{bindingId:b.bindingId,cursor:page.nextCursor,limit:2});
assert.deepEqual(more.events.map(e=>e.observation.sequence),[3,4]);
const evidenceRef=page.events[0].evidenceRef;
const evidence=store.evidence('owner-A',b.bindingId,evidenceRef);
assert.equal(evidence.ok,true);
assert.deepEqual(store.evidence('owner-B',b.bindingId,evidenceRef),store.evidence('owner-B',randomUUID(),evidenceRef));
assert.equal(store.status('owner-B',b.bindingId).ok,false);
assert.equal(store.read('owner-B',{bindingId:b.bindingId,cursor:page.nextCursor,limit:2}).ok,false);
const ownB=store.list('owner-B').sessions[0].bindingId;
assert.equal(store.read('owner-B',{bindingId:ownB,cursor:page.nextCursor,limit:2}).ok,false);
assert.equal(store.read('owner-A',{bindingId:b.bindingId,cursor:page.nextCursor.replace(/^./,page.nextCursor[0]==='A'?'B':'A'),limit:2}).ok,false);
evidence.event.observation.state='disconnected';
assert.equal(store.evidence('owner-A',b.bindingId,evidenceRef).event.observation.state,'bound');
const full=binding(), ff=fixture(store,full);
const first=ff.append('session.observed',{state:'bound'});
for(let i=0;i<270;i++)ff.append('process.observed',{state:'alive',processIdentity});
const clipped=store.read('owner-A',{bindingId:full.bindingId,limit:64});
assert.equal(clipped.continuity,'gap'); assert.equal(clipped.events.length,64);
assert.equal(clipped.session.firstAvailableSequence,16); assert.equal(clipped.events[0].observation.sequence,16);
assert.equal(store.ingest('owner-A',first),'duplicate','exact replay remains idempotent after compaction');
assert.equal(store.ingest('owner-A',{...ff.event('session.observed',{state:'bound'}),eventId:first.eventId}),'rejected');
assert.equal(ff.status().rebindRequired,true);
const conflicted=binding(), cf=fixture(store,conflicted);
const previous=cf.append('session.observed',{state:'bound'});
assert.equal(store.ingest('owner-A',{...previous,state:'disconnected'}),'rejected');
assert.equal(store.read('owner-A',{bindingId:conflicted.bindingId,limit:10}).continuity,'gap');
const skipped=binding(), sk=fixture(store,skipped);
sk.event('session.observed',{state:'bound'});assert.equal(store.ingest('owner-A',sk.event('session.observed',{state:'bound'})),'rejected');
assert.equal(sk.status().rebindRequired,true);
const gen={...b,streamGeneration:randomUUID()};
const next=fixture(store,gen);next.append('session.observed',{state:'bound'});
assert.equal(store.ingest('owner-A',start),'rejected');
assert.equal(store.read('owner-A',{bindingId:b.bindingId,cursor:page.nextCursor,limit:5}).continuity,'reset');
assert.throws(()=>store.bind('owner-A',b),/WORKER_BINDING_UNAVAILABLE/);
assert.throws(()=>store.bind('owner-B',{...gen,streamGeneration:randomUUID()}),/WORKER_BINDING_UNAVAILABLE/);
const independent=binding(), idf=fixture(store,independent), it={turnRef:randomUUID()};
idf.append('session.observed',{state:'bound'});idf.append('turn.started',it);idf.append('turn.settled',{...it,proof:'structured_terminal'});
tick+=60*60*1000-100;
idf.append('process.observed',{state:'alive',processIdentity});
tick+=101;
const expired=store.status('owner-A',independent.bindingId).session.state;
assert.equal(expired.process,'alive');assert.equal(expired.session,'unknown');assert.equal(expired.turn,'unknown');assert.equal(expired.rebindRequired,true);
const timedBinding={...gen,streamGeneration:randomUUID()};const timedFixture=fixture(store,timedBinding);timedFixture.append('session.observed',{state:'bound'});
const timed=store.read('owner-A',{bindingId:b.bindingId,limit:2});
tick+=60*60*1000+1;
assert.equal(store.evidence('owner-A',b.bindingId,timed.events[0].evidenceRef).status,'WORKER_EVIDENCE_EXPIRED');
assert.equal(store.status('owner-A',b.bindingId).session.state.rebindRequired,true);
assert.equal(store.read('owner-A',{bindingId:b.bindingId,cursor:timed.nextCursor,limit:2}).continuity,'reset');
assert.equal(store.ingest('owner-A',timedFixture.event('session.observed',{state:'bound'})),'rejected');
const restart=create(randomBytes(32)), re=fixture(restart,{...gen,streamGeneration:randomUUID()});
re.append('session.observed',{state:'bound'});
assert.equal(restart.read('owner-A',{bindingId:b.bindingId,cursor:timed.nextCursor,limit:2}).ok,false,'fresh signing key fails closed; re-list before resuming');

// Real SDK transport, exactly four staged tools and strict runtime output.
const sdk=new McpServer({name:'worker-offline-fixture',version:'1'});
const client=new Client({name:'fixture-client',version:'1'});
let scope='owner-A';
registerWorkerObservationDraft(sdk,restart,()=>scope);
const [ct,st]=InMemoryTransport.createLinkedPair();
await sdk.connect(st);await client.connect(ct);
try{
  const listed=(await client.listTools()).tools;
  assert.deepEqual(listed.map(t=>t.name).sort(),[...WORKER_OBSERVATION_TOOL_NAMES].sort());
  assert.equal(new Set(listed.map(t=>t.name)).size,4);
  const ins=[listInput,sessionInput,eventInput,evidenceInput],outs=[listOutput,statusOutput,eventOutput,evidenceOutput];
  for(const [i,name] of WORKER_OBSERVATION_TOOL_NAMES.entries()){
    const descriptor=listed.find(t=>t.name===name);
    assert.equal(descriptor.annotations.readOnlyHint,true);
    assert.equal(descriptor.annotations.destructiveHint,false);
    assert.ok(descriptor.inputSchema);assert.ok(descriptor.outputSchema);
    assert.equal(descriptor.inputSchema.type,'object');
    assert.equal(descriptor.inputSchema.additionalProperties,false);
    assert.deepEqual(descriptor.inputSchema,z.toJSONSchema(ins[i],{target:'draft-7',io:'input'}));
    assert.deepEqual(descriptor.outputSchema,z.toJSONSchema(outs[i],{target:'draft-7',io:'output'}));
  }
  const result=async(name,args,output)=>{const response=await client.callTool({name,arguments:args});
    assert.notEqual(response.isError,true,JSON.stringify(response));
    assert.equal(output.safeParse(response.structuredContent).success,true,JSON.stringify(response));
    assert.equal(JSON.stringify(response).includes(canary),false);
    return response.structuredContent.result;};
  const [listName,statusName,eventName,evidenceName]=WORKER_OBSERVATION_TOOL_NAMES;
  const list=await result(listName,{},listOutput);assert.equal(list.sessions.length,1);
  const status=await result(statusName,{bindingId:b.bindingId},statusOutput);assert.equal(status.session.state.session,'bound');
  const events=await result(eventName,{bindingId:b.bindingId},eventOutput);assert.equal(events.events.length,1);
  const witness=await result(evidenceName,{bindingId:b.bindingId,evidenceRef:events.events[0].evidenceRef},evidenceOutput);assert.equal(witness.ok,true);
  scope='owner-B';assert.equal((await result(listName,{},listOutput)).sessions.length,0);
  assert.equal((await result(statusName,{bindingId:b.bindingId},statusOutput)).ok,false);
  assert.equal((await result(eventName,{bindingId:b.bindingId,cursor:events.nextCursor},eventOutput)).ok,false);
  assert.equal((await result(evidenceName,{bindingId:b.bindingId,evidenceRef:events.events[0].evidenceRef},evidenceOutput)).ok,false);
  scope='';assert.equal((await result(listName,{},listOutput)).ok,false);
} finally {await client.close();await sdk.close();}
const index=readFileSync(new URL('../src/index.ts',import.meta.url),'utf8');
const policy=readFileSync(new URL('../policy/console-tool-admission.json',import.meta.url),'utf8');
assert.equal(index.includes('registerWorkerObservationDraft'),false);
for(const n of WORKER_OBSERVATION_TOOL_NAMES)assert.equal(policy.includes(n),false);
console.log('WORKER_OBSERVATION_M2A_OFFLINE_PASS');
