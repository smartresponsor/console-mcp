# Stage11 durable admission primitive — staged only

Recover the historical shared/exclusive flock and durable nonce marker contract without installing privileged code. The protected root is /opt/console-mcp-deploy. Production CLI selects the fixed console-mcp account; shared caller is that UID, exclusive caller is root. The lock is preprovisioned, root-owned, service-group 0640 and single-link. The service-owned 0700 marker directory is opened by descriptor. No create/repair of the boundary, no automatic orphan cleanup. Both shared and exclusive sessions retain the kernel lock until the explicit matching release handshake. Shared marker is fsynced before positive admission. Crash, EOF, invalid release, timeout and detected drift retain recovery evidence. A successful release removes only its own bound marker. A terminal exclusive handshake rechecks emptiness. The service UID remains trusted to preserve its marker directory; this does not protect against an adversarial service UID or privileged replacement of the root/lock. Bootstrap must pin and protect the installed inode and helper before any producer use; no split-generation admission allowed.

Same-UID private subprocess tests cover exclusion and durable markers, not root/service cross-UID custody or real production admission. The library is not wired into current producers or the release broker; its existence is not authority to install or activate it. The historical Stage11 tip remains open.

## Integration map / prerequisites

- Central supervised command: admission before spawn; uncertain exit, timeout or descendants must retain recovery marker. A resolved result with ok:false is not automatically safe.
- AsyncCommandRun: acquire before leases, prepared record or spawn; release only after durable start publication or positively proven no dispatch. Unpublished child/ambiguous output must hold recovery.
- Engine enqueue/workerTick: cover task creation, claims and durable transition; avoid releasing after uncertain externally visible action.
- Direct PHP/Mobile Edge/Gallery, Scrapli, PowerShell, patch transactions and repository worker paths: account for each independent producer; no blanket opt-in that bypasses inherited call sites or allows nested deadlock.
- Isolated broker, external transport producers and root operations: prove participation or independent cold exclusion. Existing isolated broker remains separately authorized.
- Release validation and cutover: independently admitted exclusive lock must span full inventory, validation and durable result; revalidate at cutover, including current cold-fence generation and root journal. An exclusive helper crash is not safe cutover recovery. Queue emptiness alone is not producer exclusion.
- Owner operation: exact root helper hash, protected parent/inode, pinned service account and complete producer inventory; real mixed-UID tests before use. No root install, live lock, configuration, service, trust or release mutation from this candidate.

Existing fail-closed queue inventory and runtime stop hold remain unchanged. Windows native ownership, isolated runner lifecycle and the historical Stage11 branch remain open.
