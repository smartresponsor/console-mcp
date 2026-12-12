# Contributing to Console MCP

This guide covers reviewable changes to the Console MCP repository. It is not a
production deployment guide, a promise of support, or a grant of reuse rights.

## Set up an isolated checkout

Use Git, Node.js 22 (the major used by the Ubuntu parity workflow), and npm.
Create a topic branch from the intended base in a separate checkout or
worktree. Do not develop in a deployed checkout or on `master`. Record
`git rev-parse HEAD` before changing files so reviewers can reproduce your base.

From the repository root:

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
```

The commands above install the locked dependencies without lifecycle scripts and
check or compile TypeScript. They do not start the MCP server. This is a minimal
setup for source checks, not a browser or platform-integration setup.

## Clean-room source checks

In a disposable checkout, an operator can check the documentation and admission
manifest with Node and npm and a compatible sibling Infrastructure checkout (or `MCP_INFRASTRUCTURE_ROOT`), before installing any npm packages:

```sh
node tool/public-doc-drift-check.mjs
npm run admission:check
```

The admission check uses Infrastructure's authoritative projection; the documentation check does not require Infrastructure. These two checks do not need a Browsing checkout, a configured connector,
operator credentials, or a listening service. After the locked install above,
the source build and synthetic regression below can be checked separately.
Record the checked-out commit, OS, Node version, and which commands passed,
failed, or were not run. A source pass is not a deployment acceptance result.

Run the full `npm run schema:validate` separately if your change needs it. The
admission diff check reports `ADMISSION_DIFF_SKIPPED_NO_UPSTREAM` if the branch
has no tracking upstream. The Web domain bridge regression requires definitions
from a compatible Browsing checkout; use the pinned integration sources for
that check rather than pointing at a live worker. Do not report either a skip
or a missing integration prerequisite as a pass.

## Verify the change

For a documentation-only patch, run `git diff --check` and verify that local
links resolve and that examples match the checked-in entry points. For a
TypeScript change, run the typecheck, build, and the regression relevant to the
changed behavior. For example, after building, the following runs the exact
chat-target regression with synthetic data:

```sh
npm run test:m3-exact-rebind
```

See [package.json](package.json) for the script definitions and the
[Ubuntu parity workflow](.github/workflows/ubuntu-runtime-parity.yml) for its
platform checks. Some suites require PowerShell, a browser, or configured
services. Do not run live smoke or deployment commands just to validate a patch.
If a platform or integration check was not run, say so explicitly.

## Prepare for review

- Read [AGENTS.md](AGENTS.md) before editing. Keep the diff scoped to one change;
  do not include generated output, credentials, or private operational evidence.
- In the pull request, link the issue and include the base SHA, commands run,
  their results, and anything not verified. Use a reviewed topic branch rather
  than pushing directly to `master`.
- Review is not deployment approval. Do not restart, deploy, or change live
  connector configuration as part of contribution checks. For transport or
  service changes, consult the [runtime port contract](docs/runtime-port-authority.md).
