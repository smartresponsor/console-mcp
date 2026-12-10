# One-time legacy prepare-only owner migration

Issue #392. The original acquisition wrapper retained an approval, the
policy commitment and the result, but did not save the inspection witness.
This operator **does not recreate, replace, or attest to recovering** that
witness. The strict #551 abandonment path still requires the original bytes.

The separate migration is limited to the single recorded held generation,
owner, prepare candidate, original commitment and two failed prepare receipts.
It requires expiry, absence of the original witness, no live/prepared attempt
for that authority, intact historical approval, the exact prior retirement
archives and original receipt inventory, original canonical M7, and independent
continuity of the incumbent, registry, journal and replay hold. Historical
receipt membership is accepted only if it reproduces the original inventory
digest; timestamp classification alone confers no proof. Complete current
receipt inventory and both failed attempts are pinned independently.

Run the root-only **read-only** source qualifier
`tool/legacy-prepare-migration-readonly.py` from an independently verified
candidate with SHA-256 pins for its four imported sources. It uses the existing
two locks and does not copy operators, write evidence, or change the host.
A source fixture pass is not a substitute for its native evidence result.

Later, an explicitly admitted installed operator can inspect the migration
without an approval. Apply requires a distinct root-private
`legacy-prepare-migration-approval.json` pinned by SHA-256, purpose
`approve_one_time_legacy_prepare_abandonment_without_replay`, the exact
qualification digest, complete #551 retention review (including both failed
attempts), and the independently verified loaded broker and process pins.
Inspecting does not constitute approval. A second inspect, explicitly given
the new approval digest, previews the exact migration witness digest for CAS.
CAS archives the new approval,
migration evidence and original held policy, then releases the exact generation
with no enabled operations. An orphan archive alone is never authority.
A second invocation cannot use the consumed generation.

Fresh reacquisition is a separate schema-4 root request with
`--legacy-migrated-acquire`, `--abandonment-sha256`, and
`legacy-migrated-successor-acquire-approval.json`. It does not overwrite the
historical approval. It rechecks the archived migration and replay denial,
requires a fresh canonical M7, source and broker identity, and grants prepare
only. Old, incumbent and previously attempted candidate SHAs remain denied.
Neither operation dispatches anything or edits the historical evidence.
