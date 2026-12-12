"""Synthetic inspection envelopes, never executes a provisioner."""
import copy
import runpy
import unittest
from pathlib import Path

m = runpy.run_path(str(Path(__file__).with_name("release-resume-witness.py")))
review, digest = m["review"], m["digest"]
NOW = 1000
P = "a"*64
S = "b"*40
T = "c"*32


def fixture(scope):
    c = dict(schemaVersion=1, transactionId=T, sha=S,
             generation="20261211T000000Z-"+"d"*32, checkpointManifestSha256=P,
             baseline={"runtime":{"pid":"123"}})
    w = dict(schemaVersion=1, owner="owner", policyGeneration=P,
             transactionId=T, sha=S, phase="validated" if scope=="inspect-activate" else "prepared",
             completion=c, transactionSha256=P)
    if scope=="inspect-recover-validate":
        w.update(kind="expired-prepared-validate-witness",expiredAt=NOW-1,
                 acquisitionWitnessSha256=P,receiptInventorySha256=P,
                 operators={k:P for k in ("release-broker.py","release-policy-cas.py","release-owner-provision.py")},
                 activationAuthorized=False,automaticRetryAllowed=False,continuousAuthorizationVerified=False)
    elif scope=="inspect-activate":
        w.update(activationAdmissionSha256=P,activationAdmissionExpiresAt=NOW+60,
                 canonicalBindingSha256=P,candidateSandboxSha256=P,rollbackSandboxSha256=P,
                 activationAuthorized=False)
    e={k:w[k] for k in ("owner","policyGeneration","transactionId","sha","transactionSha256")}
    e.update(completionSha256=digest(c),checkpointManifestSha256=P,witnessSha256=digest(w))
    return e,dict(witness=w,witnessSha256=digest(w),mutationPerformed=False)


def repin(e,r):
    # Test a self-consistent but semantically invalid response.
    r["witnessSha256"]=e["witnessSha256"]=digest(r["witness"])


class Inspection(unittest.TestCase):
    def check(self, scope, e, r, status="REVIEW_REQUIRED", reason=None):
        original=copy.deepcopy((e,r))
        x=review(scope,e,r,now=NOW)
        self.assertEqual((e,r),original)
        self.assertEqual(x["status"],status,x)
        if reason:self.assertEqual(x["reason"],reason)
        for k in ("authorizationGranted","mutationPerformed","automaticRetryAllowed",
                  "qualificationReset","protectedEvidenceAuthenticated"):
            self.assertIs(x[k],False)
        self.assertIs(x["advisoryOnly"],True)

    def test_existing_inspections(self):
        for s in m["SCOPES"]:
            with self.subTest(scope=s):
                self.check(s,*fixture(s),"INSPECTION_MATCH_OBSERVED")

    def test_unsupported_scope(self):
        self.check("inspect-acquire",*fixture("inspect-validate"),reason="UNSUPPORTED_INSPECTION")

    def test_mutating_receipt(self):
        e,r=fixture("inspect-validate")
        r["mutationPerformed"]=True
        self.check("inspect-validate",e,r,reason="INSPECTION_ENVELOPE_CONFLICT")

    def test_external_pin_mismatch(self):
        e,r=fixture("inspect-validate")
        e["witnessSha256"]="f"*64
        self.check("inspect-validate",e,r,reason="INSPECTION_ENVELOPE_CONFLICT")

    def test_wrong_phase(self):
        e,r=fixture("inspect-validate")
        r["witness"]["phase"]="validated"
        repin(e,r)
        self.check("inspect-validate",e,r,reason="WITNESS_SCHEMA_OR_PHASE")

    def test_foreign_binding(self):
        for k in ("owner","policyGeneration","transactionId","sha","transactionSha256"):
            e,r=fixture("inspect-validate")
            r["witness"][k]="f"*len(e[k])
            repin(e,r)
            self.check("inspect-validate",e,r,reason="WITNESS_BINDING_DRIFT")

    def test_checkpoint_drift(self):
        e,r=fixture("inspect-validate")
        r["witness"]["completion"]["checkpointManifestSha256"]="f"*64
        repin(e,r)
        self.check("inspect-validate",e,r,reason="CHECKPOINT_COMPLETION_DRIFT")

    def test_completion_drift(self):
        e,r=fixture("inspect-validate")
        r["witness"]["completion"]["baseline"]["runtime"]["pid"]="456"
        repin(e,r)
        self.check("inspect-validate",e,r,reason="DECODED_DIGEST_DRIFT")

    def test_wrong_witness_digest(self):
        e,r=fixture("inspect-recover-validate")
        r["witness"]["receiptInventorySha256"]="f"*64
        self.check("inspect-recover-validate",e,r,reason="DECODED_DIGEST_DRIFT")

    def test_recovery_not_expired(self):
        e,r=fixture("inspect-recover-validate")
        r["witness"]["expiredAt"]=NOW+1
        repin(e,r)
        self.check("inspect-recover-validate",e,r,reason="RECOVERY_WITNESS_SCOPE")

    def test_recovery_denies_retry(self):
        e,r=fixture("inspect-recover-validate")
        r["witness"]["automaticRetryAllowed"]=True
        repin(e,r)
        self.check("inspect-recover-validate",e,r,reason="RECOVERY_WITNESS_SCOPE")

    def test_activation_expiry(self):
        e,r=fixture("inspect-activate")
        r["witness"]["activationAdmissionExpiresAt"]=NOW
        repin(e,r)
        self.check("inspect-activate",e,r,reason="ACTIVATION_WITNESS_SCOPE_OR_EXPIRY")

    def test_activation_not_authorization(self):
        e,r=fixture("inspect-activate")
        r["witness"]["activationAuthorized"]=True
        repin(e,r)
        self.check("inspect-activate",e,r,reason="ACTIVATION_WITNESS_SCOPE_OR_EXPIRY")

    def test_missing_operator(self):
        e,r=fixture("inspect-recover-validate")
        del r["witness"]["operators"]["release-broker.py"]
        repin(e,r)
        self.check("inspect-recover-validate",e,r,reason="RECOVERY_WITNESS_SCOPE")

    def test_invalid_schema(self):
        e,r=fixture("inspect-validate")
        r["witness"]["schemaVersion"]=True
        repin(e,r)
        self.check("inspect-validate",e,r,reason="WITNESS_SCHEMA_OR_PHASE")

    def test_invalid_expected(self):
        e,r=fixture("inspect-validate")
        e["completionSha256"]=None
        self.check("inspect-validate",e,r,reason="INVALID_EXPECTED_BINDING")


if __name__=="__main__":
    unittest.main(verbosity=2)
