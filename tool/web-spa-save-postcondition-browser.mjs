import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { chromium } from '../playwright-worker/node_modules/@playwright/test/index.mjs';
import { sessionIdentity } from '../playwright-worker/src/action-identity.js';
import { assertFreshExpectation, observeExpectedOutcome } from '../playwright-worker/src/expected-outcome.js';
import { observeBoundSubmitOutcome, settleSubmitPostcondition } from '../playwright-worker/src/submit-postcondition.js';

const modes = ['visible', 'delayed', 'stale', 'hidden', 'hidden-ancestor', 'unrelated', 'validation', 'unbound'];
const server = createServer((req, res) => {
  const mode = new URL(req.url, 'http://localhost').searchParams.get('mode');
  const status = '<div id="save-result" role="status">Changes saved</div>';
  const landed = {
    hidden: status.replace('role=', 'style="opacity:0" role='),
    'hidden-ancestor': '<section style="opacity:0">' + status + '</section>',
    unrelated: status.replace('id="save-result"', 'id="autosave-result"'),
    validation: status + '<p>Please correct the errors below.</p>',
  }[mode] ?? status;
  res.setHeader('Content-Type', 'text/html');
  res.end('<button id="save">Save</button><main id="results">' + (mode === 'stale' ? status : '') + '</main>' +
    '<script>window.saves=0; window.showResult=()=>document.querySelector("#results").innerHTML=' +
    JSON.stringify(landed) + '; document.querySelector("#save").onclick=()=>{window.saves++;' +
    (mode === 'delayed' ? '' : 'window.showResult();') + '};</script>');
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  const executablePath = process.env.CONSOLE_WORKER_TEST_BROWSER_EXECUTABLE;
  browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext();
  const page = await context.newPage();
  const cdp = await context.newCDPSession(page);
  for (const mode of modes) {
    const url = 'http://127.0.0.1:' + server.address().port + '/profile?mode=' + mode;
    await page.goto(url);
    const expectedOutcome = mode === 'unbound' ? null : {
      url, element: { selector: '#save-result[role="status"]', text: 'Changes saved' }
    };
    const readIdentity = async () => {
      const { targetInfo } = await cdp.send('Target.getTargetInfo');
      return {targetId: targetInfo.targetId, browserSessionId: sessionIdentity(context)};
    };
    const observe = async () => {
      return {
        ...await readIdentity(), url: page.url(),
        visibleText: await page.locator('body').innerText(),
        expectedObservation: await observeExpectedOutcome(page, expectedOutcome),
      };
    };
    const before = await observe();
    if (mode === 'stale') {
      assert.throws(() => assertFreshExpectation(expectedOutcome, before), { webStatus: 'WEB_EXPECTED_OUTCOME_NOT_FRESH' });
      assert.equal(await page.evaluate(() => window.saves), 0);
      continue;
    }
    assertFreshExpectation(expectedOutcome, before);
    await page.locator('#save').click();
    const result = await settleSubmitPostcondition({
      before, expectedOutcome, requireIdentity: true, maxAttempts: 3, intervalMs: 0,
      sleep: async () => { if (mode === 'delayed') await page.evaluate(() => window.showResult()); },
      readSnapshot: async () => {
        if (expectedOutcome) return observeBoundSubmitOutcome({
          target: page, before, expected: expectedOutcome, readIdentity,
          // This local fixture contains no login/challenge boundary.
          assertNoBoundary: async () => {}
        });
        const after = await observe();
        return { after, visibleText: after.visibleText };
      }
    });
    const expected = mode === 'visible' || mode === 'delayed' ? 'WEB_SUBMIT_VERIFIED' :
      mode === 'validation' ? 'WEB_SUBMIT_VALIDATION_FAILED' : 'WEB_SUBMIT_POSTCONDITION_UNVERIFIED';
    assert.equal(result.status, expected, mode);
    if (expectedOutcome && result.verified) {
      assert.equal(result.after.targetId, before.targetId);
      assert.equal('fields' in result.after, false, 'post-submit proof must not read or expose form values');
    }
    assert.equal(result.retrySafe, false, mode);
    assert.equal(result.externalActionMayHaveOccurred, true, mode);
    assert.equal(page.url(), url, mode);
    assert.equal(await page.evaluate(() => window.saves), 1, mode);
    if (mode === 'delayed') assert.equal(result.observationAttempts, 2);
  }
  const before = {targetId:'a'.repeat(32),browserSessionId:'original'};
  await assert.rejects(observeBoundSubmitOutcome({
    target: page, before, expected: {element:{selector:'#save-result',text:'Changes saved'}},
    readIdentity: async()=>({...before,targetId:'b'.repeat(32)}),
    assertNoBoundary: async()=>assert.fail('foreign target must not be observed')
  }), {webStatus:'WEB_TARGET_STALE'});
  await assert.rejects(observeBoundSubmitOutcome({
    target: page, before, expected: {element:{selector:'#save-result',text:'Changes saved'}},
    readIdentity: async()=>before,
    assertNoBoundary: async()=>{throw Error('fixture human boundary');}
  }), /fixture human boundary/);
  console.log(`WEB_SPA_SAVE_POSTCONDITION_PASS ${modes.length}/${modes.length}`);
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
