# Private Console MCP (MCPP-42)

For a single-owner Linux headless installation, the OpenAI outbound tunnel
can replace public Cloudflare ingress without replacing the Console registry.
This is an explicit **alternative core listener profile**, not a switch that
permits an existing OAuth endpoint or the Codex bearer to be used anonymously.

| Profile | Local listener | Client identity |
| --- | --- | --- |
| Existing public OAuth | 127.0.0.1:3333 | OAuth issuer/audience and tool scopes |
| Existing local Codex | 127.0.0.1:3334 | Existing local-only bearer |
| Private headless | 127.0.0.1:3336 | Dedicated locally injected bearer and explicit scope |

Private mode registers only the canonical ChatGPT main projection. The token
grants either the read subset or the already-admitted read/write subset, with
a server-side scope check before dispatch; no privileged owner facade, release
transaction route, trusted facade socket, or Codex/runner listener is activated.
The process refuses a catalog over 256 tools rather than silently hiding tools.
It requires an explicitly validated headless Linux site, independently
provisioned service account, root-managed immutable runtime, and separate
root-controlled credentials. Never forward 3334, copy a site credential, use
a Platform API key as the local token, or publish 3336 through Cloudflare.

## Operator contract (fresh host; not a live migration)

Use the corresponding reviewed Infrastructure installer profile, not an
unmanaged command or a drop-in on an existing runtime. The selected canonical
service is console-mcp.service. It supplies these nonsecret settings:

- CONSOLE_MCP_PRIVATE_TUNNEL=1
- CONSOLE_MCP_AUTH_MODE=bearer
- CONSOLE_MCP_HOST=127.0.0.1
- CONSOLE_MCP_PORT=3336
- CONSOLE_MCP_PRIVATE_TUNNEL_SCOPE=read (or explicitly read-write)

Generate an independent 32-byte random hex local token in protected storage.
The service loads it using systemd LoadCredential under the name
console-private-token. Do not place it in the service environment or Git.
A separate tunnel-client service identity needs only its scoped Platform
runtime key (Tunnels Read + Use) and a protected local header containing the
Console bearer. The runtime key never belongs to Console. The outbound tunnel
target is http://127.0.0.1:3336/mcp. Configure the Authorization header for both
discovery and MCP requests using protected file references; never put literal
secrets in shell history, arguments or logs.

Create a new tunnel and private ChatGPT plugin via the official settings:
- https://platform.openai.com/settings/organization/tunnels
- https://platform.openai.com/settings/organization/api-keys
- https://developers.openai.com/api/docs/guides/secure-mcp-tunnels

Start with local authenticated smoke and negative authentication/scope checks.
In a clean candidate VM, qualify systemd credential custody and actual service
identity, private tunnel readiness, wrong key/scope refusal, and a harmless
ChatGPT health call. Keep existing GOLD/SILVER/OAuth endpoints unchanged until
the owner accepts the new profile. If multi-user, external clients or public
distribution are needed, retain OAuth and its authorized ingress. The private
profile does not claim per-user delegated OAuth identity semantics.

## Source regression

Run npm run test:private-tunnel and the existing local Codex/site regression.
The local test uses only synthetic random credentials at ephemeral high
loopback ports. It is not evidence of actual native service or tunnel enrollment.
