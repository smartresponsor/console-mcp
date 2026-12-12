#!/usr/bin/env python3
"""Non-authoritative release lifecycle planner (issue #354).

Consumes a normalized observation supplied by a read-only collector.
Returns a recommendation, not a proof, approval, command or authority grant.
No file/network access, subprocess, locks, policy mutation or dispatch.
"""
import re
from math import isfinite

SHA = re.compile(r"[0-9a-f]{40}")
PIN = re.compile(r"[0-9a-f]{64}")
TX = re.compile(r"[0-9a-f]{32}")
STATES = {
    "prepared", "validated", "activated", "rolled_back", "prepare_failed",
    "validate_failed", "activate_failed", "rollback_failed", "review_required",
    "prepare_running", "validate_running", "activate_running", "rollback_running",
    "accepted", "running", "queued", "pending",
}
OPS = {"prepare", "validate", "activate"}
REQUIRED = {
    "candidate", "manifestSha256", "derivationSha256", "policyGeneration",
    "policyCandidate", "ownerState", "operation", "expiresAt", "transaction",
    "inventoryComplete", "evidenceCurrent", "sandboxFresh",
}


def matches(pattern, value):
    return isinstance(value, str) and pattern.fullmatch(value) is not None


def decision(observation, *, now):
    """Classify only. An independent authoritative witness must still verify
    all bytes, identity, current policy, approval, replay exclusions and locks.
    No unknown or failed operation is automatically retried.
    """
    def result(action, reason, checkpoint=None, capability=None):
        return dict(action=action, reason=reason, checkpoint=checkpoint,
                    existingCapability=capability, advisoryOnly=True,
                    authorizationGranted=False, automaticRetryAllowed=False,
                    qualificationReset=False)
    def review(reason):
        return result("REVIEW_REQUIRED", reason)

    if (type(observation) is not dict or set(observation) != REQUIRED
            or type(now) not in (int, float) or not isfinite(now)):
        return review("INVALID_OBSERVATION")
    o = observation
    if (not matches(SHA, o["candidate"]) or not matches(SHA, o["policyCandidate"])
            or not all(matches(PIN, o[k]) for k in (
                "manifestSha256", "derivationSha256", "policyGeneration"))
            or any(type(o[k]) is not bool for k in (
                "inventoryComplete", "evidenceCurrent", "sandboxFresh"))):
        return review("INVALID_IDENTITY")
    if not o["inventoryComplete"] or not o["evidenceCurrent"]:
        return review("FRESH_COMPLETE_EVIDENCE_REQUIRED")
    owner_state, operation, expiry = o["ownerState"], o["operation"], o["expiresAt"]
    if owner_state not in ("released", "held"):
        return review("UNKNOWN_OWNER_STATE")
    if owner_state == "released":
        if operation is not None or expiry is not None:
            return review("RELEASED_SCOPE_CONFLICT")
        expired = False
    else:
        if (type(operation) is not str or operation not in OPS or type(expiry) not in (int, float)
                or not isfinite(expiry) or expiry <= 0):
            return review("INVALID_LEASE")
        if o["policyCandidate"] != o["candidate"]:
            return review("FOREIGN_OWNER_SUBJECT")
        expired = expiry <= now

    t = o["transaction"]
    if t is None:
        if owner_state == "released":
            if o["policyCandidate"] == o["candidate"]:
                return review("SAME_SUBJECT_RELEASE_REVIEW_REQUIRED")
            return result("REVIEW_NEW_ACQUISITION", "NO_EXISTING_CANDIDATE_RECEIPT",
                          "sealed", "inspect-acquire")
        if operation != "prepare":
            return review("PHASE_WITHOUT_TRANSACTION")
        if expired:
            return result("REVIEW_RESUME_GAP", "EXPIRED_PREPARE_WITHOUT_RECEIPT", "sealed")
        return result("REVIEW_PREPARE", "PREPARE_SCOPE_HELD", "sealed")

    if (type(t) is not dict or set(t) != {
            "id", "sha", "state", "receiptSha256", "completionSha256", "outcomeKnown"}
            or not matches(TX, t["id"]) or t["sha"] != o["candidate"]
            or not matches(PIN, t["receiptSha256"])
            or type(t["state"]) is not str or t["state"] not in STATES
            or type(t["outcomeKnown"]) is not bool
            or (t["completionSha256"] is not None
                and not matches(PIN, t["completionSha256"]))):
        return review("TRANSACTION_IDENTITY_CONFLICT")
    phase = t["state"]
    if phase.endswith("_running") or phase in ("accepted", "running", "queued", "pending"):
        return result("OBSERVE_TRANSACTION", "OPERATION_IN_FLIGHT", phase)
    if not t["outcomeKnown"] or phase == "review_required":
        return review("OUTCOME_NOT_ESTABLISHED")
    if phase.endswith("_failed") or phase == "rolled_back":
        return review("TERMINAL_RECEIPT_RETAIN_NO_REPLAY")
    if t["completionSha256"] is None:
        return review("COMPLETION_WITNESS_REQUIRED")
    if phase == "activated":
        return result("REVIEW_RUNTIME_ACCEPTANCE", "ACTIVATION_RECEIPT_PRESENT", phase)
    if owner_state != "held":
        return review("COMPLETED_PHASE_WITHOUT_HELD_OWNER")
    if phase == "prepared":
        if operation == "prepare":
            return result("REVIEW_RECOVER_VALIDATE" if expired else "REVIEW_ADVANCE_VALIDATE",
                          "REUSE_PREPARE_COMPLETION", phase,
                          "inspect-recover-validate" if expired else "inspect-validate")
        if operation == "validate":
            if expired:
                return result("REVIEW_RESUME_GAP", "EXPIRED_VALIDATE_BEFORE_DISPATCH", phase)
            return result("REVIEW_VALIDATE", "VALIDATE_SCOPE_HELD", phase)
        return review("PHASE_POLICY_CONFLICT")
    if phase == "validated":
        if operation == "validate":
            if expired:
                return result("REVIEW_RESUME_GAP", "EXPIRED_VALIDATED_OWNER", phase)
            if not o["sandboxFresh"]:
                return result("REVIEW_REFRESH_SANDBOX", "SANDBOX_FRESHNESS_REQUIRED", phase)
            return result("REVIEW_ADVANCE_ACTIVATE", "REUSE_VALIDATED_COMPLETION",
                          phase, "inspect-activate")
        if operation == "activate":
            if expired or not o["sandboxFresh"]:
                return result("REVIEW_RESUME_GAP", "ACTIVATION_AUTHORITY_OR_PROOF_EXPIRED", phase)
            return result("REVIEW_ACTIVATE", "ACTIVATION_SCOPE_HELD", phase)
        return review("PHASE_POLICY_CONFLICT")
    return review("UNCLASSIFIED_STATE")
