#!/usr/bin/python3
"""Atomic root-owned broker policy CAS using no-follow dirfd operations."""
import errno
import fcntl
import copy
import hashlib
import json
import math
import os
import re
import secrets
import stat
from pathlib import Path
import time


class PolicyConflict(RuntimeError):
    pass


def generation(raw: bytes) -> str:
    return hashlib.sha256(raw).hexdigest()


def _require_no_acl(fd):
    for name in ('system.posix_acl_access','system.posix_acl_default'):
        try:os.getxattr(fd,name)
        except OSError as error:
            if error.errno!=errno.ENODATA:
                raise RuntimeError('RELEASE_POLICY_ACL_UNVERIFIED') from error
        else:raise RuntimeError('RELEASE_POLICY_EXTENDED_ACL')


def _trusted_directory_stat(metadata: os.stat_result, trusted_uid: int = 0) -> bool:
    if not stat.S_ISDIR(metadata.st_mode):
        return False
    if metadata.st_mode & 0o022:
        # Sticky shared ancestors (notably /tmp) are trusted only when root-owned.
        return metadata.st_uid == 0 and bool(metadata.st_mode & stat.S_ISVTX)
    # Read-only system ancestors may remain root-owned in an unprivileged test;
    # writable descendants must be owned by the selected trusted UID.
    return metadata.st_uid in (0, trusted_uid)



def _open_directory_chain(path: Path, trusted_uid: int = 0) -> int:
    """Open an absolute directory chain without following symlinks.

    Every ancestor must be root-owned (or trusted_uid-owned for private tests)
    and not group/other writable, except a root-owned sticky directory (e.g. /tmp).
    Returned dirfd anchors operations
    against later pathname replacement.
    """
    if not path.is_absolute() or ".." in path.parts:
        raise RuntimeError("RELEASE_POLICY_DIRECTORY_PATH_INVALID")
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC | os.O_NOFOLLOW
    fd = os.open("/", flags)
    try:
        if not _trusted_directory_stat(os.fstat(fd), trusted_uid):
            raise RuntimeError("RELEASE_POLICY_UNTRUSTED_DIRECTORY:/")
        _require_no_acl(fd)
        for component in path.parts[1:]:
            if component in ("", "."):
                continue
            child = os.open(component, flags, dir_fd=fd)
            try:
                if not _trusted_directory_stat(os.fstat(child), trusted_uid):
                    raise RuntimeError(f"RELEASE_POLICY_UNTRUSTED_DIRECTORY:{component}")
                _require_no_acl(child)
            except BaseException:
                os.close(child)
                raise
            os.close(fd)
            fd = child
        return fd
    except BaseException:
        os.close(fd)
        raise


def _open_parent(path: Path, trusted_uid: int = 0) -> tuple[int, str]:
    if not path.is_absolute() or path.name in ("", ".", ".."):
        raise RuntimeError("RELEASE_POLICY_PATH_INVALID")
    return _open_directory_chain(path.parent, trusted_uid), path.name


def _open_regular_at(directory_fd: int, name: str, flags: int, trusted_uid: int = 0) -> int:
    fd = os.open(name, flags | os.O_CLOEXEC | os.O_NOFOLLOW | os.O_NONBLOCK, dir_fd=directory_fd)
    metadata = os.fstat(fd)
    if (not stat.S_ISREG(metadata.st_mode) or metadata.st_uid != trusted_uid
            or metadata.st_mode & 0o077 or metadata.st_nlink != 1):
        os.close(fd)
        raise RuntimeError("RELEASE_POLICY_UNTRUSTED_PATH")
    try:_require_no_acl(fd)
    except BaseException:
        os.close(fd);raise
    return fd


def _check_controller_lock_at(directory_fd, name, fd, trusted_uid=0):
    # The existing deployment controller creates a root-owned 0644 lock.
    # Unlike policy and broker.lock it contains no authority-bearing data.
    # Admit only the existing private or read-only public lock modes.
    metadata=os.fstat(fd)
    if (not stat.S_ISREG(metadata.st_mode) or metadata.st_uid!=trusted_uid
            or stat.S_IMODE(metadata.st_mode) not in (0o600,0o644)
            or metadata.st_nlink!=1):
        raise RuntimeError('RELEASE_POLICY_CONTROLLER_LOCK_CUSTODY')
    _require_no_acl(fd)
    if not _same_inode_at(directory_fd,name,fd):
        raise PolicyConflict('RELEASE_POLICY_CONTROLLER_LOCK_DRIFT')


def _open_controller_lock_at(directory_fd,name,trusted_uid=0):
    fd=os.open(name,os.O_RDONLY|os.O_CLOEXEC|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=directory_fd)
    try:_check_controller_lock_at(directory_fd,name,fd,trusted_uid)
    except BaseException:
        os.close(fd);raise
    return fd


def _read_regular_at(directory_fd: int, name: str, trusted_uid: int = 0) -> bytes:
    fd = _open_regular_at(directory_fd, name, os.O_RDONLY, trusted_uid)
    try:
        before = os.fstat(fd)
        stamp = lambda st: (st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns, st.st_mode, st.st_uid, st.st_nlink)
        if before.st_size > 1024 * 1024:
            raise RuntimeError("RELEASE_POLICY_SIZE_INVALID")
        chunks = []
        total = 0
        while True:
            chunk = os.read(fd, 65536)
            if not chunk:
                break
            total += len(chunk)
            if total > 1024 * 1024:
                raise RuntimeError("RELEASE_POLICY_SIZE_INVALID")
            chunks.append(chunk)
        if total != before.st_size or stamp(before) != stamp(os.fstat(fd)) or stamp(before) != stamp(os.stat(name, dir_fd=directory_fd, follow_symlinks=False)):
            raise RuntimeError("RELEASE_POLICY_READ_DRIFT")
        return b"".join(chunks)
    finally:
        os.close(fd)


def _decode(raw: bytes):
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError("RELEASE_POLICY_DUPLICATE_KEY")
            result[key] = value
        return result
    def reject(_value):
        raise ValueError("RELEASE_POLICY_LEASE_INVALID")
    return json.loads(raw, object_pairs_hook=unique, parse_constant=reject)


def _inspect(path: Path, trusted_uid: int) -> dict:
    directory_fd, name = _open_parent(path, trusted_uid)
    try:
        raw = _read_regular_at(directory_fd, name, trusted_uid)
    finally:
        os.close(directory_fd)
    return {"generation": generation(raw), "policy": _decode(raw)}


def inspect(path: Path) -> dict:
    """Production inspection always enforces root-owned paths."""
    return _inspect(path, trusted_uid=0)


def _inspect_for_test(path: Path, trusted_uid: int) -> dict:
    """Test-only ownership injection; never used by broker entrypoints."""
    return _inspect(path, trusted_uid=trusted_uid)


def _same_inode_at(directory_fd: int, name: str, fd: int) -> bool:
    opened = os.fstat(fd)
    named = os.stat(name, dir_fd=directory_fd, follow_symlinks=False)
    return (opened.st_dev, opened.st_ino) == (named.st_dev, named.st_ino)


