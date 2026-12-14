import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const read = (name) => readFileSync(new URL(name, import.meta.url));
const manifest = JSON.parse(read('./manifest.json'));
const bytes = read('./provenance/console-tool-admission.json');
const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
assert.equal(blob, 'b0adf7e4c3fbe73eda51c03406a89027dc4989cc', 'pinned Git blob');
const policy = JSON.parse(bytes);
const names = manifest.tools.map(t => t.name);
const expected = [
  'read_.browser.chatgpt.composer.preflight',
  'write.browser.session.input.draft',
  'write.browser.session.submit',
  'read_.browser.chatgpt.message.capture',
  'read_.browser.chatgpt.answer.settle',
  'read_.browser.chatgpt.tab.bind',
  'read_.browser.chatgpt.watch.probe'
];
assert.deepEqual(names, expected);
assert.equal(manifest.identity.name, 'loop-facade');
assert.equal(manifest.identity.title, 'Loop Facade');
assert.equal(manifest.targetPath, 'mcp/facade/loop');
assert.equal(manifest.status, 'source-only-unpublished');
assert.equal(manifest.source.commit, 'bf8fd99d1649a05140d4a506891a84f945233a09');
assert.equal(manifest.legacy.route, '/mcp/looping');
assert.equal(manifest.legacy.change, 'none');
for (const key of ['newHandlers','publish','orchestration','transportChange']) assert.equal(manifest.authority[key], false);
assert.equal(manifest.authority.inheritExistingAuthorization, true);
for (const t of manifest.tools) {
  const matches = policy.declarations.filter(d => d.name === t.name);
  assert.equal(matches.length, 1, t.name);
  const [d] = matches;
  assert.equal(d.kind, 'atomic', t.name);
  assert.equal(d.lifecycle, 'admitted', t.name);
  assert.equal(t.kind, d.kind);
  assert.equal(t.risk, d.risk);
  assert.equal(t.catalog, d.source);
  assert.ok(d.consumers.includes('runner'), t.name);
  assert.ok(!t.name.startsWith('read_.engine.') && !t.name.startsWith('write.engine.'));
  assert.ok(!['.run.loop.', '.cmcp.go', '.adopt_go'].some(s => t.name.includes(s)));
}
console.log('LOOP_FACADE_MANIFEST_PASS', names.length);
