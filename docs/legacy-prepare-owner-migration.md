# Retired one-time legacy prepare-only owner migration

Issue #392 was a fixed incident-specific exception for one held policy
generation whose original acquisition witness had not been saved.
M9 retires the missing-witness qualification, migration CAS mutation,
and schema-4 successor acquisition path. The exact historical source,
read-only qualifier, fixtures and original instructions remain at
[Console 02fbec0e](https://github.com/smartresponsor/console-mcp/tree/02fbec0ebdb911ea7c844db5d5f63d16c79e8b34)
and the canonical
[Infrastructure 72dfd47e](https://github.com/smartresponsor/infrastructure/tree/72dfd47ef1548d4563ccad895a0bf6192b81a472).
Do not run archived operators or treat their existence as authorization.

Existing migrated acquisition records may still be read by the ordinary
historical receipt and expired-prepare witness logic; no new schema-4
acquisition or missing-witness retirement is accepted. The normal
abandonment path still requires the original witness, exact receipt
inventory, both locks and explicit authorization. Historical replay
denial remains unchanged. No host receipt, approval, journal or policy
was changed or reconciled by this source retirement.
