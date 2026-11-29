# Shared Browser Recovery Contract — source-only Batch 5

Console base: ca04c1b1b27a6979faee74dc1dea56a4b2d49b44
Browsing base: ec65887d9b685e825c5d594f7691dc5e1629052f

## Scope and authority

The existing Console-owned kernel lease remains the authority. The existing
secret quarantine concerns credential cleanup and must not be reused for
browser lifecycle state. No new service, environment variable, trust grant,
public tool input or release transaction schema is introduced.

The existing private shared lease root must be the exact admitted common
directory inode. All Console, Worker and direct CDP consumers must use the
same admitted module. Old helpers ignore the recovery intent; mixing old
and new generations is forbidden. This is not universal browser exclusion.

## Durable intent

The existing instance lock inode is the journal. Empty means no recorded
recovery barrier; any nonzero size denies both browser-wide and target
acquisition under flock. The exclusive Screenshot owner asks its flock holder to write and fsync
a one-byte intent before running capture-side work. The Python helper
verifies the exact held inode, UID, file type, link count, mode and root
identity while holding flock; an acknowledged, fsynced intent is mandatory.
Only that live lease object can request clearing its own intent after
successful operation and final browser verification. A lost acknowledgement
poisons the lease and does not authorize work. There is
no general clear API, TTL, automatic replay or removal of lock files.

Every unsuccessful protected Screenshot operation conservatively leaves
the barrier, including a safe but unproven failure. Parent crash leaves
the intent intact even after kernel flock is released. A failed acquisition
terminates its helper through the existing bounded EOF/TERM/KILL sequence
before returning denial; unconfirmed exit remains unavailable. This is a
process-crash barrier within the provisioned lease-root lifetime, not a
persistent disk journal across reboot. A new browser identity has a different
instance key; that is not proof of a safe restart or release eligibility.

## Recovery and owner boundary

No agent-side automatic recovery or online marker clearing is admitted.
The Release Owner must exclude ingress and drain all participating CDP
consumers using the existing coordinated lifecycle, reconcile the exact
browser instance and unknown outcome, and obtain independent evidence of
termination of the old browser and its owned contexts before authorizing a
new verified browser identity. Preserve the old marker for audit. Never
truncate or unlink a held inode to unblock a request. The existing cutover
and rollback gates remain mandatory. No live restart or recovery adapter
has been introduced or authorized here.

## Worker response order

The successor Worker records the first JSON response, waits for actual
handler completion, computes the postcondition, awaits lease release, then
publishes. Release failure overrides the buffered result with an uncertain
409 and no automatic retry. Client disconnect does not end handler or lease
lifetime. Diagnostics without guarded state retain their existing behavior.
The response ordering fixture uses real HTTP and flock, extracted Worker
guard logic and mock browser admission; it is not a full live Express or
Chromium proof.

## Admission

Retain the original signed Console and Browsing bases. Build and seal only
a future independently reviewed pair with exact manifest/module bindings.
Verify effective common UID/root inode, all direct consumers, startup/drain,
owner-controlled recovery, and live exact-message PNG delivery. No
activation eligibility follows from this source-only regression.
