#!/usr/bin/python3
"""Unprivileged fixture verification only; NEVER points at production policy."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import tempfile

src = Path(__file__).resolve().parents[1] / "ops/ubuntu/deployment/stage10-authorize-v2-validate.py"
spec = importlib.util.spec_from_file_location("stage10_v2_validate_policy", src)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)


def policy_data(path, value):
    raw = (json.dumps(value, sort_keys=True) + "\n").encode()
    path.write_bytes(raw)
    path.chmod(0o600)
    return hashlib.sha256(raw).hexdigest()


with tempfile.TemporaryDirectory(prefix="stage08-policy-fixture-") as tmp:
    root = Path(tmp)
    root.chmod(0o700)
    policy = root / "broker-policy.json"
    lock = root / "broker.lock"
    original = {"schemaVersion": 1,
                "authorizedSha": "a" * 40,
                "sourcePath": "/older/release",
                "enabledOperations": ["prepare", "validate", "activate", "rollback"]}
    generation = policy_data(policy, original)
    verifier_calls = []
    evidence = mod.authorize(policy, lock, generation, uid=os.getuid(), now=1800000000,
                             verify_binding=lambda: verifier_calls.append(True))
    assert verifier_calls == [True]
    updated = json.loads(policy.read_text())
    assert evidence["status"] == "V2_VALIDATE_ONLY_AUTHORIZED"
    assert updated["authorizedSha"] == mod.SHA
    assert updated["sourcePath"] == str(mod.SOURCE)
    assert updated["enabledOperations"] == ["validate"]
    assert updated["authorizationLease"]["owner"] == mod.LEASE_OWNER
    assert evidence["expiresAt"] == 1800001800
    assert Path(evidence["backup"]).read_bytes() == (json.dumps(original, sort_keys=True) + "\n").encode()
    assert (Path(evidence["backup"]).stat().st_mode & 0o777) == 0o600
    assert (policy.stat().st_mode & 0o777) == 0o600
    try:
        mod.authorize(policy, lock, generation, uid=os.getuid(), now=1800000001)
        raise AssertionError("stale CAS unexpectedly authorized")
    except RuntimeError as exc:
        assert "POLICY_GENERATION_CONFLICT" in str(exc)
    # Binding check must fail before backup and mutation within the CAS lock.
    normal = policy_data(policy, {"schemaVersion": 1, "authorizedSha": "d" * 40})
    before_backups = set(root.glob("*.bak"))
    def reject_binding():
        raise RuntimeError("DEPLOYMENT_BINDING_MISMATCH")
    try:
        mod.authorize(policy, lock, normal, uid=os.getuid(), now=1800000001,
                      verify_binding=reject_binding)
        raise AssertionError("invalid deployment binding authorized")
    except RuntimeError as exc:
        assert "DEPLOYMENT_BINDING_MISMATCH" in str(exc)
    assert set(root.glob("*.bak")) == before_backups
    assert json.loads(policy.read_text())["authorizedSha"] == "d" * 40
    other = {"schemaVersion": 1, "authorizedSha": "c" * 40,
             "authorizationLease": {"owner": "someone-else", "expiresAt": 1800000300}}
    other_gen = policy_data(policy, other)
    try:
        mod.authorize(policy, lock, other_gen, uid=os.getuid(), now=1800000002)
        raise AssertionError("foreign lease unexpectedly authorized")
    except RuntimeError as exc:
        assert "ACTIVE_FOREIGN_LEASE" in str(exc)
    invalid_lease = {"schemaVersion": 1, "authorizedSha": "c" * 40,
                     "authorizationLease": {"owner": "other", "expiresAt": float("nan")}}
    invalid_gen = policy_data(policy, invalid_lease)
    try:
        mod.authorize(policy, lock, invalid_gen, uid=os.getuid(), now=1800000002)
        raise AssertionError("NaN lease unexpectedly authorized")
    except RuntimeError as exc:
        assert "OLD_LEASE_INVALID" in str(exc)
    policy.unlink()
    policy.symlink_to(root / "nonexistent")
    try:
        mod.authorize(policy, lock, "a" * 64, uid=os.getuid(), now=1800000002)
        raise AssertionError("symlink policy unexpectedly authorized")
    except (OSError, RuntimeError):
        pass
    policy.unlink()
    gen = policy_data(policy, {"schemaVersion": 1, "extraPrivilege": "unknown"})
    try:
        mod.authorize(policy, lock, gen, uid=os.getuid(), now=1800000002)
        raise AssertionError("unknown policy schema unexpectedly authorized")
    except RuntimeError as exc:
        assert "POLICY_SCHEMA_INVALID" in str(exc)

print(json.dumps({"status": "STAGE10_V2_VALIDATE_FIXTURE_PASS",
                  "checks": ["atomic-locked-CAS", "original-byte-backup",
                             "backup-mode-0600", "validate-only", "fixed-sha-source",
                             "lease", "stale-generation-denial", "foreign-lease-denial",
                             "symlink-denial", "unknown-key-denial", "binding-denial-before-CAS", "nonfinite-lease-denial"]}))

# Root-owned transaction reader tested in an unprivileged isolated fixture:
# swap only the owner checking abstraction, never the transaction predicates.
original_base = mod.BASE
original_require_dir = mod.require_dir
original_open_trusted = mod.open_trusted
try:
    with tempfile.TemporaryDirectory(prefix="stage10-v2-transaction-evidence-") as tmp:
        root = Path(tmp)
        root.chmod(0o700)
        directory = root / "broker-transactions"
        directory.mkdir(mode=0o700)
        mod.BASE = root
        mod.require_dir = lambda path: original_require_dir(path, uid=os.getuid())
        mod.open_trusted = lambda path: original_open_trusted(path, uid=os.getuid())
        target = directory / (mod.TRANSACTION_ID + ".json")
        expected = dict(candidate=mod.SHA, sourceSHA=mod.SHA,
                        deploymentGeneration=mod.CHECKPOINT, rollbackCheckpoint=mod.CHECKPOINT,
                        rollbackIdentity=mod.ROLLBACK, oldPid=mod.EXPECTED_OLD_PID,
                        rollbackRegistryFingerprint=mod.ROLLBACK_FINGERPRINT)
        proof = dict(ok=True, exitCode=0, status="RELEASE_CONTROLLER_COMPLETED",
                     output=json.dumps(dict(prepared=True, sourceSHA=mod.SHA, rollback=mod.ROLLBACK,
                         checkpoint=mod.CHECKPOINT, productionRestarted=False)))
        payload = dict(schemaVersion=1, transactionId=mod.TRANSACTION_ID,
                       sha=mod.SHA, state="prepared", operation="prepare",
                       deploymentBinding=expected, evidence={"prepare": proof})
        def write_tx(value):
            target.write_text(json.dumps(value, sort_keys=True))
            target.chmod(0o600)
        write_tx(payload)
        assert mod.transaction_attestation()["prepareEvidence"] == "PASS"
        variants = [
            {"transactionId": "a" * 32},
            {"sha": "b" * 40},
            {"state": "validated"},
            {"operation": "activate"},
            {"deploymentBinding": {**expected, "rollbackCheckpoint": "tampered"}},
            {"evidence": {"prepare": {**proof, "ok": False}}},
            {"evidence": {"prepare": {**proof, "output": json.dumps(
                dict(prepared=True, sourceSHA=mod.SHA, rollback=mod.ROLLBACK,
                     checkpoint="wrong", productionRestarted=False))}}},
        ]
        for fields in variants:
            write_tx({**payload, **fields})
            try:
                mod.transaction_attestation()
                raise AssertionError("bad transaction accepted")
            except RuntimeError as exc:
                assert "EVIDENCE_INVALID" in str(exc) or "OUTPUT_MISMATCH" in str(exc)
        write_tx(payload)
        target.chmod(0o644)
        try:
            mod.transaction_attestation()
            raise AssertionError("insecure transaction permissions accepted")
        except RuntimeError as exc:
            assert "UNTRUSTED_POLICY_FILE" in str(exc)
        target.chmod(0o600)
        target.unlink()
        target.symlink_to(directory / "outside")
        try:
            mod.transaction_attestation()
            raise AssertionError("symlink transaction accepted")
        except (OSError, RuntimeError):
            pass
    print("STAGE10_V2_TRANSACTION_ADVERSARIAL_PASS")
finally:
    mod.BASE = original_base
    mod.require_dir = original_require_dir
    mod.open_trusted = original_open_trusted

# Regression: moving origin/master must not break a pinned, clean release,
# but unrelated/rewritten history or a changed source SHA must fail closed.
old_git = mod.git
old_source = mod.SOURCE
try:
    mod.SOURCE = Path("/home/alex/smartresponse/mcp/.worktrees/.worktrees/stage08-immutable-eb5e-20261118")
    def ancestry_git(*args):
        key = tuple(args)
        if key == ("rev-parse", "HEAD"): return mod.SHA
        if key == ("rev-parse", "HEAD^{tree}"): return mod.TREE
        if key == ("rev-parse", "--verify", "refs/remotes/origin/master"): return "a" * 40
        if key == ("merge-base", "--is-ancestor", mod.SHA, "a" * 40): return ""
        if key == ("status", "--porcelain=v1", "--untracked-files=normal"): return ""
        raise AssertionError("unexpected git args: " + repr(key))
    mod.git = ancestry_git
    assert mod.source_attestation()["sha"] == mod.SHA
    def diverged_git(*args):
        if args[0] == "merge-base":
            raise RuntimeError("GIT_PROVENANCE_FAILED:merge-base --is-ancestor")
        return ancestry_git(*args)
    mod.git = diverged_git
    try:
        mod.source_attestation()
        raise AssertionError("diverged origin master was accepted")
    except RuntimeError as exc:
        assert "GIT_PROVENANCE_FAILED" in str(exc)
    def changed_git(*args):
        if args == ("rev-parse", "HEAD"): return "b" * 40
        return ancestry_git(*args)
    mod.git = changed_git
    try:
        mod.source_attestation()
        raise AssertionError("changed checkout SHA was accepted")
    except RuntimeError as exc:
        assert "SOURCE_SHA_MISMATCH" in str(exc)
    print("MOVING_REMOTE_MASTER_ANCESTRY_ADVERSARIAL_PASS")
finally:
    mod.git = old_git
    mod.SOURCE = old_source
