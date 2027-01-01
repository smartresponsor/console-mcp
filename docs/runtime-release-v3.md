# Windows release transactions, schema 3

The interactive session relay controls the production process; the release-transaction lane is independently switchable. The availability watchdog and ordinary session relay continue when new release transactions are disabled. Schema 3
adds executable prepare, activate, rollback, recover, validate and status operations.
The canonical `policy/runtime-release-v3.json` currently declares `productionActivationEnabled: true`.
This policy flag alone does not authorize activation: the broker must verify its pinned code fingerprint, authenticated transaction state, native interactive session, exact rollback, and every production gate. A ready source checkout or passing isolated test is insufficient.

## Durable authority and receipts

`%LOCALAPPDATA%/ConsoleMcp/release-authority/<control-root-hash>` is outside MCP
repository roots. Its ACL allows only the current user and SYSTEM. Its random
HMAC key is DPAPI-protected for that user. Missing keys with existing state,
unexpected ACLs, reparse points, bad MACs and broken receipt chains fail closed.
No bearer token, environment-file content or browser credential is journaled.
Configuration is represented by keyed hashes. Local administrators and approved
same-user code remain trusted; this is not a boundary against a malicious administrator.

One exclusive OS file lock serializes validation, prepare, activation, rollback,
recovery and status. Receipt and selected-release records use flushed temporary
files and atomic replacement (Windows uses write-through MoveFileExW in the same
directory). Every receipt binds transaction ID, actual request
ID, monotonic sequence, previous receipt MAC, prior/next phase, broker generation,
login epoch, observation and timestamp. The signed state is retained outside the
caller-writable queue. Retried transaction IDs are idempotent; conflicting or
archived prepare IDs are refused. Broker module/policy content is fingerprinted
at startup and rechecked before privileged release actions.

The authority key has no automatic rotation. Key loss or corrupt/ambiguous state
requires operator reconciliation with preserved evidence. Do not delete journals,
recreate keys, rename terminal state, or toggle guards to make a transaction pass.
Legacy schema 1/2 journals are preserved and block silent schema migration.

## Switching and recovery

`PREPARED -> STOPPING -> STOPPED -> STARTING -> VERIFYING -> SELECTING -> COMMITTED`.
Failure after intent records `RECOVERY_REQUIRED`, then `ROLLING_BACK -> ROLLED_BACK`.
Rollback failure retains `RECOVERY_REQUIRED`. Startup recovery runs once before
normal watchdog repair. Further ambiguous failures suspend generic lifecycle
repair while leaving the control queue available; there is no endless restart loop.
Explicit recovery can retry after the cause is resolved.

Process identity includes PID, creation time, executable, command line, user SID
and session. A transaction launch marker distinguishes its candidate and rollback
from foreign listeners. Foreign/ambiguous processes are never killed. Interrupted
activation converges to the verified previous payload. If a stop was refused and
the original incumbent remained alive, its original selection is retained.

Before the existing managed launcher reopens stdout/stderr, their prior contents
are streamed into the private authority's transaction log archive. This also
applies to selected-release restarts and rollback; existing logs are not silently lost.

The runtime keeps its original control cwd, environment/credential resolution,
profiles and data directories. Release-relative admission code stays with the
selected build. Host-loaded policy files remain unchanged: an isolated candidate
probe authenticates MCP health, registry, workspace status and a read-only command
against exact copies of the active host files. The probe uses a high loopback
bearer port, synthetic credentials, its own transcripts, and the `smoke-test`
release-probe guard; it never starts external workspace watchdogs. That guard
rejects production managed tokens, non-loopback hosts and low ports.

Production verification requires all three profile listeners to belong to the
exact new process, authenticated MCP health/build/registry, OAuth/public challenge
checks, unchanged host configuration and unchanged browser/worker identities and
CDP targets. MCP smoke has a hard deadline. Native session/window/foreground
acceptance is required before stop. Compilation or a listening port is insufficient.

## Independent release-broker maintenance mode

The local Windows owner may use `release-broker-mode status|enable|disable` with
the same control root and existing DPAPI authority. Disabling the release lane
rejects new validate/prepare/activate/rollback actions, including queued requests
from an earlier mode generation. It does not stop the scheduled watchdog,
restart Node, change the selected build, or change release integrity checks.
Status and interrupted-transaction recovery remain available. Mode changes are
serialized against releases and require a terminal transaction. This is an explicitly supported owner operation for native SSH Codex and ChatGPT/Codex through the existing guarded PowerShell runner. It is not a direct runtime launch path. The watchdog heartbeat
reports `release_broker_mode` independently from its own health.

Use the dedicated repository-local wrapper, which accepts only three modes and
requires explicit owner confirmation for mutations:

```powershell
pwsh -NoProfile -File CODE/tool/release-broker-mode.ps1 -ControlRoot CONTROL -Mode status
pwsh -NoProfile -File CODE/tool/release-broker-mode.ps1 -ControlRoot CONTROL -Mode disable -ConfirmModeChange
pwsh -NoProfile -File CODE/tool/release-broker-mode.ps1 -ControlRoot CONTROL -Mode enable -ConfirmModeChange
```

