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

    def test_native_crash_recovery_preserves_terminal_outcome_and_denies_replay(self):
        import multiprocessing
        import signal
        import stat
        with tempfile.TemporaryDirectory(prefix="m3-broker-crash-") as folder:
            root=Path(folder)
            runs=root/"runs";transactions=root/"transactions"
            runs.mkdir(mode=0o700);transactions.mkdir(mode=0o700)
            sha="a"*40
            def private_protected(path):
                path=Path(path)
                path.relative_to(root)
                meta=path.lstat()
                if stat.S_ISLNK(meta.st_mode) or meta.st_uid!=os.geteuid() or meta.st_mode&0o077:
                    raise RuntimeError("FIXTURE_CUSTODY")
            def persist_and_die():
                broker.record("b"*32,{"runId":"b"*32,"operation":"prepare","sha":sha,"state":"running"})
                broker.write_transaction("c"*32,{"schemaVersion":1,"transactionId":"c"*32,
                    "operation":"activate","sha":sha,"state":"activate_running","evidence":{"validate":{"ok":True}}})
                broker.write_transaction("d"*32,{"schemaVersion":1,"transactionId":"d"*32,
                    "operation":"activate","sha":sha,"state":"activated","evidence":{"activate":{
                        "ok":True,"pairedDisposition":"activated","journalPhase":"committed",
                        "authorizationAfterDispatch":{"status":"lease_expired","automaticRetryAllowed":False}}}})
                os.kill(os.getpid(),signal.SIGKILL)
            with patch.object(broker,"RUNS",runs),patch.object(broker,"TRANSACTIONS",transactions),patch.object(broker,"protected",private_protected):
                child=multiprocessing.get_context("fork").Process(target=persist_and_die)
                child.start()
                try:
                    child.join(15)
                    self.assertFalse(child.is_alive())
                    self.assertEqual(child.exitcode,-signal.SIGKILL)
                finally:
                    if child.is_alive():
                        child.kill();child.join(5)
                terminal=transactions/("d"*32+".json");before=terminal.read_bytes()
                broker.recover_interrupted()
                run=broker.read_record("b"*32)["run"]
                tx=broker.read_transaction("c"*32)["transaction"]
                self.assertEqual(run["state"],"interrupted")
                self.assertEqual(run["result"]["status"],"RELEASE_OPERATION_INTERRUPTED_REVIEW_REQUIRED")
                self.assertEqual(tx["state"],"review_required")
                self.assertEqual(tx["operation"],"activate")
                self.assertEqual(tx["evidence"],{"validate":{"ok":True}})
                self.assertEqual(terminal.read_bytes(),before)
                config=broker.PolicySnapshot({"schemaVersion":1,"authorizedSha":sha,"enabledOperations":["activate","rollback"]},"f"*64)
                with patch.object(broker,"policy",return_value=config),patch.object(broker,"execute_operation") as execute:
                    for op in ("activate","rollback"):
                        denial=broker.handle_transaction({"version":2,"operation":op,"transactionId":"c"*32,"confirmed":True})
                        self.assertEqual(denial["status"],"RELEASE_TRANSACTION_PHASE_MISMATCH")
                    execute.assert_not_called()
                before_recovered=(transactions/("c"*32+".json")).read_bytes()
                broker.recover_interrupted()
                self.assertEqual((transactions/("c"*32+".json")).read_bytes(),before_recovered)
                self.assertEqual(terminal.read_bytes(),before)

    def test_real_cas_same_owner_renewal_observation_not_reauthorization(self):
        import time
        spec = importlib.util.spec_from_file_location("m3_fixture_cas", SOURCE.with_name("release-policy-cas.py"))
        cas = importlib.util.module_from_spec(spec);spec.loader.exec_module(cas)
        with tempfile.TemporaryDirectory(prefix="m3-renewal-") as folder:
            path=Path(folder)/"policy";lock=Path(folder)/"lock"
            sha="a"*40;now=time.time()
            desired={"schemaVersion":1,"authorizedSha":sha,"enabledOperations":["prepare"]}
            initial=dict(desired,authorizationLease={"owner":"fixture","expiresAt":now+120})
            path.write_text(json.dumps(initial));path.chmod(0o600)
            uid=os.geteuid()
            reader=lambda:broker._policy_snapshot_at(path,uid)
            accepted=reader()
            with patch.object(broker,"policy",side_effect=reader):
                self.assertIsNone(broker.dispatch_policy_failure(accepted,"prepare",sha))
                result=cas._replace_if_generation_for_test(path,lock,accepted.generation,"fixture",300,desired,now=now+1,trusted_uid=uid)
                latest=reader()
                self.assertEqual(result["generation"],latest.generation)
                self.assertNotEqual(accepted.generation,latest.generation)
                self.assertEqual(broker.dispatch_policy_failure(accepted,"prepare",sha),"RELEASE_DISPATCH_POLICY_SUPERSEDED")
                observed=broker.observe_post_dispatch_authorization(accepted,"prepare",sha)
                self.assertEqual(observed["status"],"same_owner_renewal_observed")
                self.assertFalse(observed["continuousAuthorizationVerified"])
                self.assertFalse(observed["automaticRetryAllowed"])
                self.assertIsNone(broker.dispatch_policy_failure(latest,"prepare",sha))
                with self.assertRaises(cas.PolicyConflict):
                    cas._replace_if_generation_for_test(path,lock,accepted.generation,"fixture",300,desired,now=now+2,trusted_uid=uid)
                self.assertEqual(reader().generation,latest.generation)

if __name__ == "__main__":
    unittest.main()
