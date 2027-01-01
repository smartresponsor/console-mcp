# Private Network consumer (headless Console)

The Network MCP relay is an independently authenticated, local consumer of
Console's canonical, admitted seven read-only Network tools. It owns no
Console handler, inventory, network driver, or public route.

For a root-managed headless private-tunnel Console installation, opt in with:

- `CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER=1`
- `CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_PORT=<dedicated loopback 49152..65535>`
- systemd `LoadCredential=console-network-token:<site-owned credential file>`

The credential is a unique 64-character lowercase hexadecimal value,
different from Console private tunnel, Loop, Browser and unrelated bearer
credentials. The only route accepted is POST `/mcp` on the dedicated
`127.0.0.1` listener; the endpoint identity is
`console-network-private-consumer`. Do not tunnel this endpoint, expose it
externally, or reuse a bearer from another listener. Network MCP and its
facade remain independent downstream components.

The canonical registry must admit exactly the seven declared Network tools
as read-only atomic runner capabilities. Primary ChatGPT exclusion is
unchanged. Legacy Network facade flags, legacy projection socket settings,
and passive consumer endpoint settings cannot be mixed into this profile.
The existing legacy Network mode is unchanged where still supported.

The old active HTTP probe targets are site-specific: the new private profile
never inherits them. The HTTP capability returns
`PRIVATE_NETWORK_HTTP_SITE_POLICY_REQUIRED` before sending packets until a
separate, approved site-local policy is implemented. SSH continues to use
Console's existing administrator-provisioned target allowlist; no target is
provisioned by this consumer. The remaining tools are passive observations.

The test-only `CONSOLE_MCP_PRIVATE_NETWORK_CONSUMER_TEST_TOKEN` is accepted
only in an isolated high-port release probe, not production. Run
`npm run test:private-network-consumer` for native fixture qualification:
independent token/port, exact seven tools, 228 main/8 Loop/6 Browser tool
continuity, wrong routes/credentials/capabilities denied, and active HTTP
safety. No live service, actual credential, or approved remote target is
touched by the fixtures.
