"""Fixture-only tests for public-status normalization."""
import copy
import runpy
import unittest
from pathlib import Path

mod = runpy.run_path(str(Path(__file__).with_name("release-resume-observation.py")))
collect = mod["collect"]
advisory = mod["advisory"]
A = "a"*40
B = "b"*40
C = "c"*40
P = "d"*64
T = "e"*32


def runtime():
    return dict(ok=True, status="RELEASE_BROKER_AVAILABLE",
                registry=dict(candidate=B, sourceSHA=B, rollback=C),
                runtime=dict(pid="123", activeState="active", loadedRelease=C),
                authorization=dict(policyGeneration=P, authorizedSha=B, enabledOperations=[]),
                transactionPhase="rolled_back")


def response(**overrides):
    tx = dict(transactionId=T, sha=B, state="validate_failed", operation="validate")
    tx.update(overrides)
    return dict(requestedId=T, response=dict(ok=True, transaction=tx))


class Observation(unittest.TestCase):
    def call(self, replies=None, before=None, after=None, candidate=A):
        before = runtime() if before is None else before
        after = copy.deepcopy(before) if after is None else after
        replies = [] if replies is None else replies
        original = copy.deepcopy((before, after, replies))
        x = advisory(candidate, before, after, replies)
        self.assertEqual(original, (before, after, replies))
        self.assertEqual(x["action"], "REVIEW_REQUIRED")
        self.assertIs(x["authorizationGranted"], False)
        self.assertIs(x["automaticRetryAllowed"], False)
        self.assertIs(x["qualificationReset"], False)
        o = x["observation"]
        self.assertIs(o["inventoryComplete"], False)
        self.assertIs(o["evidenceCurrent"], False)
        return o

    def test_empty_not_complete(self):
        o = self.call()
        self.assertTrue(o["runtimeStable"])
        self.assertIn("PROTECTED_INVENTORY_UNAVAILABLE", o["blockers"])

    def test_old_failure_not_current_candidate(self):
        o = self.call([response()])
        self.assertFalse(o["receipts"][0]["matchesCandidate"])
        self.assertIsNone(o["receipts"][0]["rawReceiptSha256"])

    def test_same_candidate_prepared_not_authority(self):
        o = self.call([response(sha=A, state="prepared", operation="prepare")])
        self.assertTrue(o["receipts"][0]["matchesCandidate"])
        self.assertIn("INDEPENDENT_CURRENT_WITNESS_UNAVAILABLE", o["blockers"])

    def test_missing_reply(self):
        self.assertIn("RECEIPT_UNAVAILABLE_OR_IDENTITY_CONFLICT",
                      self.call([dict(requestedId=T, response=dict(ok=False))])["blockers"])

    def test_wrong_receipt(self):
        self.assertIn("RECEIPT_UNAVAILABLE_OR_IDENTITY_CONFLICT",
                      self.call([response(transactionId="f"*32)])["blockers"])

    def test_duplicate(self):
        self.assertIn("DUPLICATE_RECEIPT_REQUEST", self.call([response(), response()])["blockers"])

    def test_changed_policy(self):
        r = runtime()
        r["authorization"]["policyGeneration"] = "f"*64
        self.assertEqual(["RUNTIME_SAMPLE_DRIFT"], self.call(after=r, before=runtime())["blockers"])

    def test_changed_runtime(self):
        r = runtime()
        r["runtime"]["pid"] = "124"
        self.assertEqual(["RUNTIME_SAMPLE_DRIFT"], self.call(after=r, before=runtime())["blockers"])

    def test_inactive(self):
        r = runtime()
        r["runtime"]["activeState"] = "inactive"
        self.assertIn("INCUMBENT_NOT_ACTIVE", self.call(before=r)["blockers"])

    def test_bad_shapes(self):
        for key in ("authorization", "runtime", "registry"):
            with self.subTest(key=key):
                r = runtime()
                r[key] = []
                self.assertEqual(["RUNTIME_STATUS_MALFORMED"], self.call(before=r)["blockers"])

    def test_nonfinite_receipt(self):
        self.assertIn("RECEIPT_NONCANONICAL_JSON", self.call([response(updatedAt=float("nan"))])["blockers"])

    def test_malformed_candidate(self):
        self.assertEqual(["INVALID_CANDIDATE"], self.call(candidate="bad")["blockers"])

    def test_status_error(self):
        self.assertEqual(["RUNTIME_STATUS_UNAVAILABLE"], self.call(before={"ok":False})["blockers"])

    def test_malformed_request(self):
        self.assertIn("RECEIPT_REQUEST_MALFORMED", self.call([{}])["blockers"])

    def test_malformed_operations(self):
        r = runtime()
        r["authorization"]["enabledOperations"] = [{}]
        self.assertEqual(["RUNTIME_STATUS_MALFORMED"], self.call(before=r)["blockers"])

if __name__ == "__main__":
    unittest.main(verbosity=2)
