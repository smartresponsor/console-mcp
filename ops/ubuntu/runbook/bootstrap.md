# Ubuntu Bootstrap

This contour replaces the Windows Scheduled Task and interactive-session relay with systemd-managed services. It preserves the Windows recovery intent through a health watchdog without creating a second MCP server or schema catalog.

## Service Boundary

- `console-mcp.service` owns the primary Console endpoints: OAuth on
  `127.0.0.1:3333` and the configured local Codex bearer profile on
  `127.0.0.1:3334`. This bootstrap does not inventory other deployed facades.
- The service is owned by the unprivileged console-mcp account.
- Runtime state and sanitized transcripts belong under `/var/lib/console-mcp`.
  The systemd unit bind-mounts runtime state into the deployment checkout's
  `var/` paths so the service can keep application files read-only.
- Secrets belong only in /etc/console-mcp/console-mcp.env, owned by root:console-mcp with mode 0640.
- The repository deployment is read-only to the service after build.

## Bootstrap

Portable Linux candidates now require the [protected site manifest v1](site-configuration.md) before managed startup. Source build does not authorize runtime activation. Use the reviewed profile installer (MCPP-39) for fresh headless provisioning; legacy deployment scripts remain held until separately migrated.


1. Install Git, Node.js 22 (the parity CI major), npm, and the prerequisites
   checked by the [canonical Infrastructure installer](https://github.com/smartresponsor/infrastructure/blob/master/provision/install-systemd.sh).
2. Select an approved deployment checkout and a separate, explicit project
   workspace root for `CONSOLE_MCP_WORKSPACE_ROOT`. Explicitly select the
   reviewed Console source with `CONSOLE_MCP_SOURCE_ROOT`; select the intended
   deployment with `CONSOLE_MCP_ROOT`. Infrastructure owns the unit templates.
3. From the checkout root, run `npm ci --ignore-scripts`,
   `npm run typecheck`, and `npm run build`. This builds the source without
   installing or starting units.
4. With the intended deployment and workspace roots selected, preflight the
   environment and unit templates without root:
   from Infrastructure, `bash provision/install-systemd.sh --check`. This includes the
   optional Browsing template; it does not change units, users or permissions.
   Use `--print-env` to inspect the generated example with the selected roots.
   These checks do not qualify installed units or runtime readiness.
5. Native installation remains held pending review of the legacy account/ACL
   provisioning in Infrastructure against the current single-owner and sealed
   release contracts. The source-only installer preview does not authorize
   administrative installation or enablement. Review [browser-worker prerequisites](browser-worker.md).
6. Review `/etc/console-mcp/console-mcp.env` against the
   [environment template](../config/console-mcp.env.example). Preserve
   configured credentials, set the intended workspace root, and verify
   the service identity has only the required path access. Do not widen
   workspace roots or add blanket Git trust to make a check pass.
7. Run the [canonical Infrastructure doctor](https://github.com/smartresponsor/infrastructure/blob/master/diagnostic/doctor.sh) with CONSOLE_MCP_ROOT set to the absolute selected runtime root for the intended installation before
   any approved activation. Start only the units selected for that profile,
   then verify their state and the configured endpoint.

## Offline regression suite

From a disposable Linux checkout with Node 22, npm, Bash and Python 3, run
`npm ci --ignore-scripts` and `npm run test:ubuntu-diagnostics`. The suite
builds once and runs the systemd state-observation fixtures. Separately, from
Infrastructure, run `bash -n diagnostic/doctor.sh` and
`node diagnostic/ubuntu-doctor-cdp-regression.mjs` for the loopback binding fixtures. Separately run the canonical Infrastructure
`qualification/ubuntu-worker-path-regression.mjs` with explicit
`CONSOLE_MCP_SOURCE_ROOT` for installer-template qualification. It uses temporary files and mocked observations,
not live systemd, browser, or tunnel calls. Record this as an offline result;
it does not establish readiness of an installed host.

## Runtime parity

Every watchdog timer pass now updates the same durable runtime-capacity snapshots used on Windows, including resource pressure, age-aware engine pressure, watchdog/broker freshness, stability and recovery state, and the append-only failure ledger. It also runs the shared browser-target reaper and plugin/settings cleanup against loopback CDP. Trace rotation, ChatGPT/heavy execution semaphores, ephemeral background targets, and between-round capacity checks stay in shared Node code and therefore use the same implementation on Ubuntu.

## SSH Operations

    sudo systemctl status console-mcp.service
    sudo systemctl restart console-mcp.service
    sudo systemctl restart console-mcp-browser.service
    sudo systemctl start console-mcp-watchdog.service
    sudo journalctl -u console-mcp.service -n 200 --no-pager
    sudo journalctl -u console-mcp-watchdog.service -n 200 --no-pager
    # From the reviewed Infrastructure source, with the exact approved runtime root:
    bash diagnostic/doctor.sh  # requires explicit CONSOLE_MCP_ROOT

## Browser Boundary

console-mcp-browser.service is a separate, dependent worker. It owns one Microsoft Edge profile and private Xvfb display; Console MCP remains the only MCP runtime and browser task-state owner. The worker exposes CDP only on 127.0.0.1:9223 and adds no public endpoint.

Complete [the browser-worker runbook](browser-worker.md) before enabling it. The first ChatGPT login needs a controlled visual session; do not expose CDP or the virtual display directly to the network.

## Cloudflare Boundary

Keep the existing port authority: only the OAuth listener on 3333 may be tunnelled. The bearer listener on 3334 remains loopback-only. Install cloudflared separately and grant its service access only to http://127.0.0.1:3333.

## Browsing capability worker and Engine CLI

Console discovers sibling `browsing` and `looping` repositories without depending on cwd or name casing. The optional `browser-mcp-worker.service` serves semantic capabilities on loopback port 8791 and attaches to Console-owned Edge on 9223. It owns no browser lifecycle, task bank, or scheduling. Install `config/browsing.env.example` as `/etc/console-mcp/browsing.env`, set a generated worker token there and the same `BROWSER_MCP_BROWSER_WORKER_TOKEN` in `console-mcp.env`, then follow the separately qualified native deployment procedure. Never change external attachment to managed-browser mode.

Use `sudo ./ops/ubuntu/script/engine-cli.sh status` for the persistent Engine task bank. The wrapper enters the running service's mount namespace so the CLI uses `/var/lib/console-mcp` state rather than a separate repository-local task bank. A controlled one-task run uses `go <component> --workspace=<verified-path> --native-engine --live --first-answer-only --ephemeral-target --prompt-file=<reviewed-file>`; do not invoke it during bootstrap.

During Windows-to-Ubuntu migration, never connect the Ubuntu host to the same Cloudflare Tunnel ID / public hostname that is still serving the authoritative Windows Console MCP runtime. Multiple cloudflared connectors attached to one tunnel are active ingress replicas and requests may be distributed across hosts, causing Windows paths (`D:\\...`) and Ubuntu paths (`/opt/...`) to reach the wrong policy root. Until cutover, Ubuntu must remain loopback-only or use a distinct staging tunnel and hostname. Production tunnel ownership moves from Windows to Ubuntu only as an explicit cutover: stop the Windows tunnel connector first, verify it is no longer serving, then activate the Ubuntu connector for that production tunnel.
