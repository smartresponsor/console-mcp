# Architecture

Console MCP is a cross-platform runtime for controlled workspace access. The
canonical registry and guarded handlers live in Console; consumer profiles
and facades project the capabilities admitted to them. Windows desktop
supervision and Ubuntu service management are platform-specific, not separate
command definitions.

The public overview in the [README](../README.md#architecture-at-a-glance)
describes source ownership. The connection examples below are operator
configuration examples, not a live inventory or a requirement for building
the source.

## Connection profiles

### ChatGPT UI path

- Auth mode: `oauth`
- Local bind: `127.0.0.1:3333`
- Public route: approved hostname and deployment-specific issuer/audience.
- Scope: read-only by default; follow the [OAuth profile guide](chatgpt-oauth-auth0.md)
  for scope and the [tunnel guide](cloudflared-tunnel.md) for exposure.

### Private ChatGPT path (Linux headless)

- OpenAI Secure MCP Tunnel forwards to `127.0.0.1:3336/mcp`.
- A separately provisioned local credential and explicit read/read-write scope
  select the canonical ChatGPT main projection. No external OAuth provider or
  public hostname is needed for this single-owner profile.
- Dedicated facade/owner routes and legacy listeners are not selected. See
  [private Console tunnel](private-console-tunnel.md).

### Codex CLI path

- Auth mode: `bearer`
- Local bind: `127.0.0.1:3334`
- Exposure: localhost only
- Auth: `CONSOLE_MCP_BEARER_TOKEN`

## Port authority

The [port contract](runtime-port-authority.md) distinguishes source defaults
from active listeners. Only the OAuth listener on `3333` is a public tunnel
upstream. The bearer listener on `3334` remains local.

## What is in Git

- server source under `src/`
- local supervisor under `tool/dev-console.ps1`
- smoke tests under `tool/`
- policy JSON under `policy/`
- docs under `docs/`
- ops templates under `ops/`
- package scripts, TypeScript config, README, and examples

## What stays outside Git

Keep credentials, operator configuration, and runtime observations outside
the checkout. See the [security guide](security.md#local-files-outside-git)
and the platform bootstrap guides.

## Runtime flow

1. ChatGPT UI connects to the public MCP endpoint.
2. The public endpoint is protected by OAuth resource metadata and JWT validation.
3. Cloudflare Tunnel forwards the public hostname to the local ChatGPT OAuth server on port 3333.
4. Codex CLI connects locally to the bearer server on port 3334.
5. The selected route and profile determine the admitted tool catalog. A
   successful connection does not make catalogs or credentials interchangeable.

## Facade evidence

- [Projection matrix](repo-facade-projection-matrix.md): route, authentication,
  and source-backed catalog distinctions.
- [Naming and topology](repo-facade-topology.md): what each layer owns and
  what still needs live verification.
- [Rollback regression](repo-facade-rollback-regression.md): isolated restore
  proof, not approval to replace a deployed service.

## Logs and traces

- `var/run/` contains pid files.
- `var/log/` contains supervisor logs.
- `var/transcript/http-trace.ndjson` contains HTTP traces; treat raw output as sensitive.
- `var/transcript/oauth-debug.ndjson` contains OAuth verification traces; review before sharing.

## Restore boundary

Restore source from Git and recreate the approved machine-local configuration.
See [Windows restore](restore-windows.md) or the
[Ubuntu bootstrap](../ops/ubuntu/runbook/bootstrap.md).
