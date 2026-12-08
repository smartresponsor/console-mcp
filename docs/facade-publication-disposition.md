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