def _validate_policy(new_policy: dict) -> None:
    if not isinstance(new_policy, dict) or new_policy.get("schemaVersion") != 1:
        raise ValueError("RELEASE_POLICY_SCHEMA_INVALID")
    if (not isinstance(new_policy.get("authorizedSha"), str)
            or not re.fullmatch(r"[0-9a-f]{40}", new_policy["authorizedSha"])):
        raise ValueError("RELEASE_POLICY_AUTHORIZATION_INVALID")
    enabled = new_policy.get("enabledOperations")
    if not isinstance(enabled, list) or not all(
            isinstance(op, str) and op in ("prepare", "validate", "activate", "rollback")
            for op in enabled):
        raise ValueError("RELEASE_POLICY_OPERATIONS_INVALID")


def _validate_existing_policy(raw: bytes) -> dict:
    old = _decode(raw)
    if not isinstance(old, dict) or old.get("schemaVersion") != 1:
        raise RuntimeError("RELEASE_POLICY_SCHEMA_INVALID")
    lease = old.get("authorizationLease")
    if lease is not None and (
            not isinstance(lease, dict)
            or not isinstance(lease.get("owner"), str) or not lease["owner"]
            or type(lease.get("expiresAt")) not in (int, float)
            or not math.isfinite(lease["expiresAt"])):
        raise RuntimeError("RELEASE_POLICY_LEASE_INVALID")
    return old


def _write_atomic_at(directory_fd: int, target_name: str, encoded: bytes) -> None:
    temporary_name = f".broker-policy-{os.getpid()}-{secrets.token_hex(12)}"
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_CLOEXEC | os.O_NOFOLLOW
    fd = os.open(temporary_name, flags, 0o600, dir_fd=directory_fd)
    try:
        with os.fdopen(fd, "wb", closefd=False) as output:
            output.write(encoded)
            output.flush()
            os.fsync(fd)
        os.replace(temporary_name, target_name,
                   src_dir_fd=directory_fd, dst_dir_fd=directory_fd)
        os.fsync(directory_fd)
    finally:
        try:
            os.unlink(temporary_name, dir_fd=directory_fd)
        except FileNotFoundError:
            pass
        os.close(fd)


def _replace_if_generation(path: Path, lock_path: Path, expected_generation: str,
                            owner: str, lease_seconds: int, new_policy: dict,
                            now: float | None, trusted_uid: int, *, binding_check=None, lifecycle=None, legacy_release=False, existing_lock_required=False, recovery_deadline=None) -> dict:
    """Update a root-owned policy atomically under a dirfd-anchored CAS lock."""
    if legacy_release is not False and (legacy_release is not True or lifecycle!='release'):
        raise ValueError('RELEASE_POLICY_LEGACY_RELEASE_SCOPE')
    if (not isinstance(owner, str) or not owner
            or type(lease_seconds) not in (int, float)
            or not math.isfinite(lease_seconds) or not (1 <= lease_seconds <= 3600)):
        raise ValueError("RELEASE_POLICY_OWNER_OR_LEASE_INVALID")
    if (not isinstance(expected_generation, str)
            or re.fullmatch(r"[0-9a-f]{64}", expected_generation) is None):
        raise ValueError("RELEASE_POLICY_GENERATION_INVALID")
    if (lifecycle in ('recover_validate','recover_validated'))!=(recovery_deadline is not None) or (recovery_deadline is not None and (type(recovery_deadline) not in (int,float) or not math.isfinite(recovery_deadline))):
        raise ValueError('RELEASE_POLICY_RECOVERY_DEADLINE_INVALID')
    _validate_policy(new_policy)
    if (not path.is_absolute() or not lock_path.is_absolute()
            or Path(os.path.normpath(str(path.parent))) != Path(os.path.normpath(str(lock_path.parent)))):
        raise ValueError("RELEASE_POLICY_PATH_INVALID")
    if now is not None and (type(now) not in (int,float) or not math.isfinite(now)):
        raise ValueError("RELEASE_POLICY_CLOCK_INVALID")
    directory_fd, policy_name = _open_parent(path, trusted_uid)
    lock_name = lock_path.name
    if (lock_name in ("", ".", "..") or policy_name in ("", ".", "..")
            or lock_name == policy_name):
        os.close(directory_fd)
        raise ValueError("RELEASE_POLICY_PATH_INVALID")
    try:
        lock_flags = os.O_RDWR | os.O_CLOEXEC | os.O_NOFOLLOW
        if not legacy_release and not existing_lock_required:lock_flags |= os.O_CREAT
        lock_fd = os.open(lock_name, lock_flags, 0o600, dir_fd=directory_fd)
        try:
            lock_metadata = os.fstat(lock_fd)
            if (not stat.S_ISREG(lock_metadata.st_mode) or lock_metadata.st_uid != trusted_uid
                    or lock_metadata.st_mode & 0o077):
                raise RuntimeError("RELEASE_POLICY_UNTRUSTED_PATH")
            _require_no_acl(lock_fd)
            fcntl.flock(lock_fd, fcntl.LOCK_EX)
            _require_no_acl(lock_fd)
            fixed_now=now
            now = time.time() if now is None else now
            if not math.isfinite(now + lease_seconds):
                raise ValueError("RELEASE_POLICY_CLOCK_INVALID")
            if not _same_inode_at(directory_fd, lock_name, lock_fd):
                raise RuntimeError("RELEASE_POLICY_LOCK_REPLACED")
            policy_metadata = os.stat(policy_name, dir_fd=directory_fd, follow_symlinks=False)
            if (not stat.S_ISREG(policy_metadata.st_mode) or policy_metadata.st_uid != trusted_uid
                    or policy_metadata.st_mode & 0o077):
                raise RuntimeError("RELEASE_POLICY_UNTRUSTED_PATH")
            if (policy_metadata.st_dev, policy_metadata.st_ino) == (
                    lock_metadata.st_dev, lock_metadata.st_ino):
                raise RuntimeError("RELEASE_POLICY_LOCK_ALIASED")
            if lock_metadata.st_nlink != 1 or policy_metadata.st_nlink != 1:
                raise RuntimeError("RELEASE_POLICY_UNTRUSTED_PATH")
            current = _read_regular_at(directory_fd, policy_name, trusted_uid)
            if generation(current) != expected_generation:
                raise PolicyConflict("RELEASE_POLICY_GENERATION_CONFLICT")
            old = _validate_existing_policy(current)
            lease = old.get("authorizationLease")
            if (isinstance(lease, dict) and lease.get("owner") != owner
                    and lease.get("expiresAt") > now):
                raise PolicyConflict("RELEASE_POLICY_LEASE_HELD")
            lifecycle_marker=old.get('ownerLifecycle')
            if lifecycle is None and ('ownerLifecycle' in old or 'ownerLifecycle' in new_policy):
                raise PolicyConflict('RELEASE_POLICY_MANAGED_LIFECYCLE_REQUIRED')
            if lifecycle is not None:
                if not callable(binding_check):
                    raise RuntimeError('RELEASE_POLICY_OWNER_ATTESTATION_REQUIRED')
                _check_owner_transition(old,new_policy,owner,lifecycle,now,legacy_release=legacy_release)
            binding_pin=None
            if binding_check is not None:
                # Trusted in-process owner attestation, not a caller-supplied
                # broker request, and never execute an external command here.
                binding_pin=binding_check()
                if not isinstance(binding_pin,str) or re.fullmatch(r'[0-9a-f]{64}',binding_pin) is None:
                    raise RuntimeError("RELEASE_POLICY_BINDING_INVALID")
                # A cooperating administrator can change the directory entry
                # during attestation. Do not publish to a detached namespace.
                reopened=_open_directory_chain(path.parent,trusted_uid)
                try:
                    x,y=os.fstat(reopened),os.fstat(directory_fd)
                    if (x.st_dev,x.st_ino)!=(y.st_dev,y.st_ino):
                        raise PolicyConflict("RELEASE_POLICY_PARENT_DRIFT")
                finally:os.close(reopened)
                if not _same_inode_at(directory_fd,lock_name,lock_fd) or os.fstat(lock_fd).st_nlink!=1:
                    raise PolicyConflict("RELEASE_POLICY_LOCK_REPLACED")
                stamp=lambda st:(st.st_dev,st.st_ino,st.st_mode,st.st_uid,st.st_gid,st.st_nlink,st.st_size,st.st_mtime_ns,st.st_ctime_ns)
                if stamp(os.stat(policy_name,dir_fd=directory_fd,follow_symlinks=False))!=stamp(policy_metadata) or _read_regular_at(directory_fd,policy_name,trusted_uid)!=current:
                    raise PolicyConflict("RELEASE_POLICY_GENERATION_CONFLICT")
                # Lease starts after potentially expensive attestation, not
                # from the original lock acquisition sample.
                after=time.time() if fixed_now is None else fixed_now
                if not math.isfinite(after+lease_seconds) or after<now:
                    raise RuntimeError("RELEASE_POLICY_CLOCK_INVALID")
                now=after
            if lifecycle is not None:
                _check_owner_transition(old,new_policy,owner,lifecycle,now,legacy_release=legacy_release)
            if recovery_deadline is not None and now>=recovery_deadline:
                raise PolicyConflict('RELEASE_POLICY_RECOVERY_APPROVAL_EXPIRED')
            updated = dict(new_policy)
            expiry=now+lease_seconds
            if lifecycle=='release':
                updated=dict(old,enabledOperations=[])
                updated.pop('authorizationLease',None)
                expiry=None
            elif lifecycle in ('advance_validate','advance_activate'):
                # A phase transition must not silently renew the current lease.
                expiry=min(expiry,lease['expiresAt'])
                if lifecycle=='advance_activate':expiry=min(expiry,new_policy['activationAdmissionExpiresAt'])
            elif lifecycle=='renew':
                updated=dict(old)
                if expiry<=lease['expiresAt']:
                    raise PolicyConflict('RELEASE_POLICY_RENEWAL_NOT_EXTENDED')
            if lifecycle!='release':
                updated["authorizationLease"]={"owner":owner,"expiresAt":expiry}
            if lifecycle is not None:
                updated['ownerLifecycle']={'schemaVersion':1,'state':'released' if lifecycle=='release' else 'held',
                    # The existing broker understands the validate phase marker.
                    # Its attestation binds a distinct archived recovery witness.
                    'action':'advance_validate' if lifecycle in ('recover_validate','recover_validated') else lifecycle,'owner':owner,'previousGeneration':expected_generation,
                    'transitionId':secrets.token_hex(16),'attestationSha256':binding_pin}
            encoded = (json.dumps(updated, indent=2, sort_keys=True, allow_nan=False) + "\n").encode()
            _require_no_acl(directory_fd)
            _require_no_acl(lock_fd)
            _write_atomic_at(directory_fd, policy_name, encoded)
            receipt={"generation": generation(encoded), "owner": owner,
                     "expiresAt": expiry}
            if lifecycle is not None:receipt['ownerLifecycle']=updated['ownerLifecycle']
            if binding_pin is not None:receipt["attestationSha256"]=binding_pin
            return receipt
        finally:
            os.close(lock_fd)
    finally:
        os.close(directory_fd)


