# Repo Facade projection matrix

Source baseline: `144793de6c303dff1118ddd7f987cbf7de7d9ab6`. This is a source and
test-fixture inventory, not a claim about the deployed connector. Authority
and extraction are covered separately by the
[orchestration ADR](repo-facade-orchestration-adr.md).

| Profile | Route and audience | Manifest and scope |
| --- | --- | --- |
| Legacy dedicated Repo Facade | Console `/repo/mcp` with the facade enabled and owner routing off. | Eight explicit Git tools from `REPO_FACADE_TOOL_NAMES`; the OAuth route requires write scope. |
| Owner Repo Facade | Console `/repo/mcp` with the facade and Linux owner routing enabled. | 39 explicitly admitted tools; requires OAuth write scope and the existing owner runtime restrictions. This mode cannot share the trusted tunnel socket profiles. Ordinary consumer projections do not inherit these owner tools. |
| Documentating review extension | The projection factory's explicit review option; no production route selects that option at this baseline. | The same 39 tools plus `write.repo.documentating.site.build` and `write.repo.documentating.site.publish`. The 41-tool count is a review fixture, not an advertised endpoint. |
| Standalone Repo adapter | Adapter's Unix-socket `POST /mcp/repo`, separate from Console's listener. | Same eight legacy Git tools via canonical registration; dedicated bearer authentication plus socket custody. This is not an owner OAuth endpoint. |
| Console grouped Repo projection | `<main endpoint>/repo` (normally `/mcp/repo`) via ordinary ChatGPT projection or the dedicated Console Repo tunnel listener, when applicable. | Dynamically selects admitted `repo` second-token tools. The local HTTP fixture pins 69 for its configured registry; this is a different projection, not a fourth variant of the eight-tool allowlist. The OAuth path requires write scope; the local tunnel uses its own socket boundary. |

The legacy eight are a subset of the 39 owner tools; the 39 are a subset of
the review 41. These counts do not add up to a unique inventory. The legacy
eight are deliberately removed from the primary ChatGPT catalog even when
`/repo/mcp` is disabled; see [#384](https://github.com/smartresponsor/console-mcp/issues/384)
for availability, not a reason to fall back to a more privileged identity.

Canonical sources: [route selection](../src/index.ts),
[explicit allowlists](../src/engine/repo-facade-tools.ts),
[dynamic grouping](../src/engine/mcp-facades.ts),
[standalone registration](../src/engine/repo-canonical-registrar.ts), and
[standalone listener](../src/engine/repo-socket-listener.ts).

## Reproduce the source checks

After the locked dependency install in [Windows bootstrap](bootstrap-windows.md)
or [Ubuntu bootstrap](../ops/ubuntu/runbook/bootstrap.md), run from the repository root:

```text
npm run build
node tool/repo-facade-projection-regression.mjs
node tool/mcp-facade-http-regression.mjs repo
```

The first regression checks explicit membership from built source. The
second uses locally started fixtures to distinguish the grouped count from
the dedicated eight. Do not treat the grouped count as a public compatibility
promise or use the fixture against a deployed connector.

## Verification boundary

- The [projection regression](../tool/repo-facade-projection-regression.mjs)
  checks the exact review-only delta, unique membership, and rejection when an
  individual required tool is unregistered or unadmitted.
- The [local HTTP fixture](../tool/mcp-facade-http-regression.mjs) checks the
  grouped and legacy routes separately. Its result is not a live connector
  inventory.
- Close [#383](https://github.com/smartresponsor/console-mcp/issues/383) only
  after comparing actual authorized `tools/list` inventories and scope against
  the corresponding deployed revision. Record the profile, observed tool names
  and count, and the revision or provenance still missing. Do not advertise or probe an unapproved
  review endpoint.
