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

## MCP authentication capability (Windows pilot)

The owner-run script above is a recovery path, **not the normal consumer flow**.
The new Console-owned capability is available to authenticated ChatGPT, Codex
and runner clients through the same guarded browser session:

1. `write.web.auth.login.preview` accepts only `browserSession:"visible"`,
   `credentialRef`, `expectedOrigin`, and `expectedTargetId`. It checks the
   exact Windows browser, approved origin, enrolled profile and certificate.
2. `write.web.auth.login` takes the identical inputs plus the one-time
   `approvalReceiptId` and `approved:true`. The receipt expires after two
   minutes and is bound to the authenticated consumer, target, browser instance,
   origin and local profile generation. A successful request submits once and
   returns a fixed, independently verified auth result, with no credential data.

A first-time credential must be enrolled in the Windows user's local DPAPI
provider (not per login). The owner can use an interactive Windows/SSH terminal:

```powershell
pwsh -NoProfile -File ops/windows/runtime/windows-web-auth-provider.ps1 -Mode enroll -CredentialRef idrac-lab -Origin https://192.168.0.11 -ServiceTag TEST123 -Username root -CertificateSha256 <independently-verified-sha256>
```

The password is requested by the secure prompt, never passed as a command argument.
No plaintext password is accepted by the MCP schemas. A CA-trusted origin can
omit the pin; a self-signed iDRAC certificate requires an independently verified
pin scoped to that origin. The provider refuses expired, revoked and unrelated
certificate errors. Profiles are outside repositories in the current Windows
user's private DPAPI root, with protected owner/SYSTEM ACLs. No export or read
credential MCP route exists. Browser automation is blocked during a credential
operation by a durable local quarantine; it clears automatically only after the
trusted process verifies authenticated same-origin UI and the absence of password
controls. On ambiguous or failed authentication, stop and perform local
reconciliation; no automatic retries or remote quarantine reset are enabled.
The owner can locally review traces, close only the affected tab, and use the
same provider with `-Mode reconcile -CredentialRef <ref> -TargetId <target>
-ConfirmReconciled`; an interactive acknowledgement and exact target absence are
required. No browser restart is performed by the recovery command.

This is the iDRAC8 adapter, not a claim of universal Windows web login. Extending
other sites requires explicit reviewed adapters with origin and form checks.
The ordinary Linux secret-ref rule and remote password-field restrictions are
unchanged. No reboot, browser restart or release-broker change is part of login.

Validation: `npm run build`, `node --test tool/windows-web-auth-regression.mjs
tool/windows-idrac-owner-login-regression.mjs`, catalog/admission parity and
visible-session regression. `tool/windows-web-auth-provider-regression.ps1`
checks the native missing-profile and DPAPI paths without real credentials or
browser mutation.


## Ordinary web login and bounded failure diagnostics

Use the ordinary iDRAC web URL (`https://<private-address>/`) for an authenticated
dashboard before launching the virtual console. The direct `/console` shortcut
has a different post-login launcher flow and is not a dashboard proof. The
adapter accepts only the exact trusted origin's `/`, `/login.html`, and
`/login.html?console` login document with the same device, tab and native form
checks. The selected URL is rechecked immediately before submission.

After a submission, failures distinguish a visible login form, explicit
credential rejection or account lock, missing positive post-login proof,
disappearing target and native form rejection. Only fixed status codes are
returned. Every uncertain state retains the local quarantine; no retry, capture,
or quarantine reset is authorized by a diagnostic code. Previously existing
enrolled profiles are preserved.


## Existing authenticated tab and default-password warning

iDRAC8 can display its default-password warning after valid credentials. The
adapter recognizes the exact native `keeppassword`, `changepassword`, and
`login_continue` controls. It does not change a password or global warning
settings. A consumer must explicitly obtain owner authorization to keep a
temporary password, then set `keepDefaultPassword:true` in both preview and
login; the one-shot receipt binds that choice. Without authorization, the
warning is returned as a distinct reconciliation-required state.

If an owner has already completed the warning and verified that the original
tab is authenticated, do not close that tab: iDRAC8 web sessions may be
tab-specific. Use the local interactive owner-only recovery mode:

```powershell
pwsh -NoProfile -File ops/windows/runtime/windows-web-auth-provider.ps1 -Mode reconcile-authenticated -CredentialRef idrac-lab -Origin https://192.168.0.11 -TargetId AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA -ConfirmReconciled
```

The operator confirms review. The provider independently checks the existing
quarantine, exact tab, owner, browser instance, enrolled TLS pin, same-origin
dashboard and logout, and absence of visible or populated password controls
and credential echoes. It clears the still-matching marker only on positive
proof. This mode never submits credentials, clicks a control, changes settings,
or closes a tab. It is not an MCP tool or remote reset path.
