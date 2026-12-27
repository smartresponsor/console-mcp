import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {OfflineWorkerObservations} from '../dist/Infrastructure/Worker/worker-observation-contract.js';
import {runWithMcpRequestContext} from '../dist/Infrastructure/Diagnostics/RequestContext.js';
import {createWorkerShadowProfile} from '../dist/tool/worker-shadow-profile.js';
import {WORKER_OBSERVATION_TOOL_NAMES} from '../dist/tool/worker-observation-registration-draft.js';
const store = new OfflineWorkerObservations(Buffer.alloc(32, 9));
const binding = {bindingId:randomUUID(), streamGeneration:randomUUID(), sessionRef:randomUUID(), provider:'codex', transport:'cli'};
store.bind('owner-A', binding);
assert.equal(createWorkerShadowProfile(false, store), null);
const server = createWorkerShadowProfile(true, store);
const client = new Client({name:'test',version:'1'});
const [a,b] = InMemoryTransport.createLinkedPair();
try {
  await server.connect(a); await client.connect(b);
  const listed = await client.listTools();
  assert.deepEqual(listed.tools.map(t=>t.name).sort(), [...WORKER_OBSERVATION_TOOL_NAMES].sort());
  const list = async () => JSON.parse((await client.callTool({name:'read_.worker.session.list',arguments:{}})).content[0].text).result;
  assert.equal((await list()).ok,false);
  assert.equal((await runWithMcpRequestContext('x',list,'owner-A',false)).ok,false);
  const allowed = await runWithMcpRequestContext('x',list,'owner-A',true);
  assert.equal(allowed.sessions[0].bindingId,binding.bindingId);
  const other = await runWithMcpRequestContext('x',list,'owner-B',true);
  assert.equal(other.sessions?.length ?? 0,0);
} finally {await client.close(); await server.close();}
console.log('WORKER_SHADOW_PROFILE_PASS');
