import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

test('Console worker preserves the visible attachment and approval contract', async () => {
  await import('../../tool/visible-worker-contract-integration.mjs');
});

test('relocated Console worker preserves health and authenticated dispatch', {timeout: 15000}, async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'console-worker-'));
  const child = spawn(process.execPath, [fileURLToPath(new URL('../src/worker.js', import.meta.url))], {
    cwd, env: { PATH: process.env.PATH, PORT: '0', BROWSER_MCP_BROWSER_WORKER_TOKEN: 'fixture-auth',
      BROWSER_MCP_SHARED_BROWSER_ROOT: cwd }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const exited = once(child, 'exit');
  try {
    const [line] = await Promise.race([once(child.stdout, 'data'), exited.then(() => {throw Error('early exit')})]);
    const origin = String(line).match(/http:\/\/127\.0\.0\.1:\d+/)[0];
    assert.equal((await (await fetch(origin + '/healthz')).json()).service, 'browser-mcp');
    const denied = await fetch(origin + '/click', {method: 'POST'});
    assert.equal(denied.status, 401);
  } finally {
    child.kill();
    await exited;
    await rm(cwd, {recursive:true, force:true});
  }
});
