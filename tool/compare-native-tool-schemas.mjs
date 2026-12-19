import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';

const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const objectSchema = value => object(value) && value.type === 'object';
const stable = value => {
  if (typeof value === 'number' && !Number.isFinite(value)) throw new Error('non-finite schema number');
  if (Array.isArray(value)) return value.map(stable);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, stable(value[key])]));
  return value;
};
const sha = value => createHash('sha256').update(JSON.stringify(stable(value))).digest('hex');

function index(capture, side) {
  const invalid = reason => { throw new Error(side + ': ' + reason); };
  if (!object(capture)) invalid('expected a capture object');
  const { observedAt, profile, sourceSHA, artifactSHA256, manifestSHA256, pages } = capture;
  const time = Date.parse(observedAt);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== observedAt) invalid('expected UTC milliseconds');
  if (!['chatgpt', 'codex', 'runner'].includes(profile)) invalid('unknown profile');
  if (typeof sourceSHA !== 'string' || !/^[a-f0-9]{40}$/.test(sourceSHA) ||
      [artifactSHA256, manifestSHA256].some(digest => typeof digest !== 'string' || !/^[a-f0-9]{64}$/.test(digest))) {
    invalid('missing source, artifact or manifest digest');
  }
  if (!Array.isArray(pages) || !pages.length) invalid('no tools/list pages');
  const tools = new Map(), seenCursors = new Set();
  let expected = null;
  for (const page of pages) {
    if (!object(page) || page.cursor !== expected || !object(page.result) ||
        !Array.isArray(page.result.tools)) invalid('invalid page or broken cursor chain');
    const { tools: entries, nextCursor } = page.result;
    expected = nextCursor === undefined ? null : nextCursor;
    if (expected === null ? nextCursor !== undefined
      : typeof expected !== 'string' || !expected.length || seenCursors.has(expected)) invalid('invalid next cursor');
    if (expected !== null) seenCursors.add(expected);
    for (const entry of entries) {
      if (!object(entry) || typeof entry.name !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(entry.name) ||
          !objectSchema(entry.inputSchema) || (Object.hasOwn(entry, 'outputSchema') && !objectSchema(entry.outputSchema))) invalid('invalid tool schema');
      if (tools.has(entry.name)) invalid('duplicate tool name');
      tools.set(entry.name, { input: sha(entry.inputSchema), output: Object.hasOwn(entry, 'outputSchema') ? sha(entry.outputSchema) : null });
    }
    if (expected === null && page !== pages.at(-1)) invalid('page after completion');
  }
  if (expected !== null) invalid('incomplete capture');
  if (!tools.size) invalid('empty inventory');
  const count = tools.size;
  const catalogSHA256 = sha([...tools.keys()].sort().map(name => [name, tools.get(name)]));
  return { tools, receipt: { observedAt, profile, sourceSHA, artifactSHA256, manifestSHA256, count, catalogSHA256 } };
}

function compare(left, right) {
  const a = index(left, 'left'), b = index(right, 'right');
  if (a.receipt.profile !== b.receipt.profile) throw new Error('captures have different profiles');
  const leftOnly = [], rightOnly = [], changedSchemas = [];
  for (const name of [...new Set([...a.tools.keys(), ...b.tools.keys()])].sort()) {
    const first = a.tools.get(name), second = b.tools.get(name);
    if (!first) rightOnly.push(name);
    else if (!second) leftOnly.push(name);
    else if (first.input !== second.input || first.output !== second.output) {
      changedSchemas.push({ name, input: first.input !== second.input, output: first.output !== second.output });
    }
  }
  return { provenance: 'operator-supplied-not-verified', left: a.receipt, right: b.receipt, leftOnly, rightOnly, changedSchemas };
}

