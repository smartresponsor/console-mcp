# Bootstrap Windows

This is the portable bootstrap path for `console-mcp` on a new Windows machine.

## What lives in Git

- server source code
- `tool/dev-console.ps1`
- docs
- ops templates
- package scripts

## What lives outside Git

- `C:\Users\<USER>\.codex\config.toml`
- `C:\Users\<USER>\.codex\auth.json`
- `C:\Users\<USER>\.codex\cloudflare-pilot.config.toml`
- `C:\Users\<USER>\.cloudflared\console-mcp.yml`
- `C:\Users\<USER>\.cloudflared\<TUNNEL_ID>.json`
- `CONSOLE_MCP_BEARER_TOKEN`
- Auth0 tenant credentials
- ChatGPT connector consent state

## Stable cloudflared locations

Follow the [Windows binary resolution order](cloudflared-tunnel.md#windows-binary-resolution)
only if this host will operate the public OAuth tunnel. Keep the binary,
tunnel configuration, and credentials outside Git.

## Workspace root

Use an absolute directory selected for the approved projects on this machine.
Set `CONSOLE_MCP_WORKSPACE_ROOT` when an explicit override is required. Do
not copy a workspace root from another host.

## Bootstrap order

1. Install Git, Node.js 22 (the parity CI major), npm, and PowerShell 7. Install
   cloudflared only when setting up the approved public OAuth profile.
2. Clone the repo. From its root, run `npm ci --ignore-scripts`,
   `npm run typecheck`, and `npm run build`. These do not start a service.
3. Follow the [OAuth](chatgpt-oauth-auth0.md) or [local bearer](codex-local-bearer.md)
   guide for the intended profile. Keep bearer on localhost; only OAuth is
   eligible for the public route.
4. Run the diagnostics below. Install startup tasks, start services, or run
   public smoke checks only as part of an approved operator workflow.

## Helpful commands

```powershell
npm run dev:doctor
npm run dev:check-cloudflared
npm run dev:status
```

## Recovery

If `smoke-public` fails:

- check `var/log/cloudflared-console-mcp.log`
- check `var/log/console-mcp-chatgpt-oauth.log`
- check `var/transcript/http-trace.ndjson`
- check `var/transcript/oauth-debug.ndjson`
- run `doctor-json`
