# Network Diagnostics MCP — M1 façade and ChatGPT cutover

Historical M1 deployment record (not a current runtime attestation): **M1 code deployed** at merged SHA `afaee34c3c9085bae694e9a16651f94ced051278`; `/mcp/network` enabled, ChatGPT cutover OFF. NETMCP #99 tracks tunnel activation. Earlier PR #173 is superseded by merged PR #207; never introduce the duplicate `/network/mcp` route.

The opt-in OpenAI Tunnel transport without a second OAuth layer is documented in
[`network-tunnel-unix-rollout.md`](network-tunnel-unix-rollout.md).

## Architecture

The canonical registration and handler ownership remain in the Console MCP. The opt-in network endpoint `/mcp/network` uses `CanonicalToolRegistry.forSecondToken("chatgpt", "network")` and the existing `chatGptFacadeProjections` router; its OAuth policy requires only `console:read` (unlike mutation-only repo/release/transport façades).

* `CONSOLE_MCP_NETWORK_FACADE_ENABLED=1`: enable the standard `/mcp/network` second-token façade, default OFF.
* Network tools are excluded from the main ChatGPT projection whether the façade is enabled or disabled. `CONSOLE_MCP_NETWORK_FACADE_CUTOVER=1` is a legacy compatibility gate, not a visibility toggle; startup rejects it when the façade is disabled.
* Codex/runner projections, canonical registrations, and handlers remain unchanged.
* Visibility filtering prevents `tools/list` and `tools/call` for omitted names on the main endpoint; it does **not** disable their backend implementations.
* After activation, use *both* `/mcp/network` and primary `/mcp` endpoints to verify isolated lists and deny omitted tool calls.
* Rollback: disable the legacy cutover flag before disabling the optional endpoint. Network tools do not reappear in main; restoring access requires a separately reviewed facade route or release rollback.

## Current scope

The historical M1 baseline admitted one HTTP probe; the current isolated candidate declares the following seven read-only capabilities:

- `read_.network.host.interfaces`
- `read_.network.host.neighbors`
- `read_.network.host.routes`
- `read_.network.http.probe`
- `read_.network.serial.inventory`
- `read_.network.ssh.capability`
- `read_.network.ssh.inspect`

HTTP and SSH operations remain subject to their respective allowlists and admitted observation contracts. No arbitrary network scanning or configuration writes are granted. Earlier staged infrastructure drafts are not admitted by this document.

## Acceptance gates

1. `npm run build`; `node tool/network-facade-projection-regression.mjs`; `node tool/network-http-probe-regression.mjs`. Compare PR #173's previously reported `test:network-facade` results, but re-run tests on this exact candidate SHA.
2. Feature OFF: Network tools absent from main ChatGPT; `/mcp/network` not routed.
3. Facade ON, legacy cutover OFF: the exact admitted Network subset is available through `/mcp/network`, not main ChatGPT.
4. Facade ON, legacy cutover ON: identical main and Network inventories to gate 3; unrelated and Codex/runner inventories retained.
5. Cutover ON with façade OFF must prevent startup; invalid OAuth scope must fail closed; read-only OAuth scope must suffice for network endpoint.
6. Do not deploy before clean checkout build, authenticated HTTP integration smoke, current runtime fingerprint capture, and reversible release transaction.

Scope limitations: this phase introduces the façade and safe projection cutover, **not** arbitrary network scanning, SNMP, Redfish or OS configuration writes.

Reconciliation 2026-11-28: this document describes the isolated candidate contract; it does not authorize runtime changes or certify the current production route inventory.
