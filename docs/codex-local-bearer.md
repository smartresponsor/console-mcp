# Codex Local Bearer

This is the local-only Codex profile for `console-mcp`.

## Target

- Local endpoint: `http://127.0.0.1:3334/mcp`
- Auth mode: `bearer`
- Binding: `127.0.0.1` only
- Auth variable: `CONSOLE_MCP_BEARER_TOKEN`

## Codex config

Add this to `%USERPROFILE%\.codex\config.toml` (or the configured Codex home):

```toml
[mcp_servers.console-mcp]
url = "http://127.0.0.1:3334/mcp"
bearer_token_env_var = "CONSOLE_MCP_BEARER_TOKEN"
```

## Environment

Load the approved runtime token into the environment that launches Codex.
A newly generated token will not authenticate unless the runtime is
configured to use it. Keep the actual value out of Git and diagnostic output.

## Start

The bearer endpoint is part of the unified Windows runtime. If it is not
running, follow the [supervised start procedure](operations.md#start-order)
rather than launching a separate bearer process. Do not start a tunnel for
this profile.

## Smoke

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-local-codex
```

A skipped authenticated probe does not verify bearer access.

## Security

- Do not expose the bearer server through Cloudflare Tunnel.
- Do not reuse the bearer token in docs, logs, or scripts.
- Do not commit the actual token.
