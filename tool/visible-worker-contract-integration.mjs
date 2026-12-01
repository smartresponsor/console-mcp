import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { assertVisibleWorkerContract } from './visible-worker-contract.mjs';

const source = process.argv[2];
assert.ok(source, 'Supply playwright-worker/src/worker.js from a pinned smartresponsor/browsing revision.');
const worker = await readFile(source, 'utf8');
await assertVisibleWorkerContract(worker);
// Prove the contract still detects removed ownership/attach-failure guards.
await assert.rejects(assertVisibleWorkerContract(worker.replace(
  'if (guard?.ok && !policy.externalVisibleChrome)', 'if (false)')));
await assert.rejects(assertVisibleWorkerContract(worker.replace(
  'throw new Error(`Shared browser CDP attach failed. ${lastExternalAttachError}`);',
  '/* unsafe attach fallback fixture */')));
assert.match(worker,/RECOVERY_REQUIRES_CONSOLE_ORCHESTRATION/);
assert.doesNotMatch(worker,/cdpBrowser\.newContext/,'Visible attachment cannot create a competing context');
assert.match(worker,/requireApprovalForSubmit/);assert.match(worker,/consumeApprovalReceipt/);
console.log('VISIBLE_WORKER_CONTRACT_PASS');
