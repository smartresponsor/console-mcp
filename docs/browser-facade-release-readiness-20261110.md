# Browser facade and lease release-readiness checkpoint

Date: 2026-11-10 (America/Chicago). Evidence obtained using Ubuntu Gold native MCP read-only diagnostics and fixture-only tests.

## Candidate and strict boundary

- Integration branch: `integration/browser-lease-auth-141-181-20261110`.
- Candidate HEAD at audit: `523f76ed5b3f8adf9459e1e9f777012842c76347`.
- Browser facade is opt-in and disabled by default. No production endpoint activation or consumer connection was performed.
- No push, master merge, production restart, or deployment was performed by this audit.
- The candidate has a read/write OAuth Browser facade with exactly 24 admitted Web tools, including process-local `read_.web.session.lease.status`.
- When enabled, `/browser/mcp` currently requires OAuth write scope even for `tools/list` and read-only operations. Scope UX/review is outstanding.

## Runtime observations (not release authorization)

- Console MCP PID observed: `616579`; active canonical server registry: 315 tools, while this ChatGPT Ubuntu MCP connection exposes 256. Candidate lease diagnostic is not in the active server registry.
- Active health build fingerprint observed: `16741a34f079d85e`; registry fingerprint: `52d7009f382dde7f`. These do not establish the active source commit SHA or sealed deployment generation.
- CDP: two responsive supervised endpoints; 24 page targets total (23 visible-session inventory targets). CDP availability is not native GUI proof.
- Generic visible-session inventory reports `visibility_verified=false` and `user_interaction_ready=false`; this inventory is explicitly diagnostic, not a native proof result. Follow-up **exact-target** inspection executed from the isolated candidate succeeded twice against the same existing visible page: `VISIBLE_TARGET_BOUND / VERIFIED`, `visibility_verified=true`, `user_interaction_ready=true`, Edge PID 2907, interactive UID 1000, logind session 1, X11 stage `matched`, preserved browser instance/window/PID on repetition. This was read-only and did not navigate, click, restart or bind a new target. The protected deployment-controller `target-id` was subsequently read without printing its value, found among live CDP page targets, and **that exact release-pinned target** passed two sequential native probes with stable browser instance, X11 window, and browser PID. This establishes read-only target identity and native readiness at the sampled time; transaction-time proof must still be rechecked and is not guaranteed.
- Follow-up read-only native X11 inventory confirmed seven desktop windows and two visible Edge windows belonging to the same Edge PID. This does **not** prove an exact CDP target-to-window binding; native proof remains unmet. Window titles may contain sensitive OAuth callback parameters and must never enter release receipts or logs.
- Read-only systemd and Unix-account audit confirmed `console-mcp.service` PID 616579 UID 993 and `console-mcp-browser.service` PID 1731 UID 993. `console-mcp-visible-worker.service` PID 2205 declares `console-mcp-visible` UID 992 (effective process UID not independently readable from this audit). Different service UIDs mean the per-UID `flock` directories are **not** a shared coordination namespace by default.
- Source review of `Invoke-CodexSmoke` shows the local-Codex RC check probes `/mcp` with absent/invalid bearer credentials and requires an authenticated protocol probe to pass. A focused, non-authenticated prerequisite check confirms the local runner process has no `CONSOLE_MCP_BEARER_TOKEN`, has an AWS CLI binary, and lacks AWS region environment variables. The endpoint returns HTTP 401 for absent and invalid bearer tokens, as expected. A subsequent bounded AWS source audit established that the RC runner has **no environment bearer token, no configured AWS profiles, no AWS credentials/config files, no configured region, and AWS STS returns `NO_CREDENTIALS`**. Therefore the current execution context cannot retrieve the bearer token through the configured environment or AWS default credential chain, which blocks authenticated protocol smoke. The developer-console secret bootstrap checks for `AwsSecretContract/tool/secret-runtime.ps1` while walking the canonical root and parents; a separate non-secret audit confirmed this shared runtime is absent for the integration checkout. Thus its `export-env` bootstrap is not invoked, and `Get-ConfiguredSecretValue` falls through to an unconfigured environment/AWS credential chain. The production service has a distinct configured `EnvironmentFiles` entry, but its secrets were neither accessed nor copied, and it cannot be treated as authority to supply the RC runner. A different service-account credential context was not tested. This RC failure remains blocking rather than being silently excluded. No AWS secret was fetched and no Codex client/workflow was run.
- Historical transaction `22a58cb7542f477e9acc9fce4ada2e5d` was activated for SHA `c90633478e62be4632e4b176e6c96ced55ef3fff`, PID after cutover `214919`; it does **not** attest current PID `616579`. Its rollback checkpoint must not be reused.

