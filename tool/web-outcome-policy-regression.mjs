import assert from "node:assert/strict";
import fs from "node:fs";

const source = fs.readFileSync(new URL("../src/Consumer/Web/WebOutcomePolicy.ts", import.meta.url), "utf8");

for (const token of [
  '"WEB_HUMAN_ACTION_REQUIRED"',
  '"waiting_human"',
  '"WEB_TARGET_STALE"',
  '"WEB_PAGE_REVISION_STALE"',
  '"WEB_FORM_REVISION_STALE"',
  '"reinspect"',
  '"WEB_SUBMIT_VALIDATION_FAILED"',
  '"needs_correction"',
  '"WEB_SUBMIT_VERIFIED"',
  '"terminal_success"',
  '"WEB_SUBMIT_POSTCONDITION_UNVERIFIED"',
  '"terminal_uncertain"',
  'automaticSubmitRetryAllowed: false',
  'never automatically repeat submit',
]) {
  assert.equal(source.includes(token), true, `Web outcome policy invariant missing: ${token}`);
}

assert.equal(
  source.includes('executionOwner: "console-mcp"'),
  true,
  "Console MCP must own Web execution outcome policy",
);

console.log("Console Web outcome policy regression passed.");


const { classifyWebConsumerOutcome } = await import('../dist/Consumer/Web/WebOutcomePolicy.js');
for (const status of ['WEB_COOKIE_ACTION_REQUIRED','WEB_CAPTCHA_ACTION_REQUIRED','WEB_MFA_ACTION_REQUIRED']) {
  const outcome=classifyWebConsumerOutcome({ok:false,status});
  assert.equal(outcome.disposition,'reinspect',status);
  assert.equal(outcome.automaticRetryAllowed,false,status);
  assert.equal(outcome.manualResumeAllowed,true,status);
  assert.equal(outcome.finalExternalActionMayHaveOccurred,false,status);
}
assert.equal(classifyWebConsumerOutcome({status:'WEB_UNKNOWN_ACTION_REQUIRED'}).disposition,'failed');
for (const status of ['WEB_SECRET_FILL_VERIFIED', 'WEB_SECRET_LOCAL_CLEANUP_REQUIRED', 'WEB_SECRET_FILL_DENIED']) {
  const result = classifyWebConsumerOutcome({ ok: status === 'WEB_SECRET_FILL_VERIFIED', status, local_cleanup_required: true });
  assert.equal(result.disposition, 'waiting_human');
  assert.equal(result.automaticRetryAllowed, false);
  assert.equal(result.finalExternalActionMayHaveOccurred, false);
  assert.match(result.recommendedAction, /local operator/);
}
console.log('Secret quarantine outcome regression passed.');

const unknownHuman = classifyWebConsumerOutcome({ok:false,status:'WEB_HUMAN_ACTION_REQUIRED'});
assert.equal(unknownHuman.disposition,'reinspect','Unproven human need must not be presumed');
assert.equal(unknownHuman.reasonCode,'WEB_CAUSE_UNDETERMINED');
assert.equal(unknownHuman.resolution.actor,'engineering');
const evidence=(type)=>({targetId:'A'.repeat(32),boundary:{targetId:'A'.repeat(32),type,targetUrl:'https://example.invalid/',source:'playwright-visible-dom',observedAt:new Date().toISOString(),visibleChallengeWidget:true}});
const login = classifyWebConsumerOutcome({ok:false,status:'WEB_HUMAN_ACTION_REQUIRED',evidence:evidence('login_required')});
assert.equal(login.disposition,'waiting_human');
assert.equal(login.reasonCode,'WEB_AUTH_LOGIN_REQUIRED');
assert.equal(login.resolution.actor,'human');
const amazonConsent = classifyWebConsumerOutcome({ok:false,status:'WEB_HUMAN_ACTION_REQUIRED',
  evidence:evidence('consent_required')});
