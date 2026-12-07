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
