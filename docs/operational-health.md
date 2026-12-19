# Operational health and readiness

This is a source inventory for [#347](https://github.com/smartresponsor/console-mcp/issues/347),
pinned to `454ac8900dc40a3adc1ee6f3b1b1d52e96ae7661`. It is not a statement about a deployed host.

## What each check proves

| Signal | Evidence | Does not prove |
| --- | --- | --- |
| Local OAuth smoke | JSON protected-resource metadata and an unauthorized MCP response with an authentication challenge. | Caller authorization or successful tool execution. |
| Public OAuth smoke | The same evidence from the configured public origin. | A particular conversation can call the connector. |
| Local bearer smoke | An authenticated MCP smoke when the configured token is available. | Access for a caller when the authenticated part was skipped. |
| Windows readiness | Legacy startup checks plus the separate `operational_health` observation. | Legacy `ok` is not the operational verdict; green local transport does not prove public or authenticated availability. |
| Ubuntu status / doctor | The selected diagnostic's systemd, listener and browser checks. | The Windows profile contract or authenticated use. A browser profile reporting `NOT_READY` alone does not prove MCP transport is down. |

See the [Windows smoke implementation](../tool/dev-console.d/54-smoke-probes.ps1),
[Windows readiness producer](../tool/dev-console.d/40-watchdog-readiness.ps1),
[Ubuntu diagnostics](../src/cli/ubuntu-dev-console-cli.ts), and
[canonical Ubuntu install doctor](https://github.com/smartresponsor/infrastructure/blob/master/diagnostic/doctor.sh).
The doctor requires the absolute selected runtime root in CONSOLE_MCP_ROOT.

## Windows profile verdicts

`interactive` requires local OAuth transport, native browser readiness and
recovery supervision. `remote-only` requires local OAuth transport only.
Browser readiness and the watchdog heartbeat remain independent evidence.

| Verdict | Meaning | Alert severity |
| --- | --- | --- |
| `HEALTHY` | Interactive profile and all required observations present and positive. | None |
| `REMOTE_ONLY` | The selected remote-only profile has healthy local transport. | None |
| `DEGRADED` | Interactive local transport passes; native browser or recovery supervision is known unavailable. | Warning |
| `FAILED` | Local OAuth transport is known unavailable. | Critical |
| `UNKNOWN` | Relevant evidence is missing, or the profile is unrecognized, without a decisive failure above. | Warning |

Inspect `operational_health` in `system-ready-status` for this verdict.
Do not turn a missing observation into a known failure or map legacy
`SYSTEM_NOT_READY` directly to an outage. The evidence scope explicitly
excludes authenticated tool invocation and remote tunnel verification.

## Alerting and recovery

The [verify/heal workflow](../tool/dev-console.d/40-watchdog-verification.ps1)
uses the operational verdict for its separate alert channel, not as repair
authorization or as its legacy retry result. The [alert implementation](../tool/dev-console.d/55-process-support.ps1)
records notification attempts by profile and verdict, including failed delivery.
An attempt for the same key is suppressed for 30 minutes, even if a different
verdict was reported in between. A new key can alert immediately if the
bounded history has room; live cooldowns are never evicted to make room.
A `HEALTHY` or `REMOTE_ONLY` observation clears operational alert history,
not the legacy alert state. Contention defers delivery; a persistence failure
does not authorize a notification retry loop.

## Isolated verification

Use the [PowerShell regression](../tool/system-ready-browser-visible-regression.ps1)
to exercise the shipped observer and alert consumer with mocked dependencies:

```powershell
pwsh -NoProfile -File tool/system-ready-browser-visible-regression.ps1
```

The fixture does not contact a connector, send a real notification, or start
a browser. Its result does not qualify the active service or tunnel.

Production verification still needs the intended profiles, a permitted
authenticated read, and separate recovery-eligibility evidence. For #347,
keep the behavioral acceptance scenarios separate: transport up with
recovery down, optional capability absent, missing evidence, actual failure,
and restoration without repeated alerts. This document changes none of those
runtime behaviors.
