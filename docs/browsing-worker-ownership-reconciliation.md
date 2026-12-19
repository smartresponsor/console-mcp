# Browsing worker ownership reconciliation

Source-only checkpoint for [#314](https://github.com/smartresponsor/console-mcp/issues/314)
and [#375](https://github.com/smartresponsor/console-mcp/issues/375), 2026-12-19 UTC.
Reviewed Console `967a0fee20aed4d3d7cb0ad874666300e5cc1877` and Browsing
`9fb43c001b7c8863b9cebaba227f056db241be89`; neither pin proves what either host serves.

| Question | Verified source behavior |
| --- | --- |
| Which repository supplies worker bytes? | The paired Ubuntu path retains a legacy Browsing-source binding for schema 1. Schema 2 explicitly binds the worker to Console and verifies its digest and required build files. |
| Which process runs those bytes? | The paired installer renders a distinct worker service entrypoint using the selected artifact. A separate process does not imply separate source or policy ownership. |
| What does Browsing still supply with Console worker bytes? | The paired path still binds the Browsing artifact and imports Web tool definitions from it. Both repositories still ship different worker source files. |
| What is running on Gold or Silver? | Not established by these source reads. The [consumer inventory](consumer-integration-inventory.md) records source pins, not process evidence. |

Sources: [pair admission](../ops/ubuntu/deployment/browsing-pair-admission.py),
[canonical derivation](../ops/ubuntu/deployment/browsing-pair-canonical-derive.py),
and [Ubuntu runtime wiring](../ops/ubuntu/deployment/browsing-pair-runtime.py).
This covers the paired Ubuntu path only; it does not classify the visible
or grants worker, Windows, or live connector listings.

## Decision before retiring a copy

[#314](https://github.com/smartresponsor/console-mcp/issues/314) names
Console as the target executable owner. [#375](https://github.com/smartresponsor/console-mcp/issues/375)
calls for a single shared implementation and names the Browsing copy as an
earlier candidate. These are compatible if the shared implementation is
Console-owned and the Browsing copy is treated as a migration input, not a
second authority. That is the recommended interpretation given the
explicit Console-source binding in schema 2, not a new ownership approval.

1. Obtain the owner decision on source ownership and on any separate
   process boundaries that must remain for isolation.
2. Collect a read-only artifact binding for each worker lane on Gold and
   Silver, plus an exact authorized tool-list comparison for each facade.
   Record absent and unverified evidence separately.
3. Compare remaining behavior and contract differences, then qualify
   session continuity and rollback before proposing retirement. Do not
   remove the legacy source path, change approvals, or change production as
   part of this checkpoint.
