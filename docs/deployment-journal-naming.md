# Deployment journal identifiers and the public naming canon

Source checkpoint: `bf88e74c69041cc9ae82c309321cfd5c65111b2a`.
This is a source and history review, not proof of the installed controller.

## What the journal records

The [public tool naming canon](tool-naming-canon.md) applies to identifiers
in the MCP registry. The deployment journal instead records ordered,
internal steps with a native resource key, `<systemd-unit>:<step>`.
The unit name is the resource identity used for exact comparisons with
configuration and observed service state. Stripping its provider prefix
would change that identity, not canonicalize a public tool.

Version 1 of `producerProgress` is defined and advanced by
[browsing-pair-producer-transition.py](../ops/ubuntu/deployment/browsing-pair-producer-transition.py).
The opening sequence has five units with three steps each. On the opening
side, `remove` means removing the generation's exact maintenance hold
drop-in, not deleting the unit. `reload` is a systemd **manager**
`daemon-reload`, not a service reload or restart. `restore` means restoring
the pinned state; it does not imply starting an originally inactive unit.
The watchdog timer is last. The loaded hold and the on-disk hold are checked
separately, so a completed or already observed manager reload is not blindly
repeated. See the
[native service implementation](../ops/ubuntu/deployment/browsing-pair-host-service.py).

The completed list must be an ordered prefix. The intent records the next
step before an effect, and is cleared only after observing its expected
result. Readers must not infer recovery authority or effects from a string
alone.

## Provenance and remaining evidence

- Public prefix removal `d94df70abdfe380d90da7073748eca11915267fc` and
  the distinction between public and infrastructure identity
  `6c969692fdb31dfbaa65efc8872833a17d926199` remain in canonical ancestry.
- The producer checkpoint `3f478b1aa2f9d218addadbc2191d5f0e86a4a867`
  and guarded maintenance follow-up
  `82cc2774fe226c99cce121f54b869630c2d8a1cc` also remain in canonical
  ancestry. The producer file is Git blob
  `50094a190f61f94646b641e56b9b6ad6beee21de` at the source checkpoint.
  The observed five-by-three shape is consistent with this source, but
  does not identify the byte-for-byte installed implementation.
- Unverified: installed controller entry point and digest, the exact
  revision that emitted the observed journal, and correspondence with a
  release manifest. No evidence here calls for recovering a lost commit.

The follow-up check at
[`df994df6`](https://github.com/smartresponsor/console-mcp/commit/df994df6e42e6be016297303919e879d29ed76cd)
resolved all seven public naming-history references and verified each as an
ancestor of that canonical commit:

| Preserved public source milestone | Exact commit |
| --- | --- |
| Public naming canon | [`e48e3b6d`](https://github.com/smartresponsor/console-mcp/commit/e48e3b6d9478532fc57e96296650c8b26dca3f94) |
| Provider-prefix removal | [`d94df70a`](https://github.com/smartresponsor/console-mcp/commit/d94df70abdfe380d90da7073748eca11915267fc) |
| Network to Web naming | [`e43eff3c`](https://github.com/smartresponsor/console-mcp/commit/e43eff3c5ded024a52c5092f4e970cd5dd8772f9) |
| Web capability bridge | [`4afea06d`](https://github.com/smartresponsor/console-mcp/commit/4afea06d97d556fa5966dce39023f98e79344c2c) |
| Cross-platform bridge | [`46bc3517`](https://github.com/smartresponsor/console-mcp/commit/46bc3517dc1f5fd7ff4f608b1ccbdfa7a6b06a4e) |
| Web vocabulary | [`f4f2a47b`](https://github.com/smartresponsor/console-mcp/commit/f4f2a47b685df394b1f4bd9c0ebd055a9ac28565) |
| Tool, consumer and infrastructure identities | [`6c969692`](https://github.com/smartresponsor/console-mcp/commit/6c969692fdb31dfbaa65efc8872833a17d926199) |

Both producer changes above are also ancestors. The producer Git blob is
unchanged at this checkpoint and the three isolated label tests pass. This
classifies the listed source milestones as preserved, not lost. The
installed producer, the journal it actually emitted, and their artifact
binding remain unverified. No migration or journal rewrite was performed.

If a future schema uses typed values, keep `unit` separate from the
semantic step (for example, `removeMaintenanceHold`, `reloadManager`,
`restorePinnedState`). Require versioned readers and explicit recovery
compatibility before any migration. Do not rewrite existing journal
entries, coalesce manager reloads, or publish new MCP tools based on this
source review.
