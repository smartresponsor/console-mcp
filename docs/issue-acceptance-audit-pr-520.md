# Console MCP acceptance audit through PR 520

Cutoff: [PR #520](https://github.com/smartresponsor/console-mcp/pull/520),
merge [`e95a6f853b3dea789583807aabc7afc4e452f494`](https://github.com/smartresponsor/console-mcp/commit/e95a6f853b3dea789583807aabc7afc4e452f494).
Review date: 2026-12-09 UTC. Review the issue's written acceptance criteria,
not the number of merged PRs. Take no runtime, access, or retirement action
based on this audit.

The conversation's Console MCP PR range #393–#520 contains 128 PRs. All 126
merged commits are ancestors of the cutoff. [#394](https://github.com/smartresponsor/console-mcp/pull/394)
was superseded by [#395](https://github.com/smartresponsor/console-mcp/pull/395).
[#393](https://github.com/smartresponsor/console-mcp/pull/393) is not in the
cutoff; neither are PRs numbered #521–#526. An issue number is not a PR number.

## Already closed

| GitHub issues | Disposition at review | Evidence |
| --- | --- | --- |
| [#163](https://github.com/smartresponsor/console-mcp/issues/163), [#164](https://github.com/smartresponsor/console-mcp/issues/164) | Completed | [#436](https://github.com/smartresponsor/console-mcp/pull/436), [#437](https://github.com/smartresponsor/console-mcp/pull/437): connected discovery and disposable Transport delivery; not a production write. |
| [#226](https://github.com/smartresponsor/console-mcp/issues/226), [#227](https://github.com/smartresponsor/console-mcp/issues/227) | Completed | [#419](https://github.com/smartresponsor/console-mcp/pull/419): hardware-free Windows/Linux Serial fixtures. Physical-device approval was never part of this closure. |
| [#270](https://github.com/smartresponsor/console-mcp/issues/270) | Completed | Read-only live-tab capture verified for the narrow capture bug. Deployed MCP acceptance remains separate in [#259](https://github.com/smartresponsor/console-mcp/issues/259). |
| [#278](https://github.com/smartresponsor/console-mcp/issues/278) | Completed | Narrow lockfile reconciliation and production npm audit; no assertion that the Dependabot UI is empty. |
| [#343](https://github.com/smartresponsor/console-mcp/issues/343), [#344](https://github.com/smartresponsor/console-mcp/issues/344) | Completed | Historical native Git worktree repro and negative fixtures. [#399](https://github.com/smartresponsor/console-mcp/pull/399) made the disposable regression independent of host Git hooks. |
| [#348](https://github.com/smartresponsor/console-mcp/issues/348) | Completed | #404–#414; the issue records checked criteria, committed documentation and source validation. |
| [#388](https://github.com/smartresponsor/console-mcp/issues/388) | Completed | [#400](https://github.com/smartresponsor/console-mcp/pull/400): [orchestration decision](repo-facade-orchestration-adr.md), not approval to extract a service. |
| [#160](https://github.com/smartresponsor/console-mcp/issues/160), [#161](https://github.com/smartresponsor/console-mcp/issues/161), [#162](https://github.com/smartresponsor/console-mcp/issues/162), [#165](https://github.com/smartresponsor/console-mcp/issues/165) | Not planned | [#436](https://github.com/smartresponsor/console-mcp/pull/436): current main connector already accounted for these names. Do not count as completed facade deployments. |

## Open: evidence and the next closure gate

Numbers below are Console MCP issues unless explicitly qualified. PRs and
earlier observations are credited only for the scope actually tested.
This list includes related gates reviewed alongside the PR range.

| Issue | Evidence through the cutoff | What still has to be done |
| --- | --- | --- |
| #88 | Required #81 → #86 → #87 merge ancestry verified. | Bind authenticated deployed Windows and Ubuntu results to exact artifacts. |
| #120, #182 | Reboot follow-up and staged assurance plan only. | #120: owner-planned Windows reboot and pinned recovery receipt. #182: prove G0–G5; no activation approval inferred. |
| #142, #322 | #442 diagnoses legacy quota refusal without retry; ordinary fill no longer requires the magic word in source. | Exact deployed provider/worker acceptance, scopes and fresh receipt behavior; no repeat submission. |
| #147 | #397, #471, #488; rerun at cutoff: 20 independent adjudicated cases, 90% direct, one wrong promoted marker. | Independently reach 100 cases with at least 80% direct coverage and zero wrong markers. Historical report, not live classifier qualification. |
| #156, #158, #159 | #436/#437 resolved six child dispositions; #440 covers all 15 historical Runtime/Browser names. | Authenticated separate Runtime/Browser connector acceptance on pinned artifacts and remaining fleet evidence. |
| #175 | #424 and #467 cover semantic success and Runtime route parity. | Combined Release + #166–#174 route inventory, legacy scope/schema comparison and session lifecycle. |
| #176 | #431/#432 document the typed refusal and reviewed site profile. | Verify native service and owner identities and remediation on exact hosts; never change global Git trust. |
| #186 | Read-only inventory of both hosts; #480/#505/#515 preserve status and worktree details. | Owner-approved immutable dual-host preservation receipts, including untracked/unpushed value; no cleanup. |
| #187, #196, #197 | #446/#453/#489/#496/#509/#512/#513 and the [capability ledger](capability-parity-ledger.md). | Bind native schemas, per-profile admission, actual client lists and drift classifications to exact Gold/Silver serving artifacts; reconcile every owner/dependency row. |
| #188 | #491/#510/#520 make checkout comparison truthful, including local-only files. | Compare immutable source/release ancestry for the active Gold and Silver artifacts, not just branch heads. |
| #189 | Historical #183 and later browser diagnostic improvements. | Artifact-bound browser mode/lease/CDP/OAuth/supervisor/watchdog parity on both hosts. |
| #190 | #430/#447/#457/#503/#506 test exact JSON bytes, replay and transport diagnostics. | Exact native platform contracts and representative authorized consumer handoff. |
| #192 | #438/#448/#449/#517 and the source evidence runner below. | Complete the remaining suite ownership/coverage inventory, then run paired exact-SHA Windows/Ubuntu acceptance for all required capability families. |
| #193 | Historical native evidence on both hosts; newer #458/#473/#482/#487/#494/#504/#507/#518 cover isolated fixes. | Native latest-SHA Windows provider and authenticated client parity; don't report fixture input as a Windows run. |
| #194 | #450 verifies negative and positive disposable Transport handoffs; #516 improves visual evidence. | Finish consumer/version inventory, then verify representative authenticated consumer and recovery flows on both hosts. |
| #195 | #452/#477/#499 cover worksheet, fixture prerequisites and planner status. | Owner-controlled, exact-candidate canary/rollback/session-preservation drill on Gold and Silver. |
| #254 | #422 records driver-specific evidence boundaries and unverified rows. | Real read-only driver provenance and typed deny-before-open coverage; no physical open in this work. |
| #259 | #270 narrow capture closure is upstream evidence. | Reconcile remaining capture/watch paths and verify deployed MCP acceptance. |
| #261, #265 | Source advertises seven Network tools; #441 classifies unavailable snapshots. | Verify actual authorized passive route and neighbor results on Gold and Silver with exact serving identity. |
| #336 | Signed source commits and passing lease-retirement fixtures. | Correlate authorized receipts to prove native retirement occurred before old lease expiry, then independent successor admission. |
| #347 | #415/#416/#444/#445/#500 distinguish availability, readiness and partial observations. | Artifact-bound authenticated health plus recovery and non-storm alert sequence. |
| #349 | #426/#433–#435/#443/#508/#514 provide portable configuration and rootless previews. | Independent clean Windows and Ubuntu VMs with alternate paths, authorized startup/smoke, failure diagnostics and restore. |
| #350 | #427/#439/#461/#519 provide proposed public identity and independent Linux build comparison. | Approved public versioning/packaging, native pair comparison and staged rollback; no release inferred. |
| #351 | #395/#421/#451/#497/#511 establish contributor and dependency notice evidence. | Owner/legal distribution and notice decision; confirm monitored private reporting route separately. |
| #355 | Historical isolated failed-candidate/supersession evidence. | Verified owner-admitted replacement recovery; synthetic success is not approval. |
| #371 | #498 restores offline interrupted-rollback diagnosis only. | Demonstrate timed authenticated fix and unrelated feature releases with rollback/recovery and no replay; decide how the diagnostic is consumed separately. |
| #372 | Dated Looping discovery records 26/27 names; #176 ownership diagnostics. | Four-actor exact-SHA capability/denial matrix, including authenticated live Looping catalog; not equivalent to Git access. |
| #373 | #460/#484 document [retirement evidence](repository-retirement-evidence.md). | Immutable refs/workspace/dependency/restore evidence and separate retirement approval. No old workspace removal. |
| #375 | Source ownership and portability groundwork; no equivalent executable witness. | Pin cross-repo worker bindings and dependency equivalence; no duplicate-service removal until runtime acceptance. |
| #380, #381 | Parent boundary and D8 decision recorded. | D1 equivalence for the eight commands and all remaining D2–D7 requirements; separation/privilege scope is not changed by this audit. |
| #382 | #417/#478 compare source registrars and smoke results. | Prove authoritative deployed manifest/projection lineage, failure on drift, and exact schema/admission fingerprints. |
| #383 | #401/#429/#475 pin expected 8/39/41 roles and isolated scopes. | Bind actual route catalogs and owner scopes to the exact serving artifact. |
| #384 | #418/#423/#495 cover isolated disabled/preview/primary catalogs. | Authorized failure diagnostics and live unhealthy/cutover/rollback visibility, preserving exclusions and budget. |
| #385 | #428 verifies cross-profile allowed-root enforcement with injected policy. | Actual policy provenance and negative auth/scope evidence, without secrets or policy broadening. |
| #386 | #403 and owner module hashes plus isolated restore mechanics. | Complete sealed Repo artifact/config provenance, authenticated endpoint acceptance and qualified rollback before retirement. |
| #387 | #402/#425 map [projection and naming](repo-facade-topology.md) and compatibility. | Bind connected route to installed listener/artifact and obtain migration/rollback approval before any rename. |
| #389 | #420/#501 distinguish internal journal keys from public names. | Identify and hash the installed producer/controller and bind it to the historical journal receipt. |
| #392 | Earlier signed M7 evidence; #393 unmerged and not bound to current canonical tree. | Exact owner-admitted successor and protected rollback → prepare → activation sequence; never treat fixture evidence as authority. |
| [Browsing #42](https://github.com/smartresponsor/browsing/issues/42) | Console PR #396 covers visible save confirmation in a fixture. | Correlate original sanitized receipt and producer revision; qualify full positive/negative worker + bridge path with no resubmission. |

## Repeatable acceptance work unit

At a clean isolated checkout, install from the lockfile, then run the
grouped source suite, which compiles before running fixtures. It contains named invariants, owner areas,
fixture requirements and exact entry points. It never opens a deployed
endpoint, triggers a release, or changes authorization. The runner emits
fixture logs on stderr and a JSON result on stdout with Git SHA, timestamp,
platform, Node version, cleanliness and individual results.

```sh
npm ci --ignore-scripts --no-audit --no-fund
npm run typecheck
node tool/console-source-acceptance.mjs --list
node tool/console-source-acceptance.mjs
```

The source report requires a clean Git checkout before the run and checks the
same HEAD and clean status again afterward. It includes separate database
admission, artifact manifest storage and Web outcome fixtures; these do not
prove installed database or browser behavior.

A false `checkoutClean` is development evidence only. Collect separate
results for the same exact commit on Gold and Silver. Record native
providers, actual connector profiles, stage controls and runtime receipts
separately as **missing**, **intentional OS-specific**, **unverified** or
**verified**. The runner does not cover every database, browser, storage
or live recovery workflow required by #192. Do not replace stronger existing
suites with it. Hosted Actions had a billing lock in the batch, not a test pass.

For #194, keep the separately managed Browsing worker pin, Looping client pin,
and actual authorized handoff separate from Console's repository SHA and
from the disposable Transport inbox fixture. Report missing pin or host
evidence explicitly; don't replay original browser submissions.
