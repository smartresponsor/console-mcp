#!/usr/bin/env python3
"""Pure advisory model for interrupted release metadata publication (#354).

No filesystem reads/writes, execution, privilege changes or repair actions.
All input pins require independent protected evidence before any actual use.
"""
import hashlib
import json
import re

PIN = re.compile(r"[0-9a-f]{64}")
SHA = re.compile(r"[0-9a-f]{40}")
MEMBER = re.compile(r"[a-z][a-z0-9_.-]{0,79}")
INTENT_FIELDS = {"schemaVersion", "candidate", "checkpoint", "policyGeneration",
                 "inventorySha256", "members"}
OBS_FIELDS = {"candidate", "checkpoint", "policyGeneration", "inventorySha256",
              "intentSha256", "members", "completion", "independentEvidenceCurrent"}


def match(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def classify(intent, observation):
    def result(state, reason, published=0):
        return dict(state=state, reason=reason, publishedMembers=published,
                    advisoryOnly=True, mutationPerformed=False,
                    authorizationGranted=False, automaticRepairAllowed=False,
                    automaticRetryAllowed=False, qualificationReset=False)

    def conflict(reason):
        return result("REVIEW_REQUIRED", reason)

    if (type(intent) is not dict or set(intent) != INTENT_FIELDS
            or type(intent["schemaVersion"]) is not int or intent["schemaVersion"] != 1
            or not match(SHA, intent["candidate"])
            or not match(PIN, intent["checkpoint"])
            or not match(PIN, intent["policyGeneration"])
            or not match(PIN, intent["inventorySha256"])
            or type(intent["members"]) is not list or not 1 <= len(intent["members"]) <= 128):
        return conflict("INVALID_INTENT")
    names = set()
    for member in intent["members"]:
        if (type(member) is not dict or set(member) != {"id", "before", "after"}
                or not match(MEMBER, member["id"])
                or member["id"] in names
                or (member["before"] is not None and not match(PIN, member["before"]))
                or not match(PIN, member["after"])
                or member["before"] == member["after"]):
            return conflict("INVALID_MEMBER_INTENT")
        names.add(member["id"])
    if type(observation) is not dict or set(observation) != OBS_FIELDS:
        return conflict("INVALID_OBSERVATION")
    if observation["independentEvidenceCurrent"] is not True:
        return conflict("INDEPENDENT_EVIDENCE_REQUIRED")
    if any(observation[k] != intent[k] for k in (
            "candidate", "checkpoint", "policyGeneration", "inventorySha256")):
        return conflict("SUBJECT_OR_BASELINE_DRIFT")
    pin = digest(intent)
    if observation["intentSha256"] != pin:
        return conflict("INTENT_PIN_DRIFT")
    observed = observation["members"]
    if type(observed) is not dict or set(observed) != names:
        return conflict("MEMBER_INVENTORY_DRIFT")
    states = []
    for member in intent["members"]:
        actual = observed[member["id"]]
        if actual == member["after"]:
            states.append("after")
        elif actual == member["before"]:
            states.append("before")
        else:
            return conflict("UNKNOWN_MEMBER_BYTES")
    count = states.count("after")
    total = len(states)
    if states != ["after"] * count + ["before"] * (total-count):
        return conflict("NON_PREFIX_PUBLICATION")
    completion = observation["completion"]
    expected = dict(schemaVersion=1, intentSha256=pin,
                    memberPins={m["id"]: m["after"] for m in intent["members"]})
    if completion is not None:
        if (type(completion) is not dict
                or type(completion.get("schemaVersion")) is not int
                or completion != expected or count != total):
            return conflict("COMPLETION_CONFLICT")
        return result("COMPLETE_OBSERVED", "MATCHING_COMPLETION_AND_MEMBERS", count)
    if count == 0:
        return result("BASELINE_OBSERVED", "NO_MEMBER_EFFECT_OBSERVED")
    if count < total:
        return result("PARTIAL_OBSERVED", "EXACT_PREFIX_WITHOUT_COMPLETION", count)
    return result("PUBLISHED_UNCONFIRMED", "ALL_MEMBERS_MATCH_COMPLETION_ABSENT", count)
