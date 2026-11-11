# Visible Browser Session Standard

CDP reachability, a page target, and a running browser do not prove that a user can see the browser. Interactive tools succeed only with `VISIBLE_TARGET_BOUND` evidence. No invisible fallback, synthetic target identity, new profile, or independent Browser MCP browser is permitted.

## Ownership and enforcement

Console owns the canonical verifier in `src/service/visible-browser-session.ts`. Console tool registration uses `enforceVisibleBrowserTools` for Web, legacy browser mutations, interactive engine tools and recovery commands. Browser MCP imports that verifier from the deployed Console build and applies an authenticated, serialized request gate to all automation routes. Pre-verification happens before attachment/navigation; post-verification checks the resulting target and the original runtime identity. Existing fill/upload/submit approval receipts and human boundaries remain independent mandatory checks.

Browser MCP is attach-only. Restart, kill and fresh-runtime routes require Console orchestration and do not launch or kill browsers. Read-only health and target inventories remain available, explicitly with unverified visibility. Diagnostic `ok` denotes diagnostic/CDP success, never interaction readiness. Raw CDP target lists may contain sensitive page URLs; telemetry contains session identifiers only, no cookies, tokens, page text or full process arguments.

State observations: `CDP_CONNECTED`, `BROWSER_TARGET_EXISTS`, `BROWSER_PROCESS_RUNNING`, `GUI_SESSION_IDENTIFIED`, `VISIBLE_WINDOW_VERIFIED`, `VISIBLE_TARGET_BOUND`, `USER_INTERACTION_READY`. Blocked operations return `WEB_VISIBLE_SESSION_REQUIRED` plus an explicit reason: unavailable GUI, unknown visibility, headless/nonvisible session, other session, stale browser/target, ambiguity or a busy lease. A visible login form is reported as `page_authentication_observation=LOGIN_UI_PRESENT` but **does not block Windows/CDP visibility verification**. Read-only login inspection and explicitly approved provider SSO initiation are distinct from password, consent, 2FA or challenge operations. Browser capability boundaries continue to require the appropriate human step; a page login indicator does not confer authentication or bypass consent and credential protections. No authenticated state is inferred from CDP.

## Native verification

Linux: select exactly one active, local logind graphical user session (optionally narrowed by operator-configured `CONSOLE_MCP_INTERACTIVE_USER`). Identify the endpoint's actual listening socket inode and browser PID, UID, process start time and explicit profile. Require membership in that logind session scope; DISPLAY/XAUTHORITY alone are insufficient. Join CDP `Browser.getWindowForTarget` bounds to exactly one X11 mapped window belonging to that PID on the current desktop, excluding hidden/minimized windows and requiring an unlocked session. Frame extents are considered. Missing metadata, denied /proc/X access, unmatched bounds or missing desktop evidence fail closed.

Windows: join the local TCP listener to a native browser PID/profile/start time. Require the same interactive nonzero process session and account, an active WTS connection and access to the WinSta0/Default input desktop, and a visible, non-minimized HWND on the current virtual desktop matching the target's CDP bounds. Linux never reuses Windows target IDs or routes Linux loopback to Windows. No cross-host execution route is introduced.

Wayland without compositor window evidence, remote GUI sessions without a verified access relationship, and restricted service sandboxes are unsupported for positive binding and explicitly fail closed. Strict matching intentionally prefers a truthful block over a guessed visible window. Multiple eligible targets are not silently selected; specify target identity. Evidence is gathered anew for each operation; restart changes browser-instance/start identity and invalidates binding.

## Gold environment and deployment

On gold, the installed browser service runs as console-mcp on Xvfb :99 with an isolated existing profile. The active local logind session belongs to alex. That display has no verified access relationship to alex's desktop and is ineligible. Preserve its cookies/profile; do not relaunch onto a guessed display or grant broad X access.

Build Console before deploying the Browser worker because the worker imports Console's canonical build. Validate both repository test suites and visible-session regressions. Deploy only through the existing controlled maintenance route after inspecting execution/lease pressure; never restart the browser to deploy this contract, reactivate stopped watchdogs, or claim production verification from a test worker. If service authorization is unavailable, report that deployment blocker and leave live workloads untouched. Windows native execution needs validation on an authorized Windows host before cross-platform GREEN.

## Browser facade publication staging

The integration candidate defines a **pure projection**, `src/engine/browser-facade-tools.ts`, of all 24 existing `read_.web.*` / `write.web.*` commands. Projection fails closed if any name is missing from the canonical tool catalog or from the ChatGPT-admitted set. The deterministic regression `tool/browser-facade-projection-regression.mjs` is part of `schema:validate`. Existing handlers, OAuth permissions, approval receipts, browser identity checks, and mutation controls remain authoritative.

**No Browser facade HTTP route, OAuth resource, or separate ChatGPT connector is active yet.** This projection does not solve current client-side discovery by itself: the active Console registry advertises more tools than ChatGPT exposes. Next stage must review routing and read/write scope separation using the existing transport/release facade patterns, test real `tools/list` over the new endpoint without disrupting existing profiles, and only then consider a controlled release.

Native API references: [CDP Browser window binding](https://chromedevtools.github.io/devtools-protocol/tot/Browser/#method-getWindowForTarget), [Microsoft OpenInputDesktop](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-openinputdesktop). OpenInputDesktop alone can succeed in a disconnected session, so WTS connection state is checked separately.

## Optional Linux cross-process browser leases (integration candidate)

The process-local lease registry is not a distributed lock. A candidate opt-in mode (`CONSOLE_MCP_VISIBLE_OS_LEASES=required`) additionally acquires Linux `flock` locks before a browser handler executes. The lock holder is a bounded, unprivileged helper whose stdin is tied to the owning Node process; normal release and owner termination release the kernel locks without stale-file deletion. Shared instance locks with exclusive target locks allow separate tabs to proceed concurrently; browser-wide operations acquire exclusive instance locks. Lock acquisition errors and unsupported platforms fail closed whenever the mode is required.

The helper uses a private same-UID directory, by default `/tmp/console-mcp-visible-leases-<uid>`; `CONSOLE_MCP_VISIBLE_LEASE_ROOT` can select a reviewed absolute directory. Lock paths are SHA-256 digests of exact browser-instance and target identifiers; do not store credentials or page content. The helper interpreter is pinned to `/usr/bin/python3`.

This mode is **not enabled by default**, is not cross-host coordination, and has not been deployed. The public `read_.web.session.lease.status` response remains an in-process observation and must not be treated as cluster-wide truth. Unexpected helper termination mid-operation is returned as `WEB_VISIBLE_SESSION_LEASE_LOST` with unknown outcome rather than success; OS-level exclusion may already have been lost. Production promotion requires reviewed supervision/interruptibility, permission and failure-mode checks, runtime registry exposure, and a controlled canary with browser/CDP continuity preserved.
