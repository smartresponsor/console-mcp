# ADR: durable deployment progress independent of authorization lease

Status: proposed / read-only planner implemented; privileged integration not admitted.
Tracking: #354 (resumable lifecycle), #392 (terminal successor), #561 (current incident), #575 (administrative execution transport).

## Decision

Separate immutable candidate identity (signed source, canonical source, pair manifests,
M7 and derivation), durable deployment receipts (transaction ID, exact checkpoint,
completion witness, outcome) and time-limited owner authorization. Lease expiration is
not evidence of failed preparation, and cannot erase completed evidence. A new
generation is required only by an explicitly reviewed lifecycle decision, not by a
timer. A terminal failed/unknown dispatch remains a review gate; no automatic replay.

Retain the current protected broker, owner provisioner and lock-anchored CAS.
Use one administrative workflow with existing independently authenticated inspection
and explicit bounded approvals. Do not create a second privileged controller.
No new broker privileges, service changes or root installation are included here.

## Current contract and gaps

| Durable phase | Authority condition | Next independently witnessed step |
|---|---|---|
| Sealed, no receipt | Released, current complete inventory | inspect-acquire |
| Sealed, no receipt | Held prepare, expired | Missing same-generation safe resume interface |
| Prepared | Held prepare, unexpired | inspect-validate |
| Prepared | Held prepare, expired | inspect-recover-validate (existing) |
| Prepared | Held validate, expired | Missing independently witnessed recovery interface |
| Validated | Held validate, current sandbox | inspect-activate |
| Validated | Held validate, expired | CAS primitive exists; installed provisioner entrypoint absent |
| Validated | Sandbox stale | Requalify affected sandbox evidence only |
| Validated | Activate authority or proof expired | Explicit recovery/review; no replay |
| Dispatch pending or running | Any | Observe exact transaction; no second dispatch |
| Failed, unknown or rolled back | Any | Retain immutable receipt; independent review |
| Activated | Known completion | Independent runtime acceptance |

The planner's normalized observation is not authority. It cannot infer complete
inventory or evidence validity from status strings. Its classification is advisory;
all real mutations still require fresh independent evidence under the existing locks.

## Implementation sequence

1. Nonprivileged decision planner and deterministic fixture tests (this change).
2. Read-only observation adapter implemented in `tool/release-resume-observation.py`.
   It compares runtime status samples, normalizes explicitly requested receipts,
   and distinguishes decoded RPC hashes from protected raw receipt hashes.
   Public broker status and exact-transaction RPC do not expose complete inventory,
   raw receipt pins, owner lease details or the independent current witness.
   Therefore the adapter always returns REVIEW_REQUIRED until the independently
   reviewed protected evidence interface is integrated. A missing reply or empty
   list is not evidence of no transaction. 15 fixture tests PASS; combined with
   the planner, 38 tests PASS. This is not yet an end-to-end Resume controller.
3. Advisory inspection-response adapter implemented in `tool/release-resume-witness.py`.
   Exact decoded contracts reviewed against existing inspect-validate,
   inspect-recover-validate and inspect-activate outputs. Matches externally
   supplied owner, generation, transaction, completion and witness pins; rejects
   scope/phase drift, malformed or expired recovery/activation evidence.
   16 synthetic fixture tests PASS; combined suite 69 PASS. The adapter never
   authenticates protected evidence, invokes the provisioner or grants authority.
   Actual independently authenticated protected collection, durable publication,
   and missing recovery entrypoints remain subject to integration/security review.
   Extend the existing provisioner only after that review.
4. Pure advisory reconciliation model implemented in `tool/release-resume-reconciliation.py`.
   Classifies exact ordered before/after member pins against an immutable intent,
   same subject and baseline, and optional matching completion record. All 32
   synthetic combinations for five members tested, including six ordered prefixes.
   15 fixture tests PASS; total planner + observation + reconciliation 53 PASS.
   It does not perform or authorize repair, writes, dispatch or replay. Actual
   durable publication and protected evidence collection remain unimplemented.
   Isolated process-crash fixture `tool/release-resume-crash-regression.py` exercises
   30 cut points using SIGKILL of test children, temporary files, file/directory
   fsync and atomic replace; 7 tests PASS, total advisory/fixture suite 76 PASS.
   No live recovery or power-loss durability claim. No production writer tested.
5. Integrate with AEQH-23 scoped execution only through its approved capability
   boundary. One explicit owner-approved window, no implicit approval or authority
   expansion. Revoke temporary permissions and clean only identified scratch
   artifacts at completion.
6. Validate on a nonproduction fixture environment; only then independently
   approve the administrative operators for live execution.

## Current release boundary

Frozen Console acaefe142c53d5eec478b808a6f14b8c7b09a6fe and Browsing
e31246b4b6c60c04d34d5a4b711fb830d800fb97 already sealed. Keep master and
the owner checkout unchanged. Current retired transaction is not adopted as a
successful candidate checkpoint. A fresh independently reviewed acquisition is
still required for this subject. Do not install or run the unvalidated
pr562-owner-acquire-admin.py draft. No production operation is authorized by this ADR.

## Acceptance

Prove identity and phase continuity across lease expiry at every boundary;
reuse completed Prepare and validated evidence where valid; deny stale approvals,
foreign generation/owner, unknown effects, replay, partial publication, receipt
drift and concurrent requests. Distinguish a recoverable authorization expiry from
a genuine terminal failure. No redundant full M7 or new Browsing build solely
because authorization expires. Report exact missing capability or evidence instead
of routing every failure to Owner Acquire.
