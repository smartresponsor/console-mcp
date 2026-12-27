# Worker passive subscription (step B)

Baseline: Console master `bc1ce4955f40cd4a8035eff5233c2e91545d0d89`, stacked
on the step A shadow registration gate. Vikunja #546.

`WorkerPassiveSubscription` tails already-produced provider JSONL records
into normalized observations through the M2b passive adapters. It spawns no
process, reads no credential file (credential-looking paths and symlinks
are refused), and retains no raw record: malformed, secret-bearing and
unverified-provider lines are counted diagnostics, never stored, and do not
consume an observation sequence. Binding and turn identity are trusted
caller input via the constructor and `setTurn`, never taken from records.
A partial trailing line stays pending (bounded at 64 KiB) until its newline
arrives. Accepted observations are committed to `WorkerEventCustody` when
provided, so the journal holds only normalized observations and recovers
the same state. File truncation or replacement breaks the subscription
instead of rewinding; a rotated stream requires an explicit rebind.

This step starts nothing on the owner's machine and wires no profile,
admission or catalog entry. Pointing it at a real Codex session log is a
later owner-qualified deployment step.

Run `npm run test:worker-subscription`.
