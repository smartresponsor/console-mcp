# Optional cookie rejection: Console MCP acceptance

Scope: [#331](https://github.com/smartresponsor/console-mcp/issues/331).
The executable action is in Console MCP, not the separate Browsing contract.
It is not a generic click or an instruction to accept cookies.

- Console dispatches the dedicated reject-optional action only after explicit
  approval bound to the exact URL, target, page revision and form revision.
  The worker rechecks those bindings and protected human-action boundaries.
- Only a uniquely identified, enabled, visible rejection control in a
  recognized consent context can be used. An ambiguous or changed control
  fails closed. A successful result requires dismissal and re-observation of
  the same target and URL. An uncertain attempt is not automatically retried.
- Do not substitute a generic selector or treat a CAPTCHA, authentication or
  MFA prompt as cookie consent.

## Local regression

Use a clean checkout and a disposable browser/profile with Edge installed.
The local test uses an in-memory HTML fixture and a fake loopback worker for
the bridge test. It does not sign in, open the original site, or change a
running service. With Playwright's installed Chromium the test can be
selected using the existing `CONSOLE_WORKER_SMOKE_CHANNEL=chromium` setting.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
npm run build
npm --prefix playwright-worker ci --ignore-scripts --no-audit --no-fund
node --test playwright-worker/test/cookie-consent.test.js
node tool/web-outcome-policy-regression.mjs
```

Require four passing cookie checks with zero skips. This is source-level
acceptance, not proof that a currently deployed worker exposes the route.

## 2026-12-09 acceptance

Ubuntu Gold, disposable Edge, Node 22.23.5, source
[`21d435e8796a`](https://github.com/smartresponsor/console-mcp/commit/21d435e8796aa233375cba7d1cd022aeda311a15):
typecheck, build, the cookie suite (4/4, zero skips), and Web outcome-policy
regressions passed. The browser accepted exactly one rejection action in
the positive fixture and denied ambiguous or unrelated controls; the
bridge fixture verified explicit authorization and exact target routing.
No production browser session, service, or connector policy was changed.
