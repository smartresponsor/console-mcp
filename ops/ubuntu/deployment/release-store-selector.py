#!/usr/bin/python3
"""Read protected release-storage selector; never trust MCP requests or environment."""
import json
import os
import stat
from pathlib import Path

CONTROLLER = Path("/opt/console-mcp-deploy")
LEGACY = CONTROLLER / "releases"
CANONICAL = Path("/home/alex/smartresponse/mcp/.releases")
POLICY = CONTROLLER / "release-store.json"


def check_root_owned(path: Path) -> None:
    current = path
    while True:
        st = current.lstat()
        if current.is_symlink() or st.st_uid != 0 or st.st_mode & 0o022:
            raise RuntimeError("RELEASE_STORAGE_UNTRUSTED_PATH")
        if current.parent == current:
            break
        current = current.parent


def store(base: Path = CONTROLLER) -> Path:
    """Legacy remains active until a root-approved, complete migration is recorded."""
    base = Path(base)
    policy = base / "release-store.json"
    try:
        policy.lstat()
    except FileNotFoundError:
        return base / "releases"
    check_root_owned(policy)
    # A present but invalid policy is never treated as absent.
    fd = os.open(policy, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC)
    try:
        before = os.fstat(fd)
        stamp = lambda s: (s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
        if not stat.S_ISREG(before.st_mode) or before.st_nlink != 1 or before.st_size > 65536:
            raise RuntimeError("RELEASE_STORAGE_POLICY_INVALID")
        # Ownership check is performed on the pathname and must agree with
        # the actual opened inode. Recheck the path and ancestors after reading.
        if stamp(before) != stamp(policy.lstat()):
            raise RuntimeError("RELEASE_STORAGE_POLICY_DRIFT")
        with os.fdopen(os.dup(fd),"rb") as stream:
            raw = stream.read(65537)
        check_root_owned(policy)
        if len(raw) != before.st_size or stamp(before) != stamp(os.fstat(fd)) or stamp(before) != stamp(policy.lstat()):
            raise RuntimeError("RELEASE_STORAGE_POLICY_DRIFT")
    finally:
        os.close(fd)
    def unique(pairs):
        result = {}
        for key,value in pairs:
            if key in result:
                raise ValueError("RELEASE_STORAGE_POLICY_DUPLICATE_KEY")
            result[key] = value
        return result
    document = json.loads(raw,object_pairs_hook=unique)
    if type(document) is not dict:
        raise RuntimeError("RELEASE_STORAGE_POLICY_INVALID")
    if set(document) != {"schemaVersion", "mode", "artifactRoot", "migrationAdmitted"}:
        raise RuntimeError("RELEASE_STORAGE_POLICY_FIELDS_INVALID")
    if type(document["schemaVersion"]) is not int or document["schemaVersion"] != 1 or type(document["migrationAdmitted"]) is not bool:
        raise RuntimeError("RELEASE_STORAGE_POLICY_INVALID")
    mode = document["mode"]
    requested = document["artifactRoot"]
    if mode == "legacy" and requested == str(base / "releases"):
        return base / "releases"
    if mode != "canonical" or requested != str(CANONICAL):
        raise RuntimeError("RELEASE_STORAGE_UNRECOGNIZED_ROOT")
    if not document["migrationAdmitted"]:
        raise RuntimeError("RELEASE_STORAGE_MIGRATION_NOT_ADMITTED")
    check_root_owned(CANONICAL)
    if not CANONICAL.is_dir():
        raise RuntimeError("RELEASE_STORAGE_CANONICAL_ROOT_MISSING")
    return CANONICAL
