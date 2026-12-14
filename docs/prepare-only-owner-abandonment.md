# Historical prepare-only owner abandonment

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
  available, stop. New managed acquisitions are retired.
- M9 has retired reacquisition and its successor-only proof helpers.
  A released generation cannot authorize another managed prepare.
  The original acquisition and post-release validation tests remain
  archived at [Console a152538f](https://github.com/smartresponsor/console-mcp/tree/a152538f994aeabd0addf3dc097f3bf66a12994d).
  Existing abandonment still validates the original acquisition and
  receipt inventory before release; no historical transaction is replayed.

Source qualification uses private fixtures:
`TMPDIR=/tmp python3 -I -B tool/successor-prepare-abandonment-regression.py`
on an ACL-capable native Linux host. The fixture exercises two failed prepares,
exact retention review, real filesystem CAS and lock exclusion, interrupted
evidence persistence, receipt inventory review, and replay denial. It does not read
production files or run the installed operator, services, or deployments.
