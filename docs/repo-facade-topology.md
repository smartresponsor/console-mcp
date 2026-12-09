# Repo Facade naming and topology

Status: source and naming inventory for
[#387 (D7)](https://github.com/smartresponsor/console-mcp/issues/387).
Source baseline: `2521c2c06e830aa1cb6ede274c401a707aad124a`. The source contract and historical observations below are not a current host
inventory or approval to rename, migrate, or deploy.

| Layer | Source contract or historical evidence | Naming rule |
| --- | --- | --- |
| Command authority and Git repository | [`smartresponsor/console-mcp`](https://github.com/smartresponsor/console-mcp) owns the registry and primitive handlers. | Keep command implementations and policy in Console MCP. Do not extract a `repo-mcp` repository just to project commands. |
| Facade source | The [allowlists](../src/engine/repo-facade-tools.ts), [grouped projection](../src/engine/mcp-facades.ts), and [standalone adapter](../src/engine/repo-standalone-runtime.ts) are tracked in Console MCP. | The logical workspace location for Repo projection and packaging is `mcp/facade/repo/` (singular). This is not a request to duplicate source, create a second Git root, or move the working checkout. |
| Checkout and installed service | A checkout, installed artifact and unit identity are separate records. The historical [NET282 incident](P0-WORKSPACE-ROOT-CANONICALIZATION.md) ran from a detached worktree. The recorded systemd identity was `repo-mcp.service`; that compatibility name does not establish source authority or a sealed artifact. | Preserve installed compatibility names until the mapping, artifact ownership and rollback are reviewed. Do not derive a runtime path from a logical folder name. |
| Tunnel | The inventory records a separate tunnel unit. A transport unit is not a repository consumer. | Keep transport identity and credential custody separate from the command authority. No new aliases or credential sharing here. |
| Endpoints | The adapter and Console grouped path use `/mcp/repo` with the default main endpoint; dedicated Console OAuth uses `/repo/mcp`. Same suffix does not imply the same listener, authorization or projection. | Treat each route, listener and authentication profile as one compatibility entry. Do not rewrite paths or substitute credentials based on name alone. |
| Connected client | Repo Facade is the connector-facing name. A recorded catalog and read-only smoke matched the legacy eight. This was client evidence, not proof of the listener's executable, credential custody, or current state. | Use Repo Facade for projection-facing labels. Reserve Repo MCP for an approved orchestration consumer under the [ADR](repo-facade-orchestration-adr.md). |

The [projection matrix](repo-facade-projection-matrix.md) records the exact
catalog distinctions. The workspace proposal in
[PR #378](https://github.com/smartresponsor/console-mcp/pull/378) covers the
broader platform and is not superseded by this focused inventory.

## Publication is not execution ownership

Facade rollout can change which endpoint advertises a capability in
`tools/list` and accepts its `tools/call`. It does not move the handler,
its arguments, execution policy, or audit authority out of Console MCP.
A publication-only change neither introduces an executor nor requires a new
consumer repository.

[Stage 06 Release](../tool/stage06-release-extended-http-regression.mjs) is the test
example: the preview advertises five additional Release tools without
changing primary MCP. The gated cutover removes those same five names
from primary publication while retaining their descriptions and schemas
on the Release facade. The test confirms publication, not a live rollout
or authority to run an activation.

Apply the same distinction to Repo: the [standalone adapter](../src/engine/repo-standalone-runtime.ts)
is existing compatibility topology, not the desired owner of Git execution.
Do not infer that retaining its connector label or endpoint requires retaining
an independent executor. Migration remains separately gated below.

## Evidence boundary

Record observation time with the client catalog, listener identity, and
artifact provenance separately. File hashes can establish equality for the
files inspected, not an entire release tree or what is loaded in memory.
The [isolated rollback fixture](repo-facade-rollback-regression.md) does not
fill that production evidence gap.

The [read-only D6 inventory](https://github.com/smartresponsor/console-mcp/issues/386#issuecomment-7487724350)
recorded the configured working directory and entry point at the canonical
checkout, rather than the historical detached NET282 worktree. The
[owner's process-namespace comparison](https://github.com/smartresponsor/console-mcp/issues/386#issuecomment-7490474059)
then found that the visible registrar file matched the pinned master rebuild
and differed from the retained NET282 file. This rules out that one legacy
fingerprint, but does not identify a unique source revision, show the bytes
loaded in memory, or bind the live connector to the executable and scopes.
The [private-socket restore drill](https://github.com/smartresponsor/console-mcp/issues/386#issuecomment-7491120104)
verified restore mechanics only; it did not certify a production rollback
artifact or approve a migration. Keep the recorded service, routes and aliases
unchanged until the compatibility and rollback gate is met.

## Compatibility and rollback gate

1. Inventory the deployed service, listener and connector independently. Match
   an exact built artifact and source revision, not just the checkout or PID.
   Record restart readiness separately from whether the existing process answers.
2. Before approving any migration, pin the existing unit, route, effective
   identity and rollback artifact. A missing or unreadable artifact from one
   context is not proof of absence in the service namespace, but it is not
   restart evidence either. Preserve dirty work and the previous service path.
3. Verify that existing clients can initialize, enumerate the same approved
   names and schemas, and make a read-only call under their established identity.
   Only add an alias if its scope is equivalent and independently verified;
   there is no implicit fallback to owner credentials.
4. Confirm rollback can restore the exact prior route, artifact and effective
   permissions. Do not rename or deactivate the old unit until separately
   approved and accepted. Runtime provenance and retirement are tracked in
   [#386 (D6)](https://github.com/smartresponsor/console-mcp/issues/386).
