# Public release identity and compatibility (proposal)

Status: design only for [#350](https://github.com/smartresponsor/console-mcp/issues/350).
This does not approve distribution, create a tag, publish a package, grant
reuse rights, or select a production release.

## Evidence at the source baseline

Baseline: `f12641ecd10bc22ce84de2bf9fbef628038c01ee`. On 2026-12-08 GitHub
advertised no Git tag refs for this repository, and its Releases API returned
an empty list. This does not inventory other repositories or private stores.
[package.json](../package.json) declares `console-mcp` version `1.0.0` and
`private: true`; the [lockfile](../package-lock.json) records the same root
version. Neither identifies a published release. The existing
[change journal](../CMCP_CHANGELOG.md) is date-based, not a released-version
ledger. The [Ubuntu parity workflow](../.github/workflows/ubuntu-runtime-parity.yml)
checks source; it does not establish artifact publication or platform support.

## Proposed public identity

After distribution policy approval, give each public release of **Console MCP**
an immutable `vMAJOR.MINOR.PATCH` signed annotated tag on the reviewed source
commit. The first public version is a decision, not inferred from the current
npm metadata. Record a versioned changelog with functional changes, platform
coverage, contract deltas, deprecations, and migration notes. Keep the
`console-mcp` server identity and existing component names independent of
version numbers. A correction requires a new version; never move a published
tag or replace its bytes. A withdrawal may flag the existing record without
relabeling it as a different artifact.

Publish an authenticated manifest binding the tag and full commit/tree to
each exact artifact's platform/architecture, filename, size and SHA-256.
Record lockfile digest, exact build tools, and the build recipe and dependency
inventory digests. Sign the manifest over these bindings; verify the signature
and payload digest before use. List the precise scope of each tested profile.
Do not export deployment policy, private host evidence, or broker receipts.

## Platform and capability contract

| Platform | Source evidence today | Public support gate |
|---|---|---|
| Ubuntu | [Bootstrap](../ops/ubuntu/runbook/bootstrap.md) and Ubuntu parity workflow describe system-service operation and a source check. | Isolated artifact verification and profile smoke on the exact OS, architecture and Node version proposed for support. |
| Windows | [Bootstrap](bootstrap-windows.md) describes the supervised Windows runtime. | Isolated artifact verification and native profile smoke for the exact OS, architecture and Node version proposed for support. |
| Other targets | Not covered by the two baseline bootstrap guides. | Do not advertise support without separate evidence. |

A release baseline must snapshot the canonical capability ID, input schema,
documented result/error and side-effect semantics, and per-route/profile
visibility, required scopes and confirmation. Generate a stable inventory
and diff it against the previous public baseline. The
[catalog and admission checks](../README.md) are starting gates; follow them
with real `tools/list` and approved positive/negative fixture calls per
supported profile. The [Repo Facade matrix](repo-facade-projection-matrix.md)
shows why one profile's count cannot substitute for another's contract.

Use PATCH for compatible fixes, MINOR for backward-compatible additions or
deprecation notices, and MAJOR for removals, renames, required input changes,
or breaking changes to documented behavior, authorization, or exposure.
An ostensibly additive tool is not compatible if it displaces previously
visible tools or broadens access without review. Record the replacement and
earliest removal version for a deprecation; only add a temporary alias via
explicit review, with unchanged scope and confirmation. Reject unexpected
contract or admission diffs even if the version number was bumped.

## Staging gate and internal boundary

Before any public release, build twice from clean checkouts with the same
pinned recipe for each intended platform and compare artifact bytes and
published-manifest payload digests. Investigate mismatches rather than
declaring the build reproducible. Verify a candidate's digest and consumer
contracts in staging. Exercise restoration to a previously verified artifact
identified by its exact version, source SHA and digest; verify the restored
identity and contracts. Capture evidence privately and publish only reviewed
summaries. Packaging and rollback have not been demonstrated by this proposal.

### Compare compiled bytes without packaging

Use two fresh, independent checkouts of the same exact source commit. In both,
run `npm ci --ignore-scripts` and `npm run build` with the same pinned Node and
npm versions. Do not reuse either checkout's compilation when building the
other. Then run, from either checkout:

```text
node tool/compare-compiled-output.mjs /path/to/first/dist /path/to/second/dist
```

The command compares relative file names and byte digests, rejects linked or
special entries, and emits a stable inventory digest on success. Exit 1 means
files are missing, extra, or different; exit 2 means the inputs could not be
compared. Record the exact commit, lockfile hash, tool versions, platform,
file count and inventory digest. This checks only compiled file bytes. It
does not attest to dependency contents, file permissions, package metadata,
signature, installation, or rollback. It never creates or publishes an
archive or release.

### Linux source-build observation

On 2026-12-09 at 20:43 UTC, two independent clean Linux checkouts of
[`3f510f11`](https://github.com/smartresponsor/console-mcp/commit/3f510f114a018cab755ac53ed505083dfeae6af6)
used separate locked installs and caches with Node 24.22.3 and npm 11.21.3.
Both passed the seven compiled-output tests and matched all 238 compiled
files. Lockfile SHA-256:
`225095e4bebfc1f34d38e6e95cd34ca634eba60f7b46ca9c0e93f6c7b49421ab`.
Compiled inventory SHA-256:
`b7cc85cafb07fb3516d139b341ac8d7709d0032aa9eed8ad00778bda82274017`.
This does not qualify native packages, consumer staging or restoration.

Public version and digest answer **what was built and published**. They do
not confer admission or activation authority. Internal
[premerge admission](m7-premerge-admission.md) is exact-source evidence, not a
deployment approval. The [release broker](https://github.com/smartresponsor/infrastructure/blob/5c682c244ae85588fe5462142d513147863b4a27/documentation/deployment/RELEASE-BROKER.md)
retains its signed source, protected policy, transaction and rollback
checkpoint gates. A version label, manifest signature, or prior public
artifact never substitutes for an authorized internal transaction.
