# M7.5: evidence-only pre-merge admission

This protocol is not production sealing or activation. Production prepare still
requires ancestry in origin/master. A pre-merge run ID is not a deployment
transaction ID and cannot be used to validate, activate or roll back a release.
M6 cutover remains disabled. These source changes do not install or update any
production broker, unit, policy, registry or release.

## Independent authorization and immutable inputs

Three independently reviewed operators are installed only by an authorized
administrator under /opt/console-mcp-deploy:
premerge-provision.py, premerge-admission.py, premerge-bwrap-launcher.py.
Never execute a mutable source checkout as root. The optional installed
broker protocol v3 requires its own exact-SHA authorization lease; the
independent administrative route does not change the production broker policy.

The separate root-owned premerge-policy.json uses schemaVersion 3 and binds:

- sha: exact 40-character candidate commit
- signerFingerprint: explicitly trusted ED25519 signer
- bundleSha256: exact complete Git bundle
- cacheManifestSha256: complete SHA256 cache inventory
- lockfileSha256: exact signed package-lock.json
- operators: exact SHA256 of all three independently approved operators
- expiresAt: bounded administrative lease

The privileged admission entrypoint rejects older policy schemas. A good
cryptographic signature without a matched trusted principal is rejected.
Do not automatically trust a key supplied by a capsule.

An administrator verifies the capsule and independent operator pins, then
transfers it through the approved administrative procedure to protected
root-owned premerge-incoming/<sha>/. No candidate execution occurs during
transfer. The provisioner hashes opaque bundle bytes; it does not parse Git
objects as root. It verifies every cache entry, the capsule manifest, operator
pins, and exact destination inputs before publishing the separate policy.

## Unprivileged source admission and build

A dedicated source transient unit runs the fixed installed parser inside
Bubblewrap, real UID 993, no supplementary groups, no capabilities, no
network. Its only inputs are read-only exact bundle bytes, root-provisioned
allowed-signers and the pinned installed parser. Its work area is a bounded
1 GiB private tmpfs. Git fetch, verify-commit, and extraction of exact signed
blobs run only inside this sandbox. The root Git parsing entrypoints explicitly
refuse UID 0. The fixed Git/SSH executables remain trusted toolchain components.

The launcher copies only bounded regular source snapshot files after PID-1
exit and checks immutable source inventory against the signed lockfile and
approved operator pins. No worktree checkout, candidate hooks, mutable
node_modules, live repository mount or root Git bundle parsing is used.

A separate bounded 1 GiB build tmpfs receives a copy of the admitted source
and pinned cache. The fixed UID 993 build runs npm ci --offline
--ignore-scripts and direct TypeScript compilation. All registry dependencies
must have exact SHA512 integrity pins. Only regular bounded dist outputs are
imported after sandbox PID-1 exit. Symlinks, hardlinks, special files, excessive
output and inventory drift fail closed. The complete artifact and source
inventory are reverified before the receipt. Toolchain entrypoint identities
are recorded and rechecked (including git, ssh-keygen, bwrap, setpriv, node,
npm CLI, Python, libseccomp, and the installed operators). This is not a full
OS image attestation. The evidence store is not a production release store.

## Isolation and independent proof

Bubblewrap >=0.9.0, libseccomp and systemd 255 are supported without a host
upgrade or fallback to weaker isolation. Private PID, mount, net, IPC, UTS and
cgroup namespaces preserve real host UID identities for SO_PEERCRED.
Under systemd UMask=0077, implicit Bubblewrap parent directories may become
0700. Explicitly create only synthetic /usr, /etc, /opt, /home and /run as
0755 before binding approved paths; keep the root read-only and private
fixture/build mounts unchanged. Verify traversal as the dropped UID before
executing a role. No host directory permissions or seccomp rules are relaxed.
The launcher supplies fixed synthetic passwd, group and files-only NSS entries
for root and the two sandbox UIDs. These root-owned files are individually
bound read-only and checked after UID transition. OpenSSH requires getpwuid
for signature verification even with a public key. No host account databases,
shadow files, credentials or supplementary groups are imported. Git failures
retain bounded, escaped stderr without weakening signature verification.
The launcher verifies UID/GID, empty supplementary groups, all-zero
capabilities, NoNewPrivileges, seccomp and distinct namespace identities before
executing a role. Host home, /run, production /opt, credentials and production
sockets are not mounted. Seccomp denies namespace creation/entry, mount
operations, cross-process introspection, keyrings, privileged kernel
interfaces, io_uring, non-AF_UNIX sockets and namespace-bearing clone flags.

The bounded 64 MiB proof fixture uses four isolated roles: owner UID 1000,
Engine UID 993, independent wire witness UID 993, and denied owner UID 1000.
The Engine uses the real production-path configuration resolver inside the
sandbox, checks bundle/config pins and rejects stale pins. Wire checks peer
credentials, response correlation, bundle/config identity and unknown repo
denial. A fixed independent oracle calculates the expected HEAD, statusHash
and preservation-v3 fingerprint from canonical fixture bytes. Both Engine
and wire results must match that oracle, not merely each other. This validates
the tested fixture, not arbitrary behavior of hostile candidate code.
The private Git projection preserves the source index mtime from the verified
read descriptor. Copying index bytes with a fresh timestamp can hide racy-clean
same-size modifications, especially on a fast tmpfs fixture. An unsupported
exact timestamp fails closed; the independent oracle remains unchanged.
The disposable proof unit uses KillMode=control-group and KillSignal=SIGKILL
for deterministic teardown of namespace PID 1 and any remaining children.
The main launcher must still exit successfully, the independent oracle must
match, and post-run cleanup must prove no populated cgroup remains. The
source/build unit stop signal and all production units are unchanged.

