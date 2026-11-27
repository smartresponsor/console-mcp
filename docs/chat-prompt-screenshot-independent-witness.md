# Independent Screenshot acceptance witness (Batch 3)

Baseline: d1ec67af880013d4789047a5aba2bab37117e7a5.
This is a protocol, not a live witness receipt or release authorization.
Use only an admitted Console-owned browser with an exclusive shared lease.
Do not open a competing browser, change units, or modify a sealed release.

## SS-01 exact-message identity

Create non-sensitive test messages with distinct markers and share exactly
one via the supported /s/t_ URL. Keep expected role and normalized text digest
independently of the capture implementation. Use user and assistant examples
where the product supports that sharing form. Record the shared URL digest
(not the raw token), browser/context/target identity, navigation outcome,
stable role and text digest, actual message ID if exposed, candidate count,
bounds and clip before/after capture. Independently establish how the share
selection maps to the message. Never equate share token with message ID or
a single DOM candidate with proof of selection without evidence. Require
two stable observations, expected digest, matching PNG, disposal evidence,
and incumbent target continuity. Negative cases: different shared message,
wrong role, multiple nodes, redirect/auth page, changing text or bounds.
Missing product identity evidence leaves the gate open. Do not publish
private message text, raw URLs, tokens or screenshots in repository evidence.

## SS-03 deadlines and cleanup

Capture budget starts before admission; cleanup has its own reserve.
Test controlled CDP disconnect in an admitted disposable context; prove same
browser identity and absence of the known context ID. If a create receipt
is lost, do not dispose inferred contexts: report unknown outcome, deny image,
and escalate for owner-managed cleanup. No automatic retry. A failed witness
does not prove browser activity stopped. Record actual helper exit, context
and target inventory, lock availability and incumbent target continuity.
Never treat a sent termination signal as proof of exit. Kernel scheduling
or uninterruptible I/O may prevent an absolute wall-clock guarantee.
Fixture tests are not live Chromium cleanup evidence.

## SS-06 theme provenance

The public input stays URL-only. MCP request context has correlation ID,
optional binding scope and repository observations, not authenticated iOS
appearance. Server OS preference, emulated media query, User-Agent and clock
cannot prove actual iPhone theme. Keep local_time_fallback explicitly labeled.
Authoritative client appearance requires an independently reviewed client/
transport contract or a separately approved explicit override. Do not silently
add input fields. Compare both themes with controlled internal fixtures;
verify actual iPhone appearance only when its source is established.

## Release handoff

The process-lock module is shared by Console and Browsing. Changed bytes need
fresh paired binding and regression review before inclusion in a future
immutable candidate. Do not replace the already sealed module or mutate its
transaction. Source/fixture PASS does not imply production PASS.