function selfTest() {
  const tool = (name, inputSchema = { type: 'object', properties: {} }) => ({ name, inputSchema });
  const envelope = { observedAt: '2026-01-01T00:00:00.000Z', profile: 'chatgpt', sourceSHA: 'a'.repeat(40), artifactSHA256: 'b'.repeat(64), manifestSHA256: 'c'.repeat(64) };
  const single = (...tools) => ({ ...envelope, pages: [{ cursor: null, result: { tools } }] });
  const base = single(tool('shared'), tool('left'));
  const equivalent = single(tool('left'), tool('shared', { properties: {}, type: 'object' }));
  assert.equal(compare(base, equivalent).left.catalogSHA256, compare(base, equivalent).right.catalogSHA256);
  const right = { ...envelope, pages: [
    { cursor: null, result: { tools: [tool('right')], nextCursor: 'next' } },
    { cursor: 'next', result: { tools: [{ ...tool('shared'), outputSchema: { type: 'object' } }] } },
  ] };
  const diff = compare(base, right);
  assert.deepEqual(diff.leftOnly, ['left']);
  assert.deepEqual(diff.rightOnly, ['right']);
  assert.deepEqual(diff.changedSchemas, [{ name: 'shared', input: false, output: true }]);
  assert.deepEqual(compare(single(tool('x')), single(tool('x', { type: 'object', required: ['p'] }))).changedSchemas,
    [{ name: 'x', input: true, output: false }]);
  assert.throws(() => compare(base, single(tool('left'), tool('left'))), /duplicate tool name/);
  assert.throws(() => compare(base, single({ name: 'left' })), /invalid tool schema/);
  for (const inputSchema of [{}, { type: 'array' }, { type: ['object', 'null'] }]) {
    const malformed = single(tool('shared', inputSchema));
    assert.throws(() => compare(malformed, malformed), /invalid tool schema/,
      'identical malformed input schemas cannot count as parity');
  }
  for (const outputSchema of [{}, { type: 'string' }, null]) {
    assert.throws(() => compare(base, single({ ...tool('shared'), outputSchema })), /invalid tool schema/);
  }
  // The JSON parser can overflow a legal number token. Serializing that
  // value would silently turn it into null and could report false parity.
  const overflow = JSON.parse('1e400');
  const overflowInput = single(tool('shared', { type: 'object', examples: [{ limit: overflow }] }));
  const overflowOutput = single({ ...tool('shared'), outputSchema: {
    type: 'object', properties: { limit: { default: overflow } },
  } });
  for (const capture of [overflowInput, overflowOutput]) {
    assert.throws(() => compare(capture, capture), /non-finite schema number/);
  }
  const finite = single(tool('shared', { type: 'object', examples: [{ limit: 1e100 }] }));
  const nullable = single(tool('shared', { type: 'object', examples: [{ limit: null }] }));
  assert.deepEqual(compare(finite, nullable).changedSchemas, [{ name: 'shared', input: true, output: false }]);
  const withNestedArray = single({
    ...tool('shared', { type: 'object', properties: { items: { type: 'array' } } }),
    outputSchema: { type: 'object', properties: { items: { type: 'array' } } },
  });
  assert.deepEqual(compare(withNestedArray, withNestedArray).changedSchemas, []);
  assert.throws(() => compare(base, { ...right, pages: right.pages.slice(0, 1) }), /incomplete capture/);
  assert.throws(() => compare(base, { ...right, pages: [right.pages[1], right.pages[0]] }), /broken cursor chain/);
  assert.throws(() => compare(base, { ...base, profile: 'runner' }), /different profiles/);
  assert.throws(() => compare(base, { ...base, sourceSHA: 'unknown' }), /missing source, artifact or manifest digest/);
  console.log('native tool schema comparison: PASS');
}

try {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--self-test') selfTest();
  else if (args.length === 2) console.log(JSON.stringify(compare(...args.map(file => JSON.parse(readFileSync(file, 'utf8')))), null, 2));
  else throw new Error('usage: compare-native-tool-schemas.mjs <left.json> <right.json> | --self-test');
} catch (error) {
  console.error(error instanceof SyntaxError ? 'Capture is not valid JSON' : error.message);
  process.exitCode = 2;
}
