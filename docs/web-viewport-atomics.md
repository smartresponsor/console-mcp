# Native Web viewport atomics

Console owns the atomic tool catalog, admission, browser identity, guarded
dispatch and result verification. Browser MCP is its consumer; its existing
external tool projection is the facade surface. The paired Browser Worker
implements the bounded DOM primitives; it does not expose arbitrary script
execution or a new external browser-control endpoint.

| Console name | Browser projection | Purpose |
|---|---|---|
| read_.web.page.viewport | web.page.viewport | Exact target viewport/scroll extent, optional unique CSS container |
| read_.web.page.element.inspect | web.page.element.inspect | Exact unique CSS element geometry, clipping/disabled/center hit-test, structural blocker |
| write.web.page.scroll | web.page.scroll | Exact revision-bound scroll; up/down/left/right with 1–2000 pixels, top/bottom boundary |

The scroll command requires expectedTargetId, expectedPageRevision,
expectedFormRevision and direction; amount defaults to 600 for relative moves.
Use the returned target/revisions for the next operation. Movement, boundary and
uncertain outcome are distinct; never automatically replay a scroll. A selector
is optional for viewport and scroll; an exact unique CSS selector is required
for element inspection. This slice operates in the main document, including
its nested scroll containers, not arbitrary cross-origin frame contents.
The geometry tool is a center hit-test, not proof of successful click.
It never removes or accepts overlays, changes focus, types or clicks.

Checkbox check/uncheck, radio selection, switch, select/multi-select, text
and supported autocomplete are already semantic form capabilities. Use
capture -> proposal preview -> receipt-bound form.fill (a one-element
field set is atomic), not a duplicate unguarded click/toggle endpoint.
The existing exact-revision checkpoint is the capture/proposal/review
contract; final submission has a separate approval.

Native contract count: 20 Web definitions, 23 local Console consumer tools,
22 external Browser tools without optional retired fixture admission.
The same exact set must be deployed to Console, the paired Browser Worker
and the native node relay before the Control Router/Browser consumer can
verify it. An old/new mixed catalog fails closed. Update as one coordinated,
site-scoped ordinary hotfix when no active application workflow is running.
