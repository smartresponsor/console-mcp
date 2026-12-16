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
