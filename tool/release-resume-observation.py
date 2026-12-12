#!/usr/bin/env python3
"""Read-only normalization of existing broker RPC responses.

This adapter deliberately does not infer protected inventory, immutable byte
pins or current independent witnesses from status replies. Its output is an
advisory diagnostic; there is no dispatch, file mutation or privilege grant.
"""
import hashlib
import json
import re

SHA = re.compile(r"[0-9a-f]{40}")
PIN = re.compile(r"[0-9a-f]{64}")
TX = re.compile(r"[0-9a-f]{32}")


def matches(pattern, value):
    return type(value) is str and pattern.fullmatch(value) is not None


def json_digest(value):
    """Digest a decoded RPC value, never claim this is the raw receipt pin."""
    return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode()).hexdigest()


def collect(candidate, before, after, replies):
    """Normalize two read-only runtime samples and explicitly requested receipts.

    An empty list of replies is not evidence of an empty inventory. A stable
    pair of status samples is not a locked witness. All authorization remains
    outside this collector.
    """
    out = dict(candidate=candidate, advisoryOnly=True, authorizationGranted=False,
               automaticRetryAllowed=False, inventoryComplete=False,
               evidenceCurrent=False, receipts=[], blockers=[],
               runtimeStable=False, policyGeneration=None, policyCandidate=None,
               enabledOperations=None, loadedRelease=None, transactionPhase=None)
    errors = out["blockers"]
    if not matches(SHA, candidate):
        errors.append("INVALID_CANDIDATE")
        return out
    if (type(before) is not dict or type(after) is not dict
            or before.get("ok") is not True or after.get("ok") is not True
            or before.get("status") != "RELEASE_BROKER_AVAILABLE"
            or after.get("status") != "RELEASE_BROKER_AVAILABLE"):
        errors.append("RUNTIME_STATUS_UNAVAILABLE")
        return out
    if before != after:
        errors.append("RUNTIME_SAMPLE_DRIFT")
        return out
    auth = after.get("authorization")
    rt = after.get("runtime")
    reg = after.get("registry")
    if (type(auth) is not dict or type(rt) is not dict or type(reg) is not dict
            or not matches(PIN, auth.get("policyGeneration"))
            or not matches(SHA, auth.get("authorizedSha"))
            or not matches(SHA, rt.get("loadedRelease"))
            or not matches(SHA, reg.get("candidate"))
            or not matches(SHA, reg.get("sourceSHA"))
            or reg["candidate"] != reg["sourceSHA"]
            or not matches(SHA, reg.get("rollback"))
            or type(after.get("transactionPhase")) is not str
            or type(auth.get("enabledOperations")) is not list
            or any(type(op) is not str for op in auth["enabledOperations"])
            or len(set(auth["enabledOperations"])) != len(auth["enabledOperations"])):
        errors.append("RUNTIME_STATUS_MALFORMED")
        return out
    out.update(runtimeStable=True, policyGeneration=auth["policyGeneration"],
               policyCandidate=auth["authorizedSha"], enabledOperations=auth["enabledOperations"][:],
               loadedRelease=rt["loadedRelease"], transactionPhase=after["transactionPhase"],
               registryCandidate=reg["candidate"])
    if rt.get("activeState") != "active":
        errors.append("INCUMBENT_NOT_ACTIVE")
    if type(replies) is not list:
        errors.append("RECEIPT_RESPONSES_MALFORMED")
        return out
    seen = set()
    for item in replies:
        if (type(item) is not dict or set(item) != {"requestedId", "response"}
                or not matches(TX, item["requestedId"])):
            errors.append("RECEIPT_REQUEST_MALFORMED")
            continue
        rid = item["requestedId"]
        if rid in seen:
            errors.append("DUPLICATE_RECEIPT_REQUEST")
            continue
        seen.add(rid)
        response = item["response"]
        tx = response.get("transaction") if type(response) is dict else None
        if (type(response) is not dict or response.get("ok") is not True
                or type(tx) is not dict or tx.get("transactionId") != rid
                or not matches(SHA, tx.get("sha")) or type(tx.get("state")) is not str
                or type(tx.get("operation")) is not str):
            errors.append("RECEIPT_UNAVAILABLE_OR_IDENTITY_CONFLICT")
            continue
        try:
            digest = json_digest(tx)
        except (TypeError, ValueError, OverflowError):
            errors.append("RECEIPT_NONCANONICAL_JSON")
            continue
        out["receipts"].append(dict(id=rid, sha=tx["sha"], state=tx["state"],
                                     operation=tx["operation"], decodedReceiptSha256=digest,
                                     matchesCandidate=tx["sha"] == candidate,
                                     rawReceiptSha256=None))
    errors.extend(("PROTECTED_INVENTORY_UNAVAILABLE",
                   "RAW_RECEIPT_PINS_UNAVAILABLE",
                   "INDEPENDENT_CURRENT_WITNESS_UNAVAILABLE",
                   "OWNER_LIFECYCLE_AND_LEASE_UNVERIFIED"))
    return out


def advisory(candidate, before, after, replies):
    result = collect(candidate, before, after, replies)
    return dict(action="REVIEW_REQUIRED", reason=result["blockers"][0],
                checkpoint=None, existingCapability=None, advisoryOnly=True,
                authorizationGranted=False, automaticRetryAllowed=False,
                qualificationReset=False, observation=result)
