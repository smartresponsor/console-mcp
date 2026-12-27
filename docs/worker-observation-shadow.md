# Worker observation shadow registration (step A)

Baseline: Console master `bc1ce4955f40cd4a8035eff5233c2e91545d0d89`.
Vikunja #546.

`src/tool/worker-observation-shadow.ts` gates the staged worker observation
registration behind `CONSOLE_MCP_WORKER_OBSERVATION_SHADOW=1` (exact value,
default off). Disabled registers nothing. Enabled without an observation
store and a trusted server-side scope resolver throws
`WORKER_OBSERVATION_SHADOW_UNQUALIFIED` instead of registering unscoped
tools. The scope resolver must come from server-side authentication, never
request arguments; an unauthenticated scope gets the uniform unavailable
result and sees no sessions.

This step does not wire the module into index, admission, catalog or facade
routing, and grants no execution, dispatch or task completion authority.
Setting the flag alone changes no serving projection. Wiring it into a
profile, qualifying facade admission, and feeding live provider records are
later, separately approved steps; no activation before explicit owner
qualification.

Run `npm run test:worker-shadow`.
