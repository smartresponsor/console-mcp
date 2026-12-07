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
- Public origin: `https://console-mcp.smartresponsor.com`
- Public MCP endpoint: `https://console-mcp.smartresponsor.com/mcp`
- OAuth issuer: `https://dev-zdyugcgamq4bca8f.us.auth0.com/`
- Audience / resource: `https://console-mcp.smartresponsor.com`
- Scope: `console:read`
- Exposure: Cloudflare Tunnel

### Codex CLI path

- Auth mode: `bearer`
- Local bind: `127.0.0.1:3334`
- Exposure: localhost only
- Auth: `CONSOLE_MCP_BEARER_TOKEN`

## Port authority

- `3333` is the legal ChatGPT OAuth port.
- `3333` is the only port allowed behind the public Cloudflare Tunnel for `console-mcp.smartresponsor.com`.
- `3334` is a legal local Codex bearer port, not a drift port.
- `3334` must stay localhost-only and must never be used for ChatGPT connector, public tunnel, public smoke, or ChatGPT OAuth debugging.
- When diagnosing ChatGPT connector behavior, use the `3333` OAuth/public path only.
- When diagnosing Codex CLI behavior, use the `3334` bearer path only.

## What is in Git

- server source under `src/`
- local supervisor under `tool/dev-console.ps1`
- smoke tests under `tool/`
- policy JSON under `policy/`
- docs under `docs/`
- ops templates under `ops/`
- package scripts, TypeScript config, README, and examples

## What stays outside Git

- `C:\Users\Admin\.codex\config.toml`
- `C:\Users\Admin\.codex\auth.json`
- `C:\Users\Admin\.cloudflared\console-mcp.yml`
- `C:\Users\Admin\.cloudflared\<TUNNEL_ID>.json`
- `C:\Tools\cloudflared\cloudflared.exe`
- bearer tokens, OAuth access tokens, client secrets, refresh tokens, codes

## Runtime flow

1. ChatGPT UI connects to the public MCP endpoint.
2. The public endpoint is protected by OAuth resource metadata and JWT validation.
3. Cloudflare Tunnel forwards the public hostname to the local ChatGPT OAuth server on port 3333.
4. Codex CLI connects locally to the bearer server on port 3334.
5. Both servers expose the same mostly read-only tool surface, plus `write.repo.patch.apply` for controlled diffs.

## Logs and traces

- `var/run/` contains pid files.
- `var/log/` contains supervisor logs.
- `var/transcript/http-trace.ndjson` contains sanitized HTTP traces.
- `var/transcript/oauth-debug.ndjson` contains sanitized OAuth verification traces.

## Restore boundary

The repo is the portable part. User-level files and tunnel credentials are not committed and must be recreated or copied into the Windows profile on restore.
