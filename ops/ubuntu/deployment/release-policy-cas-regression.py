#!/usr/bin/python3
"""Regression coverage for the isolated release-policy CAS primitive."""
import importlib.util
import inspect as pyinspect
import json
import multiprocessing
import os
from pathlib import Path
import stat
import signal
import tempfile
import threading
import unittest
from unittest.mock import patch


MODULE = Path(__file__).with_name("release-policy-cas.py")
spec = importlib.util.spec_from_file_location("release_policy_cas", MODULE)
cas = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cas)


def test_inspect(path):
    return cas._inspect_for_test(path, trusted_uid=os.geteuid())


def test_replace_if_generation(*args, **kwargs):
    kwargs["trusted_uid"] = os.geteuid()
    return cas._replace_if_generation_for_test(*args, now=kwargs.get('now'), trusted_uid=kwargs['trusted_uid'])


def _process_cas_contender(policy_path, lock_path, expected, owner, start, results):
    start.wait(10)
    try:
        test_replace_if_generation(Path(policy_path), Path(lock_path), expected, owner, 120,
                                  {"schemaVersion": 1, "authorizedSha": "b" * 40,
                                   "enabledOperations": ["prepare"]}, now=100)
        results.put("won")
    except cas.PolicyConflict:
        results.put("conflict")
    except BaseException as error:
        results.put("error:" + type(error).__name__ + ":" + str(error))


def _process_pause_after_atomic_replace(policy_path, lock_path, expected, ready):
    original_fsync = cas.os.fsync
    def pause_directory_fsync(fd):
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            ready.set()
            threading.Event().wait(30)
        return original_fsync(fd)
    cas.os.fsync = pause_directory_fsync
    test_replace_if_generation(Path(policy_path), Path(lock_path), expected, "crash-writer", 120,
                              {"schemaVersion": 1, "authorizedSha": "c" * 40,
                               "enabledOperations": ["prepare"]}, now=100)


