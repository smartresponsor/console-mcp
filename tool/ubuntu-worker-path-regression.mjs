import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Execute only the renderer, never the privileged installer or systemctl.
const script = readFileSync(new URL('../ops/ubuntu/script/install-systemd.sh', import.meta.url), 'utf8');
const renderer = script.match(/<<'UNIT_PY'\n([\s\S]*?)\nUNIT_PY/)[1];
const fixture = mkdtempSync(join(tmpdir(), 'worker-render-'));
const systemdFragment = value => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%');
try {
  const workspace = join(fixture, 'workspace with spaces % "quoted" \\ path');
  const parent = join(workspace, 'mcp');
  const root = join(parent, 'console-mcp');
  const nested = join(parent, 'Looping', 'Browsing');
  mkdirSync(root, { recursive: true });
  mkdirSync(nested, { recursive: true });
  const output = join(fixture, 'worker.service');
  const template = new URL('../ops/ubuntu/systemd/browser-mcp-worker.service', import.meta.url);
  for (const standalone of [false, true]) {
    if (standalone) mkdirSync(join(parent, 'browsing'));
    const result = spawnSync('python3', ['-c', renderer, template.pathname, output, root, workspace], { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    const rendered = readFileSync(output, 'utf8');
    const browsing = standalone ? join(parent, 'browsing') : nested;
    assert.ok(rendered.includes(`ExecStart=/usr/bin/node "${systemdFragment(browsing)}/playwright-worker/src/worker.js"`));
    assert.ok(rendered.includes(`BindReadOnlyPaths="${systemdFragment(workspace)}/var/artifacts/uploads"`));
    assert.ok(rendered.includes(`NoExecPaths="${systemdFragment(workspace)}/var/artifacts/uploads"`));
    assert.match(rendered, /NoNewPrivileges=true/);
    assert.match(rendered, /ProtectSystem=strict/);
    // The guarded executor may place this fixture under the host's home.
    assert.doesNotMatch(rendered.replaceAll(systemdFragment(fixture), '<fixture>'), /\/home\/alex/);
    assert.doesNotMatch(rendered, /@@[A-Z_]+@@/);
  }
  // The public preview must select both roots without touching /etc or systemd.
  const installer = fileURLToPath(new URL('../ops/ubuntu/script/install-systemd.sh', import.meta.url));
  const envTemplate = readFileSync(new URL('../ops/ubuntu/config/console-mcp.env.example', import.meta.url), 'utf8');
  const alternate = { CONSOLE_MCP_ROOT: '/opt/fixture-checkout', CONSOLE_MCP_WORKSPACE_ROOT: '/srv/fixture-workspace' };
  const renderEnv = (selected) => spawnSync('bash', [installer, '--print-env'], {
    encoding: 'utf8', env: { ...process.env, ...selected },
  });
  const preview = renderEnv(alternate);
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(preview.stdout, envTemplate
    .replace(/^CONSOLE_MCP_ROOT=.*$/m, `CONSOLE_MCP_ROOT=${alternate.CONSOLE_MCP_ROOT}`)
    .replace(/^CONSOLE_MCP_WORKSPACE_ROOT=.*$/m, `CONSOLE_MCP_WORKSPACE_ROOT=${alternate.CONSOLE_MCP_WORKSPACE_ROOT}`));
  for (const value of ['relative/path', '/opt/unsupported path', '/opt/bad%name', '/opt/bad\nname']) {
    const denied = renderEnv({ ...alternate, CONSOLE_MCP_ROOT: value });
    assert.notEqual(denied.status, 0);
    assert.equal(denied.stdout, '');
  }
  console.log('Ubuntu bootstrap environment: PASS (selected roots only; no install)');
  console.log('Ubuntu worker renderer: PASS (escaped special paths, nested and standalone precedence, portable roots, hardening)');
} finally { rmSync(fixture, { recursive: true, force: true }); }
