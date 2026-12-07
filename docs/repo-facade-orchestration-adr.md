# ADR: Repo Facade projection and Repo MCP orchestration

**Status:** Proposed for review. Records the authority boundary from
[#380](https://github.com/smartresponsor/console-mcp/issues/380); does not approve
extraction, new tools, or deployment.

## Context

At Console MCP `b5e465e17a066c23f6fcccb528a4212f0fc4b099`, the
[standalone registrar](../src/engine/repo-canonical-registrar.ts) builds a registry
from existing Console Git handlers. The
[dispatcher](../src/engine/repo-mcp-dispatcher.ts) authenticates requests and
requires the exact eight-tool projection. It does not implement a multi-command
workflow. The [projection definitions](../src/engine/repo-facade-tools.ts) and
[regression](../tool/repo-facade-projection-regression.mjs) distinguish legacy
eight, owner 39, and documentating-review 41. These are source-level observations,
not live endpoint counts or evidence that their credentials are interchangeable.

[PR #376](https://github.com/smartresponsor/console-mcp/pull/376) integrated the
standalone adapter. Its process and transport boundary do not establish separate
command authority. The
[workspace-root incident](P0-WORKSPACE-ROOT-CANONICALIZATION.md) shows why shared
handler source alone does not prove that installed entry points have the same
effective policy.

## Decision

- **Console MCP:** owns primitive command IDs, schemas, admission, execution,
  policy, and per-operation authorization.
- **Repo Facade:** exposes an explicit allowlist of admitted primitives for its
  audience, including when the main catalog is visibility-limited. A separate
  process, bearer/OAuth identity, or Unix socket may isolate transport; it does
  not justify an independent Repo MCP consumer. Preserve these boundaries and
  never fall back to an owner identity when a projection is unavailable.
- **Repo MCP consumer:** introduce only if an approved workflow needs to
  coordinate multiple canonical commands under a single outcome contract.
  Thin wrappers, aliases, catalog overflow and additional endpoints do not
  qualify. The consumer calls admitted Console primitives using scoped identity;
  it neither reimplements them nor replaces their policy. Until that contract is
  approved, do not extract a new Repo MCP repository or service.

## Candidate assessment (not approval)

| Candidate | Narrow first delivery | What could justify a consumer |
| --- | --- | --- |
| Repository audit | Compose read-only Console results into a report. | A reproducible multi-repository snapshot with pinned baselines, explicit partial results and resumable collection. |
| Consolidation | Compare source and destination and present a plan. | Preservation, approval, ordered transfer and verification across hosts, with durable checkpoints and a defined recovery path. |
| Reconciliation | Show branch and worktree divergence without modifying them. | An approved, resumable sequence with exact before/after refs, dependency order and a stop when a reviewed ref or workspace state changes. |
| Cleanup plan | Produce a read-only inventory and explain why each candidate can or cannot be retired. | A multi-repository, replayable plan tied to preservation evidence; applying the plan is a separate decision and is not covered here. |

## Approval gate for any future workflow

1. Specify the user outcome, inputs, admitted command sequence, typed outputs,
   and why a facade or a simple report cannot meet the need.
2. Pin repository/workspace identity and reviewed refs or state; define how the
   workflow detects drift, obtains approvals, and fails closed. Every primitive
   retains its own policy and confirmation checks.
3. Describe durable state, idempotency, retry/resume, cancellation, partial
   success, and evidence with secrets redacted. Define what can be compensated,
   what cannot (for example, a published ref may have been consumed), and when
   to stop for a human rather than reset or force-push.
4. Before approving extraction, demonstrate the complete path and denial paths
   in isolated fixtures: restart between steps, duplicate requests, stale
   state, missing authorization, and failure after a durable effect. When
   crossing hosts, prove Windows and Ubuntu parity. Review the live identity,
   tool list and rollback separately before any cutover.

This ADR addresses
[#388 (D8)](https://github.com/smartresponsor/console-mcp/issues/388). It does not
close the parent D1–D8 reconciliation, replace the workspace topology proposal
in [PR #378](https://github.com/smartresponsor/console-mcp/pull/378), or certify
the running Repo Facade.
