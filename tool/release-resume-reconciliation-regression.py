"""Synthetic interrupted-publication observations. No actual writes."""
import copy
import itertools
import runpy
import unittest
from pathlib import Path

mod = runpy.run_path(str(Path(__file__).with_name("release-resume-reconciliation.py")))
classify, digest = mod["classify"], mod["digest"]


def pin(n):
    return f"{n:064x}"


def fixture():
    i = dict(schemaVersion=1, candidate="a"*40, checkpoint=pin(90),
             policyGeneration=pin(91), inventorySha256=pin(92),
             members=[dict(id=f"member-{n}", before=None if n == 0 else pin(n+1),
                           after=pin(n+10)) for n in range(5)])
    o = {k:i[k] for k in ("candidate","checkpoint","policyGeneration","inventorySha256")}
    o.update(intentSha256=digest(i), members={m["id"]:m["before"] for m in i["members"]},
             completion=None, independentEvidenceCurrent=True)
    return i, o


def completed(i):
    return dict(schemaVersion=1, intentSha256=digest(i),
                memberPins={m["id"]:m["after"] for m in i["members"]})


class Reconciliation(unittest.TestCase):
    def check(self, i, o, expected, reason=None):
        before = copy.deepcopy((i,o))
        r = classify(i,o)
        self.assertEqual((i,o), before)
        self.assertEqual(r["state"], expected, r)
        if reason:
            self.assertEqual(r["reason"], reason)
        for k in ("mutationPerformed","authorizationGranted","automaticRepairAllowed",
                  "automaticRetryAllowed","qualificationReset"):
            self.assertIs(r[k], False)
        self.assertIs(r["advisoryOnly"], True)
        return r

    def test_every_prefix_interruption(self):
        for count in range(6):
            i,o = fixture()
            for m in i["members"][:count]:
                o["members"][m["id"]] = m["after"]
            expected = "BASELINE_OBSERVED" if count==0 else "PUBLISHED_UNCONFIRMED" if count==5 else "PARTIAL_OBSERVED"
            with self.subTest(count=count):
                self.assertEqual(self.check(i,o,expected)["publishedMembers"],count)

    def test_every_nonprefix_combination(self):
        for bits in itertools.product((False,True),repeat=5):
            if list(bits)==sorted(bits,reverse=True):
                continue
            i,o=fixture()
            for b,m in zip(bits,i["members"]):
                if b:
                    o["members"][m["id"]]=m["after"]
            with self.subTest(bits=bits):
                self.check(i,o,"REVIEW_REQUIRED","NON_PREFIX_PUBLICATION")

    def test_completion(self):
        i,o=fixture()
        o["completion"]=completed(i)
        o["members"]=o["completion"]["memberPins"].copy()
        self.check(i,o,"COMPLETE_OBSERVED")

    def test_premature_completion(self):
        i,o=fixture()
        o["completion"]=completed(i)
        self.check(i,o,"REVIEW_REQUIRED","COMPLETION_CONFLICT")

    def test_completion_pin_drift(self):
        i,o=fixture()
        o["completion"]=completed(i)
        o["members"]=o["completion"]["memberPins"].copy()
        o["completion"]["intentSha256"]=pin(999)
        self.check(i,o,"REVIEW_REQUIRED","COMPLETION_CONFLICT")

    def test_completion_boolean_schema(self):
        i,o=fixture()
        o["completion"]=completed(i)
        o["members"]=o["completion"]["memberPins"].copy()
        o["completion"]["schemaVersion"]=True
        self.check(i,o,"REVIEW_REQUIRED","COMPLETION_CONFLICT")

    def test_unknown_member(self):
        i,o=fixture()
        o["members"]["member-2"]=pin(999)
        self.check(i,o,"REVIEW_REQUIRED","UNKNOWN_MEMBER_BYTES")

    def test_unexpected_missing_member(self):
        i,o=fixture()
        o["members"]["member-2"]=None
        self.check(i,o,"REVIEW_REQUIRED","UNKNOWN_MEMBER_BYTES")

    def test_member_set_drift(self):
        for add in (False,True):
            i,o=fixture()
            if add: o["members"]["foreign"]=pin(1)
            else: del o["members"]["member-2"]
            self.check(i,o,"REVIEW_REQUIRED","MEMBER_INVENTORY_DRIFT")

    def test_baseline_drift(self):
        for key in ("candidate","checkpoint","policyGeneration","inventorySha256"):
            i,o=fixture()
            o[key]="f"*len(o[key])
            self.check(i,o,"REVIEW_REQUIRED","SUBJECT_OR_BASELINE_DRIFT")

    def test_intent_drift(self):
        i,o=fixture()
        o["intentSha256"]=pin(999)
        self.check(i,o,"REVIEW_REQUIRED","INTENT_PIN_DRIFT")

    def test_unverified_observation(self):
        i,o=fixture()
        o["independentEvidenceCurrent"]=False
        self.check(i,o,"REVIEW_REQUIRED","INDEPENDENT_EVIDENCE_REQUIRED")

    def test_invalid_intent_members(self):
        for bad in ([],[{}],[dict(id="../x",before=None,after=pin(1))],
                    [dict(id="same",before=pin(1),after=pin(1))],
                    [dict(id="same",before=None,after=pin(1))]*2,
                    [dict(id="bad",before=None,after=None)]):
            i,o=fixture()
            i["members"]=bad
            self.check(i,o,"REVIEW_REQUIRED","INVALID_INTENT" if not bad else "INVALID_MEMBER_INTENT")

    def test_invalid_schema(self):
        i,o=fixture()
        i["schemaVersion"]=True
        self.check(i,o,"REVIEW_REQUIRED","INVALID_INTENT")

    def test_malformed_observation(self):
        i,o=fixture()
        del o["completion"]
        self.check(i,o,"REVIEW_REQUIRED","INVALID_OBSERVATION")


if __name__ == "__main__":
    unittest.main(verbosity=2)
