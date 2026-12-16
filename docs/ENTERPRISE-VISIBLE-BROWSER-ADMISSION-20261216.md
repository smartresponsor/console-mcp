# Enterprise native browser admission (Gold)
 
## Incident and observed evidence
 
- 2026-12-16, Gold: Console-owned isolated Edge on 9223/Xvfb is reachable but not an interactive desktop. Native Edge on 9224, X11 session 1, passed exact native proof.
- Unqualified open used the legacy managed endpoint. Explicit 9224 without an exact target exhausted discovery after two tabs; one candidate had already passed native verification. Exact target + 9224 opened the Harris County portal and independently reverified the newly created target.
- 8793 browser-bind exceeded its 50 s bridge deadline despite a successful Console preflight. The worker subsequently reported a healthy attachment. No automatic replay; exact postcondition not established. Hundreds of logind sessions made individual CLI queries and repeated native proofs expensive; this explains observed scaling pressure, not a proven exclusive root cause of the worker timeout.
 
## Admission contract
 
- Linux interactive open defaults to 9224. Explicit port selections remain explicit. An exact target without explicit ports uses existing owner discovery. Never fall back from a failed visibility proof.
- Pin the verified exact target and endpoint before downstream open; the bridge independently performs a fresh native proof and checks the new target. No changes to authorization, ownership, leases, approval, or failure semantics.
- Foreground discovery on 9224 narrows using read-only CDP page visibility; bounded batches of eight, at most 128 targets, strict loopback socket identity and failure on unknown evidence. This is not proof or authorization. Every surviving candidate must pass native verification; ambiguity and deadline still deny.
- The native 9224 verifier uses the same existing UID-1000 sd-login + D-Bus session resolver as the desktop agent, including stable inventory, singleton local X11 login and Xauthority checks. It does not fall back to a weaker resolver. Other platforms/routes retain their prior policy.
 
## Qualification and rollout
 
Build and inert regression tests cover positive/negative routing, bounded discovery, malformed sockets, unknown evidence, abort, binding continuity, native identity, and existing Windows behavior. The production runtime must not be activated from this change. Paired Gold runtime qualification must still verify end-to-end worker bind, fresh/post proof, timeout budget, concurrent lease denial, and byte-exact rollback. No automatic retries of uncertain outcomes.

## Gold qualification evidence (2026-12-16)

- Console candidate source `7a69aa9fff41f8c1224b93e19939613af3bc703b`, Browser candidate `5bf31b644a809ce72f822b3a20fe4601760f9c30`. Both signed and remote push SHA verified. Engineering-only isolated checkouts.
- PASS: TypeScript build, exact foreground discovery and target routing, binding continuity, MCP browser admission (two clients, contention, 11 typed denials), real cross-process flock and crash recovery, desktop client, browser status deadline.
- PASS: paired actual fixture HTTP dispatch (17 public tools), explicitly rejecting the internal attach diagnostic route and unapproved fill before worker dispatch. No public routes or approval rules were widened.
- PASS: 101 Python tests across canonical native session/passive protocol, pair admission, activation admission, runtime, cutover and retained rollback baseline. These are fixtures, not an installed production rollback.
- PASS: 32 Browser Worker tests against the compiled Console candidate, including real kernel-lock contention.
- BLOCKED: isolated real Edge launch with Chromium sandbox enabled, Bootstrap rejects process/network namespace transition (EPERM / zygote exit 82). Do not disable Chromium sandbox, change Bootstrap restrictions, or use production browser as a fixture. Owner-side isolated rollout/acceptance remains separately required.
- Browser master advanced two commits (package.json, diagnostics projection and test only); no file overlap with the worker change. Local guarded fetch rejected GIT_NAMESPACE_PROTECTION_REQUIRED. Exact new master integration and requalification remain required.
- Production Console PID 3818995 and visible-worker PID 3819039 unchanged. No service restart, activation, or Release Broker. The 8793 live timeout is not yet proven eliminated.
