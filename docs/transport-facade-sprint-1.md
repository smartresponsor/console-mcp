# Transport MCP facade — Sprint 1 (review-only)

## Verified inventory (2026-11-09)
- Ubuntu Gold Console MCP: PID 214919, build fingerprint `01d7dbfd58d9602f`, registry fingerprint `52d7009f382dde7f`.
- `read_.system.console.describe` lists `write.transport.json.artifact`; the ChatGPT-visible Ubuntu tool set does not expose it. Health reports chatgpt/codex 299, runner 312; those are server-side projections, **not** proof of actual ChatGPT discovery.
- Canonical implementation: `src/tool/json-transport.ts`, `src/service/json-transport.ts`. Trusted destination alias `linkedin-mcp/inbox` is configured in `policy/json-transport-destinations.json`. Artifact payload must be a JSON object with a valid `batchId`; caller supplies the SHA256 of the pretty-printed JSON plus trailing newline. Delivery uses exclusive atomic linking and rejects collisions.
- PR #155 (Release facade) contains a fail-closed canonical allowlist, but explicitly lacks endpoint routing, OAuth metadata, HTTP integration and deployment. Its projection pattern is reused here.

## This branch
- `src/engine/transport-facade-tools.ts`: exact one-tool allowlist, rejecting absent canonical or unadmitted tools.
- `tool/transport-facade-projection-regression.mjs`: projection and rejection tests.
- An opt-in `/transport/mcp` path on the existing authenticated OAuth HTTP listener is implemented in `src/index.ts`; it reuses the canonical transport handler, authorization, admission and audit. The flag `CONSOLE_MCP_TRANSPORT_FACADE_ENABLED=1` is required and defaults off. No second delivery engine, new credentials, inbox mutations, new HTTP listener, or production cutover.

## Acceptance gates remaining
1. **Verified in the isolated HTTP fixture:** opt-in `/transport/mcp` reuses the existing OAuth profile and Streamable HTTP handler; non-transport tools are neither listed nor invocable.
2. Keep isolated OAuth, metadata, tool-list and write-scope evidence separate from connected discovery on an exact serving artifact.
3. Send a uniquely identified, non-sensitive test JSON to a preapproved test inbox, verify SHA256, idempotency and durable receipt; do not write to the live LinkedIn inbox as a connectivity test.
4. Review and authorize deployment separately.

The tool-projection unit test is **not** a live connector test or delivery receipt.

## End-to-end HTTP integration evidence (2026-11-09)

- Commit `ae92b3e40b606066b9d87d46c608a138e4efae36`: isolated Ubuntu Gold checkout, `npm run build` PASS and `node tool/transport-facade-http-delivery-regression.mjs` PASS.
- The test calls `write.transport.json.artifact` through an OAuth-authenticated MCP `tools/call` against `/transport/mcp`. A temporary, isolated destination registry and inbox are used only in the dedicated validation checkout; the original registry is restored afterward.
- Durable file bytes and SHA-256 are checked, repeated delivery returns `TRANSPORT_ALREADY_DELIVERED`, and a same-batch conflicting payload returns `TRANSPORT_BATCH_COLLISION`.
- The test also checks OAuth metadata, read-scope rejection, exactly one published tool, non-transport invocation rejection, and canonical `/mcp` continuity.
- This is **not** evidence of ChatGPT connector discovery or of delivery to the live LinkedIn inbox. No production cutover.
- An unrelated `ops/ubuntu/deployment/__pycache__/` untracked directory was visible in the validation checkout from prior Python test execution; do not claim the checkout is entirely clean or delete it without reviewing ownership.

## Reproduce the isolated HTTP delivery check

In a disposable checkout with locked dependencies installed and a fresh
`npm run build`, run `node tool/transport-facade-http-delivery-regression.mjs`.
No checkout name, local OAuth account, deployed connector or inbox is needed.
Each run creates a separate scratch runtime, registry, inbox and trace directory,
uses temporary OAuth keys and high loopback ports, and removes its own files.
It never rewrites the checkout's destination registry or audit logs. The
fixture covers exact bytes and receipt hash, replay, collision and OAuth
admission. This checks fixture behavior, not a live destination or fleet
qualification; record results separately per operating system.

## Daily #190 transport parity work unit

Run on the same pinned commit in clean, disposable checkouts on Gold and
Silver. Record the full source SHA, UTC timestamp, platform, `node --version`,
and the pass/skip/fail result of each command separately. Stop if installation
or build fails; older compiled output is historical evidence only.

```text
git rev-parse HEAD
git status --porcelain
node --version
node -e "console.log(new Date().toISOString(), process.platform)"
npm ci --ignore-scripts --no-audit --no-fund
npm run build
node tool/json-transport-regression.mjs
node tool/transport-facade-delivery-regression.mjs
node tool/transport-facade-projection-regression.mjs
node tool/transport-facade-http-delivery-regression.mjs
```

| Contract | Evidence and classification |
| --- | --- |
| UTF-8/LF bytes, independent SHA-256, replay, collision, and length boundary | Reviewed fixture evidence: [#430](https://github.com/smartresponsor/console-mcp/pull/430), [#447](https://github.com/smartresponsor/console-mcp/pull/447), [#457](https://github.com/smartresponsor/console-mcp/pull/457). Current same-SHA native Gold/Silver pair: **unverified** until both run receipts are linked. |
| Native filesystem fixture | **Intentional OS-specific:** the symlink subcase skips Windows; its hardlink and collision subcases remain in the Windows run. Record an installation or filesystem failure as a failure, not an intentional skip. |
| Route projection and isolated authenticated delivery | Reviewed [#437](https://github.com/smartresponsor/console-mcp/pull/437) and checkout isolation [#438](https://github.com/smartresponsor/console-mcp/pull/438). A disposable receiver or connector discovery alone is not a consumer processing receipt. |
| Representative LinkedIn and other consumer handoff | **Missing evidence:** link a separately authorized, non-publishing test handoff with sender/receiver revisions, matching batch ID and SHA-256, receive/processing outcome, and exact UTC date. Do not target the live LinkedIn inbox or replay a real batch for this check. |

Link the paired receipts and the reviewed PR to [#190](https://github.com/smartresponsor/console-mcp/issues/190).
Cloud results do not substitute for either native host. Hosted CI that did not
start is not a test pass. Treat a command that was not run as unverified.
