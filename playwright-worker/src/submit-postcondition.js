import { requireActionIdentity, sameActionIdentity } from './action-identity.js';
import { expectedTransition, observeExpectedOutcome } from './expected-outcome.js';

// The approved selector can prove a postcondition without re-enumerating
// fields, frames, and submit controls on every poll of a large SPA.
export async function observeBoundSubmitOutcome({ target, before, expected, readIdentity, assertNoBoundary }) {
  const identity = await readIdentity();
  requireActionIdentity(before, identity);
  const url = target.url();
  await assertNoBoundary();
  const start = await target.evaluate(() => ({
    url: location.href, timeOrigin: performance.timeOrigin,
    visibleText: String(window.document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 16000)
  }));
  const expectedObservation = await observeExpectedOutcome(target, expected);
  const end = await target.evaluate(() => ({ url: location.href, timeOrigin: performance.timeOrigin }));
  const after = await readIdentity();
  requireActionIdentity(identity, after);
  if (target.isClosed() || target.url() !== url || start.url !== url || end.url !== url ||
      start.timeOrigin !== end.timeOrigin) {
    const error = new Error('Document changed during submit outcome observation.');
    error.webStatus = 'WEB_TARGET_STALE';
    throw error;
  }
  return { after: { ...after, url, expectedObservation }, visibleText: start.visibleText };
}

/**
 * Observe a single already-triggered submit without ever repeating its mutation.
 * A transient SPA transition may reveal the confirmation several moments later.
 * Capture errors preserve the unknown-outcome state, not permission to retry.
 */
export async function settleSubmitPostcondition({
  before,
  readSnapshot,
  requireIdentity = false,
  expectedOutcome = null,
  timeoutMs = 12000,
  maxAttempts = 12,
  intervalMs = 750,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
}) {
  if (typeof readSnapshot !== 'function') throw new TypeError('readSnapshot is required');
  const attempts = Math.min(16, Math.max(1, Number.isInteger(maxAttempts) ? maxAttempts : 12));
  const pause = Math.min(1500, Math.max(0, Number.isFinite(intervalMs) ? intervalMs : 750));
  const deadline = performance.now() + Math.min(12000, Math.max(1, Number.isFinite(timeoutMs) ? timeoutMs : 12000));
  let latest = null;
  let lastError = null;
  let observedAttempts = 0;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) await sleep(Math.min(pause, Math.max(0, deadline-performance.now())));
    if (performance.now() >= deadline) break;
    try {
      // Do not race a pending capture and release worker admission early.
      // Late evidence cannot verify an action, even if it matches.
      observedAttempts++;
      const snapshot = await readSnapshot();
      if (performance.now() >= deadline) { latest=null; lastError='observation-deadline-exceeded'; break; }
      if (!snapshot?.after) throw new Error('No page evidence');
      if (requireIdentity && !sameActionIdentity(before, snapshot.after)) {
        return { ok: false, status: 'WEB_SUBMIT_POSTCONDITION_UNVERIFIED', verified: false,
          retrySafe: false, externalActionMayHaveOccurred: true, observationAttempts: attempt,
          evidence: { kind: 'action-identity-lost' } };
      }
      const result = classifySubmitPostcondition({
        before,
        after: snapshot.after,
        visibleText: snapshot.visibleText,
        expectedOutcome
      });
      latest = { ...result, externalActionMayHaveOccurred:true, after: snapshot.after, observationAttempts: attempt };
      // A form may display stale validation text while the accepted submission
      // is still navigating to its confirmation screen. Only success is final.
      if (result.verified) return latest;
    } catch (error) {
      if (requireIdentity && error?.webStatus === 'WEB_TARGET_STALE') {
        return { ok: false, status: 'WEB_SUBMIT_POSTCONDITION_UNVERIFIED', verified: false,
          retrySafe: false, externalActionMayHaveOccurred: true, observationAttempts: attempt,
          evidence: { kind: 'action-identity-lost' } };
      }
      latest = null;
      lastError = String(error?.message || error).slice(0, 300);
    }
  }
  return latest
    ? { ...latest, observationAttempts: observedAttempts, ...(lastError ? { lastObservationError: lastError } : {}) }
    : {
        ok: false,
        status: 'WEB_SUBMIT_POSTCONDITION_UNVERIFIED',
        verified: false,
        retrySafe: false,
        externalActionMayHaveOccurred: true,
        observationAttempts: observedAttempts,
        evidence: { kind: 'observation-unavailable', lastObservationError: lastError }
      };
}

