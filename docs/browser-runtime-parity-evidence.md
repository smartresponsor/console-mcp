# Browser and Runtime facade parity evidence

Tracks [#189](https://github.com/smartresponsor/console-mcp/issues/189). The
source baseline for this checklist is
`5c4b6003e572b2b16f9fa9e4041121ee2c3793d2`. Source review and fixtures do not
identify what either host is currently serving.

## Do not compare historical route counts

The 24-tool, opt-in `/browser/mcp` observation in #189 described the old
PR #183 candidate. At this baseline the [Console grouped projection](../src/engine/mcp-facades.ts)
selects the canonical ChatGPT-admitted second token: `<main>/browser` and
`<main>/runtime` (normally `/mcp/browser` and `/mcp/runtime`).
The [disposable HTTP fixture](../tool/mcp-facade-http-regression.mjs) pins 51
Browser and 15 Runtime tools for its configuration; these are not deployment
observations, and an independently connected Browser worker is not this
projection. Compare like authenticated consumer profiles and artifact versions,
not the legacy route or aggregated connector counts.

## One daily work unit: reconcile one evidence row

Choose one row. Bind any existing approved Gold/Silver observation to its own
UTC timestamp, served Console and worker source SHAs, and immutable artifact
digests. Record the canonical source link, host/profile/mode, sanitized result,
and a private evidence reference when applicable. Use **missing** only for
confirmed absence in the expected scope, **intentional OS-specific** only with
a source contract documenting the difference, and **unverified** when the
artifact/host/authentication evidence is unavailable. A successful fixture is
never an observed host result.

| Row | Evidence required of the serving hosts | Classification at the source checkpoint |
| --- | --- | --- |
| Session lease and target | Lease owner/generation and matching CDP process/session and exact target continuity for the same sample. | Unverified on both hosts; process or port presence does not establish a lease. |
| Browser readiness and modes | Separate visible, headless and passive readiness; record Edge, Linux Xvfb and Lightpanda applicability independently. | Gold/Silver readiness unverified. The documented [Linux desktop agent and Windows native session gates](visible-browser-session-standard.md) are platform-specific; neither implies current readiness. |
| Browser/Runtime facade and OAuth | Actual authenticated profile, route family, native schema/names and denied unauthorized access from pre-existing approved receipts. | Unverified on both hosts; source routes and fixture counts above are not scope evidence. |
| Supervisor/watchdog | Supervisor identity/heartbeat, watchdog generation and timestamp; on Silver, a matching scheduled-task result from the same window. | Unverified now. The [older Windows candidate](windows-browser-integration-acceptance.md) explicitly records a watchdog incident, not a current failure or a later recovery. |
| Browser prompt sensing | Compare only supported signals; record unavailable signals separately. | [Native UI Automation](browser-prompt-supervisor.md) is intentionally Windows-only; Ubuntu chrome prompt sensing is documented as missing. Runtime observations are unverified. |

Finish the work unit by recording one row's two host results (or why each is
unverified), its GitHub source permalink, and the next missing receipt. Do not
include authorization headers, cookies, endpoint credentials, target IDs,
session IDs, profile paths, or private logs in the GitHub record. Do not wake
the desktop, open/close tabs, start a scheduler or service, change authorization,
or assume deployment rights to fill blanks.

## Disposable source reproduction

From a clean checkout at the recorded SHA:

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node tool/browser-facade-regression.mjs
node tool/visible-browser-session-regression.mjs
node tool/browser-prompt-supervisor-regression.mjs
node tool/windows-passive-status-regression.mjs
```

Record tool versions, host platform, and each pass/fail/skip; a missing Browsing
worker fixture must not count as a pass for the shared-worker check. Platform
fixtures and canonical source can explain expected differences but cannot
replace authorized, artifact-bound observations on Gold and Silver.
