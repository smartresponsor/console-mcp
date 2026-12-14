# Stage 3C.3 — Real isolated mount-namespace admission

Status: **BLOCKED BY APPARMOR USER-NAMESPACE CAPABILITY POLICY**.

On 2026-11-02, direct SSH diagnostics confirmed that `unshare --user --fork id -u`
succeeds (unmapped UID 65534), while both `--map-root-user` and
`--map-current-user` fail when writing `/proc/self/uid_map` with EPERM.
The host reports `kernel.unprivileged_userns_clone=1`,
`user.max_user_namespaces=29069`, and
`kernel.apparmor_restrict_unprivileged_userns=1`. Kernel audit records
`apparmor="AUDIT" operation="userns_create" target="unprivileged_userns"`
followed by `apparmor="DENIED" operation="capable"`
`profile="unprivileged_userns" capname="sys_admin"`.

Do not globally disable AppArmor, alter the host's userns sysctls, or grant
`CAP_SYS_ADMIN` to the production Console MCP service. A dedicated AppArmor
profile, if pursued, requires administrator review of its complete confinement,
exact executable attachment, namespace and mount rules, and rollback procedure.
No profile is installed by this stage. An isolated disposable VM remains the
preferred place for a privileged kernel mount acceptance test. This gate is
optional for the production release pipeline: the read-only sibling view is
not a runtime authority.

Live Ubuntu test using `unshare --user --map-root-user --mount --fork` returned
`unshare: unshare failed: Operation not permitted` on 2026-11-02.
This is not an approval to relax production host security settings or escalate
via Docker. The current Console MCP runtime and existing release store are unchanged.

`release-view-namespace-test.py` is a reviewed scratch-only kernel test:
it first requests an isolated mount namespace, creates temporary source and view
directories within that namespace, attempts a bind and read-only remount, checks
mount options and rejected writes, and exercises the view-path rename scenario.
The script refuses a false positive: if namespace creation fails, returns
`KERNEL_NAMESPACE_TEST_BLOCKED` with nonzero exit.

The companion regression tests simulate denied namespace creation, malformed
evidence, and an explicitly successful isolated probe. Those tests validate
admission logic, not kernel mount behavior.

A future independently authorized administrator may run this test in a
properly isolated scratch host or disposable VM with mount namespaces enabled.
Do not treat a root execution in the live host's default mount namespace as an
acceptable replacement. No unshare/sysctl policy change, mounting of real
`.releases`, or production cutover is authorized by Stage 3C.3.


## 2026-11-28 reconciliation

The scratch namespace probe again returned Operation not permitted under the MCP account. Current cause has not been independently attributed to AppArmor in this run. Historical 2026-11-02 diagnostics above remain historical. Kernel isolation is not admitted. The test now requires a distinct mount namespace, EROFS on write, rename denial and successful scratch unmount. No storage migration or production authority change was performed.


M9 source location: the canonical plan and tests now reside in
`mcp/deployment/release/`; the mount unit remains in
`mcp/infrastructure/service/`. See [canonical qualification](m3-release-authority-disposition.md#m9-canonical-release-storage--view-qualification).
