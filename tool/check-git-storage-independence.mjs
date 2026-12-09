import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdtempSync, realpathSync, rmSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const overrides = ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_INDEX_FILE', 'GIT_NAMESPACE', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_PARAMETERS'];
const git = (root, args) => execFileSync('git', ['--no-optional-locks', ...args], {
  cwd: root, encoding: 'utf8', timeout: 10000, maxBuffer: 64 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
}).replace(/\r?\n$/, '');
const samePath = (a, b) => path.relative(a, b) === '';
const under = (parent, child) => {
  const relative = path.relative(parent, child);
  return !path.isAbsolute(relative) && relative.split(path.sep)[0] !== '..';
};
const sameDir = (a, b) => samePath(a, b) || (() => {
  const first = statSync(a, { bigint: true }), second = statSync(b, { bigint: true });
  return first.ino !== 0n && first.dev === second.dev && first.ino === second.ino;
})();
function inspect(checkout) {
  const root = realpathSync.native(checkout);
  if (!samePath(root, realpathSync.native(git(root, ['rev-parse', '--show-toplevel'])))) {
    throw new Error('not a checkout root');
  }
  const common = realpathSync.native(git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']));
  const objects = realpathSync.native(git(root, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']));
  if (!statSync(common).isDirectory() || !statSync(objects).isDirectory()) throw new Error('missing storage');
  return { root, common, objects };
}

function hasAlternates(objects) {
  const info = path.join(objects, 'info');
  try {
    if (!lstatSync(info).isDirectory()) return true;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
  for (const name of ['alternates', 'http-alternates']) {
    try {
      const entry = lstatSync(path.join(info, name));
      if (!entry.isFile() || entry.size !== 0) return true;
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
  }
  return false;
}

function compare(candidate, retained) {
  if (overrides.some(key => process.env[key])) {
    return { scope: 'git_storage_only', eligibleForRetirement: false, blockers: ['git_environment_override'] };
  }
  const blockers = [];
  try {
    const a = inspect(candidate), b = inspect(retained);
    if (sameDir(a.root, b.root)) blockers.push('same_checkout');
    if (sameDir(a.common, b.common)) blockers.push('shared_common_directory');
    if (sameDir(a.objects, b.objects)) blockers.push('shared_object_directory');
    if ([b.root, b.common, b.objects].some(directory => under(a.root, directory))) {
      blockers.push('retained_path_uses_candidate_tree');
    }
    if (hasAlternates(b.objects)) blockers.push('retained_object_alternates_unresolved');
  } catch {
    blockers.push('storage_not_verified');
  }
  return { scope: 'git_storage_only', eligibleForRetirement: false, blockers };
}

function selfTest() {
  const root = mkdtempSync(path.join(os.tmpdir(), 'git-storage-independence-'));
  try {
    for (const name of ['candidate', 'independent']) {
      git(root, ['init', '-q', name]);
      git(path.join(root, name), ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
        '-c', 'commit.gpgsign=false', 'commit', '-qm', 'fixture', '--allow-empty']);
    }
    const candidate = path.join(root, 'candidate');
    const independent = path.join(root, 'independent');
    assert.deepEqual(compare(candidate, independent).blockers, []);
    assert.ok(compare(candidate, candidate).blockers.includes('same_checkout'));
    git(root, ['clone', '-q', '--shared', candidate, 'borrowing']);
    assert.ok(compare(candidate, path.join(root, 'borrowing')).blockers.includes('retained_object_alternates_unresolved'));
    const linked = path.join(root, 'linked');
    git(candidate, ['worktree', 'add', '-q', '--detach', linked]);
    const shared = compare(candidate, linked);
    assert.ok(shared.blockers.includes('shared_common_directory'));
    assert.ok(shared.blockers.includes('shared_object_directory'));
    assert.ok(shared.blockers.includes('retained_path_uses_candidate_tree'));
    assert.deepEqual(compare(candidate, path.join(root, 'missing')).blockers, ['storage_not_verified']);
    assert.equal(shared.eligibleForRetirement, false);
    process.env.GIT_OBJECT_DIRECTORY = path.join(root, 'ignored-override');
    try { assert.deepEqual(compare(candidate, independent).blockers, ['git_environment_override']); }
    finally { delete process.env.GIT_OBJECT_DIRECTORY; }
    console.log('GIT_STORAGE_INDEPENDENCE_FIXTURES_PASS');
  } finally { rmSync(root, { recursive: true, force: true }); }
}

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--self-test') selfTest();
else if (args.length === 2) {
  const report = compare(...args);
  console.log(JSON.stringify(report));
  if (report.blockers.length) process.exitCode = 1;
} else {
  console.error('Usage: node tool/check-git-storage-independence.mjs <candidate> <retained> | --self-test');
  process.exitCode = 2;
}
