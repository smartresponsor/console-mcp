# Ubuntu Visible Edge runtime

This installation is scoped to alex (UID 1000), Ubuntu GNOME on X11, and `/home/alex/smartresponse/mcp/console-mcp`. Wayland fails closed. GNOME imports DISPLAY, XAUTHORITY and XDG_RUNTIME_DIR into its user manager before activating `graphical-session.target`; no shell/SSH display environment is substituted.

| Unit | Identity | Lifecycle |
| --- | --- | --- |
| `console-mcp-visible-edge.service` (user) | alex | Enabled under graphical-session.target; restores the existing visible profile, adopts matching Edge, detaches on monitor restart, closes on graphical logout |
| `console-mcp-desktop-agent.service` (user) | alex | Enabled under graphical-session.target; authenticated bounded Unix IPC and native window proof |
| `console-mcp-visible-worker.service` (system) | console-mcp-visible | Enabled under multi-user.target; waits for 9224, runs one authenticated loopback worker on 8793, recycles attachment on browser-instance change |
| `console-mcp.service` (system) | console-mcp | Supplemental desktop IPC group only; no X11 cookie/runtime-directory access |

The dedicated worker has a separate primary group and receives only the shared worker token in `/etc/console-mcp/visible-worker.env` (0640). Its home is `/var/lib/console-mcp-visible`; writes are confined there. It cannot read Console credentials or traverse `/run/user/1000`. IPAddressDeny/Allow constrains its network to loopback. Edge performs remote browsing in the actual desktop user context. The IPC exchange group does not provide access to user-session files.

The existing isolated browser unit's explicit `Requires=console-mcp.service` is migrated to `Wants=console-mcp.service`, preserving ordering, other directives and drop-ins. The original unit is retained as `/etc/systemd/system/console-mcp-browser.service.before-visible`. This prevents subsequent Console deployments from restarting isolated Edge and its worker.

## Build and install

Review the intended Git diff first. Preserve unrelated working-tree changes. Build a clean staging checkout of the reviewed commit under `tmp/visible-runtime-20261015`, with the repository's `node_modules` linked and the expected sibling Browsing repository available. Do not build/deploy the unrelated dirty source tree. `tool/visible-runtime-validation.ps1 -Candidate <absolute staging directory>` runs typecheck, build, routing/native policy regressions and desktop agent/client checks through the authorized Console script runner.

