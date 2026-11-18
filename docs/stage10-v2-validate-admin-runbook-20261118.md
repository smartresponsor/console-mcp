# Stage 10 — exact transaction v2 validate-only authorization (NOT APPLIED)

## Exact transaction admission
- Transaction ID: `ac6f051650b54f6bb1b37f272323788d`, state `prepared`, operation `prepare`, validated from authenticated v2 broker read-only status.
- Candidate SHA: `eb5e062023cb40341fc75b56ce26524a9a529f16`, source Git tree: `df029f570d423a11ff8465ff3a4d8e13b9614fd8`.
- Source worktree: `/home/alex/smartresponse/mcp/.worktrees/.worktrees/stage08-immutable-eb5e-20261118`.
- Rollback: `df90d4706bf3c476ddcf9ef6ba09f6be039d8fec`, 4717 verified files. Candidate: 4727 verified files.
- v2 checkpoint and deployment generation: `20261118T232650Z-cb828820075b4e83a3aee5d4a8135f73`.
- Original production PID: `715459`; rollbackRegistryFingerprint: `ae1c71fbc164d650`.
- Root-owned broker transaction record `broker-transactions/ac6f051650b54f6bb1b37f272323788d.json` is re-read and verified at both inspect and locked apply. State must remain `prepared`.
- Helper SHA256 `c96a4532113f9478e4f62f679572de41b35cd35bdd12a54936baf07dbcc26978`. Unit/adversarial fixtures and unprivileged UID rejection PASS.

## Security
- Reviewed helper installs under `/opt/console-mcp-deploy/stage10-authorize-v2-validate.py` root:root mode 0700. Never invoke user-owned helper with sudo directly.
- Root-only `--inspect` attests exact source SHA/tree/clean worktree and requires candidate to be ancestor of current `origin/master` (forward movement allowed; rewritten/diverged history fails closed), sealed candidate+rollback, registry exact checkpoint/PID/fingerprint and production bindings, exact root-owned durable v2 prepared transaction evidence, current policy CAS generation and foreign lease. Local `master` is not modified or used as an authority.
- `--apply --expected-generation` locks protected policy; fresh reattestation, CAS with root-only original-byte backup, atomic mode 0600 policy replacement, lease 1800 s, only `enabledOperations=["validate"]` (no prepare/activate/rollback).
- Active foreign lease (`stage10-v2-exact-sha-prepare`) must expire naturally; never override or bypass.
- Browser and sandbox gates run only as part of separately authorized v2 validate. Those isolated validation units may start/restart; production service must not restart.
- All commands avoid `set -e`, `set -eu`, and shell-level `exit`, preserving interactive SSH.

## Step 1 — user independent SSH admin: hash check, root install, read-only inspect
```bash
src=/home/alex/smartresponse/mcp/.worktrees/.worktrees/stage10-v2-validate-auth-20261118/ops/ubuntu/deployment/stage10-authorize-v2-validate.py
dst=/opt/console-mcp-deploy/stage10-authorize-v2-validate.py
expected=c96a4532113f9478e4f62f679572de41b35cd35bdd12a54936baf07dbcc26978
printf '%s  %s\n' "$expected" "$src" | sha256sum -c - &&
sudo install -o root -g root -m 0700 "$src" "$dst" &&
printf '%s  %s\n' "$expected" "$dst" | sudo sha256sum -c - &&
sudo /usr/bin/python3 -I "$dst" --inspect
echo "INSPECT EXIT CODE: $?"
echo 'SSH session alive'
```

Check `status=READ_ONLY`, exact `transaction.transactionId`, `transaction.state=prepared`, checkpoint, PID, hashes, `policyGeneration` and previous lease. Do not run `--apply` if foreign lease is still active.

## Step 2 — separate SSH approval after read-only inspection
Use fresh returned `policyGeneration` (never assume from prior turn):
```bash
generation=PASTE_INSPECT_POLICY_GENERATION
sudo /usr/bin/python3 -I /opt/console-mcp-deploy/stage10-authorize-v2-validate.py --apply --expected-generation "$generation"
echo "APPLY EXIT CODE: $?"
sudo /usr/bin/python3 -I /opt/console-mcp-deploy/stage10-authorize-v2-validate.py --inspect
echo "INSPECT EXIT CODE: $?"
```
Requires `V2_VALIDATE_ONLY_AUTHORIZED`, root backup, `currentOperations=["validate"]`, live owner `stage10-v2-exact-transaction-validate`, exact transaction and deployment binding.

## Step 3 — controlled v2 validation (NOT EXECUTED)
- Call `write.release.transaction.validate({transactionId:"ac6f051650b54f6bb1b37f272323788d", confirm:true})` **once** only after exact root authorization.
- Monitor `read.release.transaction.status` same ID until `validated` and positive durable `validate` evidence; on uncertain state STOP and do not duplicate.
- Recheck sealed candidate, rollback, exact checkpoint, old production PID, browser continuity, sandbox evidence and permitted operation scope.
- `activate` and `rollback` remain forbidden, with any production cutover requiring an entirely new independently approved policy.
