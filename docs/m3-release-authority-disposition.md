# M3 release authority reconciliation

The broker uses independently authorized release phases, with exact accepted policy snapshot revalidation under the worker lock before dispatch. Changing phase authorization is not a transaction-wide lease renewal. Deployment binding and prior phase evidence remain mandatory. The premerge operator has a separate exact authorization and cleanup contract.

Post-dispatch authorization evidence is sampled separately from controller and paired terminal journal outcomes. Same-owner expiry extension is observed only when every other policy field is unchanged; it is not evidence of uninterrupted authority. Unverified nonterminal outcomes with drift require review. No automatic replay is authorized.

Historical PR294 root-only runner, service and provisioning utility remain preserved in their historical commits; they are not current M3 installation or admission instructions. Before privileged acceptance, require independently authorized disposable environment, exact signed source identity, verified root custody of every imported executable and dependency, ACL and ownership verification on actual filesystem, bounded isolated execution, zero skipped required tests, no production paths, and independently verified receipts. No root receipt is claimed by unprivileged fixtures.

Crash recovery fixture uses real journal publication and SIGKILL in a disposable child, checks idempotent recovery, preserves terminal paired evidence, and proves phase mismatch blocks replay of a recovered transaction. This does not establish host power-loss durability, controller descendant termination or actual service restart recovery.

## PR294 historical file disposition

