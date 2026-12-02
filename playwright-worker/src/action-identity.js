import { randomUUID } from 'node:crypto';

const contexts = new WeakMap();
export function sessionIdentity(context) {
  if (!context || typeof context !== 'object') throw new TypeError('Browser context required');
  if (!contexts.has(context)) contexts.set(context, randomUUID());
  return contexts.get(context);
}

export function sameActionIdentity(before, after) {
  return Boolean(before && after &&
    typeof before.targetId === 'string' && /^[a-f0-9]{32}$/i.test(before.targetId) &&
    before.targetId === after.targetId &&
    typeof before.browserSessionId === 'string' && before.browserSessionId.length > 0 &&
    before.browserSessionId === after.browserSessionId);
}

export function requireActionIdentity(before, after = before) {
  if (!sameActionIdentity(before, after)) {
    const error = new Error('Exact CDP target or attached browser context identity unavailable or changed.');
    error.webStatus = 'WEB_TARGET_STALE';
    throw error;
  }
}

export function observedControlState(node) {
  return {
    checked: typeof node.checked === 'boolean' ? node.checked : null,
    selected: typeof node.selected === 'boolean' ? node.selected : null,
    ariaChecked: node.getAttribute('aria-checked'),
    ariaPressed: node.getAttribute('aria-pressed'),
    ariaSelected: node.getAttribute('aria-selected'),
    ariaExpanded: node.getAttribute('aria-expanded')
  };
}

export function verifiedClickTransition(before, after) {
  if (!sameActionIdentity(before, after)) return false;
  const urlChanged = typeof before.url === 'string' && before.url.length > 0 &&
    typeof after.url === 'string' && after.url.length > 0 && before.url !== after.url;
  const stateChanged = Boolean(before.controlState && after.controlState &&
    JSON.stringify(before.controlState) !== JSON.stringify(after.controlState));
  // A generic revision change is not action-specific evidence.
  return urlChanged || stateChanged;
}

export function attemptedActionFailure(kind, correlation) {
  return {
    ok: false, verified: false,
    status: kind === 'submit' ? 'WEB_SUBMIT_POSTCONDITION_UNVERIFIED' : 'WEB_CLICK_POSTCONDITION_UNVERIFIED',
    mutation_attempted: true, externalActionMayHaveOccurred: true,
    outcome_unknown: true, automatic_retry_allowed: false, retrySafe: false,
    correlation, evidence: { kind: 'post-action-observation-unavailable' },
    recommendedAction: 'Reconcile the existing external outcome. Do not automatically repeat the action.'
  };
}
