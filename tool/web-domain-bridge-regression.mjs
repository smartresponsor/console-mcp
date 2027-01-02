import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { registerWebDomainBridgeTools, inspectWebDomainDefinitionLoad, consoleWebDomainToolNames, planExactWebTargetBindingSessions } from '../dist/tool/web-domain-bridge.js';
import { runWithMcpRequestContext } from '../dist/Infrastructure/Diagnostics/RequestContext.js';
import { classifyWebConsumerOutcome } from '../dist/Consumer/Web/WebOutcomePolicy.js';

// Test routing with synthetic addresses only; no live desktop or worker is touched.
const sharedWindowsWorker = new URL('http://127.0.0.1:8791/');
const separateWorker = new URL('http://127.0.0.1:8793/');
assert.deepEqual(planExactWebTargetBindingSessions('win32', sharedWindowsWorker, new URL(sharedWindowsWorker.href)), ['visible']);
assert.deepEqual(planExactWebTargetBindingSessions('win32', sharedWindowsWorker, separateWorker), ['isolated', 'visible']);
assert.deepEqual(planExactWebTargetBindingSessions('win32', sharedWindowsWorker, null), ['isolated', 'visible']);
assert.deepEqual(planExactWebTargetBindingSessions('win32', null, sharedWindowsWorker), ['isolated', 'visible']);
assert.deepEqual(planExactWebTargetBindingSessions('linux', sharedWindowsWorker, sharedWindowsWorker), ['isolated', 'visible']);
assert.deepEqual(planExactWebTargetBindingSessions('linux', sharedWindowsWorker, separateWorker), ['isolated', 'visible']);

