# M3 Console frontier batch 5

- 53f3edc8: Restore offline deny-only Ed25519 signer rotation and revocation policy and registered regression. Independently supplied keys and time are not a trusted store or device authorization.
- 75057762: Retain stronger current offline capture fixture: obtain post-read witness only after bytes are consumed; refuse stale precomputed witness. Current gate identical. Preserve registered tests.
- 26c6a92e: Retain current fixed-profile Readable fixture API and existing Linux PTY gate instead of restoring obsolete second offline API. Reuse existing lease coordinator to keep ownership until iteration and close settle. Hanging close now denies success and quarantines identity, with bounded caller deadline. No physical device opening or MCP registration.

Historical alternate virtual API and obsolete PTY helper remain in Git history. No physical Serial backend, signer authority store, hardware attestation or trusted time source is admitted. Git preservation auditor and dependency-security tips remain open. Synchronous fixture callbacks are trusted code, not preemptible by JS timers.
