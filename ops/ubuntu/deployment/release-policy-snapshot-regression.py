#!/usr/bin/python3
"""Read-only broker policy snapshot regression (no root or runtime required)."""
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch


SOURCE = Path(__file__).with_name("release-broker.py")
spec = importlib.util.spec_from_file_location("release_broker_snapshot", SOURCE)
broker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(broker)
snapshot_reader=broker._policy_snapshot_at


class PolicySnapshotRegression(unittest.TestCase):
    def test_digest_and_authorization_share_single_read(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            path = base / "policy.json"
            path.write_text(json.dumps({
                "schemaVersion": 1, "authorizedSha": "a" * 40,
                "enabledOperations": ["prepare"]
            }))
            path.chmod(0o600)
            with patch.object(broker, "BASE", base), patch.object(broker, "POLICY", path), \
                 patch.object(broker, "_policy_snapshot_at", side_effect=lambda p, _: snapshot_reader(p, os.geteuid())):
                snapshot = broker.policy()
                expected_digest = broker.hashlib.sha256(path.read_bytes()).hexdigest()
                path.write_text(json.dumps({
                    "schemaVersion": 1, "authorizedSha": "b" * 40,
                    "enabledOperations": ["validate"]
                }))
                result = broker.authorization_denied("c" * 40, snapshot)
                self.assertEqual(result["authorization"]["policyGeneration"], expected_digest)
                self.assertEqual(result["authorization"]["authorizedSha"], "a" * 40)
                self.assertEqual(result["authorization"]["enabledOperations"], ["prepare"])
                self.assertEqual(result["requestedSha"], "c" * 40)

    def test_lease_validation(self):
        self.assertIsNone(broker.authorization_lease_failure({}, now=100))
        self.assertEqual(broker.authorization_lease_failure(
            {"authorizationLease": {"owner": "net282", "expiresAt": 100}}, now=100),
            "RELEASE_POLICY_LEASE_EXPIRED")
        self.assertEqual(broker.authorization_lease_failure(
            {"authorizationLease": {"owner": "net282", "expiresAt": True}}, now=100),
            "RELEASE_POLICY_LEASE_INVALID")
        self.assertEqual(broker.authorization_lease_failure(
            {"authorizationLease": {"owner": "net282", "expiresAt": 101}}, now=100),
            None)

    def test_v1_rejects_expired_lease_before_sha_check(self):
        config = broker.PolicySnapshot({
            "schemaVersion": 1, "authorizedSha": "a" * 40,
            "enabledOperations": ["prepare"],
            "authorizationLease": {"owner": "release", "expiresAt": 100},
        }, "f" * 64)
        with patch.object(broker, "policy", return_value=config), \
             patch.object(broker.time, "time", return_value=101):
            result = broker.handle({
                "version": 1, "operation": "prepare", "sha": "b" * 40
            })
        self.assertEqual(result["status"], "RELEASE_POLICY_LEASE_EXPIRED")
        self.assertEqual(result["authorization"]["policyGeneration"], "f" * 64)

    def test_v1_sha_denial_contains_snapshot_identity(self):
        config = broker.PolicySnapshot({
            "schemaVersion": 1, "authorizedSha": "a" * 40,
            "enabledOperations": ["prepare"]
        }, "e" * 64)
        with patch.object(broker, "policy", return_value=config):
            result = broker.handle({
                "version": 1, "operation": "prepare", "sha": "b" * 40
            })
        self.assertEqual(result["status"], "RELEASE_SHA_NOT_AUTHORIZED")
        self.assertEqual(result["authorization"]["policyGeneration"], "e" * 64)

    def test_nonfinite_lease_rejected(self):
        for expiry in (float("nan"), float("inf"), -float("inf")):
            self.assertEqual(broker.authorization_lease_failure({
                "authorizationLease": {"owner": "release", "expiresAt": expiry}
            }, now=100), "RELEASE_POLICY_LEASE_INVALID")

    def test_schema_rejected(self):
        with tempfile.TemporaryDirectory() as folder:
            base = Path(folder)
            path = base / "policy.json"
            path.write_text('{"schemaVersion": 999}')
            path.chmod(0o600)
            with patch.object(broker, "BASE", base), patch.object(broker, "POLICY", path), \
                 patch.object(broker, "_policy_snapshot_at", side_effect=lambda p, _: snapshot_reader(p, os.geteuid())):
                with self.assertRaisesRegex(RuntimeError, "POLICY_INVALID"):
                    broker.policy()


    def test_private_snapshot_custody(self):
        import os
        with tempfile.TemporaryDirectory() as folder:
            base=Path(folder);p=base/"policy.json";p.write_text('{"schemaVersion":1}');p.chmod(0o600)
            get=lambda:broker._policy_snapshot_at(p,os.geteuid())
            self.assertEqual(get()["schemaVersion"],1)
            p.chmod(0o644)
            with self.assertRaisesRegex(RuntimeError,"UNTRUSTED"):get()
            p.chmod(0o600)
            link=base/"alias";os.link(p,link)
            with self.assertRaisesRegex(RuntimeError,"UNTRUSTED"):get()
            link.unlink();p.unlink();p.symlink_to(base/"missing")
            with self.assertRaises(OSError):get()
            p.unlink();os.mkfifo(p,0o600)
            with self.assertRaisesRegex(RuntimeError,"UNTRUSTED"):get()
            p.unlink();p.write_bytes(b"x"*1048577);p.chmod(0o600)
            with self.assertRaisesRegex(RuntimeError,"SIZE_INVALID"):get()

    def test_duplicate_and_nonfinite_policy(self):
        import os
        with tempfile.TemporaryDirectory() as folder:
            p=Path(folder)/"policy";p.touch(mode=0o600)
            for raw in ('{"schemaVersion":1,"schemaVersion":1}','{"schemaVersion":1,"x":1e999}','{"schemaVersion":1,"x":NaN}'):
                p.write_text(raw)
                with self.assertRaises(ValueError):broker._policy_snapshot_at(p,os.geteuid())
            p.write_text('{"schemaVersion":true}')
            with self.assertRaisesRegex(RuntimeError,"POLICY_INVALID"):broker._policy_snapshot_at(p,os.geteuid())

    def test_ancestor_symlink_and_acl_denial(self):
        import os
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);base=root/"private";base.mkdir(mode=0o700)
            p=base/"policy";p.write_text('{"schemaVersion":1}');p.chmod(0o600)
            alias=root/"alias";alias.symlink_to(base,target_is_directory=True)
            with self.assertRaises(OSError):broker._policy_snapshot_at(alias/"policy",os.geteuid())
            # Explicit ACL positive witness is simulated; actual absence is native.
            with patch.object(broker.os,"getxattr",return_value=b"acl"):
                with self.assertRaisesRegex(RuntimeError,"EXTENDED_ACL"):broker._policy_snapshot_at(p,os.geteuid())

    def test_intermediate_ancestor_acl_and_unknown_acl_fail_closed(self):
        import errno
        with tempfile.TemporaryDirectory() as folder:
            ancestor=Path(folder)/"outer"
            base=ancestor/"inner"
            ancestor.mkdir(mode=0o700)
            base.mkdir(mode=0o700)
            p=base/"policy";p.write_text('{"schemaVersion":1}');p.chmod(0o600)
            st=ancestor.stat()
            identity=(st.st_dev,st.st_ino)
            actual=broker.os.getxattr
            visited=[]
            def inspect_acl(fd,name):
                meta=os.fstat(fd)
                ident=(meta.st_dev,meta.st_ino)
                visited.append(ident)
                if ident==identity:return b"fixture-acl"
                return actual(fd,name)
            # Actual filesystem no-ACL path is the positive control.
            self.assertEqual(broker._policy_snapshot_at(p,os.geteuid())["schemaVersion"],1)
            with patch.object(broker.os,"getxattr",side_effect=inspect_acl):
                with self.assertRaisesRegex(RuntimeError,"EXTENDED_ACL"):
                    broker._policy_snapshot_at(p,os.geteuid())
            self.assertIn(identity,visited)
            def denied_acl(fd,name):
                meta=os.fstat(fd)
                if (meta.st_dev,meta.st_ino)==identity:raise OSError(errno.EACCES,"fixture ACL unavailable")
                return actual(fd,name)
            with patch.object(broker.os,"getxattr",side_effect=denied_acl):
                with self.assertRaisesRegex(RuntimeError,"ACL_UNVERIFIED"):
                    broker._policy_snapshot_at(p,os.geteuid())

    def test_policy_replaced_after_member_open_is_denied(self):
        with tempfile.TemporaryDirectory() as folder:
            base=Path(folder);p=base/"policy";p.write_text('{"schemaVersion":1}');p.chmod(0o600)
            replacement=base/"next";replacement.write_text('{"schemaVersion":1,"changed":true}');replacement.chmod(0o600)
            actual=broker.os.open
            swapped=[]
            def swap(name,flags,*args,**kwargs):
                fd=actual(name,flags,*args,**kwargs)
                if name==p.name and kwargs.get("dir_fd") is not None and not swapped:
                    os.replace(replacement,p);swapped.append(True)
                return fd
            with patch.object(broker.os,"open",side_effect=swap):
                with self.assertRaisesRegex(RuntimeError,"UNTRUSTED|READ_DRIFT"):
                    broker._policy_snapshot_at(p,os.geteuid())
            self.assertEqual(swapped,[True])

if __name__ == "__main__":
    unittest.main()
