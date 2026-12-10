# Prepare-only owner abandonment and reacquisition

Console MCP #392. This contract handles an **expired** managed acquisition with
exactly prepare authority whose attempts ended in `prepare_failed` before a
new registry or journal was published. It is not a rollback, an activation
receipt, a retry, or a policy reset.

- The root operator inspects under the existing broker and controller locks.
  It binds the exact owner, generation, previous acquisition and retirement
  chain, all attempt bytes, the complete receipt inventory, and the unchanged
  predecessor registry, journal, runtime identity and deny-only replay hold.
  A kept receipt may still be failed; it is never converted to success.
- Abandonment requires a separate root-private `prepare-abandonment-approval.json`
  pinned by SHA-256. The schema-1 review has purpose
  `abandon_prepare_without_replay`, the owner and policy generation, exact
  `attempts` (receipt path to SHA-256), `receiptInventorySha256`, reviewer,
  review time, and a `retain_without_replay` decision with independent evidence
  pins for **each** unresolved receipt. There is no implicit exemption.
- `inspect-abandon-prepare` is read-only. `apply-abandon-prepare` additionally
  pins the independently reviewed inspection result. It preserves the policy
  preimage, witness and review, then atomically publishes a released generation
  with no enabled operations. An interrupted evidence write cannot authorize
  acquisition. A running or prepared transaction, mismatched policy, missing
  evidence or changed baseline blocks the transition.
- Prior installations may not have archived the original acquisition witness.
  Recover the original inspected witness (the inner object, serialized as
  sorted compact JSON with no newline). Its SHA-256 must equal the held
  policy's acquisition attestation. Do not generate a substitute from live
  fields. If original bytes or their predecessor retirement chain are not
  available, stop. New terminal acquisitions preserve the exact witness.
- Reacquisition needs a separate root-pinned schema-3 acquisition request:
  `independently_admitted_abandoned_successor_acquire`, with
  `abandonmentWitnessSha256` instead of a historical transaction ID. Inspect
  and apply pin the exact released generation and this witness. The candidate
  must be fresh: not the incumbent, abandoned SHA, or a SHA already present
  in deployment transaction history. New canonical derivation, source,
  independent M7 and broker identity checks remain mandatory. Qualify M7
  before taking the abandonment receipt inventory so its records are included.
  Reacquisition grants **prepare only** and launches no controller operation.

Source qualification uses private fixtures:
`TMPDIR=/tmp python3 -I -B tool/successor-prepare-abandonment-regression.py`
on an ACL-capable native Linux host. The fixture exercises two failed prepares,
exact retention review, real filesystem CAS and lock exclusion, interrupted
evidence persistence, receipt drift, and replay denial. It does not read
production files or run the installed operator, services, or deployments.
