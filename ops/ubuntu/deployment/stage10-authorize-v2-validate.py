#!/usr/bin/python3
"""Stage 10 exact-transaction v2 validate-only authorization. Install as root-owned reviewed code.

Only an independently authenticated root administrator may run --apply.
This tool NEVER invokes prepare, seal, validate, activate, rollback or systemctl.
"""
import argparse
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import re
import stat
import runpy
import subprocess
import tempfile
import time

SHA = "eb5e062023cb40341fc75b56ce26524a9a529f16"
TREE = "df029f570d423a11ff8465ff3a4d8e13b9614fd8"
SOURCE = Path("/home/alex/smartresponse/mcp/.worktrees/.worktrees/stage08-immutable-eb5e-20261118")
ROLLBACK = "df90d4706bf3c476ddcf9ef6ba09f6be039d8fec"
CHECKPOINT = "20261118T232650Z-cb828820075b4e83a3aee5d4a8135f73"
EXPECTED_OLD_PID = 715459
BASE = Path("/opt/console-mcp-deploy")
POLICY = BASE / "broker-policy.json"
LOCK = BASE / "broker.lock"
ALLOWED_KEYS = frozenset(("schemaVersion", "authorizedSha", "sourcePath", "enabledOperations", "authorizationLease"))
LEASE_OWNER = "stage10-v2-exact-transaction-validate"
LEASE_SECONDS = 1800
TRANSACTION_ID = "ac6f051650b54f6bb1b37f272323788d"
ROLLBACK_FINGERPRINT = "ae1c71fbc164d650"


def require_dir(path, uid=0):
    st = path.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid != uid or (st.st_mode & 0o022):
        raise RuntimeError("UNTRUSTED_DIRECTORY:" + str(path))


