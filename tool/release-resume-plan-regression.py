"""Synthetic observations only. No production access."""
import copy
import runpy
import unittest
from pathlib import Path

plan = runpy.run_path(str(Path(__file__).with_name("release-resume-plan.py")))["decision"]
NOW = 1000
S = "a" * 40
P = "b" * 64


def observation(**overrides):
    x = dict(candidate=S, manifestSha256=P, derivationSha256=P,
             policyGeneration=P, policyCandidate=S, ownerState="held",
             operation="prepare", expiresAt=NOW + 60, transaction=None,
             inventoryComplete=True, evidenceCurrent=True, sandboxFresh=True)
    x.update(overrides)
    return x


def receipt(state, **overrides):
    x = dict(id="c"*32, sha=S, state=state, receiptSha256=P,
             completionSha256=P, outcomeKnown=True)
    x.update(overrides)
    return x


class Lifecycle(unittest.TestCase):
    def check(self, expected, **kwargs):
        x = observation(**kwargs)
        before = copy.deepcopy(x)
        r = plan(x, now=NOW)
        self.assertEqual(expected, r["action"], r)
        self.assertEqual(before, x)
        self.assertIs(r["authorizationGranted"], False)
        self.assertIs(r["automaticRetryAllowed"], False)
        self.assertIs(r["qualificationReset"], False)
        self.assertIs(r["advisoryOnly"], True)
        return r

    def test_new_acquire(self):
        self.check("REVIEW_NEW_ACQUISITION", ownerState="released", operation=None, expiresAt=None, policyCandidate="d"*40)
        self.check("REVIEW_REQUIRED", ownerState="released", operation=None, expiresAt=None)

    def test_prepared_current(self):
        self.assertEqual("inspect-validate", self.check("REVIEW_ADVANCE_VALIDATE",
                         transaction=receipt("prepared"))["existingCapability"])

    def test_prepared_expired_same_checkpoint(self):
        self.assertEqual("inspect-recover-validate", self.check("REVIEW_RECOVER_VALIDATE",
                         expiresAt=NOW, transaction=receipt("prepared"))["existingCapability"])

    def test_expired_empty(self):
        self.check("REVIEW_RESUME_GAP", expiresAt=NOW)

    def test_prepare_scope(self):
        self.check("REVIEW_PREPARE")

    def test_validate_scope(self):
        self.check("REVIEW_VALIDATE", operation="validate", transaction=receipt("prepared"))

    def test_validate_scope_expiry(self):
        self.check("REVIEW_RESUME_GAP", operation="validate", expiresAt=NOW, transaction=receipt("prepared"))

    def test_validated(self):
        self.check("REVIEW_ADVANCE_ACTIVATE", operation="validate", transaction=receipt("validated"))

    def test_validated_expired(self):
        self.check("REVIEW_RESUME_GAP", operation="validate", expiresAt=NOW, transaction=receipt("validated"))

    def test_sandbox_stale(self):
        self.check("REVIEW_REFRESH_SANDBOX", operation="validate", sandboxFresh=False, transaction=receipt("validated"))

    def test_activate_scope(self):
        self.check("REVIEW_ACTIVATE", operation="activate", transaction=receipt("validated"))

    def test_activate_scope_expired_or_stale(self):
        for kw in (dict(expiresAt=NOW), dict(sandboxFresh=False)):
            with self.subTest(kw=kw):
                self.check("REVIEW_RESUME_GAP", operation="activate", transaction=receipt("validated"), **kw)

    def test_activated(self):
        self.check("REVIEW_RUNTIME_ACCEPTANCE", operation="activate", transaction=receipt("activated"))

    def test_unknown_outcome(self):
        self.check("REVIEW_REQUIRED", transaction=receipt("prepared", outcomeKnown=False))

    def test_terminal_no_replay(self):
        for state in ("prepare_failed", "validate_failed", "activate_failed", "rollback_failed", "rolled_back", "review_required"):
            with self.subTest(state=state):
                self.check("REVIEW_REQUIRED", transaction=receipt(state))

    def test_running_no_retry(self):
        for state in ("prepare_running", "validate_running", "activate_running", "accepted", "queued", "pending"):
            with self.subTest(state=state):
                self.check("OBSERVE_TRANSACTION", transaction=receipt(state, outcomeKnown=False))

    def test_incomplete_or_stale_evidence(self):
        self.check("REVIEW_REQUIRED", evidenceCurrent=False)
        self.check("REVIEW_REQUIRED", inventoryComplete=False)

    def test_foreign_owner(self):
        self.check("REVIEW_REQUIRED", policyCandidate="d"*40)

    def test_foreign_receipt(self):
        self.check("REVIEW_REQUIRED", transaction=receipt("prepared", sha="d"*40))

    def test_missing_completion(self):
        self.check("REVIEW_REQUIRED", transaction=receipt("prepared", completionSha256=None))

    def test_released_receipt_no_acquire(self):
        self.check("REVIEW_REQUIRED", ownerState="released", operation=None, expiresAt=None, transaction=receipt("prepared"))

    def test_phase_policy_conflict(self):
        self.check("REVIEW_REQUIRED", operation="activate", transaction=receipt("prepared"))
        self.check("REVIEW_REQUIRED", operation="validate")

    def test_invalid_values(self):
        self.check("REVIEW_REQUIRED", expiresAt=True)
        self.check("REVIEW_REQUIRED", expiresAt=float("nan"))
        self.check("REVIEW_REQUIRED", policyGeneration="invalid")
        self.check("REVIEW_REQUIRED", ownerState="unknown")
        self.check("REVIEW_REQUIRED", operation=[])
        self.check("REVIEW_REQUIRED", transaction=receipt([]))

if __name__ == "__main__":
    unittest.main(verbosity=2)