export function classifySubmitPostcondition({ before, after, visibleText, expectedOutcome = null }) {
  const text = normalize(visibleText);
  const lower = text.toLowerCase();

  const confirmationPatterns = [
    /application (?:has been )?submitted/,
    /application received/,
    /your application has been received/,
    /thank you for applying/,
    /we (?:have )?received your application/,
    /thank you for (?:your )?(?:application|submission)/,
    /successfully submitted/,
    /submission (?:is )?complete/,
    /confirmation (?:number|id|code)/,
    /your response has been recorded/,
    /your submission has been received/
  ];

  const validationPatterns = [
    /please correct the (?:errors?|following)/,
    /please fix the (?:errors?|following)/,
    /this field is required/,
    /there (?:is|are) .* errors?/,
    /unable to submit/,
    /submission failed/,
    /invalid security code/,
    /security code (?:expired|invalid)/,
    /incorrect (?:security )?code/
  ];

  // Ignore boilerplate or errors already present in the approved pre-submit
  // snapshot. Greenhouse adds '* indicates a required field' to every form.
  const beforeText = normalize(before?.visibleText).toLowerCase();
  const validationMatch = validationPatterns.find(pattern =>
    pattern.test(lower) && !pattern.test(beforeText));
  if (validationMatch) {
    return {
      ok: false,
      status: 'WEB_SUBMIT_VALIDATION_FAILED',
      verified: false,
      retrySafe: false,
      evidence: {
        kind: 'validation-text',
        text: extractEvidence(text, validationMatch)
      }
    };
  }

  // A job page can quote a success phrase in an FAQ or template before
  // submission. It is confirmation evidence only when it appears newly or on
  // a distinct confirmation/thank-you route reached after the approved click.
  const reachedConfirmationRoute = Boolean(before?.url && after?.url && before.url !== after.url &&
    /\/(?:confirmation|thank-you|submitted)(?:[/?#]|$)/i.test(after.url));
  if (expectedOutcome) {
    const verified = expectedTransition(expectedOutcome,before,after);
    return {ok:verified,verified,retrySafe:false,externalActionMayHaveOccurred:true,
      status:verified?'WEB_SUBMIT_VERIFIED':'WEB_SUBMIT_POSTCONDITION_UNVERIFIED',
      evidence:{kind:verified?'explicit-expected-outcome-observed':'explicit-expected-outcome-unverified'}};
  }
  const confirmationMatch = confirmationPatterns.find(pattern =>
    pattern.test(lower) && (!pattern.test(beforeText) || reachedConfirmationRoute));
  if (confirmationMatch) {
    return {
      ok: true,
      status: 'WEB_SUBMIT_VERIFIED',
      verified: true,
      retrySafe: false,
      evidence: {
        kind: 'confirmation-text',
        text: extractEvidence(text, confirmationMatch)
      }
    };
  }

  const urlChanged = Boolean(before?.url && after?.url && before.url !== after.url);
  const pageRevisionChanged = Boolean(
    before?.pageRevision &&
    after?.pageRevision &&
    before.pageRevision !== after.pageRevision
  );

  return {
    ok: false,
    status: 'WEB_SUBMIT_POSTCONDITION_UNVERIFIED',
    verified: false,
    retrySafe: false,
    externalActionMayHaveOccurred: true,
    evidence: {
      kind: 'insufficient-confirmation-evidence',
      urlChanged,
      pageRevisionChanged,
      beforeUrl: before?.url ?? null,
      afterUrl: after?.url ?? null
    }
  };
}

function normalize(value) {
  return String(value || '').replace(/\s+/g, ' ').trim().slice(0, 20000);
}

function extractEvidence(text, pattern) {
  const match = pattern.exec(text.toLowerCase());
  if (!match || typeof match.index !== 'number') {
    return text.slice(0, 300);
  }

  const start = Math.max(0, match.index - 100);
  const end = Math.min(text.length, match.index + match[0].length + 160);
  return text.slice(start, end);
}
