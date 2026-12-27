import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {appendFileSync, chmodSync, mkdtempSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OfflineWorkerObservations} from '../dist/Infrastructure/Worker/worker-observation-contract.js';
import {WorkerEventCustody} from '../dist/Infrastructure/Worker/worker-event-custody.js';
import {WorkerPassiveSubscription} from '../dist/Infrastructure/Worker/worker-passive-subscription.js';

const dir = mkdtempSync(join(tmpdir(), 'worker-subscription-'));
chmodSync(dir, 0o700);
const journalDir = mkdtempSync(join(tmpdir(), 'worker-custody-'));
chmodSync(journalDir, 0o700);
const key = Buffer.alloc(32, 7);
const scope = 'owner-A';
const binding = {bindingId: randomUUID(), streamGeneration: randomUUID(), sessionRef: randomUUID(), provider: 'codex', transport: 'cli'};
const turnRef = randomUUID();
const store = new OfflineWorkerObservations(key);
const custody = new WorkerEventCustody(journalDir, key, scope);
const sub = new WorkerPassiveSubscription({scope, binding, store, custody});
sub.setTurn(turnRef);

const logPath = join(dir, 'codex.jsonl');
const line = (record) => JSON.stringify(record) + '\n';
writeFileSync(logPath, line({type: 'session_start'}) + line({type: 'event_msg', payload: {type: 'task_started'}}), {mode: 0o600});
let result = sub.pollFile(logPath);
assert.equal(result.accepted, 2);
assert.equal(result.broken, false);

// Partial tail stays pending; secret-bearing and malformed lines are
// diagnostics that neither store raw data nor consume a sequence.
appendFileSync(logPath, line({type: 'task_complete', transcript: 'must-not-store'}));
appendFileSync(logPath, 'not json\n');
appendFileSync(logPath, '{"type":"event_msg","payload":{"type":"task_complete"}}');
result = sub.pollFile(logPath);
assert.equal(result.accepted, 0);
assert.equal(result.diagnostics.malformed_record, 2);
assert.ok(result.pendingBytes > 0);
appendFileSync(logPath, '\n');
result = sub.pollFile(logPath);
assert.equal(result.accepted, 1);
assert.equal(result.pendingBytes, 0);

const status = store.status(scope, binding.bindingId);
assert.equal(status.ok, true);
assert.equal(status.session.state.turn, 'settled');
assert.equal(status.session.latestSequence, 3);

// Journal holds only normalized observations and recovers the same state.
const committed = custody.readCommitted();
assert.equal(committed.length, 3);
assert.equal(JSON.stringify(committed).includes('must-not-store'), false);
const recovered = custody.recover();
assert.equal(recovered.status(scope, binding.bindingId).session.state.turn, 'settled');

// No new bytes is a no-op; truncation breaks instead of rewinding.
assert.equal(sub.pollFile(logPath).accepted, 0);
writeFileSync(logPath, line({type: 'session_start'}));
result = sub.pollFile(logPath);
assert.equal(result.broken, true);
assert.equal(sub.ingestBytes(Buffer.from(line({type: 'session_start'}))).broken, true);

// Credential-looking paths and symlinks are refused.
assert.throws(() => sub.pollFile(join(dir, 'auth.jsonl')), /WORKER_SUBSCRIPTION_PATH/);
const linkPath = join(dir, 'link.jsonl');
symlinkSync(logPath, linkPath);
assert.throws(() => sub.pollFile(linkPath), /WORKER_SUBSCRIPTION_LINK/);

// Unverified providers fail closed through the same subscription surface.
const grokStore = new OfflineWorkerObservations(key);
const grok = new WorkerPassiveSubscription({
  scope, store: grokStore,
  binding: {bindingId: randomUUID(), streamGeneration: randomUUID(), sessionRef: randomUUID(), provider: 'grok', transport: 'cli'},
});
grok.setTurn(randomUUID());
result = grok.ingestBytes(Buffer.from(line({type: 'task_complete'})));
assert.equal(result.accepted, 0);
assert.equal(result.diagnostics.unsupported_version, 1);

console.log('WORKER_PASSIVE_SUBSCRIPTION_PASS');
