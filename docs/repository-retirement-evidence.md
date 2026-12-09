# Evidence record for repository retirement

Source-only worksheet for [#373](https://github.com/smartresponsor/console-mcp/issues/373).
Completing this record does not grant permission to delete, relocate, or
modify a checkout or its runtime. Use one record per candidate checkout,
not one per repository name.

| Evidence to record | What blocks retirement |
| --- | --- |
| UTC observation time, host role, candidate repository identity, canonical replacement identity, exact checkout HEAD, exact freshly fetched upstream SHA | The Git identity, authoritative upstream, or snapshot time is unknown. |
| Exact set of refs, linked worktrees, stash references, and tracked/dirty/untracked/ignored inventory; compare unique commits against upstream | A check is incomplete, inaccessible or truncated; any observed entry has no disposition. A clean worktree alone is insufficient. |
| Approved durable Git references for retained source work; private protected evidence location for material that does not belong in Git; exact restore fingerprints | Unique work exists only in the candidate, or an evidence path is unverified. Git history does not necessarily include dirty, ignored, or untracked content. Do not commit secrets or private evidence. |
| A separate disposable restoration that matches the expected Git objects and retained file digests | Restoration was not attempted, cannot run without the candidate, or hashes differ. |
| Installed/configured services, executable paths, processes, mounts, links, timers or scheduled tasks that refer to this checkout, with evidence tied to the host observation | A reference still exists, the inventory is partial, or runtime ownership is unresolved. |
| Canonical counterpart, required functional acceptance, approval reference and rollback owner | Canonical runtime acceptance or separate retirement approval is absent. |

Use **blocked** for missing, stale, contradictory or incomplete evidence;
use **eligible for review** only when every row is independently supported.
Distinguish local file fingerprints from proof about a running process.
The [Repo Facade evidence boundary](repo-facade-topology.md#evidence-boundary)
covers the separate listener/artifact problem.

Keep sensitive paths and filenames in the approved private record. Public
GitHub notes should carry only the status, safe aggregate findings and
links that do not grant confidential access. This worksheet does not
identify any checkout as safe to retire or instruct an operator to delete one.
