# Console MCP

Console MCP is a cross-platform Streamable HTTP runtime for controlled
workspace access. It supports Windows desktop supervision and Ubuntu
system-service deployment. Console owns the canonical tool registry and
guarded handlers; facades select tools from that registry rather than
defining a second set of commands.

## Architecture at a glance

```mermaid
flowchart LR
    A["ChatGPT: OAuth"] --> B["Console MCP"]
    C["Codex: local bearer"] --> B
    B --> P["Consumer and facade projections"]
    P --> R["Canonical tools and guarded handlers"]
    R --> W["Approved workspaces and platform services"]
```

The diagram describes the source architecture, not which profiles or
connectors are running on a given machine. See the [architecture notes](docs/architecture.md)
and the [Repo Facade matrix](docs/repo-facade-projection-matrix.md) for route
and authorization differences.

## Supported local profiles

| Profile | Transport endpoint | Authentication |
| --- | --- | --- |
| ChatGPT UI | `http://127.0.0.1:3333/mcp` | OAuth; use this profile for the primary ChatGPT connector and its public tunnel. |
| Private ChatGPT (Linux headless) | `http://127.0.0.1:3336/mcp` | [OpenAI Secure MCP Tunnel](docs/private-console-tunnel.md), dedicated local bearer and explicit scope; no public hostname. |
| Codex CLI | `http://127.0.0.1:3334/mcp` | Bearer; keep this profile on localhost only. |

For managed browser, desktop and application ports, use the
[canonical port contract](docs/runtime-port-authority.md). Diagnose the
ChatGPT connector through its selected OAuth or private tunnel path, never the local Codex bearer listener.

## Build from source

