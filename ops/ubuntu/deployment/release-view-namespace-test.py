#!/usr/bin/python3
"""Fail-closed kernel mount namespace test with scratch-only paths.

Never performs mounts in the caller namespace. An unavailable user namespace is
a blocker, not a passing or skipped security gate.
"""
import json
import subprocess
import sys

WORKER = r'''
import errno, json, os, pathlib, subprocess, tempfile, sys
assert os.readlink("/proc/self/ns/mnt") != sys.argv[1], "mount namespace not isolated"
with tempfile.TemporaryDirectory(prefix="release-view-mntns-") as tmp:
    root = pathlib.Path(tmp)
    physical, parent = root / "physical", root / "operator-owned"
    physical.mkdir()
    parent.mkdir()
    view = parent / ".releases"
    view.mkdir()
    (physical / "sentinel").write_text("sealed")
    mounted = False
    try:
        subprocess.run(["/usr/bin/mount", "--bind", str(physical), str(view)], check=True, timeout=8)
        mounted = True
        subprocess.run(["/usr/bin/mount", "-o", "remount,bind,ro,nosuid,nodev,noexec", str(view)], check=True, timeout=8)
        assert (view / "sentinel").read_text() == "sealed"
        options = subprocess.check_output(["/usr/bin/findmnt", "-n", "-o", "OPTIONS", "--target", str(view)], text=True).strip().split(",")
        assert "ro" in options and "nosuid" in options and "nodev" in options and "noexec" in options
        try:
            (view / "injection").write_text("tamper")
            raise AssertionError("read-only bind mount allowed write")
        except OSError as exc:
            if exc.errno != errno.EROFS:
                raise
        rename = "DENIED"
        try:
            moved = parent / ".releases-moved"
            view.rename(moved)
            view = moved  # Unmount actual path even on negative result.
            rename = "SUCCEEDED"
        except OSError:
            pass
        proof = {"isolatedNamespace": True, "readOnlyBindVerified": True,
                 "renameAttempt": rename, "productionRootTrusted": False}
    finally:
        if mounted:
            subprocess.run(["/usr/bin/umount", str(view)], check=True, timeout=8)
    print(json.dumps(proof))
'''


def test():
    import os
    argv = ["/usr/bin/unshare", "--user", "--map-root-user", "--mount", "--fork", "--kill-child",
            "--", sys.executable, "-I", "-c", WORKER, os.readlink("/proc/self/ns/mnt")]
    try:
        r = subprocess.run(argv, capture_output=True, text=True, timeout=45, check=False)
    except (OSError, subprocess.TimeoutExpired) as error:
        return {"status": "KERNEL_NAMESPACE_TEST_BLOCKED", "reason": type(error).__name__,
                "gatePassed": False, "productionCutoverAuthorized": False}
    if r.returncode:
        return {"status": "KERNEL_NAMESPACE_TEST_BLOCKED" if
                "Operation not permitted" in r.stderr else "KERNEL_NAMESPACE_TEST_FAILED",
                "exitCode": r.returncode, "diagnostic": r.stderr[-350:],
                "gatePassed": False, "productionCutoverAuthorized": False}
    try:
        def unique(pairs):
            result = {}
            for key, value in pairs:
                if key in result:
                    raise ValueError("duplicate proof key")
                result[key] = value
            return result
        proof = json.loads(r.stdout, object_pairs_hook=unique)
        if type(proof) is not dict or set(proof) != {"isolatedNamespace", "readOnlyBindVerified", "renameAttempt", "productionRootTrusted"}:
            proof = {}
    except (ValueError, TypeError):
        proof = {}
    passed = bool(proof.get("isolatedNamespace") is True and
                  proof.get("readOnlyBindVerified") is True and
                  proof.get("renameAttempt") == "DENIED" and
                  proof.get("productionRootTrusted") is False)
    return {"status": "ISOLATED_MOUNT_PROOF" if passed else "KERNEL_NAMESPACE_TEST_FAILED",
            "gatePassed": passed, "proof": proof, "productionCutoverAuthorized": False}


if __name__ == "__main__":
    result = test()
    print(json.dumps(result, indent=2))
    sys.exit(0 if result["gatePassed"] else 2)
