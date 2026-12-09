# Console MCP capability parity ledger

Tracking issue: [#196](https://github.com/smartresponsor/console-mcp/issues/196).

## Ubuntu connector discovery · 2026-12-09T00:05:29Z

This snapshot checks exact canonical names exposed by the connected client
catalogs. It does not execute the tools, connect a new facade, or identify the
artifact serving the connections. Do not infer deployment from the reference
source commit `a8cea8700d41c8981bc53a5908390113b3cbd292`.

| Connected consumer | Groups | Names observed / expected |
| --- | --- | ---: |
| Primary Ubuntu Console MCP | Database, Window, Archive, File | 26 / 26 |
| Network Facade | Network | 7 / 7 |
| Ubuntu Transport MCP | Transport | 1 / 1 |

Expected names come from active ChatGPT declarations in
[the admission manifest](../policy/console-tool-admission.json) for these six
groups only. No expected name was missing in the observed catalogs. This does
not count other names, compare schemas or prove command execution. In
particular, discovered Network route and neighbor commands still need a
successful response from Gold ([#265](https://github.com/smartresponsor/console-mcp/issues/265)).
Windows, Chromebook, separately connected Runtime and Browser facades and
the running artifact identities were not verified by this snapshot.

SHA-256 of the 34 canonical names in sort order, joined by LF with a final LF:
`d0428a1b44f83b0c5d4f09005976b4e5e17d775d17002927277ecae12d142817`.

To compute the expected count and digest from a checkout of the reference
commit, run from its root:

```sh
node --input-type=module <<'EOF'
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
const groups = new Set(["database", "window", "archive", "file", "network", "transport"]);
const admission = JSON.parse(readFileSync("policy/console-tool-admission.json", "utf8"));
const names = admission.declarations.filter(entry =>
  entry.lifecycle !== "retired" && entry.consumers.includes("chatgpt") &&
  groups.has(entry.name.split(".")[1])).map(entry => entry.name).sort();
console.log(names.length, createHash("sha256").update(names.join("\n") + "\n").digest("hex"));
EOF
```

Compare that expectation to an authenticated discovery from the intended
client. Record the observation time, connector role, any missing canonical
name, and artifact identity only when it is independently bound to that
connector. Keep availability and operation results separate. The next
parity pass should bind Gold and Silver observations to their active
artifacts ([#261](https://github.com/smartresponsor/console-mcp/issues/261))
before classifying any remaining platform differences.

## Repo, Looping and Windows client discovery · 2026-12-09T02:26:49Z

Reference source: `5ff7b309c4c6ecb6be3a597129ff4aa8ef233622`. This is a
separate name-only snapshot for [#187](https://github.com/smartresponsor/console-mcp/issues/187).
The client catalog was inspected without invoking tools or probing deployed
endpoints. Its source and serving artifact are not established by this match.

| Connected catalog | Reference scope | Names observed / expected | Difference |
| --- | --- | ---: | --- |
| Repo Facade | Explicit legacy Repo allowlist | 8 / 8 | None; owner and review profiles were not observed. |
| Looping Facade | Explicit Looping publication manifest | 26 / 27 | `write.engine.chat.prompt.screenshot` was not advertised; no unexpected names were observed. |
| Windows MCP | Same six source groups as the Ubuntu snapshot | 27 / 34 | All seven Network names were absent in this connector catalog; the other five groups matched. |

The Windows result is a comparison to a shared **reference**, not a Windows
Network Facade contract. It does not establish a Windows runtime defect,
intentional exclusion, or command execution. Likewise, the Looping gap
does not prove why a name is absent or that the operation is unavailable on
another approved connector. Exact schemas and serving release identities
remain unverified for all three rows.

### Full connected-catalog comparison

For the same observation window, the main Ubuntu catalog exposed 259 names
and the main Windows catalog exposed 299. All of the 40 names found only in
the Windows main catalog were visible through four other connected catalogs:
26 Looping, 8 Repo, 5 Ubuntu Transaction, and 1 Ubuntu Transport. The name
set of the Ubuntu main catalog plus those four catalogs matched the Windows
main set, after normalizing connector transport wrapper spelling. This is
evidence of combined client visibility, not proof that a migration occurred
or that the same commands are authorized, served by the same build, or
implemented with the same native schemas on both hosts.

### Compare another captured catalog offline

Use a locked install and build of the reference source. Set `snapshot` to the
path of a JSON object with `observedAt` in UTC (for example,
`2026-12-09T02:26:49Z`) and `repo`, `looping`, and `windows` fields. For
each collected catalog supply a nonempty array of canonical names; supply
`null` for an unobserved catalog. Empty or missing arrays are not evidence
of absence. An observed Windows catalog can have zero names within the six
reference groups even if its full observed name list is nonempty.

Resolve names against the reference instead of treating transport wrappers
as canonical names. Do not include credentials, URLs, response bodies or
host details. The report emits `notAdvertised` only for observed catalogs.
It also emits `referenceNameSetsSha256`: SHA-256 over the UTF-8 JSON array
of `[catalog, sortedUniqueNames]` pairs in catalog-name order (no final
newline). This identifies the exact reference name sets used for that
report, even if no catalogs were observed. The digest does not verify input
schemas, source revision, build provenance, or the deployed serving artifact.
`observedNameSetsSha256` uses the same encoding with each catalog's full
observed name array sorted, or `null` if not observed. Names outside the
report's Windows scope still affect this digest. The timestamp is reported
separately and is not part of either digest.

```sh
node tool/compare-capability-snapshot.mjs "$snapshot"
node tool/compare-capability-snapshot.mjs --self-test
```

Next handoff: have the operator bind the client catalog observations to the
corresponding serving artifacts and authorized projections before deciding
whether differences should be corrected or recorded as intentional. For the
Repo profiles, follow [#383](https://github.com/smartresponsor/console-mcp/issues/383);
for Network fleet parity, follow [#261](https://github.com/smartresponsor/console-mcp/issues/261).

## Gold and Silver running-process and client comparison · 2026-12-09

Observation window: approximately 18:03–18:05 UTC. Both primary connectors
answered the read-only Console health and description operations. The
connected client tool inventory was compared separately. These are three
different evidence sources, not interchangeable catalogs:

| Observation | Gold (Ubuntu) | Silver (Windows) |
| --- | --- | --- |
| `describe` static reference list | 322 names | Same ordered 322 names |
| Running build fingerprint | `6af258a3f2624b2b` | `fb375cc585cccd2e` |
| Running canonical registry fingerprint | `4de1cc2e1725cbed` | `ae1c71fbc164d650` |
| Runtime-reported primary ChatGPT projection | 259 names, schema fingerprint `49c22f550c1ed4a9` | 299 names, schema fingerprint `c74737dbbc043255` |
| Runtime-reported Codex / runner counts | 306 / 319 | 306 / 319 (counts match; schema fingerprints differ) |
| Client-discovered primary names | 259 | 299 |

The source implementation of [`describe`](../src/tool/describe.ts) returns
the static list; it is not the active projection. For example, the client's
metadata for `write.repo.git.remote.add` was visible on both primary
connections but neither static list reported it. This does not assert that
a call is allowed. The [health implementation](../src/tool/health.ts)
reports fingerprints and projection sizes from the process, not the
individual native schemas. Equal counts do not imply equal schemas.

### Client reconciliation

All 259 primary Gold names were also in Silver. The 40 Silver-only primary
names were all observed across four connected catalogs: Looping 26, Repo 8,
Transaction 5 and Transport 1. The Gold primary plus those four catalogs
equals the Silver primary name set. The separately connected Network
Facade contributes seven more names, for a combined 306. Connected
facade visibility is not proof of serving host or artifact identity;
no facade mutation or permission test was performed.

The following SHA-256 identifiers are over each sorted unique canonical
name array encoded as compact UTF-8 JSON, with no trailing newline. The
client wrapper spellings were normalized against canonical names.

| Name array | Count | SHA-256 |
| --- | ---: | --- |
| Gold primary client | 259 | `20c1c5cdd8fe147d0986dcfd92fb3150f19f2b0f487b80793a5dba07b8e5e0de` |
| Silver primary client | 299 | `2eff9cd2c517d3984cc2753518e11e0640e63e3df97dddd3f038d3080590f47d` |
| Identical static reference list | 322 | `2f202195a842d795fc6f3b941718fd7f9e7dd377fa94aeb36fd7bb5a24ed4d7a` |

### Serving release and repository ancestry

- **Gold:** the broker's loaded release was
  [`32e5c4c8e714c970a0d68f400171f4a37dc36aae`](https://github.com/smartresponsor/console-mcp/commit/32e5c4c8e714c970a0d68f400171f4a37dc36aae).
  Its reported PID matched the Console health PID. It is an ancestor of
  the observed GitHub master
  [`76610685b2d313d37e7d1a63afa61280d2f1a454`](https://github.com/smartresponsor/console-mcp/commit/76610685b2d313d37e7d1a63afa61280d2f1a454)
  (left/right counts 0/1495). This binds the broker's loaded release
  identifier to the process observation, not the full installed bytes:
  the guarded file tool could not read the sealed manifest. The broker's
  candidate is not the loaded release.
- **Silver:** health returned a live build fingerprint, but release status
  reported `RELEASE_BROKER_NOT_CONFIGURED`. The checkout and its built
  entrypoint on disk are not evidence of the source SHA of the process
  serving the connector.
- **Checkouts:** both compared working trees were dirty. Gold was 2 ahead
  and 174 behind its tracked origin/master; Silver was 0 ahead and 1651
  behind its own tracked origin/master, which was itself 99 commits behind
  the independently observed GitHub master. These are checkout/ref
  comparisons, not deployed-runtime comparisons.

Keep [#187](https://github.com/smartresponsor/console-mcp/issues/187),
[#188](https://github.com/smartresponsor/console-mcp/issues/188) and
[#197](https://github.com/smartresponsor/console-mcp/issues/197) open.
The shared missing evidence is an authorized, immutable manifest for each
serving process (especially Silver), with timestamp, source SHA, artifact
digest and per-profile native schemas and admission observations. Preserve
read-only collection; no runtime, owner policy, or connector configuration
was changed.

### Compare native schemas once operator receipts are available

Keep raw captures and cursors private. For each host and the same consumer
profile, capture all results from the authorized native `tools/list` flow.
Independently bind the capture to the running artifact; a checkout SHA, a
build on disk, or the broker's candidate is not that binding. Gold needs
the sealed manifest digest for the loaded release; Silver needs a serving
artifact receipt with source SHA and digest. Do not widen connector access.

The offline comparator takes one JSON file per host with `observedAt`
(UTC ISO 8601 with milliseconds), `profile` (`chatgpt`, `codex`, or
`runner`), `sourceSHA` (40 lowercase hex), `artifactSHA256` (64 lowercase
hex), `manifestSHA256` (digest of the manifest binding the artifact, 64
lowercase hex), and `pages` (array of `{cursor, result}`, where the first cursor is
null and subsequent cursors are the preceding native result's
`nextCursor`). Every native result contains `tools`; its last page omits
`nextCursor`. Each tool's input schema and any supplied output schema must
have top-level `type: "object"` as required by the
[native Tool contract](https://modelcontextprotocol.io/specification/2025-06-18/schema#tool).

```sh
node tool/compare-native-tool-schemas.mjs --self-test
node tool/compare-native-tool-schemas.mjs gold.json silver.json
```

The report includes changed names, input/output change flags, and a stable
digest per catalog, not raw schemas or cursors. Object key order is ignored; array order is preserved.
A changed digest is a structural difference, not a compatibility or
authorization verdict. Provenance is operator-supplied and unverified by
this tool. Matching reports do not establish callable permissions.
