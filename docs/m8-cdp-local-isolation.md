# M8 CDP local transport isolation (Issue #277)

The accepted M7 source is unchanged. This independent branch implements a
reviewable policy plan, a real network-namespace lab and a separate explicit
live transition operator. The planner itself has no live apply action.

The native observation established TCP reachability from nobody to 9223,
9224 and 9230 despite loopback listeners. CDP itself is unauthenticated; the
MCP authentication and approval contracts are not transport authorization.

The dedicated inet table uses input rejection for non-loopback ingress to
these ports and output positive socket-UID rules before a default scoped
reject. The fib-local restriction leaves outbound connections to remote
servers on these ports untouched. Root, alex and console-mcp retain current
administrative/legacy compatibility on all three; visible-worker only 9224,
grants-browser only 9230. Reject aliases and unknown identities. UID-based
policy does not isolate processes sharing an authorized UID; it cannot
exclude privileged proxies or replace browser admission.

Run the unit fixture unprivileged. Run the lab only with host proc visible
and a new network namespace (sudo unshare --net -- python3 -I -B
ops/ubuntu/deployment/cdp-local-policy.py lab). It creates dummy TCP listeners
on IPv4/IPv6, verifies 36 baseline handshakes, checks and installs the scoped
table inside the new namespace, verifies the allow/deny matrix, removes only
its own table and repeats the baseline. No real CDP data or host firewall
mutation. The host plan is a read-only nft --check plus local listener and
current TCP connection metadata; do not publish private connection details.

Before production apply: review live UID/consumer inventory, existing
connections, forwarding and proxy configuration, nft kernel behavior,
persistence/boot ordering and firewall-manager coexistence. Explicitly
approve the exact planned bytes and rollback contract. Do not flush a
ruleset, replace the maintenance fence, restart browsers, or silently accept
authorized-UID compromise. The lab does not certify all network namespaces,
proxy paths, existing connections, or boot persistence.

The separate cdp-local-transition.py operator accepts only the reviewed
Gold policy SHA256 and planner SHA256 from a protected root-owned staging
directory. It acquires broker/controller locks and derives the normalized
kernel representation of the exact exclusive-create batch in a fresh
network namespace. Before live apply it records root-owned durable intent,
service/browser start identities, per-allowed-UID /json/version instance
hashes and existing authorized TCP socket inodes. After apply it verifies
the kernel representation, positive instance continuity, negative UID
TCP probes, unchanged release registry/broker policy and preservation of
existing socket inodes. It does not enumerate tabs or send CDP commands.
The operator does not configure persistence, restart services or activate a
release. On an observed post-create failure it deletes only its own
exact-matching table. If create outcome is unknown, the table differs,
or the process dies, retain intent and inspect manually; never blindly
reapply or remove an unrelated table. Administrative firewall writers must
cooperate; this is not protection against arbitrary root intervention.
The positive probes are CDP version endpoint observations, not a complete
authenticated MCP workflow or proof against proxies/forwarding.

## Persistence / boot gate

The root-only boot guard restores the exact approved table only if absent
and no scoped listener exists. If already present, it verifies the exact
normalized kernel digest without mutation. Unknown UID, kernel representation
or a missing table with a live listener fails closed. No flush or automatic
foreign-table replacement. The boot service is ordered after known firewall
managers (nftables, ufw, firewalld) and before owner session startup; system
browser and worker units require and follow it through a dedicated drop-in.
The user visible Edge unit uses an unprivileged current-boot witness check
instead of making the entire user session fail if the guard is unavailable.
The witness is root-owned and contains only the boot ID and exact policy and
kernel pins. It is not a live kernel attestation; privileged firewall reloads
after the guard starts can invalidate it. Review firewall-manager reload
behavior and verify the actual kernel before declaring protection durable.
The policy service retains only CAP_NET_ADMIN. Direct dereference of PID
1's net namespace under that capability set failed; systemd
BindReadOnlyPaths from the procfs namespace magic link also failed with
226/NAMESPACE, including after precreating the target. A direct host
mount --bind followed by a limited transient service verified the existing
kernel policy successfully. A separate fixed-action root namespace
preparation unit now creates or verifies the exact host nsfs mount. It
requires the host mount and network namespaces, refuses foreign mounts,
never runs nftables and does not unmount automatically. Its privilege is
intentionally separate from the limited policy service. The latter inherits
the pinned nsfs mount, requires it and compares device/inode against its own
namespace. No CAP_SYS_PTRACE is granted to the policy process and no
identity check is skipped. The shared /run directory must survive the policy
service lifetime; no RuntimeDirectory cleanup of the mount. Installation
must verify actual unit startup and the current-boot owner witness.
No reboot or running browser restart is performed by installation.
A real cold-boot acceptance and authenticated browser workflow remain
separate gates; do not assume that unit configuration alone proves them.