class PolicyCasTest(unittest.TestCase):
    def test_generation_is_content_addressed(self):
        self.assertEqual(len(cas.generation(b"{}")), 64)
        self.assertNotEqual(cas.generation(b"{}"), cas.generation(b"{ }"))

    def test_rejects_invalid_inputs_before_io(self):
        with self.assertRaisesRegex(ValueError, "OWNER_OR_LEASE"):
            test_replace_if_generation(Path("/nonexistent"), Path("/nonexistent.lock"),
                                      "0" * 64, "", 30, {"schemaVersion": 1})
        with self.assertRaisesRegex(ValueError, "GENERATION_INVALID"):
            test_replace_if_generation(Path("/nonexistent"), Path("/nonexistent.lock"),
                                      "z" * 64, "release", 30, {"schemaVersion": 1, "authorizedSha": "b" * 40,
                                                        "enabledOperations": ["prepare"]})

    def test_rejects_nonfinite_and_boolean_lease_duration_before_io(self):
        for duration in (True, False, float("nan"), float("inf"), float("-inf")):
            with self.subTest(duration=duration):
                with self.assertRaisesRegex(ValueError, "OWNER_OR_LEASE_INVALID"):
                    test_replace_if_generation(Path("/nonexistent"), Path("/nonexistent.lock"),
                                              "0" * 64, "release", duration,
                                              {"schemaVersion": 1})

    def test_nonfinite_stored_lease_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            policy.write_text(json.dumps({"schemaVersion": 1,
                "authorizationLease": {"owner": "other", "expiresAt": float("nan")}}))
            os.chmod(policy, 0o600)
            with self.assertRaisesRegex(ValueError, "LEASE_INVALID"):
                test_replace_if_generation(policy, base / "broker.lock",
                                          cas.generation(policy.read_bytes()), "release", 30,
                                          {"schemaVersion": 1, "authorizedSha": "b" * 40,
                                           "enabledOperations": ["prepare"]}, now=0)

    def test_cas_conflict_and_owner_lease(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            lock = base / "broker.lock"
            policy.write_text(json.dumps({"schemaVersion": 1, "authorizedSha": "a" * 40, "enabledOperations": ["prepare"]}))
            os.chmod(policy, 0o600)
            initial = test_inspect(policy)["generation"]
            desired = {"schemaVersion": 1, "authorizedSha": "b" * 40,
                       "enabledOperations": ["prepare"]}
            result = test_replace_if_generation(policy, lock, initial, "net282", 120, desired, now=1000)
            self.assertNotEqual(result["generation"], initial)
            with self.assertRaisesRegex(cas.PolicyConflict, "GENERATION_CONFLICT"):
                test_replace_if_generation(policy, lock, initial, "net282", 120, desired, now=1001)
            with self.assertRaisesRegex(cas.PolicyConflict, "LEASE_HELD"):
                test_replace_if_generation(policy, lock, result["generation"], "m5", 120, desired, now=1001)
            renewed = test_replace_if_generation(policy, lock, result["generation"], "m5", 120, desired, now=1121)
            self.assertEqual(renewed["owner"], "m5")
            self.assertEqual(policy.stat().st_mode & 0o777, 0o600)

    def test_boolean_lease_expiry_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            policy.write_text(json.dumps({
                "schemaVersion": 1,
                "authorizationLease": {"owner": "other", "expiresAt": True}
            }))
            os.chmod(policy, 0o600)
            with self.assertRaisesRegex(RuntimeError, "LEASE_INVALID"):
                test_replace_if_generation(
                    policy, base / "broker.lock",
                    test_inspect(policy)["generation"], "release", 30,
                    {"schemaVersion": 1, "authorizedSha": "b" * 40,
                     "enabledOperations": ["prepare"]}, now=0)

    def test_concurrent_writers_only_one_generation_wins(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            policy.write_text(json.dumps({"schemaVersion": 1, "authorizedSha": "a" * 40,
                                          "enabledOperations": ["prepare"]}))
            os.chmod(policy, 0o600)
            initial = test_inspect(policy)["generation"]
            barrier = threading.Barrier(3)
            results = []
            mutex = threading.Lock()

            def contender(owner):
                barrier.wait()
                try:
                    test_replace_if_generation(policy, base / "broker.lock", initial, owner, 120,
                        {"schemaVersion": 1, "authorizedSha": "b" * 40,
                         "enabledOperations": ["prepare"]}, now=100)
                    outcome = "won"
                except cas.PolicyConflict:
                    outcome = "conflict"
                with mutex:
                    results.append(outcome)

            threads = [threading.Thread(target=contender, args=(owner,))
                       for owner in ("alpha", "beta")]
            for thread in threads:
                thread.start()
            barrier.wait()
            for thread in threads:
                thread.join(timeout=5)
                self.assertFalse(thread.is_alive())
            self.assertCountEqual(results, ["won", "conflict"])
            self.assertEqual(test_inspect(policy)["policy"]["authorizedSha"], "b" * 40)

    def test_symlink_lock_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            policy.write_text('{"schemaVersion":1}')
            os.chmod(policy, 0o600)
            lock = base / "broker.lock"
            lock.symlink_to(policy)
            with self.assertRaises(OSError):
                test_replace_if_generation(policy, lock, test_inspect(policy)["generation"],
                                          "release", 30, {"schemaVersion": 1, "authorizedSha": "b" * 40,
                                                          "enabledOperations": ["prepare"]})


    def test_root_owned_sticky_tmp_ancestor_is_accepted(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            fd = cas._open_directory_chain(base, trusted_uid=os.geteuid())
            try:
                self.assertEqual(os.fstat(fd).st_uid, os.geteuid())
                self.assertTrue(cas._trusted_directory_stat(os.stat('/tmp'), os.geteuid()))
            finally:
                os.close(fd)

    def test_writable_nonsticky_ancestor_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            unsafe = Path(temp) / "unsafe"
            unsafe.mkdir()
            os.chmod(unsafe, 0o777)
            nested = unsafe / "nested"
            nested.mkdir()
            os.chmod(nested, 0o700)
            with self.assertRaisesRegex(RuntimeError, "UNTRUSTED_DIRECTORY"):
                cas._open_directory_chain(nested, trusted_uid=os.geteuid())

    def test_symlink_ancestor_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            real = base / "real"
            real.mkdir()
            os.chmod(real, 0o700)
            link = base / "link"
            link.symlink_to(real, target_is_directory=True)
            with self.assertRaises(OSError):
                cas._open_directory_chain(link, trusted_uid=os.geteuid())

    def test_independent_process_writers_only_one_generation_wins(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            lock = base / "broker.lock"
            policy.write_text(json.dumps({"schemaVersion": 1, "authorizedSha": "a" * 40,
                                          "enabledOperations": ["prepare"]}))
            os.chmod(policy, 0o600)
            expected = test_inspect(policy)["generation"]
            context = multiprocessing.get_context("fork")
            start = context.Event()
            results = context.Queue()
            processes = [context.Process(target=_process_cas_contender,
                         args=(str(policy), str(lock), expected, owner, start, results))
                         for owner in ("proc-alpha", "proc-beta")]
            for process in processes:
                process.start()
            start.set()
            outcomes = [results.get(timeout=15), results.get(timeout=15)]
            for process in processes:
                process.join(15)
                self.assertFalse(process.is_alive())
                self.assertEqual(process.exitcode, 0)
            self.assertCountEqual(outcomes, ["won", "conflict"])
            self.assertEqual(test_inspect(policy)["policy"]["authorizedSha"], "b" * 40)

    def test_process_kill_after_atomic_replace_leaves_complete_new_generation(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            lock = base / "broker.lock"
            policy.write_text(json.dumps({"schemaVersion": 1, "authorizedSha": "a" * 40,
                                          "enabledOperations": ["prepare"]}))
            os.chmod(policy, 0o600)
            expected = test_inspect(policy)["generation"]
            context = multiprocessing.get_context("fork")
            ready = context.Event()
            process = context.Process(target=_process_pause_after_atomic_replace,
                                      args=(str(policy), str(lock), expected, ready))
            process.start()
            self.assertTrue(ready.wait(15), "writer never reached post-rename directory fsync")
            os.kill(process.pid, signal.SIGKILL)
            process.join(10)
            self.assertFalse(process.is_alive())
            self.assertEqual(process.exitcode, -signal.SIGKILL)
            snapshot = test_inspect(policy)
            self.assertEqual(snapshot["policy"]["authorizedSha"], "c" * 40)
            self.assertNotEqual(snapshot["generation"], expected)
            self.assertEqual(policy.stat().st_mode & 0o777, 0o600)


    def test_policy_and_lock_hardlink_alias_is_rejected(self):
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            os.chmod(base, 0o700)
            policy = base / "broker-policy.json"
            lock = base / "broker.lock"
            policy.write_text(json.dumps({"schemaVersion": 1, "authorizedSha": "a" * 40,
                                          "enabledOperations": ["prepare"]}))
            os.chmod(policy, 0o600)
            os.link(policy, lock)
            with self.assertRaisesRegex(RuntimeError, "LOCK_ALIASED"):
                test_replace_if_generation(
                    policy, lock, cas.generation(policy.read_bytes()), "release", 30,
                    {"schemaVersion": 1, "authorizedSha": "b" * 40,
                     "enabledOperations": ["prepare"]}, now=100)


    def test_production_default_rejects_non_root_owned_ancestors(self):
        self.assertNotIn("trusted_uid", pyinspect.signature(cas.inspect).parameters)
        self.assertNotIn("trusted_uid", pyinspect.signature(cas.replace_if_generation).parameters)
        with tempfile.TemporaryDirectory() as temp:
            base = Path(temp)
            if os.geteuid() == 0:
                foreign = base / "foreign-owned"
                foreign.mkdir(mode=0o700)
                os.chown(foreign, 65534, 65534)
                policy = foreign / "broker-policy.json"
            else:
                policy = base / "broker-policy.json"
            policy.write_text(json.dumps({"schemaVersion": 1, "authorizedSha": "a" * 40,
                                          "enabledOperations": ["prepare"]}))
            os.chmod(policy, 0o600)
            with self.assertRaisesRegex(RuntimeError, "UNTRUSTED_DIRECTORY"):
                cas.inspect(policy)

    def test_parent_path_swap_after_open_is_confined_by_directory_fd(self):
        with tempfile.TemporaryDirectory() as temp:
            root = Path(temp)
            parent = root / "policy-dir"
            moved = root / "policy-dir-moved"
            attacker = root / "attacker-dir"
            parent.mkdir(mode=0o700)
            attacker.mkdir(mode=0o700)
            policy = parent / "broker-policy.json"
            lock = parent / "broker.lock"
            policy.write_text(json.dumps({"schemaVersion": 1, "authorizedSha": "a" * 40,
                                          "enabledOperations": ["prepare"]}))
            os.chmod(policy, 0o600)
            expected = test_inspect(policy)["generation"]
            original_write = cas._write_atomic_at
            swapped = []

            def swap_parent_then_write(directory_fd, target_name, encoded):
                parent.rename(moved)
                parent.symlink_to(attacker, target_is_directory=True)
                swapped.append(True)
                try:
                    original_write(directory_fd, target_name, encoded)
                finally:
                    parent.unlink()
                    moved.rename(parent)

            with patch.object(cas, "_write_atomic_at", side_effect=swap_parent_then_write):
                result = test_replace_if_generation(
                    policy, lock, expected, "dirfd-test", 60,
                    {"schemaVersion": 1, "authorizedSha": "b" * 40,
                     "enabledOperations": ["prepare"]}, now=100)

            self.assertTrue(swapped)
            self.assertEqual(test_inspect(policy)["generation"], result["generation"])
            self.assertEqual(test_inspect(policy)["policy"]["authorizedSha"], "b" * 40)
            self.assertFalse((attacker / "broker-policy.json").exists())
            self.assertEqual(list(attacker.iterdir()), [])


    def test_duplicate_json_and_nonfinite_clock_denied(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)/"policy";p.write_text('{"schemaVersion":1,"schemaVersion":1}');p.chmod(0o600)
            with self.assertRaisesRegex(ValueError,"DUPLICATE_KEY"):test_inspect(p)
            for now in (True,float("nan"),float("inf")):
                with self.assertRaisesRegex(ValueError,"CLOCK_INVALID"):
                    test_replace_if_generation(p,p.with_name("lock"),cas.generation(p.read_bytes()),"x",30,{"schemaVersion":1,"authorizedSha":"b"*40,"enabledOperations":["prepare"]},now=now)

    def test_fifo_and_oversize_policy_denied(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)/"policy";os.mkfifo(p,0o600)
            with self.assertRaisesRegex(RuntimeError,"UNTRUSTED_PATH"):test_inspect(p)
            p.unlink();p.write_bytes(b"x"*(1024*1024+1));p.chmod(0o600)
            with self.assertRaisesRegex(RuntimeError,"SIZE_INVALID"):test_inspect(p)

    def test_clock_sampled_under_lock(self):
        with tempfile.TemporaryDirectory() as temp:
            p=Path(temp)/"policy";p.write_text('{"schemaVersion":1,"authorizationLease":{"owner":"other","expiresAt":100}}');p.chmod(0o600)
            order=[]
            real=cas.fcntl.flock
            def lock(fd,mode):
                real(fd,mode);order.append("lock")
            def clock():
                self.assertEqual(order,["lock"]);return 101
            with patch.object(cas.fcntl,"flock",side_effect=lock),patch.object(cas.time,"time",side_effect=clock):
                result=test_replace_if_generation(p,p.with_name("lock"),cas.generation(p.read_bytes()),"new",30,{"schemaVersion":1,"authorizedSha":"b"*40,"enabledOperations":["prepare"]})
            self.assertEqual(result["expiresAt"],131)

class BoundPhaseTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name);self.policy=self.base/'policy';self.lock=self.base/'lock'
        self.raw=json.dumps(dict(schemaVersion=1,authorizedSha='a'*40,enabledOperations=['activate','rollback'])).encode()
        self.policy.write_bytes(self.raw);self.policy.chmod(0o600)
        self.sha='b'*40;self.source=self.base/'source'
        generation='20261129T000000Z-'+'c'*32
        self.binding=dict(candidate=self.sha,sourceSHA=self.sha,deploymentGeneration=generation,rollbackCheckpoint=generation,oldPid=42,rollbackIdentity='a'*40,rollbackRegistryFingerprint='registry')
        self.record=dict(phase='validate',sha=self.sha,sourcePath=str(self.source),source=dict(sha=self.sha,tree='d'*40,originMaster=self.sha,source=str(self.source)),release=self.binding,
                         transaction=dict(transactionId='e'*32,state='prepared',operation='prepare',sha=self.sha,deploymentBinding=self.binding,prepareEvidenceVerified=True))
    def pin(self,record=None):
        return cas.generation(json.dumps(record if record is not None else self.record,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
    def run_bound(self,attest=None,phase='validate',pin=None):
        return cas._bound_phase(self.policy,self.lock,cas.generation(self.raw),'owner',30,phase,self.source,self.sha,pin or self.pin(),attest or (lambda:self.record),now=100,trusted_uid=os.geteuid())
    def test_under_real_lock_and_no_privilege_inheritance(self):
        calls=[]
        def attest():
            with self.lock.open('r+b') as f:
                with self.assertRaises(BlockingIOError):cas.fcntl.flock(f,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            calls.append(True);return self.record
        result=self.run_bound(attest)
        self.assertEqual(calls,[True]);self.assertEqual(result['attestationSha256'],self.pin())
        policy=test_inspect(self.policy)['policy']
        self.assertEqual(policy['enabledOperations'],['validate']);self.assertEqual(policy['sourcePath'],str(self.source))
    def test_prepare_only(self):
        self.record['phase']='prepare';del self.record['transaction']
        self.run_bound(phase='prepare');self.assertEqual(test_inspect(self.policy)['policy']['enabledOperations'],['prepare'])
    def test_refuse_activation(self):
        with self.assertRaisesRegex(ValueError,'BOUND_PHASE_INVALID'):self.run_bound(phase='activate')
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_stale_attestation(self):
        pin=self.pin();self.record['release']['oldPid']=43
        with self.assertRaisesRegex(cas.PolicyConflict,'ATTESTATION_DRIFT'):self.run_bound(pin=pin)
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_invalid_transaction(self):
        self.record['transaction']['prepareEvidenceVerified']=False
        with self.assertRaisesRegex(RuntimeError,'TRANSACTION_BINDING'):self.run_bound()
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_origin_exact_not_ancestor(self):
        self.record['source']['originMaster']='f'*40
        with self.assertRaisesRegex(RuntimeError,'BINDING_MISMATCH'):self.run_bound()
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_binding_exception(self):
        def denied():raise RuntimeError('attestation denied')
        with self.assertRaisesRegex(RuntimeError,'attestation denied'):self.run_bound(denied)
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_policy_replaced_same_bytes(self):
        def drift():
            tmp=self.base/'other';tmp.write_bytes(self.raw);tmp.chmod(0o600);tmp.replace(self.policy);return self.record
        with self.assertRaisesRegex(cas.PolicyConflict,'GENERATION_CONFLICT'):self.run_bound(drift)
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_lock_replaced(self):
        def drift():
            self.lock.rename(self.base/'old-lock');self.lock.touch(mode=0o600);return self.record
        with self.assertRaisesRegex(cas.PolicyConflict,'LOCK_REPLACED'):self.run_bound(drift)
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_parent_replaced(self):
        parent=self.base/'parent';parent.mkdir(mode=0o700);self.policy.rename(parent/'policy');self.policy=parent/'policy';self.lock=parent/'lock'
        def drift():
            parent.rename(self.base/'moved');parent.mkdir(mode=0o700);return self.record
        with self.assertRaisesRegex(cas.PolicyConflict,'PARENT_DRIFT'):self.run_bound(drift)
        self.assertEqual((self.base/'moved'/'policy').read_bytes(),self.raw)
        self.assertFalse(self.policy.exists())
    def test_root_api_cannot_be_called_as_service(self):
        if os.geteuid()==0:self.skipTest('non-root negative witness only')
        with self.assertRaisesRegex(PermissionError,'ROOT_REQUIRED'):
            cas.replace_bound_phase_if_generation('0'*64,'owner',30,'validate',self.source,self.sha,self.pin(),lambda:self.record)

class OwnerLifecycleTest(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name);self.policy=self.base/'policy';self.lock=self.base/'lock'
        self.initial=dict(schemaVersion=1,authorizedSha='a'*40,enabledOperations=[])
        self.policy.write_text(json.dumps(self.initial));self.policy.chmod(0o600)
        self.desired=dict(schemaVersion=1,authorizedSha='b'*40,sourcePath='/fixture/source',enabledOperations=['prepare'])
    def snapshot(self):return test_inspect(self.policy)
    def transition(self,action,owner='one',now=100,seconds=30,desired=None,expected=None,attest=lambda:'c'*64):
        s=self.snapshot()
        return cas._replace_if_generation(self.policy,self.lock,expected or s['generation'],owner,seconds,
            desired if desired is not None else s['policy'],now,os.geteuid(),binding_check=attest,lifecycle=action)
    def test_expired_owner_cannot_be_stolen_and_explicit_release(self):
        first=self.transition('acquire',desired=self.desired)
        self.assertEqual(first['expiresAt'],130)
        original=self.policy.read_bytes()
        for now in (101,131):
            with self.assertRaises(cas.PolicyConflict):self.transition('acquire',owner='two',now=now,desired=self.desired)
            self.assertEqual(self.policy.read_bytes(),original)
        with self.assertRaisesRegex(cas.PolicyConflict,'LEASE_EXPIRED'):self.transition('renew',now=131)
        with self.assertRaisesRegex(cas.PolicyConflict,'OWNER_MISMATCH'):self.transition('release',owner='two',now=131)
        def busy():raise RuntimeError('QUIESCENCE_UNVERIFIED')
        with self.assertRaisesRegex(RuntimeError,'QUIESCENCE_UNVERIFIED'):self.transition('release',now=131,attest=busy)
        self.assertEqual(self.policy.read_bytes(),original)
        released=self.transition('release',now=131)
        self.assertIsNone(released['expiresAt']);self.assertEqual(released['ownerLifecycle']['previousGeneration'],first['generation'])
        self.assertEqual(self.snapshot()['policy']['enabledOperations'],[])
        self.assertNotIn('authorizationLease',self.snapshot()['policy'])
        next_owner=self.transition('acquire',owner='two',now=132,desired=self.desired)
        self.assertEqual(next_owner['owner'],'two')
        self.assertNotEqual(next_owner['generation'],first['generation'])
    def test_renew_exact_scope_and_cas(self):
        first=self.transition('acquire',desired=self.desired)
        before=self.policy.read_bytes()
        with self.assertRaisesRegex(cas.PolicyConflict,'SCOPE_CHANGED'):
            self.transition('renew',now=105,desired=dict(self.snapshot()['policy'],enabledOperations=['activate']))
        with self.assertRaisesRegex(cas.PolicyConflict,'RENEWAL_NOT_EXTENDED'):self.transition('renew',now=101,seconds=1)
        self.assertEqual(self.policy.read_bytes(),before)
        second=self.transition('renew',now=105,seconds=60)
        self.assertEqual(second['expiresAt'],165)
        with self.assertRaisesRegex(cas.PolicyConflict,'GENERATION_CONFLICT'):
            self.transition('release',expected=first['generation'],now=106)
        with self.assertRaisesRegex(cas.PolicyConflict,'MANAGED_LIFECYCLE_REQUIRED'):
            test_replace_if_generation(self.policy,self.lock,second['generation'],'one',30,self.desired,now=106)
    def test_legacy_active_and_forged_marker_denied(self):
        self.policy.write_text(json.dumps(dict(self.initial,enabledOperations=['prepare'])))
        with self.assertRaisesRegex(cas.PolicyConflict,'LEGACY_AUTHORIZATION_REVIEW_REQUIRED'):
            self.transition('acquire',desired=self.desired)
        self.policy.write_text(json.dumps(self.initial))
        with self.assertRaisesRegex(cas.PolicyConflict,'MANAGED_LIFECYCLE_REQUIRED'):
            test_replace_if_generation(self.policy,self.lock,self.snapshot()['generation'],'one',30,dict(self.desired,ownerLifecycle={}),now=100)
        with self.assertRaisesRegex(RuntimeError,'ATTESTATION_REQUIRED'):
            self.transition('acquire',desired=self.desired,attest=None)
    def test_real_lock_and_clock_recheck(self):
        self.transition('acquire',desired=self.desired)
        def attest():
            with self.lock.open('rb') as lock:
                with self.assertRaises(BlockingIOError):cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            return 'c'*64
        old=self.snapshot();before=self.policy.read_bytes()
        with patch.object(cas.time,'time',side_effect=[120,131]):
            with self.assertRaisesRegex(cas.PolicyConflict,'LEASE_EXPIRED'):
                cas._replace_if_generation(self.policy,self.lock,old['generation'],'one',60,old['policy'],
                    None,os.geteuid(),binding_check=attest,lifecycle='renew')
        self.assertEqual(self.policy.read_bytes(),before)

    def test_handoff_keeps_both_locks_through_publication(self):
        first=self.transition('acquire',desired=self.desired)
        controller=self.base/'controller.lock';controller.touch(mode=0o600)
        record=dict(schemaVersion=1,owner='one',policyGeneration=first['generation'],phase='committed',checkpoint='fixture')
        pin=cas.generation(json.dumps(record,sort_keys=True,separators=(',',':')).encode())
        def held():
            for path in (self.lock,controller):
                with path.open('rb') as lock:
                    with self.assertRaises(BlockingIOError):cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
        def witness(generation,owner):
            held();self.assertEqual(generation,first['generation']);self.assertEqual(owner,'one')
            return record
        def release(expected_pin=pin):
            return cas._release_owner_with_witness(self.policy,self.lock,controller,first['generation'],'one',expected_pin,
                witness,trusted_uid=os.geteuid(),now=131)
        before=self.policy.read_bytes()
        with controller.open('rb') as lock:
            cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            with self.assertRaisesRegex(cas.PolicyConflict,'CONTROLLER_BUSY'):release()
        self.assertEqual(self.policy.read_bytes(),before)
        with self.assertRaisesRegex(cas.PolicyConflict,'WITNESS_DRIFT'):release('f'*64)
        self.assertEqual(self.policy.read_bytes(),before)
        original=cas._write_atomic_at
        def publish(*args):
            held();return original(*args)
        with patch.object(cas,'_write_atomic_at',side_effect=publish):
            receipt=release()
        self.assertEqual(receipt['attestationSha256'],pin)
        self.assertEqual(receipt['ownerLifecycle']['state'],'released')
        self.assertEqual(self.snapshot()['policy']['enabledOperations'],[])
        with controller.open('rb') as lock:cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
        next_owner=self.transition('acquire',owner='two',now=132,desired=self.desired)
        self.assertEqual(next_owner['owner'],'two')

    def test_explicit_expired_legacy_release_is_transaction_bound(self):
        legacy=dict(self.initial,enabledOperations=['prepare','validate'],authorizationLease={'owner':'one','expiresAt':130})
        self.policy.write_text(json.dumps(legacy));controller=self.base/'controller.lock';controller.touch(mode=0o600);controller.chmod(0o644)
        old=self.snapshot();tx='e'*32
        record=dict(schemaVersion=1,owner='one',policyGeneration=old['generation'],phase='committed',
                    legacyTransactionId=tx,sha=legacy['authorizedSha'],activationEligible=False)
        pin=cas.generation(json.dumps(record,sort_keys=True,separators=(',',':')).encode())
        def release(now=131,transaction=tx,owner='one',digest=pin):
            return cas._release_owner_with_witness(self.policy,self.lock,controller,old['generation'],owner,digest,
                lambda *args:record,trusted_uid=os.geteuid(),now=now,legacy_transaction_id=transaction)
        before=self.policy.read_bytes()
        with self.assertRaises(FileNotFoundError):release()
        self.assertFalse(self.lock.exists());self.assertEqual(self.policy.read_bytes(),before)
        self.lock.touch(mode=0o600)
        controller.chmod(0o666)
        with self.assertRaisesRegex(RuntimeError,'CONTROLLER_LOCK_CUSTODY'):release()
        self.assertEqual(self.policy.read_bytes(),before)
        controller.chmod(0o644)
        for args in ({'now':129},{'transaction':'d'*32},{'owner':'two'},{'digest':'f'*64},{'transaction':None}):
            with self.assertRaises((cas.PolicyConflict,RuntimeError)):release(**args)
            self.assertEqual(self.policy.read_bytes(),before)
        with controller.open('rb') as lock:
            cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            with self.assertRaisesRegex(cas.PolicyConflict,'CONTROLLER_BUSY'):release()
        original=cas._write_atomic_at
        def publish(*args):
            for path in (self.lock,controller):
                with path.open('rb') as lock:
                    with self.assertRaises(BlockingIOError):cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            return original(*args)
        with patch.object(cas,'_write_atomic_at',side_effect=publish):receipt=release()
        self.assertEqual(receipt['ownerLifecycle']['action'],'release')
        self.assertEqual(self.snapshot()['policy']['enabledOperations'],[])
        self.assertNotIn('authorizationLease',self.snapshot()['policy'])
        with self.assertRaises(cas.PolicyConflict):release()
        self.transition('acquire',owner='two',now=132,desired=self.desired)

    def test_acquire_requires_released_marker_and_holds_dual_locks(self):
        controller=self.base/'controller.lock';controller.touch(mode=0o600);controller.chmod(0o644)
        def acquire(s,record,pin,desired=None):
            return cas._acquire_owner_with_witness(self.policy,self.lock,controller,s['generation'],'two',30,
                self.desired if desired is None else desired,pin,lambda *args:record,
                trusted_uid=os.geteuid(),now=132)
        with self.assertRaisesRegex(cas.PolicyConflict,'EXPLICIT_RELEASE_REQUIRED'):
            acquire(self.snapshot(),{},'f'*64)
        first=self.transition('acquire',desired=self.desired)
        with self.assertRaisesRegex(cas.PolicyConflict,'EXPLICIT_RELEASE_REQUIRED'):
            acquire(self.snapshot(),{},'f'*64)
        self.transition('release',now=131)
        released=self.snapshot();before=self.policy.read_bytes()
        record=dict(schemaVersion=1,owner='two',policyGeneration=released['generation'],phase='released',
            releasedMarker=released['policy']['ownerLifecycle'],desiredPolicy=self.desired,leaseSeconds=30,activationEligible=False)
        pin=cas.generation(json.dumps(record,sort_keys=True,separators=(',',':')).encode())
        self.lock.unlink()
        with self.assertRaises(FileNotFoundError):acquire(released,record,pin)
        self.assertFalse(self.lock.exists())
        self.lock.touch(mode=0o600)
        with controller.open('rb') as lock:
            cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            with self.assertRaisesRegex(cas.PolicyConflict,'CONTROLLER_BUSY'):acquire(released,record,pin)
        with self.assertRaisesRegex(cas.PolicyConflict,'ACQUIRE_WITNESS_DRIFT'):
            acquire(released,record,'f'*64)
        for change in ({'releasedMarker':{}},{'leaseSeconds':31},{'activationEligible':True},{'owner':'other'}):
            with self.assertRaisesRegex(RuntimeError,'ACQUIRE_WITNESS_INVALID'):
                acquire(released,dict(record,**change),pin)
        with self.assertRaisesRegex(ValueError,'ACQUIRE_SCOPE_INVALID'):
            acquire(released,record,pin,dict(self.desired,enabledOperations=['prepare','validate']))
        self.assertEqual(self.policy.read_bytes(),before)
        original=cas._write_atomic_at
        def publish(*args):
            for path in (self.lock,controller):
                with path.open('rb') as lock:
                    with self.assertRaises(BlockingIOError):cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            return original(*args)
        with patch.object(cas,'_write_atomic_at',side_effect=publish):
            receipt=acquire(released,record,pin)
        self.assertEqual(receipt['attestationSha256'],pin)
        self.assertEqual(receipt['ownerLifecycle']['action'],'acquire')
        self.assertEqual(receipt['expiresAt'],162)
        self.assertEqual(self.snapshot()['policy']['enabledOperations'],['prepare'])
        with self.assertRaisesRegex(cas.PolicyConflict,'EXPLICIT_RELEASE_REQUIRED'):
            acquire(released,record,pin)

    def test_managed_validate_transition(self):
        first=self.transition('acquire',desired=self.desired)
        controller=self.base/'controller.lock';controller.touch(mode=0o600);controller.chmod(0o644)
        tx='e'*32
        record=dict(schemaVersion=1,owner='one',policyGeneration=first['generation'],phase='prepared',transactionId=tx,sha=self.desired['authorizedSha'])
        pin=cas.generation(json.dumps(record,sort_keys=True,separators=(',',':')).encode())
        def witness(generation,owner,transaction):
            self.assertEqual((generation,owner,transaction),(first['generation'],'one',tx))
            for path in (self.lock,controller):
                with path.open('rb') as lock:
                    with self.assertRaises(BlockingIOError):cas.fcntl.flock(lock,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
            return record
        def advance(expected_pin=pin,now=110,owner='one'):
            return cas._advance_owner_validate(self.policy,self.lock,controller,first['generation'],owner,tx,expected_pin,
                witness,trusted_uid=os.geteuid(),now=now)
        before=self.policy.read_bytes()
        with self.assertRaisesRegex(cas.PolicyConflict,'VALIDATE_WITNESS_DRIFT'):advance('f'*64)
        with self.assertRaisesRegex(cas.PolicyConflict,'LEASE_EXPIRED'):advance(now=131)
        self.assertEqual(self.policy.read_bytes(),before)
        receipt=advance()
        self.assertEqual(receipt['expiresAt'],first['expiresAt'])
        updated=self.snapshot()['policy']
        self.assertEqual(updated['enabledOperations'],['validate'])
        self.assertEqual(updated['authorizedTransactionId'],tx)
        self.assertEqual(updated['authorizedSha'],self.desired['authorizedSha'])
        self.assertEqual(updated['ownerLifecycle']['action'],'advance_validate')
        with self.assertRaisesRegex(cas.PolicyConflict,'GENERATION_CONFLICT'):advance()
        renewed=self.transition('renew',now=115,seconds=60)
        self.assertEqual(self.snapshot()['policy']['authorizedTransactionId'],tx)
        self.assertEqual(renewed['expiresAt'],175)

    def test_controller_lock_role_specific_custody(self):
        controller=self.base/'controller.lock';controller.touch(mode=0o600)
        directory=os.open(self.base,os.O_DIRECTORY|os.O_RDONLY)
        try:
            for mode in (0o600,0o644):
                controller.chmod(mode)
                fd=cas._open_controller_lock_at(directory,controller.name,os.geteuid())
                try:
                    cas.fcntl.flock(fd,cas.fcntl.LOCK_EX|cas.fcntl.LOCK_NB)
                    cas._check_controller_lock_at(directory,controller.name,fd,os.geteuid())
                    if mode==0o644:
                        with self.assertRaisesRegex(RuntimeError,'UNTRUSTED_PATH'):
                            cas._open_regular_at(directory,controller.name,os.O_RDONLY,os.geteuid())
                    controller.chmod(0o666)
                    with self.assertRaisesRegex(RuntimeError,'CONTROLLER_LOCK_CUSTODY'):
                        cas._check_controller_lock_at(directory,controller.name,fd,os.geteuid())
                finally:os.close(fd)
            for mode in (0o666,0o660,0o646,0o755,0o4644):
                controller.chmod(mode)
                with self.assertRaisesRegex(RuntimeError,'CONTROLLER_LOCK_CUSTODY'):
                    cas._open_controller_lock_at(directory,controller.name,os.geteuid())
            controller.chmod(0o644)
            with patch.object(cas.os,'getxattr',return_value=b'extended ACL'):
                with self.assertRaisesRegex(RuntimeError,'EXTENDED_ACL'):
                    cas._open_controller_lock_at(directory,controller.name,os.geteuid())
            alias=self.base/'alias';os.link(controller,alias)
            with self.assertRaisesRegex(RuntimeError,'CONTROLLER_LOCK_CUSTODY'):
                cas._open_controller_lock_at(directory,controller.name,os.geteuid())
            alias.unlink();controller.rename(alias);controller.symlink_to(alias)
            with self.assertRaises(OSError):cas._open_controller_lock_at(directory,controller.name,os.geteuid())
        finally:os.close(directory)

    def test_acl_custody_fails_closed(self):
        import errno
        before=self.policy.read_bytes()
        with patch.object(cas.os,'getxattr',return_value=b'extended ACL'):
            with self.assertRaisesRegex(RuntimeError,'EXTENDED_ACL'):
                self.transition('acquire',desired=self.desired)
        with patch.object(cas.os,'getxattr',side_effect=OSError(errno.EACCES,'unverified')):
            with self.assertRaisesRegex(RuntimeError,'ACL_UNVERIFIED'):
                self.transition('acquire',desired=self.desired)
        self.assertEqual(self.policy.read_bytes(),before)

if __name__ == "__main__":
    unittest.main()
