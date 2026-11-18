# Stage 10 — transaction v2 PREPARE ONLY (not authorized/applied yet)

## Exact protected binding
- Candidate SHA `eb5e062023cb40341fc75b56ce26524a9a529f16`, source Git tree `df029f570d423a11ff8465ff3a4d8e13b9614fd8`.
- Immutable clean source `/home/alex/smartresponse/mcp/.worktrees/.worktrees/stage08-immutable-eb5e-20261118`.
- Existing protected rollback SHA `df90d4706bf3c476ddcf9ef6ba09f6be039d8fec`.
- Existing checkpoint `20261118T220646Z-bde7303509364deaacbf1ed94d5c793e`, incumbent PID 715459.
- Prepared v1 runID and validated v1 runID are NOT transaction v2 IDs.
- Admin helper `ops/ubuntu/deployment/stage10-authorize-v2-prepare.py`, SHA256 `f7b51bfb9193e9358ed756ad02193b050547491a57bf6e5b2e7bf5e59679c75d`.
- Local unprivileged syntax and adversarial CAS fixtures PASS; privileged root policy not modified.

## Security contract
- Separate authenticated admin SSH session only. Never run mutable checkout Python as root; install a reviewed immutable-hash copy root:root mode 0700 first.
- `--inspect`: exact SHA/tree/worktree provenance, root protected registry candidate/rollback/checkpoint/PID, installed deploy verifier checks all sealed candidate/rollback file hashes, systemd current PID and loaded version, policy generation and lease.
- `--apply --expected-generation`: CAS under protected lock, original-byte backup root mode 0600, no inherited operations; sets only `enabledOperations=["prepare"]`, `authorizedSha` exact, trusted `sourcePath` exact, lease owner `stage10-v2-exact-sha-prepare`, TTL 1800 seconds.
- If old Stage09 validate lease is still active, helper fails with `ACTIVE_FOREIGN_LEASE`. DO NOT bypass it; inspect again after expiry.
- Never enable `validate`, `activate` or `rollback` in this step. No production activation, restart, tunnel or master mutation.
- Transaction v2 `prepare` is a mutation of *protected checkpoint/registry* but not production service. It may supersede the Stage08 checkpoint. This is a separately reviewed and approved action after the policy step.

## Step 1 — SSH root-installed helper and read-only inspection (no set -e, to preserve SSH terminal)
```bash
src=/home/alex/smartresponse/mcp/.worktrees/.worktrees/stage10-v2-prepare-auth-20261118/ops/ubuntu/deployment/stage10-authorize-v2-prepare.py
dst=/opt/console-mcp-deploy/stage10-authorize-v2-prepare.py
expected=f7b51bfb9193e9358ed756ad02193b050547491a57bf6e5b2e7bf5e59679c75d
printf '%s  %s\n' "$expected" "$src" | sha256sum -c -
# STOP if hash mismatch; independently review helper source before privileged installation.
sudo install -o root -g root -m 0700 "$src" "$dst"
printf '%s  %s\n' "$expected" "$dst" | sudo sha256sum -c -
sudo /usr/bin/python3 -I "$dst" --inspect
echo "INSPECT EXIT CODE: $?"
echo 'SSH session alive'
```

## Step 2 — separately approved CAS policy mutation (not performed here)
Use the exact fresh 64-character `policyGeneration` returned by the most recent `--inspect`. Never guess, copy stale value or blindly retry:
```bash
generation=PASTE_EXACT_GENERATION_FROM_INSPECT
sudo /usr/bin/python3 -I /opt/console-mcp-deploy/stage10-authorize-v2-prepare.py --apply --expected-generation "$generation"
echo "APPLY EXIT CODE: $?"
sudo /usr/bin/python3 -I /opt/console-mcp-deploy/stage10-authorize-v2-prepare.py --inspect
echo "INSPECT EXIT CODE: $?"
```

Success contract: `V2_PREPARE_ONLY_AUTHORIZED`, original byte backup, policy `enabledOperations=["prepare"]`, live lease, exact source/binding. STOP on any exception.

## Step 3 — broker v2 prepare (separately approved, not executed yet)
- Invoke `write.release.transaction.prepare({sha:"eb5e062023cb40341fc75b56ce26524a9a529f16", confirm:true})` exactly once.
- Capture returned root-generated transaction ID; monitor via `read.release.transaction.status` until terminal `prepared` with positive `prepare` evidence.
- Recheck candidate, rollback, **new checkpoint**, PID and sealed file hashes. A failure or unknown state means STOP; do not duplicate request.
- Next validate must use exact new v2 transaction ID and fresh admin validate-only policy CAS authorization bound to the NEW checkpoint.
- Do not activate, rollback or restart production in this phase.