Use Git, Node.js 22, and npm. From the repository root:

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
```

These commands install the locked dependencies and check or compile the source.
They do not start or restart a service. For platform-specific operation, use
the [Windows bootstrap](docs/bootstrap-windows.md) or
the [Ubuntu bootstrap](ops/ubuntu/runbook/bootstrap.md). See
[CONTRIBUTING.md](CONTRIBUTING.md) for isolated validation.

## Windows operations

Use `npm run dev:status` to inspect the local stack. For authorized starts,
restarts, and smoke checks, use the [Windows operations runbook](docs/operations.md).
It distinguishes a local bearer check, local OAuth reachability, and the
public route.

## Windows automation

The optional [logon task](docs/operations.md#startup-task) runs the watchdog
loop from the registered checkout. Do not install it for a source-only build.

## Watchdog alerting (SSH-friendly, no Cloudflare/RDP required)

See [watchdog diagnostics and alerts](docs/operations.md#watchdog-diagnostics-and-alerts)
for checking the runtime over SSH. Remote health does not prove the visible
browser session is healthy, and a test alert sends a real notification to
the configured destination.

## Codex CLI profile

Add a local MCP server entry to your Codex configuration (`~/.codex/config.toml`):

```toml
[mcp_servers.console-mcp]
url = "http://127.0.0.1:3334/mcp"
bearer_token_env_var = "CONSOLE_MCP_BEARER_TOKEN"
```

## Docs

- [Bootstrap on Windows](docs/bootstrap-windows.md)
- [Bootstrap on Ubuntu](ops/ubuntu/runbook/bootstrap.md)
- [Architecture](docs/architecture.md)
- [Restore on Windows](docs/restore-windows.md)
- [Security](docs/security.md)
- [ChatGPT OAuth + Auth0](docs/chatgpt-oauth-auth0.md)
- [Codex local bearer](docs/codex-local-bearer.md)
- [Cloudflared tunnel](docs/cloudflared-tunnel.md)
- [Operations](docs/operations.md)

## Security notes

- Never commit secrets, tokens, client secrets, OAuth codes, refresh tokens, or raw `Authorization` headers.
- Runtime traces are written to `var/transcript/`; review them for sensitive data before sharing.
- Local logs are written to `var/log/`.
- PIDs live under `var/run/`.
- User and system config files stay outside Git.
- Mutating tools are registered with write-scope metadata and guarded handlers.
- Read/write canonical aliases are checked by `tool/validate-console-tool-catalog.mjs` during regression.

## Available tools

Canonical names begin with the visible risk token, `read_` or `write`;
the provider identity stays in the MCP server name `console-mcp`. The
examples below describe registered tools, not a promise that every profile
exposes them. The chosen route and its admission rules determine the actual
catalog; see the [Repo Facade matrix](docs/repo-facade-projection-matrix.md).

The runtime catalog is generated in `src/tool/catalog.ts`. Policy fragments under `policy/console-tool-catalog-*.json` are the primary declaration source for canonical names, risk, and fragment ownership. Infrastructure owns the authoritative admission overrides and generated manifest. Console retains `policy/console-tool-admission.json` as its runtime copy; the legacy local overrides remain during migration.

The existing `npm run admission:check` and `npm run admission:generate` commands delegate to Infrastructure (the sibling `infrastructure` checkout, or `MCP_INFRASTRUCTURE_ROOT`). Check compares the runtime copy with the external authority; generate synchronizes the runtime copy only. For intentional catalog or override changes, regenerate the authoritative manifest in Infrastructure first using its projection CLI with `--write` and explicit absolute Console and Infrastructure roots. Neither command is needed to start or execute the Console runtime. Cross-fragment canonical ownership is forbidden; one canonical capability has exactly one owning fragment.

`npm run schema:validate` runs `tool/validate-console-tool-catalog.mjs`, which derives actual registrations from the TypeScript AST rather than arbitrary name literals. It resolves the current parameterized and loop-based registration forms, fails closed on unknown dynamic shapes, checks that every policy canonical name is registered, checks that every registered canonical name exists in policy, and preserves the write-alias mutation-registration gate.

- `read_.system.console.describe`
- `read_.system.console.health`
- `read_.repo.workspace.status`
- `read_.repo.context.capture`
- `read_.repo.file.read`
- `read_.repo.text.search`
- `read_.repo.mobile.build.status`
- `read_.package.gradle.status`
- `read_.package.gradle.tasks`
- `write.package.gradle.build`
- `write.package.gradle.test`
- `read_.package.xcode.status`
- `write.package.xcode.build`
- `write.package.xcode.test`
- `write.package.xcodegen.generate`
- `write.repo.patch.apply`
- `write.repo.documentating.site.build`
- `write.repo.documentating.site.publish`

### Read-only database inspection

Console MCP exposes bounded database evidence tools:

- `read_.database.sql.postgres.query`
- `read_.database.sql.postgres.diagnostics`
- `read_.database.sql.sqlite.query`
- `read_.database.sql.sqlite.diagnostics`

PostgreSQL resolution prefers explicit `CONSOLE_MCP_POSTGRES_<ALIAS>_URL` or
`CONSOLE_MCP_POSTGRES_URL`, then workspace Symfony-style environment such as `DATABASE_URL`.
SQLite resolution prefers explicit `CONSOLE_MCP_SQLITE_<ALIAS>_URL`/`_PATH` or
`CONSOLE_MCP_SQLITE_URL`, then workspace environment, then Symfony Doctrine DBAL/ORM connection
configuration. SQLite selection is alias/config based; the public tool schema does not accept an
arbitrary database file path.

Do not print raw database connection strings or credentials in tool responses.

### Mobile build capabilities

Gradle execution is wrapper-first and never accepts arbitrary command-line arguments: `gradlew.bat`/`gradlew` must exist inside the selected project root. Build and test are write-class tools because Gradle may generate build artifacts.

Xcode build/test expose only bounded scheme, configuration, and destination fields and never provide raw `xcodebuild` argument passthrough. On non-macOS hosts the tools return `XCODE_REQUIRES_MACOS` rather than attempting execution. XcodeGen is a write-class operation and requires `confirmGenerate=true` because generation may rewrite `.xcodeproj` content.

### Documentating site delivery

`write.repo.documentating.site.build` is the dedicated local documentation build boundary. It accepts only a workspace that exposes the canonical Documentating contract (`antora-playbook.yml`, `tools/build_site.ps1`, `tools/build_antora_site.py`, and `tools/run_antora.mjs`), runs `tools/build_site.ps1` without any install step, and verifies `.antora-src`, `.site_build/index.html`, and an optional expected article title in generated HTML.

`write.repo.documentating.site.publish` publishes an already-built `.site_build` only to `origin/gh-pages`. It uses a temporary detached Git worktree, mirrors the public extras used by the repository workflow, writes `.nojekyll`, commits the deployment snapshot, force-pushes only `HEAD:gh-pages`, verifies the remote SHA, and verifies that the caller's current worktree HEAD and dirty status are unchanged before cleanup.

The generic PowerShell runner remains intentionally restricted to repository `tool/` and `bin/`. The Documentating action is dedicated rather than widening that execution surface to arbitrary `tools/` scripts.

## Controlled write workflow

An authenticated connection, an admitted mutation tool, workspace access,
and approval for the concrete operation are separate checks. Use
`console:read` for a read-only OAuth profile; add `console:write` only for
an approved write-enabled profile. An advertised scope is not itself a
grant. See [workspace and operation boundaries](docs/security.md#workspace-and-operation-boundaries).

1. Inspect the intended workspace and agree on the exact patch.
2. After explicit approval, call `write.repo.patch.apply` with the unified
   diff, `expectedChangedFiles`, and `dryRun=true`.
3. Apply the same patch only if the dry run reports `ok=true` and
   `applicable=true`. Verify the resulting diff and run the applicable tests.
   Cache clearing is a separate mutation, not a read-only check.

Keep the patch confined to the selected workspace. RC repair, commit, push,
and PR operations have their own policy and approval checks; patch approval
does not imply approval for those operations. See the
[operations runbook](docs/operations.md#controlled-write-workflow).

## Smoke checks

Read-only health checks:

```powershell
npm run smoke
npm run smoke:oauth
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-local-chatgpt
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-local-codex
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-public
```

## Cloudflared

On Windows, install `cloudflared.exe` on `PATH` or set
`CONSOLE_MCP_CLOUDFLARED_BIN` to its absolute path.

Do not use `%TEMP%\cloudflared.exe`.
The repo does not store cloudflared binaries or tunnel credential JSON.

## Workspace root

The workspace root is platform- and installation-specific. Use the bootstrap
guide for your platform, and set `CONSOLE_MCP_WORKSPACE_ROOT` to an absolute
workspace path when an explicit override is required. Allowed-path and tool
authorization checks still apply.

## Runtime files

The supervisor uses the following local runtime paths:

- `var/run/`
- `var/log/`
- `var/transcript/http-trace.ndjson`
- `var/transcript/oauth-debug.ndjson`

These files are ignored by Git.
