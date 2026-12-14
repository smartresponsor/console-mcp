# Clean-room operator acceptance

Worksheet for [#349](https://github.com/smartresponsor/console-mcp/issues/349).
Qualify Ubuntu and Windows separately. A source check or successful preview
does not qualify installation.

## Record the inputs

Use a fresh disposable VM per platform and an operator account other than
the owner's. Record UTC, OS and tool versions, exact clean checkout SHA,
selected profile and redacted alternate checkout/workspace paths. Keep raw
evidence and credentials private. Do not reuse production configuration,
credentials or browser profiles.

| Layer | Selection |
| --- | --- |
| Runtime | Use absolute checkout and approved workspace roots. On Ubuntu set `CONSOLE_MCP_ROOT` and `CONSOLE_MCP_WORKSPACE_ROOT` explicitly before preview; on Windows follow the [bootstrap workspace setup](bootstrap-windows.md#workspace-root). |
| Profile and site | Record local bearer or public OAuth and site-specific listener/origin/audience or tunnel as applicable. Checked-in staging defaults are not site provisioning. Follow [port authority](runtime-port-authority.md), [OAuth](chatgpt-oauth-auth0.md), and [local bearer](codex-local-bearer.md). |
| Credentials | Supply disposable credentials outside Git. Do not relax authentication, workspace containment, service identity, or recovery controls to pass a test. |

Ubuntu bootstrap rejects relative paths, whitespace and systemd metacharacters
in the selected deployment/workspace roots. This is a bootstrap constraint,
not a rule for every path supported by the unit renderer. Record unsupported
inputs separately from failures of a supported alternate root.

## Source checks before installation

Run the [clean-room source checks](../CONTRIBUTING.md#clean-room-source-checks).
On Ubuntu run the Infrastructure `node qualification/ubuntu-worker-path-regression.mjs`
with explicit `CONSOLE_MCP_SOURCE_ROOT` for rootless installer previews.
From Console run `node tool/ubuntu-migration-ingress-regression.mjs`
for source configuration checks.
On Windows run `npm run test:powershell-parser`; it parses scripts without
executing them.

## Separately authorized disposable-VM drill

For each platform and profile, record PASS, FAIL, NOT RUN or NOT APPLICABLE
with an evidence reference for each step:

1. Install with the selected operator and alternate paths. Verify service and
   bound profile identity.
2. Confirm authentication, access denial and one authorized read-only smoke.
   Qualify headless and interactive operation separately where applicable.
3. Capture a deliberate configuration error and subsequent recovery on the
   disposable VM. Verify backup/restore and rollback to exact prior identity
   with the [release worksheet](m3-release-cross-platform-cluster.md#operator-worksheet-one-release-or-rollback-drill).
4. Have the independent operator record undocumented prerequisites and any
   step they could not complete. Do not report omitted gates as passing.

This worksheet does not authorize changes to any production host.
