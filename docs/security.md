# Security

Console MCP separates connection authentication, tool admission, and the
checks performed by each tool. A token authenticates a caller; it does not
by itself grant access to every workspace or operation.

## Authentication and tool admission

- The primary ChatGPT listener uses OAuth on `3333`. The Codex bearer listener
  stays on localhost on `3334`; do not use it for ChatGPT or the public tunnel.
  See the [port contract](runtime-port-authority.md).
- The optional [private Linux headless profile](private-console-tunnel.md) uses 3336,
  a dedicated systemd credential and a scoped ChatGPT projection. It is mutually
  exclusive with the legacy listener set and does not admit owner OAuth/facade routes.
- OAuth calls must satisfy the route's scope and the selected catalog's
  per-tool admission. Write calls require the configured write scope
  (normally `console:write`); some dedicated routes require that scope at
  the route boundary as well. The [Repo Facade matrix](repo-facade-projection-matrix.md)
  distinguishes the local socket, standalone bearer, and OAuth profiles.
  These are not interchangeable credentials or grants.
- The canonical name begins with `read_` or `write`. The catalog validator
  checks those names against registration and policy. An existing
  `allowMutationRegistration` exception denotes a legacy guarded
  registration path, not a permission grant for read callers.

## Workspace and operation boundaries

The [path guard](../src/Policy/PathGuard.ts) checks canonical paths against
allowed roots and denied-path policy. Filesystem permissions, Git ownership
checks, and operation-specific scopes and confirmations are separate
boundaries. A workspace root is not a write grant. If one of these checks
fails, diagnose the specific boundary rather than widening access.

## Never commit

- bearer tokens
- OAuth access tokens
- client secrets
- authorization codes
- refresh tokens
- raw `Authorization` headers
- tunnel credential JSON contents
- local auth config values

## Local files outside Git

Keep local Codex configuration and authentication under the operator's home
directory. Keep tunnel binaries, configuration and credential JSON outside
the repository. The [Windows bootstrap](bootstrap-windows.md) and
[Ubuntu bootstrap](../ops/ubuntu/runbook/bootstrap.md) cover each platform's
configuration boundaries. Never copy a deployed credential file into a
checkout to reproduce a problem.

## Runtime files

- `var/run/`
- `var/log/`
- `var/transcript/http-trace.ndjson`
- `var/transcript/oauth-debug.ndjson`
- `var/transcript/*-apply-patch-*.json`

These paths are local-only and ignored by Git.

## Safe logging

Use sanitized structured summaries for diagnostics, not raw requests or
credential values. Keep transcripts and logs out of Git. Before sharing a
diagnostic excerpt, verify it contains no authorization header, OAuth code
or token, secret, or private path that is unnecessary to the report.

## Controlled write rules

- Patch writes go through `write.repo.patch.apply`.
- Text replacement writes go through `write.repo.file.replace.text`.
- Signed commits go through `write.git.commit.signed`; the git path uses `git commit -S` and no unsigned fallback is provided.
- Symfony maintenance writes go through guarded cache/var maintenance aliases.
- Package and runtime restart writes are allowlisted and registered as mutation tools.
- RC repair writes go through `write.release.rc.repair` and preserve the explicit `repairApplyApproved=true` approval gate before apply.
- Patch tools only accept unified diff input and perform a `git apply --check` pass before any write.
- Patch tools enforce workspace-root and denied-path boundaries.
- Write tools do not expose unbounded command passthrough.
- Git and GitHub mutations must pass the guard for the specific capability; a successful read or valid login does not authorize them.

## Restore rule

If a file contains a secret or credential, keep it out of Git and out of exported docs.