def open_trusted(path, uid=0):
    fd = os.open(path, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    st = os.fstat(fd)
    named = path.lstat()
    if (not stat.S_ISREG(st.st_mode) or st.st_uid != uid or
            st.st_mode & 0o077 or (st.st_dev, st.st_ino) != (named.st_dev, named.st_ino)):
        os.close(fd)
        raise RuntimeError("UNTRUSTED_POLICY_FILE")
    return fd


def git(*args):
    command = ["/usr/bin/git", "-c", "safe.directory=" + str(SOURCE), "-C", str(SOURCE), *args]
    p = subprocess.run(command, capture_output=True, text=True, timeout=20,
                       env={"PATH": "/usr/bin:/bin", "HOME": "/nonexistent", "GIT_OPTIONAL_LOCKS": "0"})
    if p.returncode:
        raise RuntimeError("GIT_PROVENANCE_FAILED:" + " ".join(args))
    return p.stdout.strip()


def source_attestation():
    if SOURCE.is_symlink() or SOURCE.resolve(strict=True) != SOURCE:
        raise RuntimeError("SOURCE_PATH_UNTRUSTED")
    st = SOURCE.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid == 0 or (st.st_mode & 0o002):
        raise RuntimeError("SOURCE_OWNERSHIP_INVALID")
    if git("rev-parse", "HEAD") != SHA:
        raise RuntimeError("SOURCE_SHA_MISMATCH")
    if git("rev-parse", "HEAD^{tree}") != TREE:
        raise RuntimeError("SOURCE_TREE_MISMATCH")
    # Moving origin/master may advance after sealing. The exact checkout SHA and
    # tree above stay pinned; reject missing, rewritten or diverged remote ancestry.
    origin = git("rev-parse", "--verify", "refs/remotes/origin/master")
    if re.fullmatch(r"[0-9a-f]{40}", origin) is None:
        raise RuntimeError("REMOTE_MASTER_REF_INVALID")
    if git("merge-base", "--is-ancestor", SHA, origin) != "":
        raise RuntimeError("REMOTE_MASTER_ANCESTRY_INVALID")
    if git("status", "--porcelain=v1", "--untracked-files=normal"):
        raise RuntimeError("SOURCE_NOT_CLEAN")
    return {"sha": SHA, "tree": TREE, "source": str(SOURCE)}



def release_attestation():
    """Read-only exact protected deployment binding, hashes and running incumbent."""
    require_dir(BASE)
    registry = BASE / "registry.json"
    fd = os.open(registry, os.O_RDONLY | os.O_CLOEXEC | os.O_NOFOLLOW)
    try:
        st = os.fstat(fd)
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or st.st_mode & 0o022:
            raise RuntimeError("REGISTRY_UNTRUSTED")
        with os.fdopen(fd, "rb", closefd=False) as handle:
            reg = json.loads(handle.read(65537))
    finally:
        os.close(fd)
    if (not isinstance(reg, dict) or reg.get("schemaVersion") != 2 or
        reg.get("candidate") != SHA or reg.get("sourceSHA") != SHA or
        reg.get("rollback") != ROLLBACK or reg.get("checkpoint") != CHECKPOINT or
        reg.get("oldPid") != EXPECTED_OLD_PID or
        reg.get("rollbackRegistryFingerprint") != ROLLBACK_FINGERPRINT):
        raise RuntimeError("DEPLOYMENT_BINDING_MISMATCH")
    cp = BASE / "checkpoints" / CHECKPOINT
    require_dir(cp)
    for name in ("sandbox-result.json", "rollback-sandbox-result.json"):
        path = BASE / name
        st = path.lstat()
        if not stat.S_ISREG(st.st_mode) or st.st_uid != 0 or (st.st_mode & 0o022):
            raise RuntimeError("UNTRUSTED_SANDBOX_EVIDENCE")
    verifier = BASE / "deploy.py"
    vst = verifier.lstat()
    if not stat.S_ISREG(vst.st_mode) or vst.st_uid != 0 or (vst.st_mode & 0o022):
        raise RuntimeError("INSTALLED_VERIFIER_UNTRUSTED")
    verify = runpy.run_path(str(verifier), run_name="stage10_v2_readonly_verify")["verify"]
    candidates = {}
    for key, full_sha in (("candidate", SHA), ("rollback", ROLLBACK)):
        manifest = verify(BASE / "releases" / full_sha)
        if manifest.get("sourceCommit") != full_sha or not manifest.get("files"):
            raise RuntimeError("SEALED_RELEASE_MISMATCH")
        candidates[key] = {"sha": full_sha, "files": len(manifest["files"])}
    status = subprocess.run(["/usr/bin/systemctl", "show", "console-mcp.service",
            "-p", "MainPID", "-p", "ActiveState", "-p", "BindReadOnlyPaths"],
            capture_output=True, text=True, timeout=12, check=True)
    values = dict(line.split("=",1) for line in status.stdout.splitlines() if "=" in line)
    if values.get("MainPID") != str(EXPECTED_OLD_PID) or values.get("ActiveState") != "active":
        raise RuntimeError("INCUMBENT_RUNTIME_DRIFT")
    live_dist = "/home/alex/smartresponse/mcp/console-mcp/dist"
    bound = [entry.split(":")[0] for entry in values.get("BindReadOnlyPaths","").split()
             if len(entry.split(":")) > 1 and entry.split(":")[1] == live_dist]
    if len(bound) != 1 or Path(bound[0]).parent.name != ROLLBACK:
        raise RuntimeError("INCUMBENT_MOUNT_DRIFT")
    return {"candidate": candidates["candidate"], "rollback": candidates["rollback"],
            "checkpoint": CHECKPOINT, "oldPid": EXPECTED_OLD_PID}



def transaction_attestation():
    """Root-owned durable v2 transaction evidence; exact ID and generation."""
    directory = BASE / "broker-transactions"
    require_dir(directory)
    target = directory / (TRANSACTION_ID + ".json")
    fd = open_trusted(target)
    with os.fdopen(fd, "rb") as stream:
        raw = stream.read(65537)
    if len(raw) > 65536:
        raise RuntimeError("TRANSACTION_TOO_LARGE")
    tx = json.loads(raw, parse_constant=lambda _: (_ for _ in ()).throw(ValueError("INVALID_JSON_CONSTANT")))
    expected = {
        "candidate": SHA,
        "sourceSHA": SHA,
        "deploymentGeneration": CHECKPOINT,
        "rollbackCheckpoint": CHECKPOINT,
        "rollbackIdentity": ROLLBACK,
        "oldPid": EXPECTED_OLD_PID,
        "rollbackRegistryFingerprint": ROLLBACK_FINGERPRINT,
    }
    ev = tx.get("evidence") if isinstance(tx, dict) else None
    prepared = ev.get("prepare") if isinstance(ev, dict) else None
    if (not isinstance(tx, dict) or tx.get("schemaVersion") != 1
            or tx.get("transactionId") != TRANSACTION_ID or tx.get("sha") != SHA
            or tx.get("state") != "prepared" or tx.get("operation") != "prepare"
            or tx.get("deploymentBinding") != expected
            or not isinstance(prepared, dict) or prepared.get("ok") is not True
            or prepared.get("exitCode") != 0 or prepared.get("status") != "RELEASE_CONTROLLER_COMPLETED"):
        raise RuntimeError("EXACT_TRANSACTION_PREPARE_EVIDENCE_INVALID")
    output = prepared.get("output")
    if not isinstance(output, str):
        raise RuntimeError("TRANSACTION_PREPARE_OUTPUT_MISSING")
    record = json.loads(output, parse_constant=lambda _: (_ for _ in ()).throw(ValueError("INVALID_JSON_CONSTANT")))
    if (not isinstance(record, dict) or record.get("prepared") is not True
            or record.get("sourceSHA") != SHA or record.get("rollback") != ROLLBACK
            or record.get("checkpoint") != CHECKPOINT or record.get("productionRestarted") is not False):
        raise RuntimeError("TRANSACTION_PREPARE_OUTPUT_MISMATCH")
    return {"transactionId": TRANSACTION_ID, "state": "prepared",
            "deploymentBinding": expected, "prepareEvidence": "PASS"}

def inspect_policy():
    require_dir(BASE)
    fd = open_trusted(POLICY)
    with os.fdopen(fd, "rb") as f:
        data = f.read(65537)
    if len(data) > 65536:
        raise RuntimeError("POLICY_TOO_LARGE")
    decoded = json.loads(data)
    if not isinstance(decoded, dict) or decoded.get("schemaVersion") != 1:
        raise RuntimeError("POLICY_SCHEMA_INVALID")
    if set(decoded) - ALLOWED_KEYS:
        raise RuntimeError("POLICY_UNKNOWN_KEYS")
    return data, decoded, hashlib.sha256(data).hexdigest()


def proposed(current, now):
    old_lease = current.get("authorizationLease")
    if old_lease is not None:
        if (not isinstance(old_lease, dict) or
            not isinstance(old_lease.get("owner"), str) or
            type(old_lease.get("expiresAt")) not in (int, float) or
            not math.isfinite(old_lease["expiresAt"])):
            raise RuntimeError("OLD_LEASE_INVALID")
        if old_lease["expiresAt"] > now and old_lease["owner"] != LEASE_OWNER:
            raise RuntimeError("ACTIVE_FOREIGN_LEASE")
    # No privilege inheritance: never copy old enabledOperations.
    return {
        "schemaVersion": 1,
        "authorizedSha": SHA,
        "sourcePath": str(SOURCE),
        "enabledOperations": ["validate"],
        "authorizationLease": {"owner": LEASE_OWNER, "expiresAt": now + LEASE_SECONDS},
    }


def authorize(policy, lock, expected, *, uid=0, now=None, verify_binding=None):
    if not re.fullmatch("[0-9a-f]{64}", expected):
        raise RuntimeError("EXPECTED_GENERATION_INVALID")
    now = time.time() if now is None else now
    require_dir(policy.parent, uid)
    require_dir(lock.parent, uid)
    lockfd = os.open(lock, os.O_RDWR | os.O_CREAT | os.O_CLOEXEC | os.O_NOFOLLOW, 0o600)
    try:
        lst = os.fstat(lockfd)
        named = lock.lstat()
        if (not stat.S_ISREG(lst.st_mode) or lst.st_uid != uid or lst.st_mode & 0o077 or
            (lst.st_dev, lst.st_ino) != (named.st_dev, named.st_ino)):
            raise RuntimeError("LOCK_PATH_UNTRUSTED")
        fcntl.flock(lockfd, fcntl.LOCK_EX)
        # Compare and backup must be inside the same locked critical section.
        fd = open_trusted(policy, uid)
        with os.fdopen(fd, "rb") as h:
            raw = h.read(65537)
        if len(raw) > 65536 or hashlib.sha256(raw).hexdigest() != expected:
            raise RuntimeError("POLICY_GENERATION_CONFLICT")
        current = json.loads(raw)
        if (not isinstance(current, dict) or current.get("schemaVersion") != 1 or
            set(current) - ALLOWED_KEYS):
            raise RuntimeError("POLICY_SCHEMA_INVALID")
        if verify_binding is not None:
            verify_binding()
        updated = proposed(current, now)
        encoded = (json.dumps(updated, sort_keys=True, indent=2) + "\n").encode()
        stamp = time.strftime("%Y%m%dT%H%M%SZ", time.gmtime(now))
        backup = policy.parent / ("broker-policy.stage10-v2validate." + stamp + "." + expected[:12] + ".bak")
        bfd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC | os.O_NOFOLLOW, 0o600)
        try:
            with os.fdopen(bfd, "wb") as b:
                b.write(raw)
                b.flush()
                os.fsync(b.fileno())
        except BaseException:
            try:
                backup.unlink()
            except OSError:
                pass
            raise
        tempfd, tmp = tempfile.mkstemp(prefix=".stage10-v2validate-policy-", dir=policy.parent)
        try:
            os.fchmod(tempfd, 0o600)
            with os.fdopen(tempfd, "wb") as t:
                t.write(encoded)
                t.flush()
                os.fsync(t.fileno())
            # No late source or policy changes between original preflight and CAS.
            currentfd = open_trusted(policy, uid)
            with os.fdopen(currentfd, "rb") as h:
                if hashlib.sha256(h.read()).hexdigest() != expected:
                    raise RuntimeError("POLICY_GENERATION_CONFLICT")
            os.replace(tmp, policy)
            dirfd = os.open(policy.parent, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
            try:
                os.fsync(dirfd)
            finally:
                os.close(dirfd)
        finally:
            if os.path.exists(tmp):
                os.unlink(tmp)
        return {"status": "V2_VALIDATE_ONLY_AUTHORIZED",
                "generation": hashlib.sha256(encoded).hexdigest(),
                "backup": str(backup), "expiresAt": updated["authorizationLease"]["expiresAt"]}
    finally:
        os.close(lockfd)


def main():
    parser = argparse.ArgumentParser()
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--inspect", action="store_true")
    action.add_argument("--apply", action="store_true")
    parser.add_argument("--expected-generation", default="")
    args = parser.parse_args()
    if os.geteuid() != 0:
        raise SystemExit("ADMIN_ROOT_SESSION_REQUIRED")
    attestation = source_attestation()
    binding = release_attestation()
    transaction = transaction_attestation()
    raw, current, generation = inspect_policy()
    if args.inspect:
        print(json.dumps({"status": "READ_ONLY", "source": attestation, "binding": binding, "transaction": transaction,
                          "policyGeneration": generation,
                          "currentAuthorizedSha": current.get("authorizedSha"),
                          "currentOperations": current.get("enabledOperations", []),
                          "currentSourcePath": current.get("sourcePath"),
                          "lease": current.get("authorizationLease")}, sort_keys=True))
        return
    if not args.expected_generation:
        raise SystemExit("EXPLICIT_POLICY_GENERATION_REQUIRED")
    if generation != args.expected_generation:
        raise SystemExit("POLICY_GENERATION_CONFLICT")
    # Reattest immediately before the locked policy mutation.
    source_attestation()
    receipt = authorize(POLICY, LOCK, args.expected_generation,
                        verify_binding=lambda: (source_attestation(), release_attestation(), transaction_attestation()))
    print(json.dumps(receipt, sort_keys=True))


if __name__ == "__main__":
    main()
