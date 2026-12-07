# Operations

This runbook is for operators of the supervised Windows runtime. For a
source checkout, use [Windows bootstrap](bootstrap-windows.md) instead.

## Bootstrap and doctor

Run these after cloning or restoring the repo:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 doctor
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 doctor-json
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 check-prereq
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 check-config
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 check-cloudflared
```

These are diagnostics, not service lifecycle commands. Review and redact
diagnostic output before sharing it.

## Start order

For an approved Windows runtime change, verify the interactive watchdog first.
If it is unavailable, investigate its status rather than starting separate
processes from SSH. The unified runtime is started through the watchdog relay.

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 watchdog-loop-status
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 start-server
```

Validate the intended local endpoint before starting a separately approved
public route. See the [tunnel guide](cloudflared-tunnel.md). Never route public
traffic to the local bearer endpoint.

## Restart the supervised runtime

For an approved maintenance operation, use the same relay:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 restart-server
```

## Startup task

Install the per-user Windows Task Scheduler entry that starts the local stack at logon:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 install-startup-task
```

Inspect it:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 show-startup-task
```

Remove it:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 uninstall-startup-task
```

The task runs under the current Windows user with limited privileges. At
logon it runs `start-watchdog-loop` from the registered checkout.

## Shortcuts

Create per-user Start Menu shortcuts:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 create-shortcuts
```

Remove them:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 remove-shortcuts
```

The shortcuts are created under `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Console MCP`.

## Status

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 status
```

Status reports:

- process IDs
- port checks
- tunnel check
- public smoke summary

## Watchdog diagnostics and alerts

See [operational health](operational-health.md) for verdicts and what each
probe proves across Windows and Ubuntu.

For an operator checking the Windows stack without a desktop session:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 watchdog-loop-status
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 runtime-environment-status
```

Treat `BROWSER_HEALTHY_REMOTE_ONLY` as evidence for CDP and the configured
target, not proof of a visible window. A heal tick can report
`DEGRADED_BROWSER_RECOVERY_UNAVAILABLE` when server checks pass but visible
recovery is blocked by the session boundary. Preserve that distinction when
reporting status; do not start another browser from SSH to clear it.

The alert transport uses `CONSOLE_MCP_ALERT_WEBHOOK_URL`, or both
`CONSOLE_MCP_TELEGRAM_BOT_TOKEN` and `CONSOLE_MCP_TELEGRAM_CHAT_ID`. Keep
the configured values out of Git and shared diagnostics. A manual test
sends a real notification, so confirm the destination and approval first:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 test-alert
```

## Smoke checks

Local ChatGPT OAuth:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-local-chatgpt
```

Local Codex bearer:

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-local-codex
```

The bearer result must include a successful authenticated smoke; a skipped
probe does not verify the configured token.

Public origin (only for the approved public profile):

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 smoke-public
```

## Controlled write workflow

Use `write.repo.patch.apply` only after the fix is agreed in chat.

Recommended flow:

1. Inspect the workspace with `read_.system.console.describe`, `read_.system.console.health`, `read_.repo.workspace.status`, `read_.repo.context.capture`, `read_.repo.file.read`, and `read_.repo.text.search`.
2. Draft the exact unified diff in chat.
3. Ask the user for explicit approval.
4. Call `write.repo.patch.apply` with `dryRun=true` first.
5. If the dry run reports `ok=true` and `applicable=true`, call `write.repo.patch.apply` again with `dryRun=false`.
6. Run safe checks through `read_.repo.gate.check.run`, for example `app_git_status`, `app_git_diff_stat`, or `app_git_diff`. Cache changes are not read-only verification.

Safety notes:

- `write.repo.patch.apply` only accepts unified diff input.
- It refuses arbitrary shell execution.
- It refuses absolute paths, traversal, binary patches, rename/copy patches, and forbidden directories.
- It writes an audit record to `var/transcript/<timestamp>-apply-patch-<random>.json`.

## ChatGPT session availability check

A working public MCP endpoint does not guarantee that every ChatGPT conversation has the connector injected. Each conversation must be checked separately.

The public endpoint can be healthy while a specific ChatGPT session still cannot call `console-mcp` because the connector namespace is not available in that session.

Expected first probe in a new ChatGPT conversation:

- `read_.system.console.describe`
- `read_.system.console.health`

If the namespace is not available, reconnect or select the custom ChatGPT app/connector in that conversation.

Interpretation:

- Public smoke `ok=true` means the tunnel, OAuth metadata, and protected MCP endpoint are reachable.
- `read_.system.console.describe` / `read_.system.console.health` success means the connector is actually callable in the current ChatGPT session.
- If another chat says `console-mcp` is not exposed, that does not mean the tunnel or local server is down. It means that specific conversation does not have the connector injected.

## Tail logs

```powershell
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 tail-http-trace
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 tail-oauth-debug
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 tail-server-log
pwsh -NoProfile -ExecutionPolicy Bypass -File .\tool\dev-console.ps1 tail-tunnel-log
```

## Inspect traces after a connector failure

1. Check `var/transcript/oauth-debug.ndjson`.
2. Check `var/transcript/http-trace.ndjson`.
3. Check `var/log/cloudflared-console-mcp.log`.
4. Check `var/log/console-mcp-chatgpt-oauth.log`.
5. Re-run `smoke-public`.
6. Run `doctor-json` for a sanitized snapshot.

## Restore note

Use [Windows restore](restore-windows.md) to rebuild from Git and restore
approved machine-local settings. Do not copy another host's workspace root
or credentials.

## Runtime-stable development

- Work on scoped branches, not directly on `master`.
- Keep patches small and grouped by one concern.
- Run source-level checks first; reload the live connector only at an integration boundary.