The system Visible Worker installer and unit are owned by
[Infrastructure](https://github.com/smartresponsor/infrastructure/tree/master).
Do not run the historical checkout installer or exchange checkout dist. The old
`tool/visible-tabs-stage.ps1` checkout manifest helper is archived at
[c0e4521a](https://github.com/smartresponsor/console-mcp/blob/c0e4521a36654b7cdade80653be7a16e07382865/tool/visible-tabs-stage.ps1);
use the canonical Deployment source qualification and sealed release
procedures, not the retired checkout-wide systemd manifest.
The wrapper in the reviewed Console release requires
`BROWSER_MCP_CONSOLE_ROOT=/opt/console-mcp-deploy/releases/<console-sha>`
and `BROWSER_MCP_VISIBLE_WORKER_ENTRY=/opt/console-mcp-deploy/browsing-releases/<console-sha>/<browser-sha>/playwright-worker/src/worker.js`.
Both must refer to the same protected release pair. `--check-release`
checks accessible entrypoints without launching a browser. No engineering
workspace group or repository ACL is required by the worker. The original
checkout-based installer and rollback procedure are retained only in
[historical source](https://github.com/smartresponsor/console-mcp/tree/c922d8e789193e75cf3cce8b9b3182a91e86aa8c/ops/ubuntu).
Do not deploy until the matching Infrastructure release installer is reviewed.

The installed profile is `/home/alex/.config/console-mcp-edge-visible`. Never replace it with the normal desktop profile or isolated `/var/lib/console-mcp-browser/edge-profile`.

Both user units are canonical Infrastructure sources in service/user.
Set CONSOLE_MCP_INFRASTRUCTURE_ROOT to the reviewed Infrastructure
checkout for the existing desktop-agent static validation (including
visible-runtime-validation.ps1). Their current checkout-bound ExecStart
values remain unchanged pending separate sealed user-session acceptance.
No installation or user-manager restart is implied.

## Verification

Use `tool/visible-runtime-acceptance.ps1` through the authorized repository runner. It connects to the real bearer MCP endpoint on loopback 3334, lists live schemas, compares worker/CDP target inventories, checks unauthenticated rejection, presents one existing GC AI tab, binds that exact ID, and captures through MCP. No forms are edited or submitted. Screenshot/form data stays in `/var/lib/console-mcp/run/visible-runtime-capture.json`; only evidence summaries are printed. Reports are `visible-runtime-acceptance.json` and `visible-runtime-locked.json` alongside it. These private runtime artifacts are not Git content.

The three live tools must expose `browserSession: isolated | visible`: `read_.web.browser.targets`, `write.web.browser.bind`, and `read_.web.page.capture`. Capture also accepts an optional exact `targetId`. In addition, `write.web.form.proposal.preview` must expose optional `browserSession` and exact `targetId`; acceptance fails if either is absent from the live `tools/list` schema. Visible routing is pinned to 127.0.0.1:8793 and never falls back. Isolated defaults remain 8791/9223.

If the ChatGPT connector advertises only `fields` for `write_web_form_proposal_preview` while the live `tools/list` response includes `browserSession` and `targetId`, this is a connector-side tool-schema snapshot mismatch, not evidence that the running Console MCP lacks those fields. Record both schemas; refresh/reconnect the connector using the supported ChatGPT plugin management workflow, then inspect the advertised schema again. Do not repeatedly submit an unpinned write proposal, modify browser controls to bypass tool checks, or infer a successful mutation from a read-only acceptance test. A successful schema refresh must be followed by a separately authorized form-preview/fill verification.

Run `python3 tool/visible-runtime-security.py` as alex for live IPC envelope checks. The privileged deployment verifier also checks rejection of a root peer, worker inability to read Console credentials or traverse the user runtime, and unchanged isolated PIDs across a Console restart.

For the lock test, lock the actual session with `loginctl lock-session <session ID>`, wait for `LockedHint=yes`, then run acceptance with `-Locked`. Edge and user services must remain alive, and capture must fail with `WEB_VISIBLE_SESSION_REQUIRED` and false interaction readiness. Unlock through normal desktop authentication; never automate a password or force logind's lock flag. Repeat unlocked acceptance afterward.

For monitor restart, snapshot browser PID, browser-instance ID, profile and page IDs; restart only the user Edge monitor and repeat activation. They must remain unchanged and there must be one matching main Edge process. A separate graceful browser restart can verify supervisor reattachment and restoration of page URLs; target IDs and old bindings should change. Full logout/relogin requires an attended desktop session and is separate from a monitor restart.

## Rollback

1. As alex: `systemctl --user disable --now console-mcp-desktop-agent.service console-mcp-visible-edge.service`. While the graphical target remains active, monitor stop deliberately leaves Edge and its tabs open.
2. Through authorized administrator authentication, stop/disable `console-mcp-visible-worker.service`.
3. Restore the previous reviewed Visible Worker release binding and wrapper, then restart only that worker. Never exchange checkout dist. Keep the independent-browser lifetime migration.
4. Remove `/etc/systemd/system/console-mcp.service.d/60-desktop-ipc.conf` and reload systemd if removing the IPC integration entirely. Preserve previous release identities until no process uses them. Remove only installed visible user units if desired, then reload the user manager.

Do not remove either browser profile, task files, scheduler state, credentials, or backups as part of rollback. Returning to the previous artifact removes live browserSession support; verify schemas and health again after rollback.

## Sequential target identity (Issue #80)

The original explicit-visible form inspection path performed background verification across all tabs after dropping the exact binding. Background proofs intentionally lack native window identity, so multiple tabs were falsely treated as competing sessions.

The HTTP transport recreates its MCP server per request. Successful explicit browser binding now retains an identity pin in the Console process, scoped by runtime profile and the hash of the authenticated bearer credential. No raw credential, approval, or visibility decision is cached. Token rotation and Console process replacement require an explicit rebind.

A later implicit Web operation verifies that exact endpoint, browser instance, process start, GUI session, target, and native/CDP window again before and after dispatch. Closed targets and changed runtime/window identity fail closed without rediscovery. A background DOM observation never replaces the interactive window pin. If both visible and isolated endpoints were bound, choose `browserSession` explicitly. The identity store is bounded to 1024 entries and refuses new bindings at capacity rather than evicting a pin into silent rediscovery.

Unbound Linux discovery can observe different foreground windows during its serial scan. That is `VISIBLE_DISCOVERY_CHANGED`, with candidate evidence, rather than proof of simultaneous sessions. Competing browser runtimes, duplicate exact targets, and genuine session ambiguity remain `AMBIGUOUS_VISIBLE_SESSIONS`. Both results block dispatch; neither retries automatically.

Validation after building:

- `pwsh -NoProfile -File tool/visible-binding-regression.ps1` runs deterministic routing/native-policy regressions.
- `npm test` includes continuity tests on Ubuntu and Windows runners.
- `pwsh -NoProfile -File tool/visible-session-identity-diagnostic.ps1 -TargetId <exact-id>` reads bounded sanitized transcript evidence and exercises the staged guard through native verification and read-only CDP observations. It does not test worker authorization or perform live clicks, submit forms, close targets, or restart browsers. A successful staged run is not evidence of deployment.
