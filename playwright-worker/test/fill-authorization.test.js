import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { assertFillAuthorization, consumeFillAuthorization, createApprovalReceipt, normalizeFillApprovalOperations } from '../src/approval-receipt.js';
import { hashStableJson } from '../src/revision-contract.js';

const before = { targetId: 'A'.repeat(32), pageRevision: 'b'.repeat(64), formRevision: 'c'.repeat(64) };
const fields = [{ controlId: 'name', value: 'Fixture name' }];
const payloadHash = hashStableJson(normalizeFillApprovalOperations(fields));
const fixture = async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fill-auth-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const receipt = await createApprovalReceipt({ root, kind: 'fill', ...before, payloadHash });
  return { root, body: { approved: true, approvalReceiptId: receipt.id, expectedTargetId: before.targetId,
    expectedPageRevision: before.pageRevision, expectedFormRevision: before.formRevision, fields } };
};
const consume = (f, overrides = {}) => consumeFillAuthorization({ ...f, before, payloadHash, ...overrides });
const status = webStatus => ({ webStatus });

test('explicit fill approval needs no magic word and consumes the exact receipt once', async t => {
  const f = await fixture(t);
  assert.doesNotThrow(() => assertFillAuthorization(f.body));
  const consumed = await consume(f);
  assert.ok(consumed.consumedAt);
  await assert.rejects(consume(f), status('WEB_APPROVAL_RECEIPT_REPLAYED'));
});

test('legacy word never substitutes for explicit approval, revision binding or receipt', async t => {
  const f = await fixture(t);
  for (const key of ['approved', 'expectedTargetId', 'expectedPageRevision', 'expectedFormRevision', 'approvalReceiptId']) {
    const body = { ...f.body, approvalText: 'APPLY', [key]: undefined };
    assert.throws(() => assertFillAuthorization(body), status(key === 'approvalReceiptId' ? 'WEB_APPROVAL_RECEIPT_REQUIRED' : 'WEB_APPROVAL_REQUIRED'));
  }
  assert.ok((await consume(f)).consumedAt, 'denied preflight does not consume the receipt');
});

test('wrong target, changed form or changed operation cannot consume the receipt', async t => {
  const f = await fixture(t);
  await assert.rejects(consume(f, { before: { ...before, targetId: 'D'.repeat(32) } }), status('WEB_TARGET_STALE'));
  await assert.rejects(consume(f, { before: { ...before, formRevision: 'd'.repeat(64) } }), status('WEB_FORM_REVISION_STALE'));
  await assert.rejects(consume(f, { payloadHash: hashStableJson([{ controlId: 'name', value: 'Other' }]) }), status('WEB_APPROVAL_STALE'));
  assert.ok((await consume(f)).consumedAt);
});

test('existing form-stable page drift rule is preserved; concurrent replay loses', async t => {
  const f = await fixture(t);
  const inputs = { before: { ...before, pageRevision: 'd'.repeat(64) } };
  const results = await Promise.allSettled([consume(f, inputs), consume(f, inputs)]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.webStatus, 'WEB_APPROVAL_RECEIPT_REPLAYED');
});

test('fill route invokes scoped authorization before mutation, never final submit', async () => {
  const source = await readFile(new URL('../src/worker.js', import.meta.url), 'utf8');
  const route = source.slice(source.indexOf("app.post('/fill-after-approval'"), source.indexOf("app.post('/upload-artifact'"));
  assert.ok(route.indexOf('assertFillAuthorization(req.body)') >= 0);
  assert.ok(route.indexOf('consumeFillAuthorization(') > 0);
  assert.ok(route.indexOf('consumeFillAuthorization(') < route.indexOf('await writeField('));
  assert.doesNotMatch(route, /approvalText|requireApprovalReceiptForFill|\.submit\(|submit-after-approval/);
});
