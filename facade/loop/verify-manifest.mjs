import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const manifest = read('./manifest.json');
const policy = read('../../policy/console-tool-admission.json');
const names = manifest.tools.map(t => t.name);
assert.equal(manifest.identity.name, 'loop-facade');
assert.equal(manifest.identity.title, 'Loop Facade');
assert.equal(manifest.status, 'source-only-unpublished');
assert.equal(manifest.legacy.change, 'none');
for (const key of ['newHandlers','publish','orchestration','transportChange']) assert.equal(manifest.authority[key], false);
assert.equal(manifest.authority.inheritExistingAuthorization, true);
assert.equal(new Set(names).size, names.length);
assert.equal(names.length, 7);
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
  assert.ok(!/^(?:read_|write)\\.engine\\./.test(t.name));
  assert.ok(!/\\.run\\.loop\\.|\\.cmcp\\.go|\\.adopt_go/.test(t.name));
}
console.log('LOOP_FACADE_MANIFEST_PASS', names.length);
