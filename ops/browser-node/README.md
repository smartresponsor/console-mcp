# Portable Console browser-node execution adapter

## Topology and separation

Control owns Console's protected registry and routing; Browser MCP and Loop are
independent domain/orchestration consumers. A graphical node owns its dedicated
browser profile, local CDP and local execution proof. Node identity is named
explicitly in requests (`nodeId`); a missing node ID selects the previous
local Console profile, never another machine. The sample node names/IPs are
illustrative. Deploy additional nodes (Jobs, LinkedIn, Finance, etc.) with
separate identities, sessions, TLS peers, credentials and profile roots. Do not
share browser profiles, credentials or target IDs across nodes.

The node agent exposes six **read-only** atomic MCP tools (node identity,
browser status, target inventory, targets, exact DOM and exact form capture).
The Control router verifies the remote node's TLS server pin, mutual client
certificate, bearer credential, server identity, exact tool catalog and node
identity on every invocation. The node authenticates the Control client
certificate and its separate bearer token. The remote endpoint binds to the
explicitly configured RFC1918 interface. CDP is always local loopback and not
forwarded. The read adapter is not a second Browser domain, scheduler, facade or
mutation owner.

Local proof binds the CDP listening socket to the exact owner/PID, actual browser
binary, systemd user service or PID-qualified Chromium application scope,
dedicated profile and port, active local unlocked X11 session, foreground
window PID and visible/focused target. Read operations recheck target, browser
instance and session after capture. Form metadata excludes field values.
Read foreground observation is **not** a verified mutation authority; the
adapter intentionally never returns interaction readiness or execution
authorization. Mutation leases, richer semantic adapters, other platforms,
multi-node scheduling and active Loop dispatch are deliberately not enabled.

## Provision each graphical node

1. For Ubuntu 24.04 amd64, use `install-ubuntu-prereqs.sh --check` to audit the
   native packages. An operator may run it as root with `--install VENDOR_KEY_FILE SHA256`
   using an independently verified Microsoft public signing key. The QEMU standard
   VGA profile additionally installs the running kernel's modules-extra and loads
   bochs DRM; neither a whole-system upgrade nor a reboot is required. It does not
   change passwords or log in. Start the configured display manager separately,
   and authenticate the owner in a real graphical session.
   Prepare a native graphical owner session, Edge, X11 tools (`loginctl`,
   `xdotool`, `xprop`, `ss`) and pinned Node 22. Install dependencies using
   `npm ci --ignore-scripts` from this directory; package this adapter and its
   locked dependencies into a pinned archive and install root-owned under
   `/opt/console-browser-node`.
2. Issue a separate per-node CA and certificates: server cert SAN must contain
   the explicitly selected private interface address with serverAuth EKU;
   client certificate must have clientAuth EKU. Keep CA signing key and client
   private key in the authorized Control operator custody; generate the node
   private key on the node. Exchange only CSRs, public certs and a distinct
   cryptographic bearer credential over an existing authorized secure channel.
   Each node must trust only its selected client certificate fingerprint.
3. Fill `site.example.json` using actual host, owner, dedicated empty profile
   root, actual browser executable (not launcher), X11 DISPLAY and Xauthority,
   private bind IP and ports. Protect config and certificates (root-owned,
   non-writable); server key and token are owner-only 0400 under root-owned
   non-writable ancestors, directory traversable by only the node owner group.
   Do not copy another node's manifest, Xauthority or browser profile.
4. Start the dedicated user browser from fixed, owner-controlled
   `console-browser-node-edge.service` using the selected Edge launcher,
   `--user-data-dir=<profileRoot>`, `--remote-debugging-address=127.0.0.1`
   and `--remote-debugging-port=<cdpPort>`. Start the matching user node service
   (the Node binary, `node-agent.mjs`, protected site path). The actual
   graphical session must remain active and unlocked. These are user-session
   services, not root browsers. Do not enable automatic startup until owner
   provisioning and session lifecycle are verified.