def _check_owner_transition(old,desired,owner,action,now,*,legacy_release=False):
    if action not in ('acquire','renew','release','advance_validate','advance_activate','recover_validate','recover_validated') or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,128}',owner):
        raise ValueError('RELEASE_POLICY_OWNER_ACTION_INVALID')
    if 'premergeAuthorization' in old or 'premergeAuthorization' in desired:
        raise PolicyConflict('RELEASE_POLICY_PREMERGE_REVIEW_REQUIRED')
    marker=old.get('ownerLifecycle')
    lease=old.get('authorizationLease')
    if 'ownerLifecycle' in old:
        if (type(marker) is not dict or set(marker)!={'schemaVersion','state','action','owner','previousGeneration','transitionId','attestationSha256'}
                or type(marker['schemaVersion']) is not int or marker['schemaVersion']!=1
                or marker['state'] not in ('held','released') or marker['action'] not in ('acquire','renew','release','advance_validate','advance_activate')
                or not isinstance(marker['owner'],str) or not re.fullmatch(r'[A-Za-z0-9_.:-]{1,128}',marker['owner'])
                or any(not isinstance(marker[k],str) or not re.fullmatch(pattern,marker[k]) for k,pattern in
                    (('previousGeneration','[a-f0-9]{64}'),('transitionId','[a-f0-9]{32}'),('attestationSha256','[a-f0-9]{64}')))
                or (marker['state']=='released')!=(marker['action']=='release')
                or (marker['state']=='held' and (not isinstance(lease,dict) or lease['owner']!=marker['owner']))
                or (marker['state']=='released' and (lease is not None or old.get('enabledOperations')!=[]))):
            raise RuntimeError('RELEASE_POLICY_OWNER_STATE_INVALID')
    if legacy_release:
        # Explicit retirement of an expired legacy lease, never acquisition or renewal.
        if (action!='release' or 'ownerLifecycle' in old or type(lease) is not dict
                or lease.get('owner')!=owner or lease['expiresAt']>now or desired!=old
                or old.get('enabledOperations')!=['prepare','validate']):
            raise PolicyConflict('RELEASE_POLICY_LEGACY_RELEASE_DENIED')
        return
    if action=='acquire':
        if lease is not None or (marker is not None and marker['state']!='released'):
            raise PolicyConflict('RELEASE_POLICY_EXPLICIT_RELEASE_REQUIRED')
        if old.get('enabledOperations')!=[]:
            raise PolicyConflict('RELEASE_POLICY_LEGACY_AUTHORIZATION_REVIEW_REQUIRED')
        if (set(desired)!={'schemaVersion','authorizedSha','sourcePath','enabledOperations'}
                or desired['enabledOperations']!=['prepare']
                or not isinstance(desired['sourcePath'],str)
                or not Path(desired['sourcePath']).is_absolute() or '..' in Path(desired['sourcePath']).parts
                or str(Path(desired['sourcePath']))!=desired['sourcePath']):
            raise ValueError('RELEASE_POLICY_ACQUIRE_SCOPE_INVALID')
    else:
        if marker is None or marker['state']!='held' or not isinstance(lease,dict) or lease['owner']!=owner:
            raise PolicyConflict('RELEASE_POLICY_OWNER_MISMATCH')
        if action in ('advance_validate','recover_validate'):
            if action=='recover_validate' and (marker['action']!='acquire' or lease['expiresAt']>now
                    or set(old)!={'schemaVersion','authorizedSha','sourcePath','enabledOperations','authorizationLease','ownerLifecycle'}):
                raise PolicyConflict('RELEASE_POLICY_EXPIRED_PREPARED_SCOPE')
            tx=desired.get('authorizedTransactionId')
            if (old.get('enabledOperations')!=['prepare'] or 'authorizedTransactionId' in old
                    or not isinstance(tx,str) or not re.fullmatch('[a-f0-9]{32}',tx)
                    or desired!=dict(old,enabledOperations=['validate'],authorizedTransactionId=tx)):
                raise PolicyConflict('RELEASE_POLICY_OWNER_SCOPE_CHANGED')
        elif action=='recover_validated':
            if (marker['action']!='advance_validate' or lease['expiresAt']>now
                    or set(old)!={'schemaVersion','authorizedSha','sourcePath','enabledOperations','authorizationLease','ownerLifecycle','authorizedTransactionId'}
                    or old.get('enabledOperations')!=['validate']
                    or not re.fullmatch('[a-f0-9]{32}',str(old.get('authorizedTransactionId')))
                    or desired!=old):
                raise PolicyConflict('RELEASE_POLICY_EXPIRED_VALIDATED_SCOPE')
        elif action=='advance_activate':
            if lease['expiresAt']<=now:raise PolicyConflict('RELEASE_POLICY_LEASE_EXPIRED')
            tx=old.get('authorizedTransactionId')
            pin=desired.get('activationAdmissionSha256')
            expiry=desired.get('activationAdmissionExpiresAt')
            if (old.get('enabledOperations')!=['validate'] or marker.get('action')!='advance_validate'
                    or not isinstance(tx,str) or not re.fullmatch('[a-f0-9]{32}',tx)
                    or 'activationAdmissionSha256' in old or 'activationAdmissionExpiresAt' in old
                    or not isinstance(pin,str) or not re.fullmatch('[a-f0-9]{64}',pin)
                    or type(expiry) not in (int,float) or not math.isfinite(expiry) or not now<expiry<=min(now+900,lease['expiresAt'])
                    or desired!=dict(old,enabledOperations=['activate'],activationAdmissionSha256=pin,activationAdmissionExpiresAt=expiry)):
                raise PolicyConflict('RELEASE_POLICY_ACTIVATION_SCOPE_CHANGED')
        elif desired!=old:
            raise PolicyConflict('RELEASE_POLICY_OWNER_SCOPE_CHANGED')
        if action=='renew' and old.get('enabledOperations')==['activate']:
            raise PolicyConflict('RELEASE_POLICY_ACTIVATION_RENEWAL_DENIED')
        if action in ('renew','advance_validate','advance_activate') and lease['expiresAt']<=now:
            raise PolicyConflict('RELEASE_POLICY_LEASE_EXPIRED')


