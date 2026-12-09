# M3 release authority and cross-platform cluster

- 02a31b36: Preserve modern guarded worktrees and JSON transport. Archive obsolete generic runtime provenance CLI (raw process argv and substring identity) rather than reopen a cross-platform authority path; existing privileged Ubuntu broker status remains independent. No equivalent Windows provenance assertion is made. Source/worktree/release separation retained.
- a587a11c: Preserve existing bounded gateway, selector routing, rollback and Windows containment history. Harden regular manifest identity, alias and complete payload verification; copy tracked policy only in regression builder. Old fixed PID/HWND check is archived, not executed. Isolated builder does not attest copied dist or authorize production.
- 30a5b911: Retain current separate CDP/GUI readiness, WTS diagnostics, native window proof, target and process identity. Historical earlier native acceptance is not fresh proof for this pair. Retain current reviewed allowed checks without restoring broad or obsolete defaults. Linux fixture acceptance only.
- 84b7880b: Restore inaccessible nested filesystem handling with explicit PARTIAL_ACCESS, isolated local bearer smoke (focused HTTP ingress, not full production integration), sanitized failures and empty diagnostic handling. Current owner/runtime dispatch and secret resolution remain in place. No AWS live provider or production smoke.

Manifest and payload checks are sampled in a privately provisioned root, not atomic privileged handle custody. Schema 1 remains for isolated selector fixtures, schema 2 checks complete inventory; neither is an authority grant. Existing root broker/CAS policy is untouched. The legacy standalone source of truth cannot substitute for signed broker evidence.

Windows connector reachable, Git workspace status fails configured git.exe ENOENT. No Windows service/desktop modification or live acceptance. Current Windows native code preserved and inert regression fixtures executed on Linux. Other larger Windows sealer, deployment-fence, RC and historical orchestration tips remain open. No deployment or signing.

## Operator worksheet: one release or rollback drill

Use one evidence record for **one host, profile and exact candidate**. A
GitHub check or an isolated fixture pass is not a host observation. Keep
protected receipts at their approved location and record only sanitized
references, not credentials, browser data, or raw process arguments.

| Checkpoint | Evidence to record before marking PASS |
| --- | --- |
| Source and build | UTC time, host role and OS; full source SHA, reviewed GitHub check or PR URL, trusted signer verification, lockfile and candidate manifest digests. Bind the candidate's executable/entrypoint and payload inventory to that manifest. |
| Before a canary | Candidate SHA and manifest digest; exact incumbent and rollback SHA **and** rollback manifest digest/entrypoint hash from the trusted record; observed runtime identity, control/authorization generation, browser session continuity, and required profile checks. An unavailable or unverified rollback payload blocks the canary. |
| After a canary | Same transaction and generation; observed candidate SHA, manifest and runtime identity; authenticated check of each selected profile and required browser/session continuity. A selected candidate, open port, or healthy watchdog alone does not prove cutover. |
| After a rollback drill | The restored SHA **and** manifest/entrypoint hash match the recorded rollback target. Verify the observed process belongs to that payload and repeat the same authenticated and continuity checks. A rollback may create a new PID; verify process identity, not PID equality. |

On **Ubuntu Gold**, use the [release broker transaction receipt](../ops/ubuntu/deployment/RELEASE-BROKER.md)
and verify deployed identity independently of the registry;
[reconciliation status](../ops/ubuntu/deployment/RELEASE-RECONCILIATION.md)
alone is not live mount or process evidence. On **Windows Silver**, use the
[interactive watchdog's schema-3 receipt](runtime-release-v3.md#durable-authority-and-receipts)
and its process creation-time, login epoch and session observations. Don't
substitute one host's authority or check result for the other. Record each
gap as **missing**, **intentional OS difference**, or **unverified**.

A bounded daily source-only unit is to run
`npm run test:m3-release-inventory` in a disposable checkout and record
its UTC time, SHA, OS, toolchain and result. The fixture verifies manifest
and payload identity; it does not exercise live cutover or rollback. Keep
those checks **unverified** until the corresponding host drill supplies
evidence. If a receipt is missing, stale, contradictory or ambiguous,
stop and reconcile under the platform's existing authority; do not
replay the operation or replace a journal to get a passing result.