## Evidence produced

- Isolated Browser OAuth HTTP test: `BROWSER_FACADE_HTTP_GREEN`; 24 `tools/list` items, exact lease `tools/call`, write-scoped OAuth, disallowed non-Web tool, original canonical MCP parity.
- Fixture release transaction tests: `RELEASE_TRANSACTION_MCP_CONTRACT_GREEN`; `RELEASE_BROKER_ASYNC_AND_SEALED_PREPARE_FIXTURE_GREEN`.
- Fixture deployment preflight: `DEPLOY_PREFLIGHT_REGRESSION_PASS`.
- Read-only RC validation (up to 2000 files) reported clean candidate and `rc_diagnostic_green`.
- Full RC audit inventoried 681 files without truncation but returned `rc_diagnostic_blocked` / `validation_failed`: 7 of 8 checks passed, `smoke:local-codex` failed in this checkout. This check must not be silently reclassified as PASS; no external Codex work is authorized.

## Deployment controller facts

- `prepare.py` demands an exact 40-char SHA, immutable sealed source and current production source identity, a protected rollback checkpoint, queue quiescence, browser process/target baseline, and exact native visibility proof.
- `validate` checks both isolated rollback and candidate deployments and revalidates process/target continuity. A changed production PID, registry fingerprint, native window baseline, or target invalidates the preparation.
- `deploy.py` activation invokes a **systemd restart of the Console MCP unit**. It is not a zero-restart rollout and may interrupt existing MCP HTTP sessions. Browser/worker continuity is separately gated, not guaranteed by this audit.
- The old transaction receipt is historical evidence, not a current cutover binding. A new prepare/validate transaction must generate a fresh identity and rollback checkpoint; activation/rollback must use that exact transaction ID.

## Additional blockers and acceptance gates

1. **Current native target proof:** protected release `target-id` was successfully matched to a current page, with twice-verified native X11/window/process/browser identity. Mark current target proof **satisfied at audit time**, but fresh broker prepare and validate must independently reattest the complete browser/worker baseline (no relaunch/CDP rebinding).
2. **Service UID coordination:** candidate OS-backed `flock` uses a per-UID private lock root by default. Console (UID 993) and visible-worker (declared UID 992) cannot participate in that same private root without a separately designed protocol; do not broaden directory permissions. Source review confirms the actual sibling Playwright worker uses an authenticated loopback HTTP interface on 8793, an independent global `visibleOperationInFlight` guard and native pre/post target verification. It rejects a second non-diagnostic request as `VISIBLE_SESSION_BUSY`. Therefore Console target-level concurrency is **not end-to-end parallel browser execution**: the worker serializes these requests. Console OS-lock covers only paths admitted through Console, not arbitrary separately authenticated worker clients or direct CDP clients. Preserve the current worker single-flight boundary until actor inventory, capability-scoped worker authentication and cross-UID coordination are explicitly reviewed. The `visible-worker-boundary-regression.mjs` test verifies sibling source assumptions but is not an active worker runtime attestation.
3. **Lease-loss behavior:** test helper death during pre/post verification and a real-but-inert handler at the service account boundary. Do not treat `LEASE_FREE` as cross-process proof; it reports `local_process`.
4. **OAuth access review:** Browser facade's write-scope requirement is intentional, yet must be approved for read-only clients before registering a separate connector.
5. **Full RC diagnostic:** restore a reviewed credential chain for the **intended** RC runner or arrange a separately reviewed release-specific validation profile without misrepresenting the full suite. Current runner: absent token, absent AWS config/profiles/credentials/region and STS `NO_CREDENTIALS`. Do not inject fake bearer values, expose secret values, execute Codex, or mark the existing failing full RC as green.
6. **Transactional staging:** create a new immutable artifact only after approved publication plan; check queue quiescence, controller/registry drift and exact rollback identity. Prepare/validate cannot be called against a guessed current state.
7. **Deployment authorization:** require separate approval for activation because it restarts the Console MCP unit. Verify post-cutover MCP registry/facade `tools/list`, OAuth, browser PID/CDP targets, rollback receipt, session reconnect behavior and process isolation. Any mismatch -> fail closed / broker-controlled rollback.

## Decision

**NO-GO for production activation.** The protected live target achieved repeatable native proof at audit time; it must be revalidated during a new transaction. The full RC gate is blocked by an unavailable bearer credential source in the runner; real service-account OS-lock behavior and planned MCP session continuity remain unproven. No runtime mutation was requested or performed.

