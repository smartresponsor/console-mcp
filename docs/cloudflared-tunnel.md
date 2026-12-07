# Cloudflare Tunnel

Use a public tunnel only for the approved ChatGPT OAuth hostname. On the
Windows operator profile, the upstream is the local OAuth listener
(`http://127.0.0.1:3333`). Do not publish the Codex bearer listener
(`http://127.0.0.1:3334`). See the [port contract](runtime-port-authority.md).

## Windows binary resolution

The supervisor uses the first existing executable in this order:

1. The path in `CONSOLE_MCP_CLOUDFLARED_BIN`, if set.
2. `C:\Program Files (x86)\cloudflared\cloudflared.exe`.
3. `C:\Tools\cloudflared\cloudflared.exe`.
4. `cloudflared.exe` resolved from `PATH`.

If none is found, the supervisor reports an error. Do not use a temporary
download location. Use the supported installation path or a stable override.

## Ingress configuration

Use the [placeholder template](../ops/cloudflared/console-mcp.example.yml)
and substitute the approved hostname, tunnel ID, local OAuth port, and
absolute credential path. Keep the catch-all `http_status:404` rule last.
Keep configuration and credential JSON outside Git in the operator's
profile. Do not copy an existing deployment's credentials to a new host.

## Validate the intended route

First confirm the local OAuth listener, then start the tunnel only as
part of approved Windows operations:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 check-cloudflared
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-local-chatgpt
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 start-tunnel
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-public
```

Public smoke checks the route, not the caller's OAuth grant or connector
availability in a particular chat. See the [OAuth profile guide](chatgpt-oauth-auth0.md)
and the [ChatGPT session check](operations.md#chatgpt-session-availability-check).
