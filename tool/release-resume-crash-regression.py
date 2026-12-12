"""Process-crash fixtures for the advisory reconciliation classifier.

Only synthetic bytes in a fresh TemporaryDirectory. No deployment paths,
policy, production services, real receipts, or privileged operations.
SIGKILL is sent only by the test child to itself.
This tests process interruption, not power-loss durability.
"""
import hashlib
import json
import multiprocessing
import os
import runpy
import signal
import tempfile
import unittest
from pathlib import Path

mod = runpy.run_path(str(Path(__file__).with_name("release-resume-reconciliation.py")))
classify, digest = mod["classify"], mod["digest"]
MEMBERS = tuple(f"fixture-{i}" for i in range(5))
STAGES = ("before-write", "after-write", "after-file-sync", "after-replace", "after-dir-sync")
RECEIPT = "fixture-completion"


def hash_bytes(raw):
    return hashlib.sha256(raw).hexdigest()


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def publish_fixture(path, name, raw, cut=None):
    def boundary(stage):
        if cut == (name, stage):
            os.kill(os.getpid(), signal.SIGKILL)

    boundary("before-write")
    temporary = path / ("scratch-" + name)
    with temporary.open("xb") as file:
        file.write(raw)
        file.flush()
        boundary("after-write")
        os.fsync(file.fileno())
        boundary("after-file-sync")
    os.replace(temporary, path / name)
    boundary("after-replace")
    sync_directory(path)
    boundary("after-dir-sync")


def raw_json(value):
    return json.dumps(value, sort_keys=True, separators=(",", ":")).encode()


def create_fixture(path):
    intent = dict(schemaVersion=1, candidate="a"*40, checkpoint="b"*64,
                  policyGeneration="c"*64, inventorySha256="d"*64, members=[])
    payloads = {}
    for n, name in enumerate(MEMBERS):
        before = None if n == 0 else f"original-fixture-{n}".encode()
        after = f"replacement-fixture-{n}".encode()
        if before is not None:
            publish_fixture(path, name, before)
        payloads[name] = after
        intent["members"].append(dict(id=name,
            before=hash_bytes(before) if before is not None else None,
            after=hash_bytes(after)))
    publish_fixture(path, "fixture-intent", raw_json(intent))
    completion = dict(schemaVersion=1, intentSha256=digest(intent),
                      memberPins={m["id"]:m["after"] for m in intent["members"]})
    payloads[RECEIPT] = raw_json(completion)
    return intent, payloads


def child(path, payloads, cut):
    for name in (*MEMBERS, RECEIPT):
        publish_fixture(path, name, payloads[name], cut)


def observe(path, intent):
    # Synthetic observer: it intentionally never claims real root custody.
    observation = {k:intent[k] for k in (
        "candidate", "checkpoint", "policyGeneration", "inventorySha256")}
    observed = {}
    for name in MEMBERS:
        p = path / name
        observed[name] = hash_bytes(p.read_bytes()) if p.exists() else None
    p = path / RECEIPT
    observation.update(intentSha256=hash_bytes((path/"fixture-intent").read_bytes()),
                       members=observed,
                       completion=json.loads(p.read_bytes()) if p.exists() else None,
                       independentEvidenceCurrent=True)  # fixture-only assertion
    return classify(intent, observation)


class ProcessCrash(unittest.TestCase):
    def run_case(self, cut=None, tamper=None):
        with tempfile.TemporaryDirectory(prefix="resume-crash-fixture-") as temp:
            root = Path(temp)
            intent,payloads = create_fixture(root)
            process = multiprocessing.get_context("fork").Process(
                target=child, args=(root,payloads,cut))
            process.start()
            process.join(10)
            if process.is_alive():
                process.kill()
                process.join(5)
                self.fail("Fixture subprocess exceeded timeout")
            self.assertEqual(process.exitcode, -signal.SIGKILL if cut else 0)
            process.close()
            if tamper:
                tamper(root)
            before = {p.name:p.read_bytes() for p in root.iterdir()}
            result = observe(root,intent)
            self.assertEqual(before,{p.name:p.read_bytes() for p in root.iterdir()})
            for key in ("mutationPerformed","authorizationGranted",
                        "automaticRepairAllowed","automaticRetryAllowed","qualificationReset"):
                self.assertIs(result[key],False)
            return result

    def test_all_member_crash_boundaries(self):
        for i,name in enumerate(MEMBERS):
            for stage in STAGES:
                with self.subTest(member=name,stage=stage):
                    count = i + int(stage in ("after-replace","after-dir-sync"))
                    expected = ("BASELINE_OBSERVED" if count==0 else
                                "PUBLISHED_UNCONFIRMED" if count==len(MEMBERS)
                                else "PARTIAL_OBSERVED")
                    result = self.run_case((name,stage))
                    self.assertEqual(result["state"],expected,result)
                    self.assertEqual(result["publishedMembers"],count)

    def test_completion_crash_boundaries(self):
        for stage in STAGES:
            with self.subTest(stage=stage):
                expected = ("COMPLETE_OBSERVED" if stage in ("after-replace","after-dir-sync")
                            else "PUBLISHED_UNCONFIRMED")
                self.assertEqual(self.run_case((RECEIPT,stage))["state"],expected)

    def test_normal_completion(self):
        self.assertEqual(self.run_case()["state"],"COMPLETE_OBSERVED")

    def test_unknown_bytes_after_crash(self):
        result = self.run_case((MEMBERS[2],"after-replace"),
            lambda p: (p/MEMBERS[1]).write_bytes(b"foreign-fixture-bytes"))
        self.assertEqual(result["reason"],"UNKNOWN_MEMBER_BYTES")

    def test_missing_member_after_crash(self):
        result = self.run_case((MEMBERS[2],"after-replace"),
            lambda p: (p/MEMBERS[1]).unlink())
        self.assertEqual(result["reason"],"UNKNOWN_MEMBER_BYTES")

    def test_intent_drift_after_crash(self):
        result = self.run_case((MEMBERS[1],"after-dir-sync"),
            lambda p: (p/"fixture-intent").write_bytes(b"foreign-fixture-intent"))
        self.assertEqual(result["reason"],"INTENT_PIN_DRIFT")

    def test_receipt_conflict_after_completion(self):
        result = self.run_case(tamper=lambda p: (p/RECEIPT).write_bytes(b'{"schemaVersion":1}'))
        self.assertEqual(result["reason"],"COMPLETION_CONFLICT")


if __name__=="__main__":
    unittest.main(verbosity=2)