assert.equal(amazonConsent.status,'WEB_HUMAN_ACTION_REQUIRED');
assert.equal(amazonConsent.disposition,'waiting_human');
assert.equal(amazonConsent.reasonCode,'WEB_COOKIE_CONSENT_REQUIRED');
assert.equal(amazonConsent.resolution.actor,'human');
assert.equal(amazonConsent.resolution.action,'REVIEW_CONSENT');
const mismatch = classifyWebConsumerOutcome({ok:false,status:'WEB_VISIBLE_SESSION_REQUIRED',reason:'VISIBILITY_UNKNOWN',
  evidence:{x11Diagnostic:{stage:'window_mismatch'}}});
assert.equal(mismatch.disposition,'reinspect');
assert.equal(mismatch.reasonCode,'WEB_WINDOW_FOREGROUND_MISMATCH');
assert.equal(mismatch.resolution.actor,'browser_supervisor');
for (const [stage, expected] of [
  ['window_not_found', 'WEB_WINDOW_NOT_FOUND'],
  ['window_not_visible', 'WEB_WINDOW_NOT_VISIBLE'],
  ['process_scope_mismatch', 'WEB_PROCESS_SCOPE_MISMATCH'],
  ['socket_owner_unresolved', 'WEB_CDP_SOCKET_OWNER_UNRESOLVED'],
  ['unrecognized_stage', 'WEB_VISIBILITY_PROOF_UNDETERMINED'],
]) {
  const result = classifyWebConsumerOutcome({ok:false,status:'WEB_VISIBLE_SESSION_REQUIRED',
    reason:'VISIBILITY_UNKNOWN',evidence:{x11Diagnostic:{stage}}});
  assert.equal(result.reasonCode,expected,stage);
  assert.equal(result.disposition,'reinspect',stage);
  assert.equal(result.automaticRetryAllowed,false,stage);
}
for (const [stage, expected] of [
  ['window-hidden', 'WEB_WINDOW_NOT_VISIBLE'],
  ['window-minimized', 'WEB_WINDOW_NOT_VISIBLE'],
  ['window-not-foreground', 'WEB_WINDOW_FOREGROUND_MISMATCH'],
  ['foreground-changed', 'WEB_WINDOW_FOREGROUND_CHANGED'],
  ['window-owner-unavailable', 'WEB_WINDOW_IDENTITY_UNVERIFIED'],
  ['window-ambiguous', 'WEB_TARGET_SELECTION_AMBIGUOUS'],
  ['unknown-windows-stage', 'WEB_VISIBILITY_PROOF_UNDETERMINED'],
]) {
  const result = classifyWebConsumerOutcome({ok:false,status:'WEB_VISIBLE_SESSION_REQUIRED',
    reason:'VISIBILITY_UNKNOWN',evidence:{windowsDiagnostic:{stage}}});
  assert.equal(result.reasonCode,expected,stage);
  assert.equal(result.automaticRetryAllowed,false,stage);
}
for(const status of ["WEB_WINDOW_NOT_FOUND","WEB_CDP_SOCKET_OWNER_UNRESOLVED","WEB_PROCESS_SCOPE_MISMATCH","WEB_WINDOW_FOREGROUND_CHANGED"]){
 const result=classifyWebConsumerOutcome({ok:false,status});
 assert.equal(result.disposition,"reinspect");assert.equal(result.automaticRetryAllowed,false);
}
const lockPriority=classifyWebConsumerOutcome({ok:false,status:"WEB_VISIBLE_SESSION_REQUIRED",reason:"SESSION_LOCKED",evidence:{x11Diagnostic:{stage:"window_not_found"}}});
assert.equal(lockPriority.disposition,"waiting_human");
const ambiguous = classifyWebConsumerOutcome({ok:false,status:'WEB_VISIBLE_SESSION_REQUIRED',reason:'AMBIGUOUS_VISIBLE_SESSIONS'});
assert.equal(ambiguous.reasonCode,'WEB_TARGET_SELECTION_AMBIGUOUS');
assert.equal(ambiguous.resolution.action,'BIND_EXACT_TARGET');
const busy = classifyWebConsumerOutcome({ok:false,status:'WEB_VISIBLE_SESSION_REQUIRED',reason:'VISIBLE_SESSION_BUSY'});
assert.equal(busy.reasonCode,'WEB_SESSION_LEASE_BUSY');
const undetermined = classifyWebConsumerOutcome({ok:false,status:'WEB_VISIBLE_SESSION_REQUIRED',reason:'NONEXISTENT_REASON'});
assert.equal(undetermined.disposition,'reinspect');
assert.equal(undetermined.reasonCode,'WEB_CAUSE_UNDETERMINED');
console.log('Evidence-backed Web reason canonicalization regression passed.');

