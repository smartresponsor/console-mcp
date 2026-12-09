# Console MCP browser workflow reservations

Scope: [#340](https://github.com/smartresponsor/console-mcp/issues/340).
Console holds the reservation; the Browsing provider does not issue or
interpret workflow fences. Existing callers that omit workflow fields keep
the operation-scoped contract. A reservation does not broaden tool admission,
replace explicit action approval, or authorize browser changes by itself.

## Client contract

Use the same authenticated Console profile and credential throughout the
workflow. The exact visible target must already be known. On Linux with the
required Console process-lease authority:

1. Supply `workflowControl` to `write.web.browser.bind`: action `reserve`,
   a new UUIDv4 `workflowId`, `level` (`target` or `browser`), and
   `ttlMs` (1–30,000). Include the exact `targetId` and
   `browserSession: "visible"`. Retain the returned workflow ID and generation
   as the fence. The reservation is bound to the observed browser instance
   and target; it does not follow a replacement instance or a new tab.
2. Pass `workflowFence: {workflowId, generation}` with the same target to
   `read_.web.page.capture`. Target-level reservations are read-only and
   do not allow screenshots. A browser-level reservation can also hold the
   reviewed visible proposal-preview and form-fill steps; their normal
   approval and evidence requirements still apply. These steps are not
   a final submit path.
3. Renew or release via `workflowControl` on `write.web.browser.bind` with
   the same workflow ID and generation. Renewal needs `ttlMs` and cannot
   extend the workflow beyond five minutes from its initial grant.
   Release or expiry fences further steps; an in-flight step drains while
   still holding the lease. A replacement reservation gets a new generation.

Different targets can hold simultaneous read reservations. Reusing the same
workflow or target conflicts; a browser-wide reservation excludes other
participants on that instance. A stale fence, missing authentication, or
unavailable authority fails closed. A browser-wide owner crash or uncertain
mutation leaves a recovery barrier; do not replay the step, clear the marker,
or infer the original result from a new target. Follow the
[owner recovery contract](shared-browser-recovery-contract.md#recovery-and-owner-boundary).

## Isolated acceptance

Run on Linux from a clean checkout with Node, npm, Python 3 and `flock`.
The suite uses the Console dispatch code, real local kernel locks, two HTTP
MCP client identities, and inert browser proof and form handlers. It does
not connect to a deployed browser or alter an existing session.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
node --test playwright-worker/test/workflow-reservation.test.js playwright-worker/test/workflow-dispatch.test.js
node tool/browser-admission-mcp-regression.mjs
```

Verify zero skips in the workflow suite. It covers conflicts, independent
targets, GUI exclusivity, stale/cross-client fences, expiry while draining,
process crash, and no replay after an uncertain outcome. This is not
independent native Console/Browsing release-pair acceptance; that remains
in [#341](https://github.com/smartresponsor/console-mcp/issues/341).
