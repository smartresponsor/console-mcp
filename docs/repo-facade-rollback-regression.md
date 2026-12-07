# Repo Facade rollback regression

Run from the repository root on Linux with Node.js 22 or newer, npm, Git,
and Python 3.12 or newer. Do not use Python optimization (`-O`); the runner
requires assertions. Network access to the canonical Git repository and npm
is needed. Use two distinct, trusted, full Git commit IDs.

```bash
python3 tool/repo-facade-rollback-regression.py --baseline b5e465e17a066c23f6fcccb528a4212f0fc4b099 --candidate 6569e70760e9418251d04a1179d9d97628ed7c8a
```

The runner fetches the two exact Git revisions, builds from their lockfiles
and creates the restore inputs in a temporary directory. Every phase verifies
the payload manifest, starts a private Unix socket, initializes MCP, checks
the exact eight-tool catalog, and runs a read-only call against a synthetic
Git project. The phases are `baseline`, `candidate`, and `restore_baseline`. A successful
run prints a JSON receipt with `status: PASS` and evidence for each phase.
The runner deletes its temporary inputs. Retain Git pins and the test result,
not a local archive, when recording the outcome.

This checks isolated restore mechanics, not production rollback. The example
revisions share the standalone Repo implementation. The test neither changes
a service or tunnel nor replaces a release signature or production rollback
qualification. That remains in [#386](https://github.com/smartresponsor/console-mcp/issues/386).
See [Repo Facade topology](repo-facade-topology.md#evidence-boundary) and
[projection verification](repo-facade-projection-matrix.md#verification-boundary).
