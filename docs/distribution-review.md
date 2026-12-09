# Distribution review checkpoint

Source checkpoint: `bf88e74c69041cc9ae82c309321cfd5c65111b2a`.
This inventory is not legal advice, approval to distribute, or a license.

- The repository has a [contributor guide](../CONTRIBUTING.md), but had
  no repository-level LICENSE, COPYING, or NOTICE at the checkpoint.
  npm publication is disabled by the `private` field in
  [package.json](../package.json). Public source visibility is not a
  project-level grant of redistribution rights.
- [package-lock.json](../package-lock.json) declares 99 dependency
  entries: 86 MIT, 7 ISC, 3 Apache-2.0, 2 BSD-3-Clause, and 1 BSD-2-Clause.
  These are lockfile declarations, not a determination of obligations
  for a distributed release. Review actual shipped package notices,
  bundled assets and dependencies outside npm before distribution.
- [Security reporting](../SECURITY.md) explains private handling without
  promising that GitHub reporting is enabled. A repository administrator
  must approve and verify a monitored private route before announcing one.

The owner has not selected project distribution terms in this checkpoint.
Do not add a project license, publish an npm package or release, or
announce a new reporting inbox based on this inventory.

## Installed npm notice inventory

A clean Linux x86-64 checkout of `5ff7b309c4c6ecb6be3a597129ff4aa8ef233622`
was inspected on 2026-12-09 UTC with Node 24.22.3 and npm 11.21.3. Only
locked production packages were installed (no install scripts or browser
downloads).

| npm tree | Packages checked | Declared licenses | No standalone LICENSE/COPYING file |
|---|---:|---|---|
| Console MCP root | 94 | 84 MIT, 7 ISC, 2 BSD-3-Clause, 1 BSD-2-Clause | None |
| Playwright worker | 71 | 65 MIT, 3 Apache-2.0, 2 ISC, 1 BSD-3-Clause | `cookie-signature@1.0.7` (MIT) |

Installed versions and license declarations matched both lockfiles. Lockfile
SHA-256 values: root `225095e4bebfc1f34d38e6e95cd34ca634eba60f7b46ca9c0e93f6c7b49421ab`;
worker `645befc558c4b661e82c037cab42ea8ceb8605ee10e5e9427ef55585590e72b3`.
The installed `cookie-signature` package includes the MIT text in
`Readme.md` rather than a standalone file. If a final artifact ships that
package, verify that its notice survives packaging; the report does not
determine licensing or compliance.

Reproduce from a disposable checkout, not a live install:

```sh
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
npm --prefix playwright-worker ci --omit=dev --ignore-scripts --no-audit --no-fund
npm ls --omit=dev --all
npm --prefix playwright-worker ls --omit=dev --all
node tool/inventory-node-notices.mjs .
node tool/inventory-node-notices.mjs playwright-worker
```

The inventory prints JSON and exits 1 for missing standalone license
files or lockfile/installed metadata mismatches. It checks filename
presence, not text sufficiency. It excludes browser binaries, OS packages,
and any final artifact contents; inspect those separately before release.
