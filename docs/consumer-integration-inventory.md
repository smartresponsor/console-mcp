# Console MCP consumer integration inventory

Source snapshot for [#194](https://github.com/smartresponsor/console-mcp/issues/194),
2026-12-09 UTC. GitHub refs below are source observations, not deployed
releases or acceptance results.

| Integration | Pinned source and dependency evidence | Qualification still needed |
| --- | --- | --- |
| Console-bundled browser worker | [Console `7f5fd420`](https://github.com/smartresponsor/console-mcp/tree/7f5fd4200d7ab80d256322d4387606bb517e07cc/playwright-worker); worker blob `ba67e2eec1dd8f2276153ac699a8a594b2deb2c8`; loads services from the same Console build. | Served worker and Console pins, authenticated lifecycle and recovery on both hosts. |
| Independent Browsing worker | [Browsing `e31246b4`](https://github.com/smartresponsor/browsing/tree/e31246b4b6c60c04d34d5a4b711fb830d800fb97/playwright-worker); worker blob `39da2fe8ba91e570af2970d856e70407c5a4a771`; resolves an external Console root. | Identify the pinned deployment and verify execution in the admitted Console-owned worker, not a second execution authority. |
| Looping consumer | [Looping `946223de`](https://github.com/smartresponsor/looping/tree/946223deb6fb75ff0e65f537475ca9036a0e8ce7); README documents Console as execution backend and SDK from a sibling or configured root. | Client and serving Console pins, authenticated representative handoff and recovery on both hosts. |
| LinkedIn integration named by #194 | Independently versioned source and deployment pin not established. Do not infer it from Console or Browsing. | Identify integration owner and producer SHA; authorized read-only handoff and recovery on both hosts. |

Both workers have the same lockfile blob
`b2bc6ae7c83819b4798667d55b8afb8e19545eec` (Playwright `1.64.1`), but
different implementation blobs. Matching dependencies do not prove which
worker serves requests.

## Repeatable local control

From an isolated, locked Console checkout, build and run:

```sh
npm run build
node tool/visible-worker-contract-integration.mjs
node tool/transport-facade-http-delivery-regression.mjs
```

The worker fixture checks local contract binding. The transport fixture
([#450](https://github.com/smartresponsor/console-mcp/pull/450)) checks
synthetic authenticated HTTP delivery, collision and replay; it does not
exercise LinkedIn or another independent consumer.

For one real integration at a time, record UTC, platform, checked-out SHAs,
and separately verified served release identities. On each host use an
authorized disposable fixture to verify a representative read-only handoff,
wrong-scope denial, and recovery without duplicate execution. Classify each
difference as missing, intentional OS-specific (cite the contract), or
unverified. Keep raw evidence private; do not repeat a live form submission.
