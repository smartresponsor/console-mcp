import { requireActionIdentity } from './action-identity.js';

function transitionBetween(before, after) {
  return {
    targetChanged: before.targetId !== after.targetId,
    urlChanged: before.url !== after.url,
    pageRevisionChanged: before.pageRevision !== after.pageRevision,
    formRevisionChanged: before.formRevision !== after.formRevision
  };
}

export async function settleClickTransition({
  before,
  initialAfter,
  capture,
  timeoutMs = 1500,
  pollMs = 100,
  requireIdentity = false,
  verifyTransition = (_before, _after, transition) => Object.values(transition).some(Boolean)
}) {
  const startedAt = performance.now();
  const deadline = startedAt + Math.min(3000, Math.max(0, Number.isFinite(timeoutMs) ? timeoutMs : 1500));
  let after = initialAfter;
  if (requireIdentity) requireActionIdentity(before, after);
  let transition = transitionBetween(before, after);
  if (verifyTransition(before, after, transition)) {
    return { after, transition, settled: false, elapsedMs: 0 };
  }

  while (performance.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, Math.min(Math.max(10, Number.isFinite(pollMs) ? pollMs : 100), Math.max(0, deadline-performance.now()))));
    if (performance.now() >= deadline) break;
    after = await capture();
    if (performance.now() >= deadline) {
      // The pending read has drained; do not publish late evidence as success.
      return {after,transition:{},settled:false,deadlineExceeded:true,elapsedMs:performance.now()-startedAt};
    }
    if (requireIdentity) requireActionIdentity(before, after);
    transition = transitionBetween(before, after);
    if (verifyTransition(before, after, transition)) {
      return {
        after,
        transition,
        settled: true,
        elapsedMs: performance.now() - startedAt
      };
    }
  }

  return {
    after,
    transition,
    settled: false,
    elapsedMs: performance.now() - startedAt
  };
}
