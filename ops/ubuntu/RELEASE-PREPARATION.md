# Administrative release preparation

The MCP service account cannot acquire administrative privileges: its systemd
unit has `NoNewPrivileges=yes`. Do not disable that boundary, add general sudo
rights, or submit passwords to the MCP script runner. An administrative `alex`
session must exist independently. Tailscale SSH identity checks precede sudo and
cannot be satisfied by a sudo credential.

## Canonical release preparation (M9)

The administrative sealer is maintained in Deployment/release, not in
the Console checkout. A future native installation must separately review
and install the exact committed sealer and assembler bytes as protected
root-owned regular files in /opt/console-mcp-deploy. Do not execute a
mutable checkout copy as root.

New sealing requires explicit absolute clean source paths and exact merged
commit identities for Console (--source/--sha), Deployment
(--deployment/--deployment-sha) and Infrastructure
(--infrastructure/--infrastructure-sha), plus the reviewed
--assembler-sha256. The installed assembler must match both that pin and
the selected Deployment commit. The installed sealer must also match
the selected commit. Git reads retain the original source-owner boundary.

The source-only plan without --seal is still available; it does not prove
canonical assembly admission. The root sealing path is not native-qualified
by M9 offline tests. Do not install or seal until the independent native
gate has passed. The 39 operator files and eight additional sources are
materialized at their original release paths and provenance is included
in the sealed file inventory, without changing the release.json schema.
Existing releases are never overwritten. No profile, session, service,
unit, active source tree or deployment registry is changed by preparation.

Python isolated mode excludes repository-local import shadowing. Git runs as the
unprivileged source owner, and build commands run as alex; both use no-new-privileges
and a clean environment. Repository Git configuration is never executed as root.

This is preparation, not cutover. Do not run the existing `deploy.py apply` with
its stale registry. Privileged cutover preparation must still capture current
MainPID, exact active sealed rollback, service/drop-in/environment checkpoints,
browser process/window/target baselines and candidate/rollback sandbox proofs.
The existing gates contain historical PID/page-count/target assumptions: review
and refresh their evidence contracts against current reality rather than bypassing
them. Only after those gates pass may the root-owned registry point to the new
full-SHA release and the existing `/usr/bin/python3 /opt/console-mcp-deploy/deploy.py apply`
be used. The corresponding rollback command is `deploy.py rollback` under the
same authorized administrative session and refreshed registry.

The ordinary repository fetch/build/tests and read-only service/seal inspection
do not require root. Root is required for sealing protected releases, updating
protected registry/checkpoint/gate state, writing systemd overrides, daemon reload,
service cutover and rollback. No sudo authorization is inferred from possession
of a password; no escalation is attempted by the preparation helper.


The former Console sealer source and its Stage07 wrappers are archived at
2c4117b6. Run the canonical Deployment source regression with explicit
CONSOLE_MCP_SOURCE_ROOT to cover the selected Console worker package.
The historical premerge producer is independent: its v3 signed snapshot
does not accept external payload additions. Its three required signed
operator copies remain until a separately reviewed successor contract.
