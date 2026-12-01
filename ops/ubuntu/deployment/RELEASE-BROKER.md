# Release broker: administrative bootstrap

This is a privileged adapter to the **existing** seal/prepare/deploy controllers, not a replacement for their gates.
The Console MCP service does not receive sudo, root credentials, or write access to the protected deployment registry.

Initial installation requires a separately authenticated administrator. Review this source in the merged, signed canonical master and install the vetted `release-broker.py` as root-owned `/opt/console-mcp-deploy/release-broker.py` with mode 0755. Install the existing `prepare-console-release.py` as root-owned `/opt/console-mcp-deploy/release-preparer.py`, mode 0755. Never execute scripts from a mutable checkout with root privileges.
Install the supplied systemd service only after independently validating the root-owned scripts and service configuration. The service creates the root-owned `/run/console-mcp-release` directory and its root:console-mcp socket.

After reviewing the exact source commit, perform this one-time bootstrap in a separately authenticated administrative shell:

```sh
set -eu
sha=FULL_REVIEWED_CANONICAL_SHA
source=/home/alex/smartresponse/mcp/.worktrees/REVIEWED_RELEASE_SOURCE
test "$(git -C "$source" rev-parse HEAD)" = "$sha"
test -z "$(git -C "$source" status --porcelain)"
sudo install -o root -g root -m 0755 "$source/ops/ubuntu/deployment/release-broker.py" /opt/console-mcp-deploy/release-broker.py
sudo install -o root -g root -m 0755 "$source/ops/ubuntu/script/prepare-console-release.py" /opt/console-mcp-deploy/release-preparer.py
sudo install -o root -g root -m 0644 "$source/ops/ubuntu/systemd/console-mcp-release-broker.service" /etc/systemd/system/console-mcp-release-broker.service
sudo test ! -e /opt/console-mcp-deploy/broker-policy.json && sudo install -o root -g root -m 0600 "$source/ops/ubuntu/deployment/broker-policy.example.json" /opt/console-mcp-deploy/broker-policy.json
sudo systemctl daemon-reload
sudo systemctl enable --now console-mcp-release-broker.service
```

Replace placeholders with exact verified values. Do not blindly overwrite an existing installed broker or policy; review it first. The default policy disables all release mutations and enables status only.

The broker requires `/opt/console-mcp-deploy/broker-policy.json` owned by root, mode 0600. Use `broker-policy.example.json` as a template. Explicitly set `authorizedSha` to the full canonical master SHA, `sourcePath` to the already prepared clean worktree, and select `enabledOperations` from `prepare`, `validate`, `activate`, `rollback`. Defaults must remain empty.

Treat enabling `activate` and `rollback` as a privileged administrative approval, not a side effect of Console MCP being installed. Do not enable them until rollback, current runtime identity, browser continuity and fresh independent validation are demonstrated. Changing this policy requires separate root authorization.

Only the Unix peer UID of `console-mcp` is accepted. The client cannot select controller script paths, root paths, deployment registry, arbitrary commands, or arbitrary Git branches. The broker uses the existing controller's sealed release and transaction gates.

Release mutations return a durable `runId` immediately. Check progress through `read_.release.runtime.status({runId})`. The root broker serializes mutations, retains root-only receipts in `/opt/console-mcp-deploy/broker-runs/`, and marks incomplete operations interrupted on restart. Never retry an interrupted cutover without inspecting the underlying deploy transaction and using the established recovery workflow.

Transaction-scoped MCP operations use `write.release.transaction.prepare`, `validate`, `activate`, and `rollback`, with `read_.release.transaction.status` for durable evidence. Prepare accepts one exact full SHA and returns a root-generated 32-character `transactionId`; every later phase is bound to that exact ID, the SHA, the protected deployment generation/checkpoint, and the exact rollback identity stored in its root-owned receipt. Validate requires successful preparation evidence. Activate requires successful validation evidence plus explicit confirmation. Rollback is admitted only for the same activated or failed-activation transaction while its deployment generation and rollback checkpoint still match the protected registry. A later preparation supersedes older transaction IDs even when it selects the same SHA again. Missing, malformed, interrupted, stale, out-of-order, or mismatched evidence fails closed. The older runtime activate/rollback names are transaction-bound compatibility entrypoints; SHA-only cutover requests are rejected by both MCP and broker protocol.

