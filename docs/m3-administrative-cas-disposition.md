# M3 administrative authority historical dispositions

- 19229f29: Archive dated Stage08 and Stage09 runbooks, source hashes, signing wrappers, local test launchers, and fixed-SHA root authorizers. Preserve source attestation, protected store selection, descriptor-bound inventory, incumbent checks and sandbox proof contracts in current modules. Do not restore the historical administrative CLI.
- 2f8ddd29: Archive dated Stage10 prepare authorizer and its runbook, fixture, test and commit scripts. Preserve exact phase scope and under-lock read-only attestation in the owner-only CAS library. Initial prepare provisioning and actual owner attestation composition remain independently gated.
- ae09452f: Archive dated Stage10 validate authorizer and accompanying runbook, fixtures, launch and commit scripts. Preserve exact prepared-transaction evidence checks at broker admission and dispatch, and exact validation binding shape in the bound CAS library. No installed privileged caller or actual root authorization is claimed.

All dated files remain reachable through their historical commits. The active
runtime deployment preflight regression is retained rather than regressed to
the older fixture. These historical ancestry closures are explicit archival
dispositions, not claims of operational equivalence or live root acceptance.

The new bound CAS library requires one phase, independent exact attestation
pin, exact source and cached master identity, and a trusted in-process read-only
attestation callable under the actual policy lock. Validate requires the
prepared transaction binding and a verified prepare receipt assertion from
that trusted caller. The library checks the assertion and exact digest; it
does not itself execute or authenticate that caller. Before publication a
separate owner-admitted fixed attestation composition must independently
verify source, installed operators, sealed manifests, live incumbent and
durable transaction. Generic root-only CAS remains for existing independent
owner provisioning and is not a substitute for that composition. No new
remote broker operation, CLI, installed privileged entrypoint, policy or
production mutation. Current candidate remains unsigned and activation denied.
