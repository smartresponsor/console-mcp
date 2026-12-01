import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

test('independent MCP admission failure contract', {timeout:30000}, () => {
  const script=fileURLToPath(new URL('../../tool/browser-admission-mcp-regression.mjs',import.meta.url));
  const run=spawnSync(process.execPath,[script],{encoding:'utf8',timeout:25000});
  assert.equal(run.status,0,run.error?.message||run.stderr||run.stdout);
  assert.match(run.stdout,/BROWSER_ADMISSION_MCP_PASS/);
  console.log(run.stdout.trim());
});