For ChatGPT or Codex, use the admitted repository PowerShell runner
(`write.repo.powershell.script.run` / corresponding connector alias) with
`workspacePath=CODE`, `scriptPath=tool/release-broker-mode.ps1`,
`confirmRun=true`, and the arguments above. An explicit owner instruction to
toggle the mode is sufficient to perform the scoped operation. No release
validation, report, or broker-side activation is needed. The control root and
code must be worktrees of the same repository; the private owner authority
and current transaction-state checks still apply.

### Hotfixes versus releases

Large releases retain the release transaction workflow below. A small, scoped
hotfix should use targeted source/build/behavior checks, preserving rollback
and authenticated runtime verification, rather than automatically re-running
the full release suite. Disabling the release lane does not itself select a new
Node build. The direct owner hotfix-deployment entrypoint is documented in the final section; it does not enable the release lane.

## Operator commands

Use a clean canonical master worktree for code and preserve the existing control
root. Commands below are interfaces, not evidence that current production gates pass.

```powershell
pwsh -File CODE/tool/runtime-broker-upgrade.ps1 -ControlRoot CONTROL
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-broker-mode status
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-broker-mode disable
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-broker-mode enable
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-v3 validate CODE FULL_SHA --submit
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-v3 prepare CODE FULL_SHA EXACT_ROLLBACK
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-v3 activate TRANSACTION_ID --submit
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-v3 status
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-v3 rollback TRANSACTION_ID --submit
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL release-v3 recover
```

`--submit` returns a durable correlation ID rather than depending on the runtime
being replaced to keep a caller connection alive. A timed-out/lost reply is unknown;
inspect authenticated state/receipts rather than dispatching another destructive action.
Validation runs typecheck, build, full tests and the host-configuration probe in
the broker context, then signs an exact-content report with a one-hour lifetime.
Prepare captures an exact, separately retained rollback payload and live identity.

The broker-only upgrade uses existing managed task installation/start controls,
retains the control root and starts in observe-only mode before a selected release.
It captures original task XML/bootstrap, hashes and a private DPAPI checkpoint.
`runtime-broker-upgrade.ps1 -ControlRoot CONTROL -Restore` restores that checkpoint.
Existing checkpoints are never overwritten. This does not itself deploy the Node release.

After remaining on-host acceptance is established, enablement must be a reviewed
canonical policy change followed by fresh broker/content validation. Editing a
running broker or flipping a local flag invalidates its code fingerprint. The
shipping disabled policy must not be bypassed with generic start/stop commands.

## Tests

`npm run test:runtime-production` exercises signed state, idempotency, failed
start/health, actual interrupted controller processes, rollback failure/recovery,
stale generations, cross-process locking, authenticated HTTP runtime switching,
preserved fixture data, deadline enforcement and owned fixture cleanup.
The interactive authority test covers DPAPI/ACL and broker identity refusal.
The temporary task-stop probe measures child survival without touching production.
The real broker fixture uses a fresh detached control worktree and temporary
interactive task to exercise queue dispatch and optionally full signed validation.
Its synthetic credential and authority cannot authorize a production control root.

## Direct owner hotfix lane (Windows)

The interactive relay now exposes `hotfix-v3` independently of the release
transaction lane. It requires the release lane to remain **disabled** and
rejects stale mode epochs. It uses a fixed controller-pinned profile and exact
canonical candidate SHA, targeted typecheck/build/fixture/transaction/probe
validation, the sealed incumbent as rollback, and the existing authenticated
health/registry/continuity and durable recovery machinery. The validation
receipt and transaction carry a distinct hotfix lane; release receipts cannot
authorize hotfixes and vice versa.

The profile `windows-web-auth` now admits only the merged iDRAC default-password-warning
and authenticated-reconciliation candidate `0d0e749eee62f0ea7ebf2df16844521fcd13ce64`. The previous
selected immutable candidate remains available through authenticated rollback. Future profiles must define reviewed
targeted checks. The caller cannot supply arbitrary test commands or waive
immutable payload, registry, identity or rollback verification.

```powershell
pwsh -File CODE/tool/direct-hotfix-v3.ps1 -ControlRoot CONTROL -CandidatePath CANDIDATE -ExpectedSha FULL_SHA -Profile windows-web-auth -ConfirmHotfix
pwsh -File CODE/tool/dev-console.ps1 -ControlRoot CONTROL hotfix-v3 rollback TRANSACTION_ID windows-web-auth --submit
```

When D: storage is constrained, the narrowly scoped native
`tool/direct-hotfix-build-stage.ps1` creates the exact pinned candidate under the
owner's existing C: qualification root (one new directory, no overwrite), runs
frozen dependency install, typecheck and build, and returns the candidate path.
It cannot launch or select a runtime. Use the existing repository PowerShell
runner or native SSH with explicit owner approval. The direct action returns a durable correlation ID; check status
without retrying an uncertain action. Controller upgrade is observe-only,
preserving the already selected Node runtime. The release broker need not be
enabled. The existing full release lane and its validation gates are unchanged.
