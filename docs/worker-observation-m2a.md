# Worker passive observation contract (M2a)

Baseline: Console `baa70c78d733882e805f04a96d94f2795f22cd6f`.
Vikunja #546, review 2683 and owner decision 2684.

This is an **offline, staged implementation**. No new runtime, live provider
adapter, network listener, active tool registration, admission declaration or
facade route is installed. Branch protection for the two new Worker repos is
deferred by the owner; Console protection remains unchanged.

## Responsibilities

Console owns normalization of prequalified structured observations and their
read-only capability contract. The four draft canonical names are
`read_.worker.session.list`, `read_.worker.session.status`,
`read_.worker.event.read`, and `read_.worker.evidence.get`.
The facade transport aliases (double underscore after read, single underscore
elsewhere) are reserved for M3, not independently implemented handlers.
Worker MCP will consume the canonical event stream and derive orchestration
state. Looping alone verifies task completion; a settled **turn** is not a
completed task. Confidence is metadata, never authority to act.

Events carry version 1, UUID binding/session/turn/event/generation references,
sequence, observed-at timestamp, provider, transport, discriminator and typed
metadata. Terminal evidence must be correlated to the active turn and admitted
session; CLI requires explicit structured-terminal proof and browser requires
corroborated exact stable proof. Hooks, process exit, silence and false idle
are not proof. Unknown providers/transports cannot bind. Disconnection,
uncertain identity, conflicting sequence/events and ambiguous evidence require
rebind. Process, session and turn freshness are distinct. No transcript,
URL, argv, environment, filesystem path, secrets, raw stdout or arbitrary
provider string is admitted by the schema.

The offline fixture store is deliberately bounded, memory-only, not a
production journal: 128 bindings, 256 retained observations per stream,
4096 event identity digests and 256 generations per binding, 64 events and
64 KiB per event page. Observations expire from retention after 24 hours;
evidence and dimension freshness expire after one hour. A generation with
unresolved conflict, exhausted identity bound or stale session/turn must be
rebound; exact duplicates remain idempotent inside the generation even after
compaction. A metadata JSONL frame is capped at 4096 bytes; incomplete tail
is uncommitted, complete malformed/oversize frames yield only typed diagnostics.
The qualified adapter must convert a frame diagnostic into a scoped
diagnostic event; no untrusted record supplies its own scope.

Cursor HMAC covers caller scope plus binding, stream generation, sequence
and expiry (one hour), with no caller-supplied scope. Same-key authenticated
old generation/expiry yields reset; retention truncation yields gap with
snapshot. Unknown/wrong-scope/tampered cursor or evidence returns a uniform
unavailable result. Known retained but expired evidence returns expired.
A new fixture store lifetime uses a fresh key and generation; old tokens
fail closed and require re-list. No raw filesystem journal is exposed.
The registered draft tool inputs and outputs are strict schemas; the result
union is contained in a top-level object for MCP SDK schema projection.

## Qualification and remaining gates

Run `npm run test:worker-observation` to build and execute the in-memory MCP
client/server fixture and contract tests. The normal regression entry point
also includes this test. These fixtures do not claim actual installed Codex/
Grok/Muse/ChatGPT provider versions/auth, native browser visibility, privileged
filesystem custody, restart durability, or live production authorization.

M2b separately qualifies actual installed provider features and subscriptions,
maps native nonmutating hooks/structured events and exact browser evidence
into this contract, and proves any durable journal custody and recovery using
existing Console security boundaries. Do not inspect credentials, start a
new generic PTY/ACP runtime, or adopt a paid API token fallback. M3 validates
full schemas and exact ownership projection with no main ChatGPT leak even
if the Worker facade is disabled. M4 Worker consumer and M5 Looping shadow
integration remain separate. No activation before explicit owner qualification.