for (const [status, reason, expectedCode, disposition] of [
  ['WEB_CDP_SESSION_UNAVAILABLE', 'SESSION_UNAVAILABLE', 'WEB_CDP_SESSION_UNAVAILABLE', 'reinspect'],
  ['WEB_NATIVE_WINDOW_NOT_VISIBLE', 'SESSION_NOT_VISIBLE', 'WEB_NATIVE_WINDOW_NOT_VISIBLE', 'reinspect'],
  ['WEB_GUI_SESSION_LOCKED', 'SESSION_LOCKED', 'WEB_GUI_SESSION_LOCKED', 'waiting_human'],
  ['WEB_SESSION_LEASE_BUSY', 'VISIBLE_SESSION_BUSY', 'WEB_SESSION_LEASE_BUSY', 'reinspect'],
  ['WEB_POST_OPERATION_PROOF_LOST', 'POST_OPERATION_VISIBILITY_UNKNOWN', 'WEB_POST_OPERATION_PROOF_LOST', 'terminal_uncertain'],
]) {
  const outcome = classifyWebConsumerOutcome({ok:false,status,reason});
  assert.equal(outcome.reasonCode, expectedCode, status);
  assert.equal(outcome.disposition, disposition, status);
  assert.equal(outcome.automaticRetryAllowed, false, status);
}
console.log('Granular Web session outcome regression passed.');

for (const [status, expectedActor] of [
  ['WEB_CDP_SESSION_UNAVAILABLE', 'browser_supervisor'],
  ['WEB_GUI_SESSION_LOCKED', 'human'],
  ['WEB_POST_OPERATION_PROOF_LOST', 'engineering'],
  ['WEB_NATIVE_WINDOW_NOT_VISIBLE', 'browser_supervisor'],
]) {
  const outcome = classifyWebConsumerOutcome({ok:false,status});
  assert.equal(outcome.reasonCode, status, `status-only canonicalization: ${status}`);
  assert.equal(outcome.resolution?.actor, expectedActor, status);
  assert.equal(outcome.automaticRetryAllowed, false, status);
}
for (const failure of [
  { status: 'WEB_POST_OPERATION_PROOF_LOST' },
  { status: 'WEB_VISIBILITY_PROOF_UNDETERMINED', reason: 'POST_OPERATION_VISIBILITY_UNKNOWN' },
]) {
  const result = classifyWebConsumerOutcome(failure);
  assert.equal(result.disposition, 'terminal_uncertain', 'Lost post-operation proof is never a safe retry');
  assert.equal(result.finalExternalActionMayHaveOccurred, true);
  assert.equal(result.automaticRetryAllowed, false);
}
for (const failure of [
  { status: 'WEB_GUI_SESSION_LOCKED', outcome_unknown: true },
  { status: 'WEB_BROWSER_TARGET_STALE', externalActionMayHaveOccurred: true },
  { status: 'WEB_VISIBLE_SESSION_REQUIRED', outcome_unknown: true },
]) {
  const result = classifyWebConsumerOutcome(failure);
  assert.equal(result.disposition, 'terminal_uncertain', 'Uncertain mutation must override visibility denial');
  assert.equal(result.finalExternalActionMayHaveOccurred, true);
  assert.equal(result.automaticRetryAllowed, false);
}
const verifiedWithActionFlag = classifyWebConsumerOutcome({
  ok: true, verified: true, retrySafe: false, status: 'WEB_SUBMIT_VERIFIED', externalActionMayHaveOccurred: true,
});
assert.equal(verifiedWithActionFlag.disposition, 'terminal_success');
assert.equal(verifiedWithActionFlag.finalExternalActionMayHaveOccurred, true);
assert.equal(verifiedWithActionFlag.automaticRetryAllowed, false);
console.log('Status-only granular Web failures regression passed.');