## Durable administrative recovery

Historical M7.8 owner finalization was bound to one source parent, branch,
signer, and six remediation files. The incident-specific
[owner finalizer](https://github.com/smartresponsor/console-mcp/blob/aa9bf78d46e987b5a14315b4304203fe32f53496/tool/m7-owner-finalize.py)
and its original fixture remain in Git history for review, not current
execution. M9 removes this alternate commit/capsule path from the current
source tree. Use the existing canonical owner Git workflow for engineering
commits. General signed-source, cache, capsule, journal, namespace and
cleanup regressions remain; no historical admission, replay or deployment
authorization follows from this source retirement.

The provisioner holds the existing broker flock and writes its exact-identity
durable journal before publishing inputs, operators or policy. It accepts
--sha, --capsule-sha, --admission-sha, --launcher-sha, --provision-sha, --signer
and bounded --lease-seconds. --accept explicitly requests isolated admission;
--resume recovers the exact matching journal and input pins. Unrelated existing
policy, divergent operators and mismatched capsule identities are rejected.
A matching installed operator may be reused. Prior incomplete attempts are
reconciled before a new lease is authorized. No previous attempt receipt is
overwritten. A cleanup failure or production identity drift blocks automatic
resume and requires administrative review.

Controller execution uses a separate process group and retains the broker
lock across its lifetime. Timeout terminates the process group before cleanup.
Every transient unit intent is durably recorded before launch. Both cleanup
and continuity checks are attempted even on failure. Protected production
registry, transaction journal, broker/policy bytes, loaded release, boot ID,
PID and process start ticks are compared. Failure and success attempt receipts
are persisted independently of the journal transition. A successful isolated
receipt is evidence-only (activationEligible=false), not a production release.

## Explicit terminal lease retirement

The installed provisioner accepts an explicit `--retire-policy-sha` under the
existing broker lock. Retirement does not require the lease to have expired.
It requires the exact accepted journal, outer attempt receipt, inner run
receipt, cleanup digest, signer, capsule, source bundle/cache manifest pins,
and one recorded source, build and proof unit with verified quiescence.
Production continuity must still match the accepted baseline; a changed
baseline requires review, even if the lease expired.

Exact copies of the journal, attempt, run receipt, cleanup, capsule and cache
manifest are published under premerge-retired before the policy is moved.
An interrupted staging operation may resume only with identical bytes.
The durable intent pins all archive members and the source/cache references.
The policy rename is the retirement commit; replay verifies the archived
members and never changes an already provisioned successor. The original
journal and run evidence are left unchanged. Source and cache payloads remain
in the protected input store; no deletion or inherited authorization occurs.
A successor must use standard independently admitted provisioning with its own
capsule and lease. Older retirement archives without these members are not
silently upgraded. Reconciliation and root installation require separate review.
Native quiescence and successor admission must still be independently tested.

## Explicit stale historical policy retirement

If the accepted historical lease has expired and deployment metadata has
changed, the strict retirement path remains blocked. An administrator may use
`--retire-policy-sha` with `--inspect-stale-retirement` to verify the same
historical evidence and native unit quiescence, and obtain a review digest
binding the entire proposed archive intent to a stable current observation.
The loaded release and boot/PID/start identity must still equal the historical
accepted baseline; the controller must be terminal. No archive or policy is
written during inspection. Only a separate explicit `--retire-stale-review-sha`
matching that exact digest permits archive publication and retirement of the
expired policy. The historical receipt and baseline are never rewritten. A
changed observation, live lease, process replacement or mismatched review pin
blocks this path. Replay requires the same review pin. This operation is
revocation of stale evidence-only authority, not validation of the current
rollback chain, nor approval of successor provisioning or activation. Strict
admission snapshot checks remain unchanged. A changed production process or
unrecognized controller state requires separate administrative review.

## Guarded validated incumbent observation

A guarded, validated but not activated generation can preserve the loaded
incumbent while the controller registry selects a newer candidate. The prior
registry stored in its checkpoint is controller history, not a live release
selector. Admission may observe this topology only when a unique exact broker
transaction binds the current registry bytes, paired journal binding, prepare
and validate success receipts, guarded incumbent boot/PID/start identity and
both linked sandbox records. The installed registry-pinned checkpoint and
retirement observers verify the sealed rollback inventory, current console
configuration and retired validation units. All three observer bytes are
verified before loading; the whole observation is repeated. Unknown or
ambiguous evidence fails closed. The historical sandbox records are not fresh
activation evidence; this path neither activates a release nor renews the
validation window. The exact historical five-field prepare receipt is supported
without a duplicate manifest pin because the exact transaction binding and
independent sealed-checkpoint verification remain mandatory. An explicit
receipt manifest pin must match. Existing failed-validation admission is unchanged.

## Acceptance boundaries

The guarded client is tool/m7-premerge-client.ps1. It requests evidence-only
protocol v3 or reads a run ID; the live broker is not updated by this workflow.
Root provisioning, live source/build/proof namespaces, cleanup and production
continuity require independent administrative authorization. Never run mutable
repository operators as root or bypass the existing broker lock.

tool/m7-premerge-regression.ps1 runs focused regression, including real SSH
signing and unprivileged Git extraction, independent oracle comparison against
real Git, kernel seccomp fixture, cache/inventory negatives, simulated systemd
and controller timeout, durable journal recovery and PID-reuse negatives.
The Console runner no longer invokes the duplicate broker fixture; run the canonical Deployment broker regression separately as described in [cross-platform qualification](m3-release-cross-platform-cluster.md). A Console-only result is not combined deployment acceptance.
Privileged root-owned Bubblewrap acceptance is not established by these
fixtures. The published candidate must remain draft until live evidence and
full exact-commit regression/CI are available.