The transaction wrapper does not replace deployment logic. Candidate sealing, immutable manifest verification, signed rollback identity, pre/post activation gates, browser/CDP continuity checks, protected policy, peer credentials, and serialization remain in the installed release broker and existing prepare/deploy controllers. Transaction records are root-owned under `/opt/console-mcp-deploy/broker-transactions/` and contain bounded controller results, never credentials or browser authentication material.

Guarded paired preparation publishes the checkpoint only after a private staging snapshot has been sealed and verified. A retry of the same owner-approved generation may reuse an already sealed checkpoint only if a fresh pre-effect snapshot has the identical inventory, candidate, incumbent process identity and guarded intent hash, and both isolated check units are independently retired. The prepare receipt reports `checkpointReused` and `checkpointManifestSha256`. A changed administrative baseline, unsealed historical directory or uncertain sandbox state requires explicit operator reconciliation; do not delete, reseal or overwrite the old checkpoint. This recovery path does not grant activation authority or resume an unknown partial controller publication.

The versioned watchdog takes the existing `/opt/console-mcp-deploy/lock` nonblocking for its entire invocation. Missing or busy authority, a pending or malformed journal, or a registry/terminal-journal mismatch defers the entire watchdog cycle (including observation/telemetry and opted-in browser cleanup). Paired generations must also match checkpoint and manifest pins. The lock descriptor is not passed to the maintenance subprocess. A legacy rolled-back journal without exact identity requires reconciliation. This is cooperative watchdog exclusion, not universal producer fencing or permission to restart production; existing restart opt-in, shared-browser lease and owner maintenance gates remain unchanged. Direct administrative maintenance callers must separately coordinate with the deployment lock.

For a successfully completed guarded paired prepare, the broker can durably record `prepareCompletion` before publishing its terminal `prepared` receipt. On restart, only this intermediate receipt with an unchanged live authorization generation, exact deployment binding, fresh incumbent/process identity, sealed checkpoint/config verification and retired sandbox witness can be reconciled without rerunning the controller. Missing or drifted evidence remains `review_required`. A crash before the intermediate receipt is durable, including loss of controller stdout before the broker observes it, is not automatically recovered. Interrupted activation and rollback remain review-only.

New transactions admitted under an `authorizationLease` pin the release owner, exact SHA and source path digest in `releaseOwner`. Each separately authorized phase persists its own `phaseAuthority` (owner, source digest, SHA, operation, policy generation and expiry) in the transaction and phase evidence. The broker rechecks this record and the current policy before dispatch. A fresh policy generation for the same owner and source is permitted for the next phase; this is not proof of continuous authorization. Another owner, changed source, expired current lease or downgrade to an unleased policy is denied. Legacy transactions remain readable and retain legacy policy compatibility but are not silently adopted by a leased track. Version 1 mutation requests are denied when a lease is present. Explicit owner handoff/provisioning and live root acceptance remain separate gates.

The managed `owner_transition` CAS library uses the same protected `broker.lock` and policy generation. `acquire` requires disabled/released authorization, exact prepare-only scope and an independently admitted attestation. `renew` only extends a still-live lease without changing scope. `release` requires the current owner's independently admitted quiescence attestation (even after expiry), disables all operations and removes the lease. Expiry never implies release. Each transition persists its prior generation, action, owner, unique transition ID and attestation digest in `ownerLifecycle`. Legacy CAS cannot overwrite or create this marker. Existing active legacy policy migration, phase change, handoff attestation and privileged caller admission remain separate work; the library does not prove the correctness of its trusted callback and exposes no new CLI/socket operation.

Before first production enablement, validate the user/systemd deployment context, timeout and crash recovery with an authorized administrator. Until then leave `enabledOperations` empty.

Physical release storage: `/opt/console-mcp-deploy/releases/<full-sha>/`. The broker socket path is `/run/console-mcp-release/release-broker.sock`; it is not the release store.