const proven = { ok:true, verified:true, retrySafe:false, status:'WEB_SUBMIT_VERIFIED' };
for (const override of [{ok:false},{verified:false},{verified:undefined},{retrySafe:true},{retrySafe:undefined},{outcome_unknown:true},{automatic_retry_allowed:true},{reason:'POST_OPERATION_VISIBILITY_UNKNOWN'}]) {
  const q=classifyWebConsumerOutcome({...proven,...override});
  assert.equal(q.disposition,'terminal_uncertain');
  assert.equal(q.automaticRetryAllowed,false);
  assert.equal(q.finalExternalActionMayHaveOccurred,true);
}
assert.equal(classifyWebConsumerOutcome(proven).disposition,'terminal_success');
console.log('Contradictory submit envelope regression passed.');

for(const [status,type] of [['WEB_CAPTCHA_ACTION_REQUIRED','captcha'],['WEB_MFA_ACTION_REQUIRED','two_factor'],['WEB_COOKIE_ACTION_REQUIRED','consent_required'],['WEB_AUTH_ACTION_REQUIRED','login_required']]){
 const result={ok:false,status,evidence:evidence(type)};
 assert.equal(classifyWebConsumerOutcome(result,'A'.repeat(32)).disposition,'waiting_human');
 assert.equal(classifyWebConsumerOutcome(result,'B'.repeat(32)).disposition,'reinspect');
 for(const patch of [{observedAt:new Date(Date.now()-121000).toISOString()},{observedAt:new Date(Date.now()+10000).toISOString()},{source:'untrusted'},{targetId:'B'.repeat(32)},{type:'unsupported_control'}]){
  const changed={...result,evidence:{...result.evidence,boundary:{...result.evidence.boundary,...patch}}};
  assert.equal(classifyWebConsumerOutcome(changed).disposition,'reinspect');
 }
 if(type==='captcha'){
  result.evidence.boundary.visibleChallengeWidget=false;
  assert.equal(classifyWebConsumerOutcome(result).disposition,'reinspect');
 }
}
console.log('EXACT_HUMAN_BOUNDARY_CONSUMER_PASS');


const legacyQuota = classifyWebConsumerOutcome({
  status: "WEB_OPERATION_LIMIT_REACHED", ok: false, evidence: { limit: 20 },
});
assert.equal(legacyQuota.disposition, "reinspect");
assert.equal(legacyQuota.reasonCode, "WEB_OPERATION_LIMIT_REACHED");
assert.deepEqual(legacyQuota.resolution, { actor: "engineering", action: "INSPECT_PROVIDER_QUOTA_EVIDENCE" });
assert.equal(legacyQuota.automaticRetryAllowed, false);
assert.match(legacyQuota.recommendedAction, /without a verified reset time/);
assert.match(legacyQuota.recommendedAction, /do not rotate the browser or replay the fill/);
assert.match(legacyQuota.recommendedAction, /fresh approval/);
const modernQuota = classifyWebConsumerOutcome({
  status: "WEB_RATE_LIMITED", ok: false, evidence: { retryAfterSeconds: 7 },
});
assert.equal(modernQuota.reasonCode, "WEB_RATE_LIMITED");
assert.equal(modernQuota.automaticRetryAllowed, false);
assert.match(modernQuota.recommendedAction, /retryAfterSeconds/);
for (const evidence of [undefined, null, {}, ...[0, -1, 0.5, "7", Infinity].map(retryAfterSeconds => ({ retryAfterSeconds }))]) {
  const outcome = classifyWebConsumerOutcome({ status: "WEB_RATE_LIMITED", ok: false, evidence });
  assert.equal(outcome.disposition, "reinspect");
  assert.equal(outcome.reasonCode, "WEB_RATE_LIMITED");
  assert.deepEqual(outcome.resolution, { actor: "engineering", action: "INSPECT_PROVIDER_QUOTA_EVIDENCE" });
  assert.equal(outcome.automaticRetryAllowed, false);
  assert.match(outcome.recommendedAction, /no verified reset time/);
  assert.match(outcome.recommendedAction, /fresh approval/);
}
assert.equal(classifyWebConsumerOutcome({ status: "WEB_OPERATION_LIMIT_REACHED",
  outcome_unknown: true }).disposition, "terminal_uncertain");
console.log("LEGACY_QUOTA_DIAGNOSTIC_PASS");