- `docs/pr294-offline-root-acceptance.md`: Superseded by M3 disposition; old checkpoint instructions are archival only.
- `ops/ubuntu/deployment/pr294-offline-root-acceptance.py`: Not restored: outdated checkpoint scope and incomplete imported dependency custody. Root admission remains open.
- `ops/ubuntu/deployment/pr294-offline-root-acceptance.service`: Not restored: no privileged unit installation or activation authorized.
- `ops/ubuntu/deployment/pr294-offline-root-security-regression.py`: Archived with historical runner; not evidence of a current root gate.
- `ops/ubuntu/deployment/release-broker.py`: Retain newer paired deployment, exact predispatch snapshot, ACL/inode checks, sampled postdispatch evidence and terminal outcome preservation. Historical transaction-wide generation and failure overwrite rejected.
- [Canonical Infrastructure CAS regression](https://github.com/smartresponsor/infrastructure/blob/719771bfc2c249fd580bd5a2e9c152d06bc64d18/policy/release-policy-cas-regression.py): Retains enhanced CAS tests covering multiprocess, crash, inode, lease and numeric semantics.
- `ops/ubuntu/deployment/release-policy-cas.py`: Retain newer bounded read, hardlink, nonfinite and lock-time validation; no new privileged CLI.
- `ops/ubuntu/deployment/release-policy-provision.py`: Not restored: arbitrary-path historical root CLI and renewal contract not admitted to current M3 owner authority. CAS primitive retained; provisioning remains explicit independent owner gate.
- [Canonical policy snapshot regression](https://github.com/smartresponsor/deployment/blob/97cc11030ea0cdc90b10c6fe9b594a15be0c5aac/broker/release-policy-snapshot-regression.py): Retains ACL, drift, journal SIGKILL, replay and real CAS renewal observation tests. The [dispatch revalidation regression](https://github.com/smartresponsor/deployment/blob/97cc11030ea0cdc90b10c6fe9b594a15be0c5aac/broker/release-dispatch-revalidation-regression.py) is likewise owned by Deployment. Run both in the canonical sibling Deployment/Infrastructure checkout layout with `python3 -I -B broker/release-policy-snapshot-regression.py` and `python3 -I -B broker/release-dispatch-revalidation-regression.py` from Deployment; neither test authorizes live recovery or activation.
- `tool/pr294-isolated-acceptance.ps1`: Obsolete fixed branch/checkpoint runner; current exact bundle-bound isolated receipts replace its evidence role.
- `tool/release-policy-cas-acceptance.ps1`: Superseded by current isolated seven-suite acceptance; do not restore older runner.

The four historical tips are independent ancestry positions, including two identical trees. Reconciliation preserves all historical objects without reintroducing obsolete privileged entrypoints. It is not root acceptance, policy provisioning authority or canonical publication. A fresh explicitly accepted policy snapshot is required after renewal; observed renewal does not confer execution authority.


## M9 incident-specific operator retirement (2026-12-13)

The fixed PR554 incident operators introduced in PR559–561 for resetting
candidate/rollback check failure, prepared metadata retirement and predecessor
preflight are archived at the exact [pre-retirement Console commit a2c5ee45](https://github.com/smartresponsor/console-mcp/tree/a2c5ee4557d91f336cda62a6063b9db17f589373/tool).
Their directly coupled Python fixtures and PowerShell runners are archived with
them, not relocated into a new executable component. These are incident-bound
artifacts, not general-purpose Single Owner tooling.

| Archived operator | Archived fixture and runner basename |
| --- | --- |
| pr559-reconcile-check-retirement-admin.py | pr559-retirement-regression |
| pr560-reconcile-rollback-retirement-admin.py | pr560-retirement-regression |
| pr561-retire-prepared-metadata-admin.py | pr561-metadata-retirement-regression |
| pr561-predecessor-retirement-preflight.py | pr561-predecessor-retirement-regression |

The retirement is source-only. It does not assert that the historical
transaction, receipts, journal, prepared metadata or owner state have been
reconciled; it authorizes no replay or root execution of archived operators.
The shared broker, CAS, owner provisioning, rollback and watchdog contracts
remain unchanged pending separate reconciliation and retirement. Independent
read-only review of protected historical state remains required.


### PR556/557 retry and proof-refresh retirement

The incident-bound PR556 validation retry and PR557 activation proof-refresh
operators, their Python fixtures and PowerShell runners are archived at
[Console 0b0c577b](https://github.com/smartresponsor/console-mcp/tree/0b0c577b8ca19190ffeb7a0e58797b5e1a29ca54/tool).
Their fixed transaction/owner/generation identities do not constitute
general-purpose deployment tooling or current approval. No retry, refresh,
receipt rewrite or replay is implied by removing these six source files.

General ticket expiry and binding, no-effect denials, immutable archive
conflicts, exact lock custody, rollback and receipt preservation continue to
be exercised by the shared activation-admission, validation-retirement,
managed-activation and canonical broker/CAS suites. The broader prepared
recovery, failed-validation retirement and successor fixtures remain until
the shared owner lifecycle is retired with its applicable coverage.
Historical protected state remains unreconciled; this is not host cleanup.


### Remaining incident-admin retirement

PR555 recovery, PR559 validated requalification, PR560 failed-owner release
and the PR561 successor M7 operator were fixed to historical transaction,
commit, owner and generation identities. The exact operators, incident
fixtures and hash-review runners are archived in
[Console b16ed25b](https://github.com/smartresponsor/console-mcp/tree/b16ed25b820dd9bd447e71a52bb77d9527d28495/tool).
Their removal is not a receipt disposition or authority to replay them.

Retain the general synthetic prepared-recovery, failed-validation release and
validated-requalification tests of the shared CAS and provisioning code;
only incident-admin classes and the historical fixed CAS lineage assertion
are retired with their operators. Run these three retained Python fixtures
directly from Console with `python3 -I -B`, without sudo. The independent
successor-admission suite also remains. These tests are temporary source
coverage for the remaining shared lifecycle, not new owner orchestration.
Transfer or retire that coverage with the shared implementation; the
canonical Infrastructure checkout must first be synchronized.


### M9: retire alternate CAS authority entrypoints

The unused generic owner-transition, arbitrary-path replacement and bound-phase
authorization APIs are removed from the canonical Infrastructure CAS and its
temporarily retained Console assembly copy. New lease renewal is denied without
changing existing policy bytes; historical renewal markers remain readable
for explicit disposition. Witnessed acquisition, phase transitions, recovery
and release remain pending shared lifecycle retirement. Broker/controller
lock order, generation, transaction binding, expiry checks, rollback and
receipt preservation remain. No deployment or replay is authorized.
Historical source: Console cb9e0bc0 and Infrastructure f23e487e.


### M9: retire PR561 failed-metadata successor admission

Schema-5 requests and direct successor-witness construction are denied.
The incident-specific successor admission proof is removed; no archived
approval can be reused to acquire new authority through that route.
The exact failed metadata archive validator remains solely for checking
an existing acquisition record during ordinary abandonment. No archived
receipt or policy is rewritten. General CAS locks, receipt verification,
historical replay denial and independent admission remain unchanged.
Original source and qualification are retained at Console 59d306fd
and Infrastructure 004bd6ec. Host receipt disposition remains separate.


### M9: retire shared managed-owner acquisition

New managed owner acquisition is removed at both installed provisioning
CLI and CAS composition boundaries. The old successor request parser,
witness constructor and acquire mutation API are retired. CAS rejects
the acquire lifecycle before opening a policy or lock. Previously held
acquire/renew markers remain readable; witnessed release, phase-bound
recovery and transaction integrity remain pending separate disposition.
Read-only archive and M7 verification helpers are kept for now, and
the private generic CAS fixture path remains in source for atomicity
tests; neither is an admitted new-acquisition CLI. No replay, receipt
rewrite, runtime installation or new deployment authorization follows.
This retires the legacy fresh-acquisition route, not the replacement
deployment qualification; a reviewed non-owner deployment path must
be qualified before rolling out this change. Historical source:
Infrastructure c223981e and Console dbf9a839.


### M9: remove uncalled successor proof helpers

Following shared acquisition retirement, five functions served only the
removed successor path: retired_legacy_proof, retired_terminal_proof,
retired_prepare_abandonment, m7_canonical_subject, m7_retired_admission.
Remove them and their acquisition-specific fixtures. Exact implementation
and tests remain at [Console a152538f](https://github.com/smartresponsor/console-mcp/tree/a152538f994aeabd0addf3dc097f3bf66a12994d)
and [Infrastructure 7da3979a](https://github.com/smartresponsor/infrastructure/tree/7da3979a1defdfe75442b49ae74476ef97816106).
Keep terminal_history_review, failed_metadata_archive, original acquisition
receipt reconstruction, source/process witness checks, M7 terminal/child
continuity, existing release, recovery and broker replay denials.
No historical receipts were reconciled or deleted. Canonical Deployment
direct CLI has offline coverage (Deployment #8); live release acceptance
remains separate.


### M9: retire managed activation and expired-validated requalification

The legacy owner provisioner no longer issues activation authority.
Its inspect/apply-activate commands, activation-only CLI flags and CAS
activation transition are removed. The uncalled PR559 expired-validated
requalification CAS issuer is also removed. Both retired lifecycle values
are rejected before policy/lock I/O and witness execution. Previously
issued activation markers and original receipt readers remain supported
for historical retirement; no receipt is reinterpreted as successful.
Existing direct Deployment activation admission, durable rollback,
exclusion, and replay protections are unchanged. Prepare-to-validate
and expired-prepared resolution still remain pending disposition.
Exact original code and fixtures are archived at Infrastructure d61fada6
and Console 648175f6. No runtime or protected historical state was changed.


### M9: retire remaining managed validation issuance

Prepare-to-validate and expired-prepared recovery no longer issue
managed authority. Both apply routes, the recovery approval reader and
archive writer used only by new issuance, and both CAS issuers are removed.
The retired actions fail before policy or lock I/O. The two inspect routes
remain historical observation only, not a new lease or replay permission.
Existing receipt bytes, historical authority markers, release/retirement
and durable direct Deployment recovery are preserved. The internal
unmanaged CAS fixture path is not a supported production issuance route
and is still pending cleanup. Historical implementation and tests remain
at Infrastructure d7acca6d and Console 6782e3b3. Native deployment and
historical receipt disposition remain separate, not implied by this change.


### M9: CAS historical release only

The production CAS module no longer contains the fixture-only mutation
entrypoint or unmanaged lease creation branch. An omitted lifecycle,
renewal, acquisition or phase issuance fails before file access; only
witnessed historical release can publish policy, with all operations
disabled and the old lease removed. Atomic replacement, generation
checks, lock exclusion, custody, witness and clock rechecks remain.
Real concurrency, crash and path-drift fixtures now exercise release;
the historical renewal observation fixture constructs a historical
snapshot in its own temporary directory, not through a production issuer.
The read-only UID fixture helper is retained. No historical receipt
has been disposed of and no live release has been installed.
Archived implementation: Infrastructure 1f8d6bde / Console 58a30263.

### M9: keep Broker, retire fresh owner-policy dispatch

The existing canonical Deployment Broker remains infrastructure. Fresh
ordinary v1/v2 requests and worker dispatch reject historical policy
fields authorizationLease, ownerLifecycle and authorizedTransactionId,
even when the old lease has not expired. Existing invalid/expired lease
diagnostics are retained. Historical status reads and witness interpreters
remain; no old owner-bound receipt may be silently adopted by a nonowner
request. Premerge retains its distinct exact admission contract, not an
ordinary engineering ownership grant. Nonowner release still requires
the existing exact SHA, policy generation, protected registry/checkpoint,
transaction evidence and independent paired activation admission.
No runtime enablement, historical disposition or native acceptance is
implied. Recovery of an interrupted old prepare is held for review, not
silently reauthorized. Original owner-dispatch implementation and
fixtures are preserved at Deployment 5633a9c and Console ff43b7cd.

### M9: eliminate unreachable owner dispatch branches

Fresh Broker admission and workers no longer compute or write engineering
owner authority or route activation through the managed ticket branch.
Direct execution also rejects retired owner policies. The nonowner
paired route retains the exact registry pin and delegates independent
activation admission to the existing RootSession. Historical witnesses
still reconstruct old authority for inspection; old receipts with
releaseOwner or phaseAuthority (including evidence-only remnants) cannot
be adopted, superseded or automatically classified as a new prepare.
Ordinary failed-validation supersession remains evidence-bound. Preserve
the existing controller and worker locks, receipt integrity and no-replay
rules, premerge admission and terminal recovery. Exact prior implementation:
Deployment 0d9a8f6e / Console ac1a4dad. No live migration or enablement.


### M9: canonical historical desktop fixes and observer regression

Remove three byte-identical October 18 incident scripts from Console:
deploy-desktop-focus-diagnostics.sh, deploy-desktop-focus-x11-id-fix.sh,
and deploy-desktop-focus-x11-proof.sh. The canonical archived copies are
under Deployment controller/historical at
[5762c4a5](https://github.com/smartresponsor/deployment/tree/5762c4a56e7da307cee575070eeb326e5324dd86/controller/historical).
These historical scripts must not be replayed against current runtime.

The release observer regression is canonical in Deployment
[release/release-reconcile-status-regression.py](https://github.com/smartresponsor/deployment/blob/5762c4a56e7da307cee575070eeb326e5324dd86/release/release-reconcile-status-regression.py).
Run it from the canonical Deployment checkout with python3 -I -B
release/release-reconcile-status-regression.py. Remove its duplicated
Console fixture and console_release_observer_regression allowed-check
entry; no other check changes. The observer implementation and service
copies remain pending migration of actual installation and assembly
consumers. No installed service, historical evidence, or runtime changed.


### M9: canonical Release Storage / View qualification

The five storage/view regression scripts, the read-only mount plan, and
the scratch namespace test are owned by Deployment/release. Remove the
seven duplicate Console Python sources and eight obsolete Stage 2/3C
PowerShell entrypoints (no tracked callers in the audited MCP repositories).
Run the existing canonical tools directly, from the adjacent Deployment
checkout, with its canonical Infrastructure checkout available:

    python3 -I -B regression.py
    python3 -I -B release/release-store-regression.py
    python3 -I -B release/release-store-selector-regression.py
    python3 -I -B release/release-view-regression.py
    python3 -I -B release/release-view-mount-regression.py
    python3 -I -B release/release-view-namespace-regression.py

The read-only audit, admission and plan commands remain in Deployment/release
(release-store-audit.py, release-view-admission.py, release-view-mount-plan.py).
The mount plan reads the canonical Infrastructure service unit, not a
duplicate in Deployment or Console. The actual release-view-namespace-test.py
is a separate isolated scratch-host acceptance, not part of offline regressions;
blocked namespace creation remains a failed gate, never a success.
No native mount, storage migration, service enablement, or runtime cutover
is authorized. Retain the operational storage/view implementation copies
until their installation and sealed assembly consumers are migrated.
Historical Console entrypoints remain at c059c26b.


### M9: canonical workspace diagnostics

The existing read-only workspace diagnostics collector and its five
classification tests belong to Infrastructure/diagnostic. Remove the
byte-identical Console collector and relocate its regression unchanged
apart from the sibling module path. From Infrastructure use
python3 -I -B diagnostic/workspace-diagnostics-regression.py.
Console's test:ubuntu-workspace retains its build, workspace policy and
Git inspection checks; no cross-repository executable dependency is
introduced into npm. Historical Console sources: bf8fd99d.
No live workspace permission change, host diagnostic invocation or
runtime activation is implied.

Web-secret worker staging remains on hold: current worker hashes do not
match the reviewed legacy revision, and the extracted script still has
obsolete Console-relative resource paths. Preserve the exact source gates
and existing Console implementation until canonical staging is qualified
against reviewed source bytes.


### M9: canonical web-secret worker staging

The offline stage tool and regression belong to Deployment/release.
The existing hash pins remain unchanged. Browser MCP
059251d2f938bdb864c53a43027327c0c1a4a104 matches both the exact worker
and thirteen-file dependency hashes. Canonical staging now requires
an explicit --console-root and obtains its runtime module from that
same selected Console tree. The regression stages only scratch
artifacts and retains gate ordering, quota, quarantine, redaction,
source drift and syntax checks. Missing explicit selection or missing
runtime source fail closed without creating a candidate. The current
Browser worker is still rejected by the unchanged hash gate.
Remove the Console staging and regression duplicates; the runtime
web-secret module remains in Console. Offline fixture qualification is
not approval of the legacy worker for current production.
No actual worker or service was started, deployed or enabled.


### M9: independent systemd definitions

Seven byte-identical service/socket/timer/mount definitions now have a
single source in Infrastructure/service: background browser, preservation
audit service and socket, release observer service and timer, optional
read-only .releases mount and Release Broker service. The canonical units
are unchanged, including their service relationships and hardening.
The Broker remains KEEP & REFACTOR, not retired. Removing Console's
copies neither uninstalls nor enables any unit. The optional mount is
not a release authority. Historical source is retained at Console
c0e4521a36654b7cdade80653be7a16e07382865.

Retire the unreferenced October checkout-based visible-tabs-stage.ps1
manifest/build helper, which enumerates the former Console systemd folder
and uses mutable checkout paths. Use existing canonical Deployment
source qualification and sealed release procedures instead; no new
wrapper or installer. Retain the active core, browser, watchdog and
other units with remaining installer/qualification consumers until those
consumers migrate. No host service or native acceptance change.


### M9: canonical systemd installer source selection

Infrastructure/provision/install-systemd.sh now reads the five canonical
unit templates from Infrastructure/service and explicitly selected
Console configuration via CONSOLE_MCP_SOURCE_ROOT. The existing renderer
regression moved to Infrastructure/qualification with negative checks
for missing source selection and missing canonical unit (no fallback).
Remove Console's duplicate installer and test; its npm and parity workflow
retain runtime/diagnostic checks, while installer qualification is a
separate Infrastructure source gate. The installer state-path assertion
also moved with the renderer. Historical source: Console 163015c9.
No cross-repository dependency added to Console CI. Other core unit
copies remain until remaining runtime-parity and installer callers migrate.
Native install still contains legacy account/ACL provisioning and is
not qualified for current deployment. No privileged installation,
unit enablement, runtime changes or ownership mutation.


### M9: canonical Grants provisioning

Infrastructure owns both Grants installers, both Grants unit definitions
and the administrative grants-service-preflight.ps1. Preserve the later
Console argument and worker-entrypoint fixes in the canonical semantic
installer; require explicit Console source for its preflight and reject
mismatch with the canonical unit. Status remains independent of source
selection. Consumer build/routing preflights select Infrastructure
explicitly, preserving the separate 8797 occupied-port guard.
Remove five Console duplicates, with historical source at 57f0b48c.
The new canonical regression exercises scratch copies with mocked
systemd/CDP and host-command sentinels. No actual Grants worker launch,
browser writes, form submission, or root installation. The existing
checkout-bound semantic unit requires native sealed-release qualification
before any fresh installation; retain the current installed services.


### M9: canonical visible user units

Visible Edge and Desktop Agent user units are canonical in
Infrastructure/service/user. The existing protected package installer
reads both from that source, performs the original root custody checks
and installs the same unit bytes. Remove the redundant flat desktop-agent
definition in Infrastructure and all three Console unit copies.
Static desktop validation selects the reviewed Infrastructure root;
the Console layout regression asserts absence of the duplicates.
Historical Console source: cd41c5c3. Unit ExecStart values still reference
the checkout; sealed user-session migration is a separate native gate.
No user service restart, browser action, install or release change.


### M9: canonical systemd policy sources

Thirteen byte- and mode-identical upload drop-ins, CDP policy units
and drop-ins, tunnel tmpfiles and workspace/tunnel drop-ins now have
one canonical source in Infrastructure/service. Preserve all existing
unit relationships, confinement and socket permissions as source evidence.
Historical Console paths are archived at d6e95aa99f06bcd7d62ce5a12c8c2fd6418610ba.
The October workspace-write and F30/network rollout records are historical,
not current installation instructions. Their older shared-owner and
checkout assumptions require review against the current single-owner
architecture before any deployment. No policy is applied to the host.
Keep the remaining seven Console unit sources until their actual
controller/consumer test dependencies migrate, including the Repo
listener-unset drop-in. No service, firewall, mount or tunnel changes.


### M9: final systemd source deduplication

All seven remaining systemd definitions are byte- and mode-identical
to Infrastructure/service and removed from Console. The canonical
Infrastructure renderer retains the core/watchdog shared-state assertions;
qualification/systemd-worker-unit-regression.mjs retains the persistent
worker unit check. Console retains its functional runtime parity and
repository-worker isolation tests. Browser recovery static validation
requires explicit CONSOLE_MCP_INFRASTRUCTURE_ROOT.
Deployment/regression.py contains all 26 previous Console controller
tests (the Repo listener-unset case reads the canonical Infrastructure
drop-in), three direct CLI tests and seven relocated worker compatibility
tests. Remove the older Console suite, embedded Node/Python transaction
fixture and redundant wrappers; run the canonical suite with python3 -I -B
regression.py from Deployment. No cross-repository dependency added to
Console CI/npm. The historical worker remains disabled by design;
these tests do not authorize enabling it. Original sources: dd2f3814.
No installed service, watchdog, rollback policy or runtime change.


### M9: canonical administrative release sealer

Deployment/release/prepare-console-release.py integrates the existing
canonical assembler through exact external source pins and a protected
installed assembler byte check. The root seal path also requires the
protected installed sealer matching the selected Deployment commit.
Owner-scoped Git reads and clean merged source attestations are preserved.
Populate the private new release staging tree before the unprivileged
build; recheck exact operator bytes, modes and provenance after sealing.
The four-field release manifest is unchanged; provenance is inventoried
at ops/ubuntu/deployment/canonical-source-manifest.json.

The temporary Console sealer copy is byte-identical for the existing
consumer regressions and strict canonical parity audit. Retire it only
after relocating those checks. No operator source removed in this pass.
Read-only plan compatibility is retained; new privileged sealing requires
explicit canonical pins. Offline qualification is not authorization for
native install, seal or activation. Other historical premerge producer
paths still require independent review before removing operator copies.


### M9: independent premerge producer and sealer source retirement

The historical policy-v3 premerge producer requires the three signed
Console operator members to match the installed operator pins, and
rejects additional non-dist artifact members. Do not inject the
administrative canonical payload/provenance into this evidence producer.
Infrastructure/qualification/premerge-source-boundary-regression.py
exercises these unchanged contracts. The premerge admission, provision
and launcher copies and all historical pins remain pending successor
admission review; no change to the live or historical contract.

The administrative sealer itself is not required by this gate. Retire
its temporary Console source copy and three fixed-checkout Stage07
wrappers. The nine original source-attestation checks, master-only
assertion and worker package fixture now live in
Deployment/release/prepare-console-release-regression.py. Select the
Console source explicitly via CONSOLE_MCP_SOURCE_ROOT for the actual
worker package check. Console keeps the incumbent verification,
remaining M7 checks and pair admission/runtime tests. The assembler
still places the sealer at its historical path in administrative
release fixtures, and the source parity audit records its retirement.
Original Console source: 2c4117b6. No installed changes or native seal.


### M9: canonical Ubuntu doctor and successor admission design

The standalone Ubuntu doctor and its 16 CDP fixture cases now belong to
Infrastructure/diagnostic. It requires an explicitly selected absolute
CONSOLE_MCP_ROOT instead of inferring the old Console-relative root.
The canonical fixture also rejects missing and relative runtime roots
before host observation. Console retains its own systemd observation
suite; Doctor source checks are separate Infrastructure qualification.
The Windows runtime routing inventory assertion now checks the remaining
tracked runtime-maintenance.sh and bin/cmcp.ps1 assets instead of the
retired doctor path. No Windows native qualification is implied.
Historical source: Console 712402d7.

Infrastructure/documentation/deployment/PREMERGE-SUCCESSOR-CONTRACT.md
records a proposed separate versioned admission design, not authority
to implement or enable it. Preserve historical v3 source and receipt
interpretation, the three signed premerge operators and all old pins.
No privileged policy, production runtime or installed diagnostic change.


### M9: security scanner source disposition, first batch

Infrastructure/scanner owns the canonical local scanner, fleet scanner
and CI range planner. The canonical fleet now requires explicit absolute
scope, nonempty coverage and exact structured child receipts; it refuses
directory reparse traversal, missing history evidence and unproven
Semgrep results. The existing canonical range regression replaces the
duplicate Console fixture. Retire the unreferenced historical workspace
scanner (exit-code-only evidence) without replaying any scan or changing
its recorded results. Historical source at 8e714462.

Keep Console's three transitional scanner copies and existing allowed-check,
npm, workflow and local scanner test consumers. Browser MCP and Looping
currently reference a reusable workflow that expects a range script
absent from their tracked master trees. Review trusted pinned workflow
source access and qualify actual CI before removing those copies.
Do not expand credential scope, bypass security checks, or introduce a
new service. See Infrastructure/scanner/README.md. No live scans or
production mutation in this source pass.


### M9: self-contained public security workflow

The canonical range script lives in Infrastructure/scanner. The existing
Console reusable workflow publishes its exact script bytes in a single
anchored Bash block shared by the two scanner jobs. The former tracked
Console range script is removed (historical source a58e145e). The two
repositories had identical script bytes before this publication.

Infrastructure is private and the existing public callers cannot
depend on a private repository checkout. This published workflow
therefore needs no additional access token, credential scope, new
repository or caller-local scanner. The existing jobs, read-only
permissions, checkout settings, scanner versions, range inputs and
caller workflow references are unchanged. The Infrastructure regression
requires exact bytes and checks the public workflow contract and
command behavior in disposable caller repositories.

This is an offline-qualified publication, not a live CI receipt.
No scan gate or historical receipt is reinterpreted. Single/fleet
allowed-check and npm consumers remain pending source migration.


### M9: scanner allowed-check runtime binding

Both existing scanner check IDs retain their command and timeout limits.
Resolve only the fixed runtime-local script names from the already
selected Console runtime root, verify regular file identity and the
policy's exact SHA-256 pins before dispatch, and pass the admitted target
workspace explicitly as Repository or Root. Fleet also binds its child
single-scanner bytes. Target-local scripts and missing-policy Composer
fallback are denied. Successful cached scanner results are not reused;
existing in-flight deduplication and managed deployment admission remain.
The separate isolated executor resolves its own policy by check ID;
scanner use through that unqualified route fails closed.

Fleet scope is now the selected allowed workspace, not a parent inferred
from a script's installation path. For npm fleet scans, supply an
explicit absolute scope via `npm run security:scan:fleet -- -Root PATH`.
The two temporary Console scanner copies match the exact canonical
Infrastructure sources at 0ffe342ed483675d2b007906b0d6490e88abd58f.
Their pins are part of the selected runtime policy, not caller input.
This deliberately retains release-local copies until all administrative,
premerge and Windows release producers and their verification contracts
admit the same exact external scanner assets. Do not replace them with
a mutable sibling path. No change to existing installed runtime or
historical releases. Hash checks complement release custody; mutable
development files do not establish a sealed execution witness.

Run `npm run test:security-scanner-binding` for source and local fixture
checks, and the canonical Infrastructure scanner tests for evidence
semantics. No actual scan, isolated worker positive acceptance,
Windows native execution, sealing or activation is implied.
