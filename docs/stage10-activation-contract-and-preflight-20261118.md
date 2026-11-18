# Stage 10 — safe transaction-scoped activation preflight (2026-11-18)

## Current immutable identity: read-only verified
- Candidate `eb5e062023cb40341fc75b56ce26524a9a529f16`; SHA256 inventory of 4727 files PASS, fingerprint `5c50bf0062525705`.
- Protected incumbent/rollback `df90d4706bf3c476ddcf9ef6ba09f6be039d8fec`; SHA256 inventory of 4717 files PASS, fingerprint `b85002587421379f`.
- Current registry checkpoint `20261118T220646Z-bde7303509364deaacbf1ed94d5c793e` and `oldPid=715459` match read-only deployment registry.
- `console-mcp.service` remains active, MainPID `715459`, NRestarts `0`, exact old release mounted as `dist` via systemd BindReadOnlyPaths (includes suffix `:rbind`).
- Stage 09 v1 root broker validation succeeded (durable run `f7a2ff435590444bbebd6bb8f168ace7`, controller result `validated=true`).
- Main Console MCP still publishes `273` commands; no cutover yet.

## Critical transaction protocol mismatch
- Stage 08 prepared and Stage 09 validated using broker v1 `requestReleaseBroker('prepare'|'validate', sha)`, generating v1 `runId` receipts.
- **v1 receipts are not v2 `transactionId` records.** Root broker explicitly refuses v1 `activate`/`rollback` with `RELEASE_TRANSACTION_ID_REQUIRED`.
- Broker v2 `handle_transaction`: `prepare` creates a new root-owned transactionId and prepares a new deployment binding. `validate` requires state `prepared` plus successful `prepare` evidence. `activate` requires state `validated` plus successful `validate` evidence and exact stored deployment generation.
- A new transaction prepare may replace deployment registry checkpoint and invalidate any authorization built against the old checkpoint. Do not reuse Stage 09's existing checkpoint/lease to approve activation.
- No transaction ID for candidate has been proven here. Do not try v2 `activate` without a proven v2 `prepared→validated` same-ID sequence.

## Required staged administrative approval — do not execute automatically
1. **Fresh read-only gate:** broker status, sealed candidate/rollback identities, runtime PID/build, browser/CDP target continuity, root policy generation+lease, service/queue safety. No active foreign lease.
2. **Exact-SHA prepare authorization:** root-only CAS backup, short bounded lease, operations exactly `["prepare"]`, sourcePath exact clean trusted checkout, no permissions for validate/activate/rollback.
3. **One v2 `write.release.transaction.prepare`** with explicit confirmation only after admin approval. Persist root-generated transactionId and durable phase receipt; inspect exact root binding, **new checkpoint** and rollback; monitor until `prepared` and successful `prepare` evidence. Never duplicate an uncertain invocation.
4. **Exact-transaction validate authorization:** fresh root CAS backup, exact SHA and **new checkpoint**/PID/rollback binding, operations exactly `["validate"]`, lease, independently reviewed source and policy generation.
5. **One v2 `write.release.transaction.validate`** using same transactionId. Inspect durable result until state `validated`, root candidate/rollback isolated sandbox results, fresh browser/target and registry fingerprint, incumbent PID still unchanged.
6. **Activation decision gate (separate user approval):** require independent rollback/recovery readiness, fresh browser and work-queue evidence, exact transaction binding, policy generation and lease; verify production availability risk and restoration procedure. Only then propose a separate root-approved `["activate"]` scoped policy. Avoid jointly enabling other operations.
7. **Controlled v2 activation (NOT AUTHORIZED HERE):** if explicitly approved, execute exact transactionId once, verify post-switch and preserve emergency restoration capability. Rollback requires separate scoped root approval only if an activated/failed-activation transaction and its checkpoint still match; do not pre-authorize in this stage.

## Documentation and failure handling
- Do not run `sudo` from Console MCP UID 993; authorized root actions belong to user's independent SSH session.
- Do not use `set -eu` or `exit` at top level of interactive SSH instruction blocks (can disconnect terminal).
- Do not start an isolated release validation unless its root policy is explicitly permitted. No production restart/tunnel mutation/master changes in this stage.
- Fail closed on mismatch of source SHA, tree, registry, runtime PID, rollback identity, checkpoint, policy generation or browser/worker identity. Record durable error and stop. Do not auto-retry.
- GitHub Actions not acceptance gates (owner direction); local full npm and HTTP E2E Stage08 already passed.

## Verified local artifact
- `tool/stage10-readonly-preflight.ps1` executed via bounded repository script runner, exit 0, PASS after matching systemd's optional `:rbind` suffix.
- This is a documentation and read-only preflight deliverable **only**. No root policy, v2 transactions, `activate`, rollback or production service changed.
