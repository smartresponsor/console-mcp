# Loop Facade — source-only extraction seed

Owner topology: `/mcp/facade/loop`, display name **Loop Facade**, no MCP suffix. This directory is staged in the Console history-preserving extraction branch, not yet materialized as an independent host directory. Do not merge the extraction branch into Console master or treat it as a live endpoint.

The five existing M5 coordinator operations form the initial candidate seam; two existing binding/observation operations are additional candidates. All seven are already declared atomic and admitted to the runner in the pinned Console policy. This is a deliberately incomplete initial inventory, not the final client contract. No engine, lifecycle, budget, task persistence, new handlers, new authentication, or endpoint changes. The existing `/mcp/looping` engine projection remains untouched. No tools are published or removed by this seed.

Run `node facade/loop/verify-manifest.mjs` from the source checkout for static admission verification. Native qualification, exact caller/schema and permission parity, standalone physical placement, transport registration and rollback acceptance remain pending under #641 and #645. Submit semantics are unchanged. No Release Broker dependency or activation.
