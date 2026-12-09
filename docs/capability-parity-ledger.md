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
path of a JSON object containing `observedAt` (an observation timestamp) and
`repo`, `looping`, and `windows` arrays of canonical names collected from
the corresponding client catalogs. Resolve names against the reference
rather than blindly replacing underscores with dots. Do not include
credentials, URLs, response bodies or host details. Supply all three arrays;
an uncollected catalog must not be represented as an empty observation.

```sh
node --input-type=module - "$snapshot" <<'EOF'
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { REPO_FACADE_TOOL_NAMES } from "./dist/engine/repo-facade-tools.js";
import { LOOPING_OWNED_TOOL_NAMES } from "./dist/engine/mcp-facades.js";
const observation = JSON.parse(readFileSync(process.argv[2], "utf8"));
assert.ok(Number.isFinite(Date.parse(observation.observedAt)));
const groups = new Set(["database", "window", "archive", "file", "network", "transport"]);
const inScope = name => groups.has(name.split(".")[1]);
const admission = JSON.parse(readFileSync("policy/console-tool-admission.json", "utf8"));
const windowsReference = admission.declarations.filter(entry =>
  entry.lifecycle !== "retired" && entry.consumers.includes("chatgpt") && inScope(entry.name))
  .map(entry => entry.name);
const references = { repo: REPO_FACADE_TOOL_NAMES, looping: LOOPING_OWNED_TOOL_NAMES,
  windows: windowsReference };
const rows = Object.entries(references).map(([catalog, reference]) => {
  const observed = observation[catalog];
  assert.ok(Array.isArray(observed) && observed.every(name => typeof name === "string"), catalog);
  assert.equal(new Set(observed).size, observed.length, `Duplicate names: ${catalog}`);
  const expected = new Set(reference);
  const scoped = new Set(catalog === "windows" ? observed.filter(inScope) : observed);
  return { catalog, expected: expected.size, observedInScope: scoped.size,
    matched: [...expected].filter(name => scoped.has(name)).length,
    notAdvertised: [...expected].filter(name => !scoped.has(name)).sort(),
    referenceUnmatched: [...scoped].filter(name => !expected.has(name)).sort() };
});
console.log(JSON.stringify({ observedAt: observation.observedAt, rows }, null, 2));
EOF
```

Next handoff: have the operator bind the client catalog observations to the
corresponding serving artifacts and authorized projections before deciding
whether differences should be corrected or recorded as intentional. For the
Repo profiles, follow [#383](https://github.com/smartresponsor/console-mcp/issues/383);
for Network fleet parity, follow [#261](https://github.com/smartresponsor/console-mcp/issues/261).
