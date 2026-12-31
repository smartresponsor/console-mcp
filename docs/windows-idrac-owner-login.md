# Windows iDRAC: local operator authentication handoff

Windows Console/Browsing can bind and inspect an exact visible target, but the
Ubuntu-only `secretRef` implementation is not a Windows credential provider.
Remote browser form tools must continue to redact and reject plaintext passwords.

For a Windows owner connected over **interactive SSH**, the local-only helper
`tool/windows-idrac-owner-login.ps1` permits one operator-entered credential
against the existing iDRAC8 login tab. This is not a new MCP mutation capability,
not a credential store, and its login mode must not be executed via a remote script-run tool. The
read-only `-PreflightOnly` switch can be executed by a diagnostic consumer.
The owner supplies the password in the local PowerShell prompt, not in commands,
arguments, chat, files or environment variables. The Node child accepts only its
private stdin, prints fixed status codes, and does not recover/return cookies,
password fields, DOM content, or browser artifacts.

Example (replace private device address, serial and exact browser target ID):

```powershell
pwsh -NoProfile -File tool/windows-idrac-owner-login.ps1 -Address 192.168.0.11 -ServiceTag TEST123 -TargetId AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA
```

Use the existing console-owned Edge on loopback CDP 9223, same Windows owner
and interactive browser session. Before using the helper, stop concurrent
browser operations for that tab. It checks the exact HTTPS login URL, iDRAC8
service tag, top-level form, visible unique username/password controls, local
domain, native submit control, and original target. The browser must report
secure TLS or the owner must supply an independently verified exact leaf
certificate SHA-256 fingerprint using `-CertificateSha256`. Do not derive trust
from an unverified certificate obtained over the same connection.

The helper submits once only. A same-origin departure from login is not proof of
authentication; inspect the browser after `IDRAC_AUTH_SUBMITTED_SAME_ORIGIN_VERIFY_IN_BROWSER`.
Any timeout or failed verification is not permission to retry; if an attempt
was made, do not resume automated captures until the local operator verifies
the page is authenticated and no credential remains on the login page. This helper
does not launch or restart Edge, configure TLS, change server power or disks,
or open the virtual console. Only after an independently verified authenticated
session may the usual MCP tools continue. No existing Ubuntu secret quarantine,
remote password-field restriction, admission policy or release mode is changed.

Tests: `node --test tool/windows-idrac-owner-login-regression.mjs` checks exact
target identity, certificate pinning and a synthetic login document. Native
Windows operator validation (not live credentials) remains required before
claiming production support.