5. In Control's protected registry (e.g. `/etc/console-mcp/browser-nodes.json`)
   add the node's own ID, expected hostname, exact HTTPS MCP endpoint,
   lowercase certificate SHA256 and separate credential prefix. Set
   `CONSOLE_MCP_BROWSER_NODES_FILE` only in Console's protected systemd config,
   and load four credentials named `<prefix>-ca`, `<prefix>-cert`,
   `<prefix>-key`, `<prefix>-token`. Never pass secret values, unknown endpoints
   or credential paths in tool arguments. A restart of Console loads the
   protected registry; existing external, Loop and Browser projections remain
   separate.
6. Qualify first through the native node with missing client-cert and wrong
   bearer denial, then via Console with exact `nodeId`; query inventory to get
   the exact node-local target ID and perform DOM/form capture on a neutral
   local fixture. Verify same page revisions and no mutation. Finally verify
   Browser MCP domain status/inspect with the node ID. Unknown node, wrong
   target, wrong session, or non-read capability must fail closed. Cert rotation
   is an operator task before expiration, not a fallback to unauthenticated
   transport.

No public node connector or facade is required. Control's independent Browser
connector can expose the domain service, not the node's raw CDP transport.

## Native desktop artifact import

Native execution nodes may advertise the additional Console-owned atomic
`write.web.artifact.import` alongside the canonical Web renderer projection.
It is intentionally not a renderer command: import requires an explicit node ID
at the Control Browser consumer, `approved: true`, `approvalText: "IMPORT"`,
a basename PDF filename, complete base64 bytes and exact SHA-256. The target node
checks its root-owned site manifest and the configured dedicated upload root;
neither paths nor external URLs are accepted. The response contains only a
relative `artifactRef`, checksum, size and MIME type. No page is bound or changed.
The later `web.form.upload` remains a separate guarded action with current
target/revisions and the returned checksum.

Control and the node relay negotiate exactly the previous native tool catalog
or that catalog plus this one reviewed atomic. Mixed-version nodes continue
normal browser operations; import fails closed on an old node. The authenticated
relay admits an expanded bounded request only for this explicitly validated
import method; other operations retain the previous request-size bound.
Never print the encoded PDF or copy it to other nodes. Provision the upload
directory once with the dedicated shared upload group; the browser worker
consumes only files admitted in that directory.


### Resumable artifact import (PDF)

The existing `write.web.artifact.import` / Browser `web.artifact.import`
tool accepts the original single-request arguments unchanged (PDF ≤ 5 MiB).
For larger documents use the same tool with an explicit operation and a fresh
client-generated UUIDv4 `transferId`. Browser calls additionally require
`nodeId`. Every request carries `approved: true`, `approvalText: IMPORT`
and the **whole-file** `expectedSha256`. Do not include a local path or URL.

- `begin`: add filename, total size and transferId. Returns chunkBytes
  (currently 256 KiB), nextOffset and the accepted whole hash.
- `append`: add transferId, offset, Base64-encoded exact chunk and
  chunkSha256. Only the next offset is accepted. A byte-identical already
  accepted chunk is idempotent; conflicting replay or offset is rejected.
- `status`: add transferId; returns the next offset or committed artifactRef.
  Use this after transport uncertainty before explicitly resuming.
- `commit`: add transferId, no encoded body. Assembles and verifies the
  complete size/type/SHA256, then publishes one relative artifactRef atomically.
- `abort`: add transferId; discards private pending chunks. Cannot delete a
  committed artifact.

The native Console upload owner stores owner-private resumable parts, binds
each session to the authenticated request scope and UUID, and expires staging
after 24 hours. Expired staging is cleaned when starting a new transfer; final
files are not deleted. Up to four active transfers and a bounded retained
manifest count are admitted per owner runtime. Set the existing
`BROWSER_MCP_MAX_UPLOAD_BYTES` on both native Console and its Worker to the
same value (default 25 MiB, hard ceiling 100 MiB). Import still accepts only
PDF, and never selects a browser file input or submits a form. Existing
nodes without the operation schema continue accepting small PDFs, while
new chunk operations fail closed until their native runtime is upgraded.
