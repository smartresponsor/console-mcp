# ChatGPT OAuth + Auth0

The public ChatGPT profile uses the approved deployment's Auth0/OIDC issuer.
This guide describes repository configuration, not a grant to provision a
new public endpoint or change an existing tenant.

## Profile values

- **Public origin:** the approved HTTPS origin for this deployment.
- **MCP endpoint:** the public origin plus `/mcp`.
- **Issuer:** the approved Auth0 issuer URL, with one trailing slash.
- **Audience:** the configured resource identifier for this deployment.
- **Read access:** request `console:read` for a read-only connector.
- **Write access:** request `console:write` only for an approved write-enabled
  profile and only when the task needs it. Tool admission, workspace scope,
  and operation approval still apply. See [Security](security.md).

Use the callback URL presented for the specific connector. Match the
issuer, audience, and scope to that connector's profile instead of copying
values from another environment. See the [Auth0 checklist](../ops/auth0/checklist.md)
for the repository's existing deployment.

## Verify in order

1. Validate the local OAuth listener. If the public route is in scope,
   follow the [tunnel guide](cloudflared-tunnel.md).
2. Check the protected-resource metadata at the public origin plus
   `/.well-known/oauth-protected-resource`. It should advertise the intended
   resource, authorization server, and supported scopes.
3. Confirm the connector in the intended conversation can call the
   expected read tools. The [Windows operations runbook](operations.md#chatgpt-session-availability-check)
   explains how to separate reachability from connector availability.

## Troubleshooting

- If the route is not reachable, check the tunnel and approved hostname
  before changing OAuth grants.
- If the token is rejected, compare the issuer, audience, and requested
  scope with the profile. Never paste a token, code, or raw header into a
  report.
- If read tools work but a write tool is absent, confirm that the intended
  route and catalog admit that tool. Do not request broader scope just to
  clear a generic error. Re-consent or revocation requires the operator's
  approval because it can disrupt working sessions.
