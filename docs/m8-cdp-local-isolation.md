# M8 CDP local transport isolation (Issue #277)

The accepted M7 source is unchanged. This independent branch implements a
reviewable policy plan and a real network-namespace lab; no live apply action.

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
