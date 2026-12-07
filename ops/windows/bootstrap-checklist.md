# Windows Bootstrap Checklist

Use the [Windows bootstrap guide](../../docs/bootstrap-windows.md#bootstrap-order)
as the source of truth for prerequisites, the locked source build, and
readiness checks.

- [ ] Install the listed tools and clone the intended Git revision.
- [ ] Complete the locked install, typecheck, and build without starting services.
- [ ] If you are restoring a host, follow the [Windows restore guide](../../docs/restore-windows.md)
  and confirm the workspace root is intended for the destination machine.
- [ ] If you operate a runtime, configure only the approved profiles and use
  the [Windows operations runbook](../../docs/operations.md) for activation and smoke checks.
- [ ] Keep secrets and machine-local configuration outside Git.