const loaded = inspectWebDomainDefinitionLoad();
assert.equal(loaded.status, 'WEB_DOMAIN_DEFINITIONS_READY', JSON.stringify(loaded));
assert.equal(loaded.definition_count, consoleWebDomainToolNames.length);
const definitions = createRequire(import.meta.url)(loaded.path).createWebCoreDomainToolDefinitions();
assert.deepEqual(new Set(definitions.map(d => d.consoleName)), new Set(consoleWebDomainToolNames));
for (const d of definitions) {
  assert.match(d.canonicalName, /^web\./);
  assert.match(d.capabilityName, /^web\./);
  assert.ok(d.aliases.every(name => name.startsWith('web.')));
}
const calls = [];
const visibleCalls = [];
const visibleWorker = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  visibleCalls.push({ route: req.url, body: JSON.parse(raw) });
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({ ok: true, status: 'VISIBLE_FIXTURE_OBSERVED' }));
});
visibleWorker.listen(0, '127.0.0.1');
await once(visibleWorker, 'listening');
const worker = createServer(async (req, res) => {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  calls.push({ route: req.url, authorization: req.headers.authorization, body: JSON.parse(raw) });
  res.setHeader('content-type', 'application/json');
  const input = JSON.parse(raw);
  if (req.url === '/browser-status') {
    res.end(JSON.stringify({
      ok: true,
      runtime: {
        policy: { externalVisibleBrowser: true, browserMode: 'external-browser-cdp', maxFieldWrites: 80, maxFormFills: 20 },
        session: { fieldWriteCount: 80, formFillCount: 17 },
        browser: { pageCount: 4 },
      },
    }));
  } else if (req.url === '/browser-restart') {
    res.end(JSON.stringify({
      ok: true,
      after: { runtime: { session: { fieldWriteCount: 0, formFillCount: 0 }, browser: { pageCount: 4 } } },
    }));
  } else if (req.url === '/fill-after-approval' && input.approvalReceiptId === 'quota-fixture-receipt') {
    res.end(JSON.stringify({
      ok: false, status: 'WEB_RATE_LIMITED', automatic_retry_allowed: false,
      evidence: { kind: 'form-fill', limit: 20, used: 20, windowSeconds: 60, retryAfterSeconds: 12, requestedWrites: 1 },
    }));
  } else if (input.selector === '#boundary-fixture') {
    const id='A'.repeat(32);
    res.end(JSON.stringify({ok:false,status:'WEB_CAPTCHA_ACTION_REQUIRED',targetId:id,evidence:{targetId:id,boundary:{targetId:id,type:'captcha',targetUrl:'https://example.invalid/',source:'playwright-visible-dom',observedAt:new Date().toISOString(),visibleChallengeWidget:true}}}));
  } else if (input.selector === '#timeout-fixture') {
    // Stay pending beyond the bridge's default deadline; cancel when it aborts.
    const timer = setTimeout(() => res.end(JSON.stringify({ ok: true, status: 'WEB_FIXTURE_OBSERVED' })), 120000);
    res.once('close', () => clearTimeout(timer));
  } else res.end(JSON.stringify({ ok: true, status: req.url === '/browser-targets' ? 200 : 'WEB_FIXTURE_OBSERVED' }));
});
worker.listen(0, '127.0.0.1');
await once(worker, 'listening');
const oldUrl = process.env.BROWSER_MCP_BROWSER_WORKER_URL;
const oldVisibleUrl = process.env.BROWSER_MCP_VISIBLE_WORKER_URL;
const oldToken = process.env.BROWSER_MCP_BROWSER_WORKER_TOKEN;
process.env.BROWSER_MCP_BROWSER_WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
process.env.BROWSER_MCP_VISIBLE_WORKER_URL = `http://127.0.0.1:${visibleWorker.address().port}`;
process.env.BROWSER_MCP_BROWSER_WORKER_TOKEN = 'fixture-only-not-a-production-secret';
try {
  const registered = new Map();
  registerWebDomainBridgeTools({ registerTool(name, config, handler) { registered.set(name, { config, handler }); } }, { mode: 'bearer', bearerTokens: ['fixture'] });
  assert.equal(registered.size, consoleWebDomainToolNames.length);
  const submitSchema=registered.get('write.web.form.submit').config.inputSchema;
  const expectedOutcome={url:'https://example.invalid/done',element:{selector:'#status',text:'Received'}};
  const parsed=submitSchema.parse({approved:true,approvalText:'SUBMIT',browserSession:'visible',expectedOutcome});
  assert.deepEqual(parsed.expectedOutcome,expectedOutcome);
  assert.equal(submitSchema.safeParse({approved:true,approvalText:'SUBMIT',expectedOutcome:{url:expectedOutcome.url}}).success,false);
  const inputs = {
    'read_.web.page.viewport': { targetId:'a'.repeat(32) },
    'read_.web.page.element.inspect': { targetId:'a'.repeat(32),selector:'#fixture' },
    'write.web.page.scroll': {expectedTargetId:'a'.repeat(32),expectedPageRevision:'b'.repeat(64),expectedFormRevision:'c'.repeat(64),direction:'down',amount:300},
    'write.web.target.open': { url: 'https://example.invalid/fixture' },
    'write.web.job.open': { url: 'https://example.invalid/fixture' },
    'write.web.form.proposal.preview': { fields: [] },
    'write.web.form.fill': { approved: false, approvalText: '', fields: [] },
    'write.web.form.upload': { approved: false, approvalText: '', artifactRef: 'fixture.txt' },
    'write.web.form.submit': { approved: false, approvalText: '' },
  };
  const correlated = new Set(['web.click', 'web.fill_after_approval', 'web.upload_artifact', 'web.submit_after_approval']);
  for (const d of definitions) {
    const tool = registered.get(d.consoleName);
    assert.equal(tool.config.annotations.readOnlyHint, d.access === 'read');
    assert.doesNotMatch(tool.config.description, /unavailable/);
    const input = tool.config.inputSchema.parse(inputs[d.consoleName] ?? {});
    const response = await runWithMcpRequestContext('web-bridge-regression', () => tool.handler(input));
    if (d.route === '/browser-targets') { const body = JSON.parse(response.content[0].text); assert.equal(body.http_status, 200); assert.equal(typeof body.status, 'string'); }
    if (d.consoleName === 'write.web.form.proposal.preview') {
      assert.equal(JSON.parse(response.content[0].text).status, 'WEB_BROWSER_WORKER_CONFIGURATION_INVALID', 'Visible proposal preview must reject an unpinned fixture worker, not fall back to isolated.');
      continue;
    }
    if (d.consoleName === 'write.web.form.fill') {
      assert.equal(JSON.parse(response.content[0].text).status, 'WEB_APPROVAL_REQUIRED');
      continue;
    }
    const observed = calls.at(-1);
    assert.equal(observed.route, d.route);
    assert.equal(observed.authorization, 'Bearer fixture-only-not-a-production-secret');
    if (correlated.has(d.capabilityName)) assert.equal(observed.body.correlation.invocationId, 'web-bridge-regression');
    if ('approved' in input) assert.equal(observed.body.approved, false, 'Bridge must not grant approval.');
  }
  const capture = registered.get('read_.web.page.capture').config.inputSchema.parse({browserSession:'visible',targetId:'A'.repeat(32),screenshot:true});
  assert.equal(capture.targetId, 'A'.repeat(32));
  const previewSchema = registered.get('write.web.form.proposal.preview').config.inputSchema;
  const pinnedPreview = previewSchema.parse({ browserSession: 'visible', targetId: 'B'.repeat(32), fields: [] });
  assert.equal(pinnedPreview.browserSession, 'visible');
  assert.equal(pinnedPreview.targetId, 'B'.repeat(32));
  assert.throws(() => previewSchema.parse({ browserSession: 'visible', targetId: 'not-a-target', fields: [] }));
  const visibleTool = registered.get('write.web.browser.bind');
  const visibleInput = visibleTool.config.inputSchema.parse({ browserSession: 'visible', targetId: 'test-visible-target' });
  assert.equal(visibleInput.browserSession, 'visible');
  const visibleResult = JSON.parse((await visibleTool.handler(visibleInput)).content[0].text);
  assert.equal(visibleResult.status, 'WEB_TARGET_NOT_FOUND_IN_ANY_SESSION', 'Exact binding must reject missing targets without session fallback.');
  assert.equal(visibleCalls.length, 0);
  process.env.BROWSER_MCP_VISIBLE_WORKER_URL = process.env.BROWSER_MCP_BROWSER_WORKER_URL;
  assert.equal(JSON.parse((await visibleTool.handler(visibleInput)).content[0].text).status, 'WEB_TARGET_NOT_FOUND_IN_ANY_SESSION');
  assert.equal(calls.length, consoleWebDomainToolNames.length, 'Visible proposal preview cannot fall back to the isolated worker.');
  const secretFields = [{ controlId: 'fixture-field', secretRef: 'fixture-ref' }];
  const pairFields = [...secretFields, { controlId: 'fixture-confirmation', secretRef: 'fixture-ref' }];
  const fillSchema = registered.get('write.web.form.fill').config.inputSchema;
  assert.deepEqual(fillSchema.parse({ browserSession: 'visible', approved: true, approvalText: 'APPLY', fields: pairFields }).fields, pairFields);
  assert.match(registered.get('write.web.form.fill').config.description, /one or two exact password fields/);
  const beforeSecretCalls = calls.length;
  for (const browserSession of ['isolated', 'grants', 'background', 'visible']) {
    const secretResult = JSON.parse((await registered.get('write.web.form.fill').handler({
      browserSession, approved: true, approvalText: 'APPLY', expectedTargetId: 'A'.repeat(32),
      approvalReceiptId: 'fixture-receipt', fields: secretFields,
    })).content[0].text);
    assert.equal(secretResult.ok, false);
    assert.equal(secretResult.status, 'WEB_SECRET_FILL_DENIED');
    assert.equal(secretResult.automatic_retry_allowed, false);
    assert.equal('error' in secretResult, false, 'Secret failures must not expose worker errors.');
  }
  assert.equal(calls.length, beforeSecretCalls, 'Secret references must never fall back to the ordinary fill worker.');
  const click = registered.get('write.web.page.click');
  const timeoutInput = click.config.inputSchema.parse({ selector: '#timeout-fixture' });
  const timeout = JSON.parse((await click.handler(timeoutInput)).content[0].text);
  assert.equal(timeout.status, 'WEB_BROWSER_WORKER_TIMEOUT', 'A request deadline is not evidence of a dead worker.');
  assert.equal(timeout.outcome_unknown, true, 'Timed-out writes may still complete.');
  assert.equal(timeout.automatic_retry_allowed, false, 'Never duplicate a timed-out mutation automatically.');
  process.env.BROWSER_MCP_BROWSER_WORKER_URL = 'http://example.invalid:8791';
  const result = await registered.get('read_.web.form.inspect').handler({});
  assert.equal(JSON.parse(result.content[0].text).status, 'WEB_BROWSER_WORKER_CONFIGURATION_INVALID');
  assert.equal(calls.length, consoleWebDomainToolNames.length + 1, 'Non-loopback worker must never receive requests.');
  process.env.BROWSER_MCP_BROWSER_WORKER_URL = `http://127.0.0.1:${worker.address().port}`;
  const callStart = calls.length;
  const implicitVisible = JSON.parse((await registered.get('write.web.form.fill').handler({
    expectedTargetId: 'target-fixture', approved: true, approvalReceiptId: 'receipt-fixture',
    expectedPageRevision: 'page-fixture', expectedFormRevision: 'form-fixture',
  })).content[0].text);
  assert.equal(implicitVisible.status, 'WEB_BROWSER_WORKER_CONFIGURATION_INVALID',
    'An exact-target form write defaults to the pinned visible worker');
  assert.equal(calls.length, callStart, 'Visible configuration failure must not fall back to isolated');
  assert.equal(visibleCalls.length, 0, 'A non-pinned visible fixture endpoint must not receive requests');
  const ordinaryFill = registered.get('write.web.form.fill');
  const approvedFill = {browserSession:'isolated',approved:true,approvalReceiptId:'receipt-fixture',
    expectedTargetId:'target-fixture',expectedPageRevision:'page-fixture',expectedFormRevision:'form-fixture',
    fields:[{controlId:'fixture:field',value:'test value'}]};
  assert.equal(ordinaryFill.config.inputSchema.parse(approvedFill).approvalText,undefined);
  for (const patch of [{approved:false},{approvalReceiptId:undefined},{expectedFormRevision:undefined}]) {
    const refused = JSON.parse((await ordinaryFill.handler({...approvedFill,...patch})).content[0].text);
    assert.equal(refused.status,'WEB_APPROVAL_REQUIRED');
    assert.doesNotMatch(JSON.stringify(refused),/APPLY/);
    const legacy = JSON.parse((await ordinaryFill.handler({...approvedFill,approvalText:'APPLY',...patch})).content[0].text);
    assert.equal(legacy.status,'WEB_APPROVAL_REQUIRED','Legacy text never replaces scoped approval');
  }
  assert.equal(calls.length,callStart,'Unapproved or unbound fills never reach the worker');
  const quota = JSON.parse((await registered.get('write.web.form.fill').handler({
    browserSession: 'isolated',
    approved: true,
    approvalReceiptId: 'quota-fixture-receipt',
    expectedTargetId: 'target-fixture', expectedPageRevision: 'page-fixture', expectedFormRevision: 'form-fixture',
    fields: [{ controlId: 'fixture:field', value: 'test value' }],
  })).content[0].text);
  assert.equal(quota.status, 'WEB_RATE_LIMITED');
  assert.equal(calls.at(-1).body.approvalText, 'APPLY');
  assert.equal(quota.ok, false, 'Rate denial is not a successful fill.');
  assert.equal(quota.evidence.windowSeconds, 60);
  assert.equal(quota.evidence.retryAfterSeconds, 12);
  assert.equal(quota.evidence.limit, 20);
  assert.deepEqual(calls.slice(callStart).map(c => c.route), ['/fill-after-approval'],
    'Quota denial must NOT restart/reconnect the worker, replay the fill, or submit.');
  assert.equal(classifyWebConsumerOutcome(quota).automaticRetryAllowed, false);
  const boundary=JSON.parse((await click.handler({selector:'#boundary-fixture'})).content[0].text);
  assert.equal(boundary.console_outcome.disposition,'waiting_human');
  assert.equal(boundary.console_outcome.automaticRetryAllowed,false);

  for (const [status, disposition] of [['WEB_APPROVAL_REQUIRED', 'approval_required'], ['WEB_TARGET_STALE', 'reinspect'], ['WEB_SUBMIT_VERIFIED', 'terminal_success'], ['WEB_SUBMIT_POSTCONDITION_UNVERIFIED', 'terminal_uncertain']]) {
    const outcome = classifyWebConsumerOutcome(status === 'WEB_SUBMIT_VERIFIED'
      ? {status,ok:true,verified:true,retrySafe:false}
      : {status});
    if (status === 'WEB_SUBMIT_VERIFIED') {
      assert.equal(classifyWebConsumerOutcome({status}).disposition,'terminal_uncertain',
        'Status-only submit success is not sufficient proof.');
    }
    assert.equal(outcome.disposition, disposition);
    assert.equal(outcome.automaticRetryAllowed, false);
  }
  console.log('Web domain bridge: PASS (20 schemas/routes, worker authentication, correlation, approval preservation, loopback guard, outcomes)');
} finally {
  if (oldUrl === undefined) delete process.env.BROWSER_MCP_BROWSER_WORKER_URL; else process.env.BROWSER_MCP_BROWSER_WORKER_URL = oldUrl;
  if (oldVisibleUrl === undefined) delete process.env.BROWSER_MCP_VISIBLE_WORKER_URL; else process.env.BROWSER_MCP_VISIBLE_WORKER_URL = oldVisibleUrl;
  if (oldToken === undefined) delete process.env.BROWSER_MCP_BROWSER_WORKER_TOKEN; else process.env.BROWSER_MCP_BROWSER_WORKER_TOKEN = oldToken;
  worker.close();
  visibleWorker.close();
  await Promise.all([once(worker, 'close'), once(visibleWorker, 'close')]);
}
