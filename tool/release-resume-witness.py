#!/usr/bin/env python3
"""Advisory validation of existing provisioner inspection responses (#354).

Consumes decoded objects only. It cannot establish root custody, freshness of
the host state, completeness of an inventory, or approval authenticity.
No I/O, command execution, policy update or dispatch.
"""
import hashlib
import json
import math
import re

PIN = re.compile(r"[a-f0-9]{64}")
SHA = re.compile(r"[a-f0-9]{40}")
TX = re.compile(r"[a-f0-9]{32}")
OWNER = re.compile(r"[A-Za-z0-9_.:-]{1,128}")
CHECKPOINT = re.compile(r"[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}")
COMMON = {"schemaVersion", "owner", "policyGeneration", "transactionId",
          "sha", "phase", "completion", "transactionSha256"}
RECOVERY = {"kind", "expiredAt", "acquisitionWitnessSha256",
            "receiptInventorySha256", "operators", "activationAuthorized",
            "automaticRetryAllowed", "continuousAuthorizationVerified"}
ACTIVATION = {"activationAdmissionSha256", "activationAdmissionExpiresAt",
              "canonicalBindingSha256", "candidateSandboxSha256",
              "rollbackSandboxSha256", "activationAuthorized"}
SCOPES = {
    "inspect-validate": ("prepared", COMMON),
    "inspect-recover-validate": ("prepared", COMMON | RECOVERY),
    "inspect-activate": ("validated", COMMON | ACTIVATION),
}
EXPECTED = {"owner", "policyGeneration", "transactionId", "sha",
            "transactionSha256", "completionSha256", "checkpointManifestSha256",
            "witnessSha256"}


def match(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def review(capability, expected, response, *, now):
    """Match an existing inspection against externally supplied expected pins.

    Even a match remains advisory. The caller must independently authenticate
    the inspection origin, obtain a current protected witness and explicit
    approval, and let the existing CAS repeat the authoritative checks.
    A decoded transaction digest is not a protected raw-file digest.
    """
    def result(status, reason):
        return dict(status=status, reason=reason, advisoryOnly=True,
                    authorizationGranted=False, mutationPerformed=False,
                    automaticRetryAllowed=False, qualificationReset=False,
                    protectedEvidenceAuthenticated=False)
    def deny(reason):
        return result("REVIEW_REQUIRED", reason)
    if type(capability) is not str or capability not in SCOPES or not finite(now):
        return deny("UNSUPPORTED_INSPECTION")
    if (type(expected) is not dict or set(expected) != EXPECTED
            or not match(OWNER, expected["owner"])
            or not match(TX, expected["transactionId"])
            or not match(SHA, expected["sha"])
            or not all(match(PIN, expected[k]) for k in EXPECTED -
                       {"owner", "transactionId", "sha"})):
        return deny("INVALID_EXPECTED_BINDING")
    if (type(response) is not dict
            or set(response) != {"witness", "witnessSha256", "mutationPerformed"}
            or response["mutationPerformed"] is not False
            or response["witnessSha256"] != expected["witnessSha256"]):
        return deny("INSPECTION_ENVELOPE_CONFLICT")
    w = response["witness"]
    phase, keys = SCOPES[capability]
    if (type(w) is not dict or set(w) != keys
            or type(w["schemaVersion"]) is not int or w["schemaVersion"] != 1
            or w["phase"] != phase):
        return deny("WITNESS_SCHEMA_OR_PHASE")
    if any(w[k] != expected[k] for k in (
            "owner", "policyGeneration", "transactionId", "sha", "transactionSha256")):
        return deny("WITNESS_BINDING_DRIFT")
    c = w["completion"]
    if (type(c) is not dict or set(c) != {"schemaVersion", "transactionId", "sha",
            "generation", "checkpointManifestSha256", "baseline"}
            or type(c["schemaVersion"]) is not int or c["schemaVersion"] != 1
            or c["transactionId"] != expected["transactionId"] or c["sha"] != expected["sha"]
            or not match(CHECKPOINT, c["generation"])
            or c["checkpointManifestSha256"] != expected["checkpointManifestSha256"]
            or type(c["baseline"]) is not dict or not c["baseline"]):
        return deny("CHECKPOINT_COMPLETION_DRIFT")
    try:
        if digest(c) != expected["completionSha256"] or digest(w) != expected["witnessSha256"]:
            return deny("DECODED_DIGEST_DRIFT")
    except (TypeError, ValueError, OverflowError):
        return deny("INVALID_JSON_DIGEST")
    if capability == "inspect-recover-validate":
        if (w["kind"] != "expired-prepared-validate-witness"
                or not finite(w["expiredAt"]) or not 0 < w["expiredAt"] <= now
                or any(w[k] is not False for k in ("activationAuthorized",
                      "automaticRetryAllowed", "continuousAuthorizationVerified"))
                or not all(match(PIN, w[k]) for k in ("acquisitionWitnessSha256",
                                                      "receiptInventorySha256"))
                or type(w["operators"]) is not dict
                or set(w["operators"]) != {"release-broker.py", "release-policy-cas.py",
                                           "release-owner-provision.py"}
                or not all(match(PIN, p) for p in w["operators"].values())):
            return deny("RECOVERY_WITNESS_SCOPE")
    if capability == "inspect-activate":
        if (w["activationAuthorized"] is not False
                or not finite(w["activationAdmissionExpiresAt"])
                or w["activationAdmissionExpiresAt"] <= now
                or not all(match(PIN, w[k]) for k in ("activationAdmissionSha256",
                    "canonicalBindingSha256", "candidateSandboxSha256", "rollbackSandboxSha256"))):
            return deny("ACTIVATION_WITNESS_SCOPE_OR_EXPIRY")
    return result("INSPECTION_MATCH_OBSERVED", "INDEPENDENT_AUTHORITY_RECHECK_REQUIRED")