def owner_transition(expected_generation,owner,action,lease_seconds,desired,attest):
    """Root-only composition primitive; no CLI, caller must admit independent attestation.

    Acquire starts only from disabled/released policy; renew cannot expand scope;
    release requires independent quiescence attestation even after expiry.
    """
    if os.geteuid()!=0:raise PermissionError('RELEASE_POLICY_ROOT_REQUIRED')
    if action not in ('acquire','renew','release') or not callable(attest):
        raise ValueError('RELEASE_POLICY_OWNER_ACTION_INVALID')
    base=Path('/opt/console-mcp-deploy')
    return _replace_if_generation(base/'broker-policy.json',base/'broker.lock',expected_generation,
        owner,lease_seconds,desired,now=None,trusted_uid=0,binding_check=attest,lifecycle=action)


LEGACY_PREPARE_GENERATION='6cc30230fde53d48bb33e67368a3c54b68ad7e8d39391c6db791a9b0f794b430'
LEGACY_PREPARE_OWNER='safed-owner-m8-fde1a65c'


def _release_owner_with_witness(path,broker_lock,controller_lock,expected_generation,owner,
                                expected_witness_sha256,witness,*,trusted_uid,now=None,legacy_transaction_id=None,terminal_transaction_id=None,abandon_prepare=False,legacy_prepare_migration=False,failed_validation_transaction_id=None):
    """Hold controller exclusion from witness collection through policy CAS.
    The CAS acquires broker.lock first; never reverse this lock order.
    """
    if not isinstance(expected_witness_sha256,str) or not re.fullmatch('[a-f0-9]{64}',expected_witness_sha256) or not callable(witness):
        raise ValueError('RELEASE_POLICY_HANDOFF_WITNESS_INVALID')
    if controller_lock.parent!=path.parent or controller_lock.name in (path.name,broker_lock.name):
        raise ValueError('RELEASE_POLICY_HANDOFF_LOCK_SCOPE')
    if legacy_transaction_id is not None and (not isinstance(legacy_transaction_id,str) or not re.fullmatch('[a-f0-9]{32}',legacy_transaction_id)):
        raise ValueError('RELEASE_POLICY_LEGACY_TRANSACTION_INVALID')
    if terminal_transaction_id is not None and (legacy_transaction_id is not None or not isinstance(terminal_transaction_id,str)
            or not re.fullmatch('[a-f0-9]{32}',terminal_transaction_id)):
        raise ValueError('RELEASE_POLICY_TERMINAL_TRANSACTION_INVALID')
    if legacy_prepare_migration and (not abandon_prepare
            or expected_generation!=LEGACY_PREPARE_GENERATION
            or owner!=LEGACY_PREPARE_OWNER):
        raise PolicyConflict('RELEASE_POLICY_LEGACY_PREPARE_SCOPE')
    if abandon_prepare and (legacy_transaction_id is not None or terminal_transaction_id is not None):
        raise ValueError('RELEASE_POLICY_ABANDON_SCOPE')
    if failed_validation_transaction_id is not None and (not isinstance(failed_validation_transaction_id,str)
            or not re.fullmatch('[a-f0-9]{32}',failed_validation_transaction_id)
            or legacy_transaction_id is not None or terminal_transaction_id is not None or abandon_prepare or legacy_prepare_migration):
        raise ValueError('RELEASE_POLICY_FAILED_VALIDATION_RELEASE_SCOPE')
    snapshot=_inspect(path,trusted_uid)
    if snapshot['generation']!=expected_generation:
        raise PolicyConflict('RELEASE_POLICY_GENERATION_CONFLICT')
    if terminal_transaction_id is not None:
        old=snapshot['policy'];marker=old.get('ownerLifecycle') or {};lease=old.get('authorizationLease') or {}
        if (old.get('enabledOperations')!=['activate'] or old.get('authorizedTransactionId')!=terminal_transaction_id
                or marker.get('state')!='held' or marker.get('action')!='advance_activate'
                or marker.get('owner')!=owner or lease.get('owner')!=owner
                or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt'])
                or lease['expiresAt']>(time.time() if now is None else now)
                or old.get('activationAdmissionExpiresAt')!=lease['expiresAt']
                or not re.fullmatch('[a-f0-9]{64}',str(old.get('activationAdmissionSha256')))):
            raise PolicyConflict('RELEASE_POLICY_TERMINAL_SCOPE')
    if abandon_prepare:
        old=snapshot['policy']; marker=old.get('ownerLifecycle'); lease=old.get('authorizationLease')
        if (old.get('enabledOperations')!=['prepare']
                or any(k in old for k in ('authorizedTransactionId','activationAdmissionSha256','activationAdmissionExpiresAt'))
                or type(marker) is not dict or marker.get('state')!='held' or marker.get('action')!='acquire'
                or marker.get('owner')!=owner or type(lease) is not dict or lease.get('owner')!=owner
                or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt'])
                or lease['expiresAt']>(time.time() if now is None else now)):
            raise PolicyConflict('RELEASE_POLICY_ABANDON_SCOPE')
    if failed_validation_transaction_id is not None:
        old=snapshot['policy'];marker=old.get('ownerLifecycle');lease=old.get('authorizationLease')
        if (set(old)!={'schemaVersion','authorizedSha','sourcePath','enabledOperations','authorizedTransactionId','ownerLifecycle','authorizationLease'}
                or old.get('enabledOperations')!=['validate'] or old.get('authorizedTransactionId')!=failed_validation_transaction_id
                or type(marker) is not dict or marker.get('state')!='held' or marker.get('action')!='advance_validate'
                or marker.get('owner')!=owner or type(lease) is not dict or lease.get('owner')!=owner
                or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt'])
                or lease['expiresAt']>(time.time() if now is None else now)):
            raise PolicyConflict('RELEASE_POLICY_FAILED_VALIDATION_RELEASE_SCOPE')
    directory_fd,lock_name=_open_parent(controller_lock,trusted_uid)
    fd=None
    try:
        def attest():
            nonlocal fd
            fd=_open_controller_lock_at(directory_fd,lock_name,trusted_uid)
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise PolicyConflict('RELEASE_POLICY_CONTROLLER_BUSY') from error
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            if terminal_transaction_id is None and not abandon_prepare and failed_validation_transaction_id is None:record=witness(expected_generation,owner)
            else:
                # Same open file description, not a second lock acquisition.
                with os.fdopen(os.dup(fd),'rb') as held:
                    record=witness(expected_generation,owner,held)
            if (type(record) is not dict or record.get('schemaVersion')!=1 or record.get('owner')!=owner
                    or record.get('policyGeneration')!=expected_generation
                    or record.get('phase') not in (('validate_failed',) if failed_validation_transaction_id is not None else ('prepare_failed',) if abandon_prepare else ('committed','rolled_back'))):
                raise RuntimeError('RELEASE_POLICY_HANDOFF_WITNESS_INVALID')
            if legacy_transaction_id is not None and (record.get('legacyTransactionId')!=legacy_transaction_id
                    or record.get('sha')!=snapshot['policy'].get('authorizedSha')
                    or record.get('activationEligible') is not False):
                raise RuntimeError('RELEASE_POLICY_LEGACY_WITNESS_INVALID')
            if terminal_transaction_id is not None and (
                    record.get('kind')!='terminal-rollback-owner-retirement' or record.get('phase')!='rolled_back'
                    or record.get('transactionId')!=terminal_transaction_id or record.get('sha')!=snapshot['policy'].get('authorizedSha')
                    or record.get('activationAdmissionSha256')!=snapshot['policy'].get('activationAdmissionSha256')
                    or record.get('activationEligible') is not False or record.get('automaticRetryAllowed') is not False):
                raise RuntimeError('RELEASE_POLICY_TERMINAL_WITNESS_INVALID')
            if abandon_prepare and (record.get('kind')!=('legacy-prepare-only-owner-migration' if legacy_prepare_migration else 'prepare-only-owner-abandonment')
                    or record.get('sha')!=snapshot['policy'].get('authorizedSha')
                    or record.get('activationEligible') is not False or record.get('automaticRetryAllowed') is not False
                    or not isinstance(record.get('attempts'),dict) or not record['attempts']
                    or any(not re.fullmatch('[a-f0-9]{64}',str(record.get(key))) for key in
                           ('historyApprovalFileSha256','receiptInventorySha256',
                            'missingAcquisitionCommitment' if legacy_prepare_migration else 'acquisitionWitnessSha256'))
                    or (legacy_prepare_migration and (record.get('historicalWitnessRecovered') is not False
                            or 'acquisitionWitnessSha256' in record))):
                raise RuntimeError('RELEASE_POLICY_ABANDON_WITNESS_INVALID')
            if failed_validation_transaction_id is not None and (
                    record.get('kind')!='failed-validation-owner-retirement' or record.get('transactionId')!=failed_validation_transaction_id
                    or record.get('sha')!=snapshot['policy']['authorizedSha']
                    or record.get('expiredAt')!=snapshot['policy']['authorizationLease']['expiresAt']
                    or record.get('activationEligible') is not False or record.get('automaticRetryAllowed') is not False
                    or record.get('unitsRetired') is not True or record.get('originalReceiptRetained') is not True
                    or any(not re.fullmatch('[a-f0-9]{64}',str(record.get(k))) for k in
                           ('transactionSha256','receiptInventorySha256','retirementReceiptSha256','historyApprovalFileSha256'))):
                raise RuntimeError('RELEASE_POLICY_FAILED_VALIDATION_RELEASE_WITNESS_INVALID')
            pin=generation(json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
            if pin!=expected_witness_sha256:
                raise PolicyConflict('RELEASE_POLICY_HANDOFF_WITNESS_DRIFT')
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            return pin
        return _replace_if_generation(path,broker_lock,expected_generation,owner,1,snapshot['policy'],
                now,trusted_uid,binding_check=attest,lifecycle='release',legacy_release=legacy_transaction_id is not None,
                existing_lock_required=terminal_transaction_id is not None or abandon_prepare or failed_validation_transaction_id is not None)
    finally:
        if fd is not None:os.close(fd)
        os.close(directory_fd)


def release_owner_with_witness(expected_generation,owner,expected_witness_sha256,witness):
    """Root-only library composition; caller must admit the exact witness code.
    No caller-supplied paths, CLI, socket operation or arbitrary execution.
    """
    if os.geteuid()!=0:raise PermissionError('RELEASE_POLICY_ROOT_REQUIRED')
    base=Path('/opt/console-mcp-deploy')
    return _release_owner_with_witness(base/'broker-policy.json',base/'broker.lock',base/'lock',
        expected_generation,owner,expected_witness_sha256,witness,trusted_uid=0)


def _acquire_owner_with_witness(path,broker_lock,controller_lock,expected_generation,owner,
                                lease_seconds,desired,expected_witness_sha256,witness,*,trusted_uid,now=None,terminal=False,after_abandonment=False,after_legacy_migration=False):
    """Only an explicit released generation may acquire prepare-only authority."""
    if (not isinstance(expected_witness_sha256,str) or not re.fullmatch('[a-f0-9]{64}',expected_witness_sha256)
            or not callable(witness) or controller_lock.parent!=path.parent
            or controller_lock.name in (path.name,broker_lock.name)):
        raise ValueError('RELEASE_POLICY_ACQUIRE_WITNESS_INVALID')
    if (after_abandonment and not terminal) or (after_legacy_migration and not after_abandonment):raise ValueError('RELEASE_POLICY_ABANDON_ACQUIRE_LOCK_REQUIRED')
    snapshot=_inspect(path,trusted_uid)
    old=snapshot['policy'];marker=old.get('ownerLifecycle')
    if (snapshot['generation']!=expected_generation or type(marker) is not dict
            or marker.get('state')!='released' or marker.get('action')!='release'
            or old.get('enabledOperations')!=[] or old.get('authorizationLease') is not None):
        raise PolicyConflict('RELEASE_POLICY_EXPLICIT_RELEASE_REQUIRED')
    directory_fd,lock_name=_open_parent(controller_lock,trusted_uid)
    fd=None
    try:
        def attest():
            nonlocal fd
            fd=_open_controller_lock_at(directory_fd,lock_name,trusted_uid)
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as error:
                raise PolicyConflict('RELEASE_POLICY_CONTROLLER_BUSY') from error
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            if terminal:
                with os.fdopen(os.dup(fd),'rb') as held:
                    record=witness(expected_generation,owner,held)
            else:record=witness(expected_generation,owner)
            if terminal and (type(record) is not dict or record.get('kind')!=('migrated-legacy-successor-prepare-only' if after_legacy_migration else 'abandoned-successor-prepare-only' if after_abandonment else 'terminal-successor-prepare-only') or record.get('automaticRetryAllowed') is not False):
                raise RuntimeError('RELEASE_POLICY_TERMINAL_ACQUIRE_WITNESS_INVALID')
            if (type(record) is not dict or record.get('schemaVersion')!=1 or record.get('owner')!=owner
                    or record.get('policyGeneration')!=expected_generation or record.get('releasedMarker')!=marker
                    or record.get('desiredPolicy')!=desired or record.get('leaseSeconds')!=lease_seconds
                    or record.get('activationEligible') is not False or record.get('phase')!='released'):
                raise RuntimeError('RELEASE_POLICY_ACQUIRE_WITNESS_INVALID')
            pin=generation(json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
            if pin!=expected_witness_sha256:raise PolicyConflict('RELEASE_POLICY_ACQUIRE_WITNESS_DRIFT')
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            return pin
        return _replace_if_generation(path,broker_lock,expected_generation,owner,lease_seconds,desired,
            now,trusted_uid,binding_check=attest,lifecycle='acquire',existing_lock_required=True)
    finally:
        if fd is not None:os.close(fd)
        os.close(directory_fd)


def _advance_owner_validate(path,broker_lock,controller_lock,expected_generation,owner,transaction_id,
                            expected_witness_sha256,witness,*,trusted_uid,now=None):
    """Narrow managed prepare -> validate transition, under both existing locks."""
    if (not isinstance(transaction_id,str) or not re.fullmatch('[a-f0-9]{32}',transaction_id)
            or not isinstance(expected_witness_sha256,str) or not re.fullmatch('[a-f0-9]{64}',expected_witness_sha256)
            or not callable(witness)):
        raise ValueError('RELEASE_POLICY_VALIDATE_WITNESS_INVALID')
    if controller_lock.parent!=path.parent or controller_lock.name in (path.name,broker_lock.name):
        raise ValueError('RELEASE_POLICY_HANDOFF_LOCK_SCOPE')
    snapshot=_inspect(path,trusted_uid)
    if snapshot['generation']!=expected_generation:raise PolicyConflict('RELEASE_POLICY_GENERATION_CONFLICT')
    desired=dict(snapshot['policy'],enabledOperations=['validate'],authorizedTransactionId=transaction_id)
    directory_fd,lock_name=_open_parent(controller_lock,trusted_uid)
    fd=None
    try:
        def attest():
            nonlocal fd
            fd=_open_controller_lock_at(directory_fd,lock_name,trusted_uid)
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as error:raise PolicyConflict('RELEASE_POLICY_CONTROLLER_BUSY') from error
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            record=witness(expected_generation,owner,transaction_id)
            if (type(record) is not dict or record.get('schemaVersion')!=1 or record.get('owner')!=owner
                    or record.get('policyGeneration')!=expected_generation or record.get('transactionId')!=transaction_id
                    or record.get('sha')!=desired['authorizedSha'] or record.get('phase')!='prepared'):
                raise RuntimeError('RELEASE_POLICY_VALIDATE_WITNESS_INVALID')
            pin=generation(json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
            if pin!=expected_witness_sha256:raise PolicyConflict('RELEASE_POLICY_VALIDATE_WITNESS_DRIFT')
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            return pin
        return _replace_if_generation(path,broker_lock,expected_generation,owner,3600,desired,now,trusted_uid,
            binding_check=attest,lifecycle='advance_validate')
    finally:
        if fd is not None:os.close(fd)
        os.close(directory_fd)


def _recover_owner_validate(path,broker_lock,controller_lock,expected_generation,owner,transaction_id,
                            expected_witness_sha256,approval_sha256,approval_expires_at,lease_seconds,witness,*,trusted_uid,now=None):
    """New authorization for an exact expired prepared receipt, not a lease renewal.

    Only the separately admitted installed owner operator supplies the witness.
    Original phase authority is retained; both old and new authority are auditable.
    """
    if (not re.fullmatch('[a-f0-9]{32}',str(transaction_id))
            or any(not re.fullmatch('[a-f0-9]{64}',str(v)) for v in (expected_witness_sha256,approval_sha256))
            or type(approval_expires_at) not in (int,float) or not math.isfinite(approval_expires_at)
            or type(lease_seconds) is not int or not 1<=lease_seconds<=3600 or not callable(witness)):
        raise ValueError('RELEASE_POLICY_RECOVERY_REQUEST_INVALID')
    if controller_lock.parent!=path.parent or controller_lock.name in (path.name,broker_lock.name):
        raise ValueError('RELEASE_POLICY_HANDOFF_LOCK_SCOPE')
    snapshot=_inspect(path,trusted_uid)
    if snapshot['generation']!=expected_generation:raise PolicyConflict('RELEASE_POLICY_GENERATION_CONFLICT')
    old=snapshot['policy'];desired=dict(old,enabledOperations=['validate'],authorizedTransactionId=transaction_id)
    directory_fd,lock_name=_open_parent(controller_lock,trusted_uid)
    fd=None
    try:
        def attest():
            nonlocal fd
            fd=_open_controller_lock_at(directory_fd,lock_name,trusted_uid)
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as error:raise PolicyConflict('RELEASE_POLICY_CONTROLLER_BUSY') from error
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            with os.fdopen(os.dup(fd),'rb') as held:
                record=witness(expected_generation,owner,transaction_id,held)
            base=record.get('witness') if type(record) is dict else None
            if (type(base) is not dict or record.get('schemaVersion')!=1 or record.get('kind')!='expired-prepared-validate-recovery'
                    or record.get('approvalSha256')!=approval_sha256 or record.get('approvalExpiresAt')!=approval_expires_at
                    or record.get('leaseSeconds')!=lease_seconds or record.get('activationAuthorized') is not False
                    or record.get('continuousAuthorizationVerified') is not False
                    or base.get('schemaVersion')!=1 or base.get('kind')!='expired-prepared-validate-witness'
                    or base.get('owner')!=owner or base.get('policyGeneration')!=expected_generation
                    or base.get('transactionId')!=transaction_id or base.get('sha')!=old['authorizedSha']
                    or base.get('phase')!='prepared' or base.get('expiredAt')!=old['authorizationLease']['expiresAt']
                    or generation(json.dumps(base,sort_keys=True,separators=(',',':'),allow_nan=False).encode())!=expected_witness_sha256):
                raise PolicyConflict('RELEASE_POLICY_RECOVERY_WITNESS_DRIFT')
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            return generation(json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
        receipt=_replace_if_generation(path,broker_lock,expected_generation,owner,lease_seconds,desired,now,trusted_uid,
            binding_check=attest,lifecycle='recover_validate',existing_lock_required=True,recovery_deadline=approval_expires_at)
        return dict(receipt,recoveredExpiredLease=True,continuousAuthorizationVerified=False)
    finally:
        if fd is not None:os.close(fd)
        os.close(directory_fd)


def _recover_owner_validated(path,broker_lock,controller_lock,expected_generation,owner,transaction_id,
                              expected_witness_sha256,approval_sha256,approval_expires_at,lease_seconds,witness,
                              *,trusted_uid,now=None):
    """Authorize fresh validation only after independent expired-validated review.

    This does not assert current sandbox freshness, renew historical authority,
    authorize activation, write a transaction receipt or dispatch a controller.
    The reviewed administrative caller must durably archive the original
    validated receipt and explicitly admit requalification before dispatch.
    """
    if (not re.fullmatch('[a-f0-9]{32}',str(transaction_id))
            or any(not re.fullmatch('[a-f0-9]{64}',str(v)) for v in (expected_witness_sha256,approval_sha256))
            or type(approval_expires_at) not in (int,float) or not math.isfinite(approval_expires_at)
            or type(lease_seconds) is not int or not 1<=lease_seconds<=3600 or not callable(witness)):
        raise ValueError('RELEASE_POLICY_VALIDATED_RECOVERY_REQUEST')
    if controller_lock.parent!=path.parent or controller_lock.name in (path.name,broker_lock.name):
        raise ValueError('RELEASE_POLICY_HANDOFF_LOCK_SCOPE')
    snapshot=_inspect(path,trusted_uid)
    if snapshot['generation']!=expected_generation:raise PolicyConflict('RELEASE_POLICY_GENERATION_CONFLICT')
    old=snapshot['policy']
    if old.get('authorizedTransactionId')!=transaction_id:
        raise PolicyConflict('RELEASE_POLICY_VALIDATED_RECOVERY_TRANSACTION')
    directory_fd,lock_name=_open_parent(controller_lock,trusted_uid)
    fd=None
    try:
        def attest():
            nonlocal fd
            fd=_open_controller_lock_at(directory_fd,lock_name,trusted_uid)
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as error:raise PolicyConflict('RELEASE_POLICY_CONTROLLER_BUSY') from error
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            with os.fdopen(os.dup(fd),'rb') as held:
                record=witness(expected_generation,owner,transaction_id,held)
            base=record.get('witness') if type(record) is dict else None
            if (type(base) is not dict or record.get('schemaVersion')!=1
                    or record.get('kind')!='expired-validated-requalification'
                    or record.get('approvalSha256')!=approval_sha256
                    or record.get('approvalExpiresAt')!=approval_expires_at
                    or record.get('leaseSeconds')!=lease_seconds
                    or record.get('activationAuthorized') is not False
                    or record.get('continuousAuthorizationVerified') is not False
                    or record.get('automaticRetryAllowed') is not False
                    or base.get('schemaVersion')!=1 or base.get('kind')!='expired-validated-requalification-witness'
                    or base.get('owner')!=owner or base.get('policyGeneration')!=expected_generation
                    or base.get('transactionId')!=transaction_id or base.get('sha')!=old['authorizedSha']
                    or base.get('phase')!='validated' or base.get('expiredAt')!=old['authorizationLease']['expiresAt']
                    or base.get('unitsRetired') is not True or base.get('activationAuthorized') is not False
                    or base.get('automaticRetryAllowed') is not False
                    or not re.fullmatch('[a-f0-9]{64}',str(base.get('originalReceiptSha256')))
                    or generation(json.dumps(base,sort_keys=True,separators=(',',':'),allow_nan=False).encode())!=expected_witness_sha256):
                raise PolicyConflict('RELEASE_POLICY_VALIDATED_RECOVERY_WITNESS_DRIFT')
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            return generation(json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
        receipt=_replace_if_generation(path,broker_lock,expected_generation,owner,lease_seconds,dict(old),now,trusted_uid,
            binding_check=attest,lifecycle='recover_validated',existing_lock_required=True,recovery_deadline=approval_expires_at)
        return dict(receipt,recoveredExpiredLease=True,continuousAuthorizationVerified=False,activationAuthorized=False)
    finally:
        if fd is not None:os.close(fd)
        os.close(directory_fd)


def _advance_owner_activate(path,broker_lock,controller_lock,expected_generation,owner,transaction_id,
                            expected_witness_sha256,ticket_sha256,ticket_expires_at,witness,*,trusted_uid,now=None):
    """Managed validate -> activate only after an exact independent paired admission."""
    if (not isinstance(transaction_id,str) or not re.fullmatch('[a-f0-9]{32}',transaction_id)
            or not all(isinstance(p,str) and re.fullmatch('[a-f0-9]{64}',p) for p in (expected_witness_sha256,ticket_sha256))
            or type(ticket_expires_at) not in (int,float) or not math.isfinite(ticket_expires_at)
            or not callable(witness)):
        raise ValueError('RELEASE_POLICY_ACTIVATION_WITNESS_INVALID')
    if controller_lock.parent!=path.parent or controller_lock.name in (path.name,broker_lock.name):
        raise ValueError('RELEASE_POLICY_HANDOFF_LOCK_SCOPE')
    snapshot=_inspect(path,trusted_uid)
    if snapshot['generation']!=expected_generation:raise PolicyConflict('RELEASE_POLICY_GENERATION_CONFLICT')
    if snapshot['policy'].get('authorizedTransactionId')!=transaction_id:
        raise PolicyConflict('RELEASE_POLICY_ACTIVATION_TRANSACTION_MISMATCH')
    desired=dict(snapshot['policy'],enabledOperations=['activate'],
                 activationAdmissionSha256=ticket_sha256,activationAdmissionExpiresAt=ticket_expires_at)
    directory_fd,lock_name=_open_parent(controller_lock,trusted_uid)
    fd=None
    try:
        def attest():
            nonlocal fd
            fd=_open_controller_lock_at(directory_fd,lock_name,trusted_uid)
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as error:raise PolicyConflict('RELEASE_POLICY_CONTROLLER_BUSY') from error
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            record=witness(expected_generation,owner,transaction_id)
            if (type(record) is not dict or record.get('schemaVersion')!=1 or record.get('owner')!=owner
                    or record.get('policyGeneration')!=expected_generation or record.get('transactionId')!=transaction_id
                    or record.get('sha')!=desired['authorizedSha'] or record.get('phase')!='validated'
                    or record.get('activationAdmissionSha256')!=ticket_sha256
                    or record.get('activationAdmissionExpiresAt')!=ticket_expires_at
                    or record.get('activationAuthorized') is not False):
                raise RuntimeError('RELEASE_POLICY_ACTIVATION_WITNESS_INVALID')
            pin=generation(json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
            if pin!=expected_witness_sha256:raise PolicyConflict('RELEASE_POLICY_ACTIVATION_WITNESS_DRIFT')
            _check_controller_lock_at(directory_fd,lock_name,fd,trusted_uid)
            return pin
        return _replace_if_generation(path,broker_lock,expected_generation,owner,900,desired,now,trusted_uid,
            binding_check=attest,lifecycle='advance_activate',existing_lock_required=True)
    finally:
        if fd is not None:os.close(fd)
        os.close(directory_fd)

def replace_if_generation(path: Path, lock_path: Path, expected_generation: str,
                          owner: str, lease_seconds: int, new_policy: dict,
                          now: float | None = None) -> dict:
    """Production CAS always enforces root-owned policy and lock files."""
    if os.geteuid() != 0:
        raise PermissionError("RELEASE_POLICY_ROOT_REQUIRED")
    return _replace_if_generation(path, lock_path, expected_generation, owner,
                                  lease_seconds, new_policy, now=now, trusted_uid=0)


def _replace_if_generation_for_test(path: Path, lock_path: Path, expected_generation: str,
                                    owner: str, lease_seconds: int, new_policy: dict,
                                    now: float | None, trusted_uid: int) -> dict:
    """Test-only UID injection for private temporary directories."""
    return _replace_if_generation(path, lock_path, expected_generation, owner,
                                  lease_seconds, new_policy, now=now,
                                  trusted_uid=trusted_uid)


def _bound_phase(path,lock_path,expected_generation,owner,lease_seconds,phase,
                 source_path,sha,expected_attestation_sha256,attest,*,now,trusted_uid):
    """Internal owner composition: exact phase, source, and independent pin.

    The trusted caller supplies a read-only attestation function, not a
    precomputed READY boolean. This API is not a broker operation or CLI.
    A production caller must independently admit its executable and inputs.
    """
    if phase not in ('prepare','validate'):
        raise ValueError('RELEASE_POLICY_BOUND_PHASE_INVALID')
    if not isinstance(source_path,Path) or not source_path.is_absolute() or '..' in source_path.parts:
        raise ValueError('RELEASE_POLICY_SOURCE_PATH_INVALID')
    if not isinstance(sha,str) or re.fullmatch('[0-9a-f]{40}',sha) is None:
        raise ValueError('RELEASE_POLICY_AUTHORIZATION_INVALID')
    if not isinstance(expected_attestation_sha256,str) or re.fullmatch('[0-9a-f]{64}',expected_attestation_sha256) is None or not callable(attest):
        raise ValueError('RELEASE_POLICY_BINDING_INVALID')
    policy=dict(schemaVersion=1,authorizedSha=sha,sourcePath=str(source_path),enabledOperations=[phase])
    def check():
        result=attest()
        if type(result) is not dict or result.get('phase')!=phase or result.get('sha')!=sha or result.get('sourcePath')!=str(source_path):
            raise RuntimeError('RELEASE_POLICY_BINDING_MISMATCH')
        source=result.get('source')
        release=result.get('release')
        if (type(source) is not dict or source.get('sha')!=sha or source.get('originMaster')!=sha or source.get('source')!=str(source_path)
                or not isinstance(source.get('tree'),str) or re.fullmatch('[0-9a-f]{40}',source['tree']) is None
                or type(release) is not dict or release.get('candidate')!=sha or release.get('sourceSHA')!=sha
                or not isinstance(release.get('deploymentGeneration'),str) or not re.fullmatch('[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}',release['deploymentGeneration'])
                or release.get('rollbackCheckpoint')!=release['deploymentGeneration']
                or type(release.get('oldPid')) is not int or release['oldPid']<=0
                or not isinstance(release.get('rollbackIdentity'),str) or not release['rollbackIdentity']
                or not isinstance(release.get('rollbackRegistryFingerprint'),str) or not release['rollbackRegistryFingerprint']):
            raise RuntimeError('RELEASE_POLICY_BINDING_MISMATCH')
        if phase=='validate':
            tx=result.get('transaction')
            if (type(tx) is not dict or not isinstance(tx.get('transactionId'),str) or not re.fullmatch('[0-9a-f]{32}',tx['transactionId'])
                    or tx.get('state')!='prepared' or tx.get('operation')!='prepare' or tx.get('sha')!=sha
                    or tx.get('deploymentBinding')!=release or tx.get('prepareEvidenceVerified') is not True):
                raise RuntimeError('RELEASE_POLICY_TRANSACTION_BINDING')
        pin=generation(json.dumps(result,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
        if pin!=expected_attestation_sha256:raise PolicyConflict('RELEASE_POLICY_ATTESTATION_DRIFT')
        return pin
    return _replace_if_generation(path,lock_path,expected_generation,owner,lease_seconds,policy,now,trusted_uid,binding_check=check)


def replace_bound_phase_if_generation(expected_generation,owner,lease_seconds,phase,
                                      source_path,sha,expected_attestation_sha256,attest):
    """Root-only library contract; no installed CLI, arbitrary path or UID override.

    This does not independently authenticate the trusted caller's attestation
    implementation. Owner admission of that implementation is a separate gate.
    """
    if os.geteuid()!=0:raise PermissionError('RELEASE_POLICY_ROOT_REQUIRED')
    base=Path('/opt/console-mcp-deploy')
    return _bound_phase(base/'broker-policy.json',base/'broker.lock',expected_generation,
                        owner,lease_seconds,phase,source_path,sha,
                        expected_attestation_sha256,attest,now=None,trusted_uid=0)
