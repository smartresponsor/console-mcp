# Current publication for historical facade issues #160–#165

The canonical Console MCP owns registrations, authorization, audit and execution.
A facade publishes selected canonical tools; it does not implement a second
handler. The following table describes the Console server's OAuth catalog, not
what a live ChatGPT client has imported.

| Historical issue | Current OAuth route | Tools on that route | Historical route |
| --- | --- | ---: | --- |
| #160 Database | `/mcp` | 17 Database tools | `/mcp/database` is not routed |
| #161 Window | `/mcp` | 6 Window tools | `/mcp/window` is not routed |
| #162 Archive | `/mcp` | 2 Archive tools | `/mcp/archive` is not routed |
| #163 Transport | `/transport/mcp`, when enabled | 1 Transport tool; none on `/mcp` | `/mcp/transport` is not routed |
| #164 Network | `/mcp/network`, when enabled | 7 Network tools; none on `/mcp` | `/network/mcp` is not routed |
| #165 File | `/mcp` | 1 File tool | `/mcp/file` is not routed |

Canonical reconciliation in [5ea88075](https://github.com/smartresponsor/console-mcp/commit/5ea88075e9ee1bfcc8aabf3d232d449e635427e4)
intentionally did not restore the four historical generic routes. A merged
ancestry record is not evidence that those routes were reinstated. The
dedicated Transport and Network paths retain their own opt-in publication gates.

To verify the table without deployment, run from an isolated checkout:

```text
npm run build
node tool/mcp-facade-http-regression.mjs publication
```

The fixture starts Console with temporary OAuth keys on loopback, checks exact
server catalogs against canonical admission, and checks that absent routes
return 404. It enables Network and Transport only inside the fixture and
checks that they require OAuth and own their groups exclusively. It does not
invoke write tools, connect ChatGPT, or verify which names fit in the client
catalog. Keep client-side visibility and any migration decision separate from
this server-side result.


## Parent rollout status

The [#156 rollout](https://github.com/smartresponsor/console-mcp/issues/156)
started from a historical client inventory, not a universal 256-tool
cutoff. Its original ten child issues now have three different outcomes:

- Closed as completed: [Release #154](https://github.com/smartresponsor/console-mcp/issues/154),
  [Repo #157](https://github.com/smartresponsor/console-mcp/issues/157),
  [Transport #163](https://github.com/smartresponsor/console-mcp/issues/163),
  and [Network #164](https://github.com/smartresponsor/console-mcp/issues/164).
- Closed as not planned: #160, #161, #162, and #165. These groups use
  the canonical main catalog as above; their retired routes are not gaps.
- Open: [Runtime #158](https://github.com/smartresponsor/console-mcp/issues/158)
  and [Browser #159](https://github.com/smartresponsor/console-mcp/issues/159).
  Source projects these groups, but the dedicated authenticated ChatGPT
  catalogs and serving artifacts still require verification.

Do not infer deployment or permissions from issue state. The integrated
stack has separate acceptance in
[#175](https://github.com/smartresponsor/console-mcp/issues/175).
Keep one bounded record per installed route/profile with observation UTC,
the serving artifact identity, exact catalog/schemas, an authorized approved
operation, a scoped denial and rollback evidence. A source or isolated HTTP
result is not a deployed connector result. No rollout is authorized here.
