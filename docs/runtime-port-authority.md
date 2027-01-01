# Runtime Port Authority

This page documents source defaults and reserved ports for supported profiles.
It is not an inventory of active listeners or of every optional facade.

## Canonical ports

| Port | Role | Contract |
| ---: | --- | --- |
| `3333` | Console MCP ChatGPT OAuth | Loopback listener; the only upstream eligible for the [public tunnel](cloudflared-tunnel.md). |
| `3334` | Console MCP Codex bearer | Loopback only; never a public tunnel upstream. |
| `3336` | Private Console MCP (Linux headless) | Explicit alternative fresh-site profile; dedicated local token, OpenAI outbound tunnel only; never a public proxy upstream. |
| site-selected (e.g. `3337`) | Internal Loop MCP atomic consumer | Explicit loopback-only listener of the same private Console process; separate credential, exact eight-tool projection, never public. |
| `8000` | Symfony/App managed local host | Default in the [PHP server tool](../src/tool/local-php-server.ts) and [localhost inspection](../src/tool/localhost.ts). |
| `8080` | Mobiling mobile-edge development runtime | Default in the [mobile-edge server tool](../src/tool/mobile-edge-server.ts). |
| `9223` | Primary managed browser CDP | Local browser tooling, not an MCP or RDP endpoint. |
| `9222` | Standby browser CDP | Reserved for compatibility; reservation is not a claim that it is listening. |

The [Windows runtime configuration](../tool/dev-console.d/01-runtime-config.ps1)
lists the local OAuth, bearer and browser defaults. The [Ubuntu bootstrap](../ops/ubuntu/runbook/bootstrap.md)
describes the managed browser profile on that platform.

## Ubuntu remote-desktop allocation contract

| TCP port | GNOME role when both features are enabled |
| ---: | --- |
| `3389` | Remote Login: separate graphical login, system service. |
| `3390` | Desktop Sharing: access to an existing desktop session, per-user service. |

These are project reservations, not evidence that either service is enabled.
GNOME can use `3389` for Desktop Sharing when it is the only enabled mode;
verify the host's settings rather than assuming both listeners are present.
A remote login to an already active account can replace its current session.
See [Ubuntu's remote desktop documentation](https://ubuntu.com/desktop/docs/en/24.04/how-to/share-your-desktop-remotely/#port-number).

Keep RDP on an approved private network and avoid competing RDP daemons
on these ports. Browser CDP and RDP are separate: the audit also samples
`9224` as a browser-side observation, not a canonical RDP or browser default.

Use the [read-only Ubuntu audit](../tool/ubuntu-remote-desktop-audit.ps1) for
a point-in-time snapshot. Confirm listener ownership and service state in the
appropriate system and desktop-user contexts; a loopback probe alone does
not verify an authenticated client session. Before marking a role active,
verify that the intended client can connect over the approved private route
without altering the supervised browser. Keep dated host evidence in private
deployment records, not in this generic port contract.

## App host rule

The default Symfony/App address is `http://127.0.0.1:8000/`. Do not substitute
`8080`, which is the mobile-edge default. These defaults apply when no
explicit port or address is supplied.

## Change discipline

Update the executable default, this contract and the affected runtime or
watchdog configuration together. Report deployed values and observations
separately; a source change does not prove the running host has changed.
