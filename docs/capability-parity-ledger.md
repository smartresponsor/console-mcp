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
