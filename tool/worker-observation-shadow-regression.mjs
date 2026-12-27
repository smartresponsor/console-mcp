import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {OfflineWorkerObservations} from '../dist/Infrastructure/Worker/worker-observation-contract.js';
import {WORKER_OBSERVATION_TOOL_NAMES} from '../dist/tool/worker-observation-registration-draft.js';
import {
  WORKER_OBSERVATION_SHADOW_ENV,
  registerWorkerObservationShadow,
  workerObservationShadowEnabled,
} from '../dist/tool/worker-observation-shadow.js';

const fakeServer = () => {
  const tools = new Map();
  return {tools, registerTool(name, config, handler) { tools.set(name, {config, handler}); }};
};

// Flag parsing is exact and default-off.
assert.equal(workerObservationShadowEnabled({}), false);
assert.equal(workerObservationShadowEnabled({[WORKER_OBSERVATION_SHADOW_ENV]: '0'}), false);
assert.equal(workerObservationShadowEnabled({[WORKER_OBSERVATION_SHADOW_ENV]: 'true'}), false);
assert.equal(workerObservationShadowEnabled({[WORKER_OBSERVATION_SHADOW_ENV]: '1'}), true);

// Disabled registers nothing, even with a store and scope available.
const store = new OfflineWorkerObservations(Buffer.alloc(32, 7));
const binding = {bindingId: randomUUID(), streamGeneration: randomUUID(), sessionRef: randomUUID(), provider: 'codex', transport: 'cli'};
store.bind('owner-A', binding);
const off = fakeServer();
assert.equal(registerWorkerObservationShadow(off, {
  enabled: false, observations: store, authenticatedScope: () => 'owner-A',
}), false);
assert.equal(off.tools.size, 0);

// Enabled without a store or trusted scope resolver fails closed.
assert.throws(() => registerWorkerObservationShadow(fakeServer(), {enabled: true}),
  /WORKER_OBSERVATION_SHADOW_UNQUALIFIED/);
assert.throws(() => registerWorkerObservationShadow(fakeServer(), {enabled: true, observations: store}),
  /WORKER_OBSERVATION_SHADOW_UNQUALIFIED/);

// Enabled with both registers exactly the four canonical read tools.
let scope = 'owner-A';
const on = fakeServer();
assert.equal(registerWorkerObservationShadow(on, {
  enabled: true, observations: store, authenticatedScope: () => scope,
}), true);
assert.deepEqual([...on.tools.keys()].sort(), [...WORKER_OBSERVATION_TOOL_NAMES].sort());
for (const {config} of on.tools.values()) {
  assert.equal(config.annotations.readOnlyHint, true);
  assert.equal(config.annotations.destructiveHint, false);
}
const list = on.tools.get('read_.worker.session.list').handler;
const listed = JSON.parse((await list()).content[0].text).result;
assert.equal(listed.ok, true);
assert.equal(listed.sessions.length, 1);
assert.equal(listed.sessions[0].bindingId, binding.bindingId);

// Unauthenticated scope sees nothing: uniform unavailable, no session leak.
scope = undefined;
const denied = JSON.parse((await list()).content[0].text).result;
assert.equal(denied.ok, false);

// Staged boundary: index, admission and catalog do not reference the shadow
// module yet, so enabling the flag alone cannot leak tools into a serving
// projection. Wiring it in is a later, separately qualified step.
const index = readFileSync(new URL('../src/index.ts', import.meta.url), 'utf8');
assert.equal(index.includes('worker-observation-shadow'), false);
assert.equal(index.includes('WORKER_OBSERVATION_SHADOW'), false);

console.log('WORKER_OBSERVATION_SHADOW_PASS');
