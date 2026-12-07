# Restore on Windows

Restore from Git and from the approved configuration for the destination
machine. Do not copy another host's workspace root, credentials, or startup
tasks verbatim.

## Rebuild from a known revision

Follow [Windows bootstrap](bootstrap-windows.md#bootstrap-order) for tooling
and the locked source build. Use the approved Git tag or commit for the
restore. Record the output of `git rev-parse HEAD` with the recovery notes.
A successful build does not mean the connector is running.

## Restore only the profiles you need

Use the templates in [`ops/env`](../ops/env) and the
[Windows bootstrap list of files kept outside Git](bootstrap-windows.md#what-lives-outside-git).
Recreate machine-local settings and obtain secrets from their approved
source. Keep credentials, trace logs, and copied profile files out of Git.

- **Local Codex:** follow the [local bearer setup](codex-local-bearer.md).
  Keep the bearer listener on localhost. Do not forward it through a tunnel.
- **Public ChatGPT:** follow the [OAuth setup](chatgpt-oauth-auth0.md) and
  [tunnel guide](cloudflared-tunnel.md) only if this host is approved to serve
  the public route. Use that deployment's configured issuer and origin, not the
  credentials or example values of another installation.

## Verify before starting anything

From the repository root, run `npm run dev:doctor`. For a host expected to
run the tunnel, also run `npm run dev:check-cloudflared`. Check that the
workspace root and enabled profiles are the ones intended for this machine.

## Activate and verify the intended profile

Use the [Windows operations runbook](operations.md) for start order,
profile-specific smoke checks, and diagnostics. Start only the selected
profile under the approved operator workflow. For OAuth, verify the local
profile before validating any approved public route. Public reachability
does not prove that a particular ChatGPT conversation has the connector.

Do not install a logon task or recreate shortcuts as part of a source-only
restore. If persistent startup is explicitly needed, use the
[Startup task](operations.md#startup-task) instructions and verify the task
points to this checkout. The same section explains how to remove it.
