#!/usr/bin/python3
"""Root-owned, explicitly provisioned UNIX-socket adapter to the existing Ubuntu release controller.

Do not execute this source checkout as root. Install the reviewed file into the
root-owned /opt/console-mcp-deploy/release-broker.py before enabling its unit.
"""
import ast
import stat
import fcntl
import hashlib
import json
import math
import os
from pathlib import Path
import pwd
import re
import runpy
import socket
import signal
import struct
import subprocess
import sys
import threading
import time
import uuid

BASE = Path("/opt/console-mcp-deploy")
POLICY = BASE / "broker-policy.json"
SOCKET = Path("/run/console-mcp-release/release-broker.sock")
LOCK = BASE / "broker.lock"
SHA = re.compile(r"^[0-9a-f]{40}$")
OPERATIONS = frozenset(("status", "prepare", "validate", "activate", "rollback"))
# Separate protocol: evidence only, never a deployment transaction.
PREMERGE_OPERATION = "premerge-accept"
CONTROLLERS = {
    "seal": BASE / "release-preparer.py",
    "prepare": BASE / "prepare.py",
    "deploy": BASE / "deploy.py",
}
MAX_REQUEST = 4096
RUNS = BASE / "broker-runs"
TRANSACTIONS = BASE / "broker-transactions"
BUSY = threading.Lock()


def protected(path):
    stat = path.lstat()
    if path.is_symlink() or stat.st_uid != 0 or stat.st_mode & 0o022:
        raise RuntimeError("RELEASE_BROKER_UNTRUSTED_ADMIN_PATH")


class PolicySnapshot(dict):
    """Policy fields and digest from the same immutable file read."""

    def __init__(self, fields, digest):
        super().__init__(fields)
        self.generation = digest


def _policy_snapshot_at(path, trusted_uid):
    """Single bounded read anchored in a trusted no-follow directory chain."""
    import errno
    flags = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
    if not path.is_absolute() or ".." in path.parts:
        raise RuntimeError("RELEASE_BROKER_POLICY_PATH_INVALID")
    def trusted_dir(fd):
        st = os.fstat(fd)
        if not stat.S_ISDIR(st.st_mode) or st.st_uid not in (0, trusted_uid):
            raise RuntimeError("RELEASE_BROKER_UNTRUSTED_ADMIN_PATH")
        if st.st_mode & 0o022 and not (st.st_uid == 0 and st.st_mode & stat.S_ISVTX):
            raise RuntimeError("RELEASE_BROKER_UNTRUSTED_ADMIN_PATH")
    def no_acl(fd):
        try:
            os.getxattr(fd, "system.posix_acl_access")
        except OSError as e:
            if e.errno != errno.ENODATA:
                raise RuntimeError("RELEASE_BROKER_POLICY_ACL_UNVERIFIED") from e
        else:
            raise RuntimeError("RELEASE_BROKER_POLICY_EXTENDED_ACL")
    def stamp(st):
        return (st.st_dev, st.st_ino, st.st_mode, st.st_uid, st.st_gid,
                st.st_nlink, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
    fd = os.open("/", flags)
    try:
        trusted_dir(fd)
        no_acl(fd)
        for name in path.parent.parts[1:]:
            child = os.open(name, flags, dir_fd=fd)
            try:
                trusted_dir(child)
                no_acl(child)
            except BaseException:
                os.close(child)
                raise
            os.close(fd)
            fd = child
        parent = os.fstat(fd)
        if parent.st_uid != trusted_uid or parent.st_mode & 0o022:
            raise RuntimeError("RELEASE_BROKER_UNTRUSTED_ADMIN_PATH")
        no_acl(fd)
        member = os.open(path.name, os.O_RDONLY | os.O_NONBLOCK | os.O_NOFOLLOW | os.O_CLOEXEC, dir_fd=fd)
        try:
            before = os.fstat(member)
            if not stat.S_ISREG(before.st_mode) or before.st_uid != trusted_uid or before.st_mode & 0o077 or before.st_nlink != 1:
                raise RuntimeError("RELEASE_BROKER_UNTRUSTED_ADMIN_PATH")
            no_acl(member)
            if before.st_size > 1048576:
                raise RuntimeError("RELEASE_BROKER_POLICY_SIZE_INVALID")
            raw = bytearray()
            while True:
                chunk = os.read(member, 65536)
                if not chunk:
                    break
                raw.extend(chunk)
                if len(raw) > 1048576:
                    raise RuntimeError("RELEASE_BROKER_POLICY_SIZE_INVALID")
            if len(raw) != before.st_size or stamp(before) != stamp(os.fstat(member)) or stamp(before) != stamp(os.stat(path.name, dir_fd=fd, follow_symlinks=False)):
                raise RuntimeError("RELEASE_BROKER_POLICY_READ_DRIFT")
            # Detect replacement of the directory pathname as well as the file.
            if (parent.st_dev, parent.st_ino) != (path.parent.lstat().st_dev, path.parent.lstat().st_ino):
                raise RuntimeError("RELEASE_BROKER_POLICY_READ_DRIFT")
            no_acl(member)
            no_acl(fd)
            raw = bytes(raw)
        finally:
            os.close(member)
    finally:
        os.close(fd)
    data = exact_json(raw)
    if type(data) is not dict or type(data.get("schemaVersion")) is not int or data["schemaVersion"] != 1:
        raise RuntimeError("RELEASE_BROKER_POLICY_INVALID")
    # Retain legacy policies without leases, but reject malformed numeric JSON.
    def finite(value):
        if type(value) is float and not math.isfinite(value):
            raise ValueError("RELEASE_BROKER_POLICY_NONFINITE")
        if isinstance(value, dict):
            for v in value.values():finite(v)
        elif isinstance(value, list):
            for v in value:finite(v)
    finite(data)
    return PolicySnapshot(data, hashlib.sha256(raw).hexdigest())


def policy():
    return _policy_snapshot_at(POLICY, 0)


def policy_identity(config):
    """Non-secret authorization evidence for the authenticated broker peer."""
    return {
        "brokerPid": os.getpid(),
        "policyPath": str(POLICY),
        "policyGeneration": getattr(config, "generation", None),
        "authorizedSha": config.get("authorizedSha"),
        "enabledOperations": config.get("enabledOperations", []),
    }


def authorization_lease_failure(config, now=None):
    """Legacy policies remain valid; a present lease must be valid and live."""
    lease = config.get("authorizationLease")
    if lease is None:
        return None
    if (not isinstance(lease, dict)
            or not isinstance(lease.get("owner"), str)
            or not lease["owner"]
            or type(lease.get("expiresAt")) not in (int, float)
            or not math.isfinite(lease["expiresAt"])):
        return "RELEASE_POLICY_LEASE_INVALID"
    if lease["expiresAt"] <= (time.time() if now is None else now):
        return "RELEASE_POLICY_LEASE_EXPIRED"
    return None


def leased_phase_authority(config, operation, sha):
    """A phase is authorized by the exact freshly accepted root policy."""
    lease=config.get('authorizationLease')
    if lease is None:return None
    if authorization_lease_failure(config):raise RuntimeError('RELEASE_POLICY_LEASE_INVALID')
    owner=lease['owner'];source=config.get('sourcePath');generation=getattr(config,'generation',None)
    if (not re.fullmatch(r'[A-Za-z0-9_.:-]{1,128}',owner)
            or not isinstance(source,str) or not source.startswith('/home/alex/smartresponse/mcp/.worktrees/')
            or '..' in Path(source).parts or str(Path(source))!=source
            or not isinstance(generation,str) or not re.fullmatch('[a-f0-9]{64}',generation)
            or config.get('authorizedSha')!=sha or operation not in config.get('enabledOperations',[])):
        raise RuntimeError('RELEASE_TRANSACTION_OWNER_BINDING_INVALID')
    return {'owner':owner,'sourcePathSha256':hashlib.sha256(source.encode()).hexdigest(),
            'sha':sha,'operation':operation,'policyGeneration':generation,'expiresAt':lease['expiresAt']}


def managed_phase_failure(config,operation,transaction_id):
    if 'ownerLifecycle' not in config:
        return 'RELEASE_TRANSACTION_PHASE_PIN_INVALID' if 'authorizedTransactionId' in config else None
    marker=config.get('ownerLifecycle');lease=config.get('authorizationLease')
    if (type(marker) is not dict or marker.get('state')!='held' or type(lease) is not dict
            or marker.get('owner')!=lease.get('owner') or config.get('enabledOperations')!=[operation]):
        return 'RELEASE_TRANSACTION_MANAGED_POLICY_INVALID'
    if operation=='prepare' and 'authorizedTransactionId' not in config:return None
    if operation=='validate' and isinstance(transaction_id,str) and re.fullmatch('[a-f0-9]{32}',transaction_id):
        if config.get('authorizedTransactionId')==transaction_id:return None
        return 'RELEASE_TRANSACTION_PHASE_PIN_MISMATCH'
    if operation=='activate' and isinstance(transaction_id,str) and re.fullmatch('[a-f0-9]{32}',transaction_id):
        if marker.get('action')!='advance_activate':return 'RELEASE_TRANSACTION_MANAGED_PHASE_NOT_ADMITTED'
        if config.get('authorizedTransactionId')!=transaction_id:return 'RELEASE_TRANSACTION_PHASE_PIN_MISMATCH'
        pin=config.get('activationAdmissionSha256');expiry=config.get('activationAdmissionExpiresAt')
        if (not isinstance(pin,str) or not re.fullmatch('[a-f0-9]{64}',pin)
                or type(expiry) not in (int,float) or not math.isfinite(expiry) or time.time()>=expiry
                or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt'])
                or lease['expiresAt']!=expiry):
            return 'RELEASE_TRANSACTION_ACTIVATION_TICKET_INVALID'
        return None
    return 'RELEASE_TRANSACTION_MANAGED_PHASE_NOT_ADMITTED'


def transaction_owner_failure(transaction, authority):
    # Legacy receipts are readable, but may not be silently adopted by a leased
    # release track. Conversely a leased transaction cannot fall back to legacy.
    owner=transaction.get('releaseOwner')
    if owner is None:
        return None if authority is None else 'RELEASE_TRANSACTION_OWNER_REVIEW_REQUIRED'
    if authority is None or type(owner) is not dict:
        return 'RELEASE_TRANSACTION_OWNER_REVIEW_REQUIRED'
    expected={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
    if owner!=expected:return 'RELEASE_TRANSACTION_OWNER_MISMATCH'
    return None


def authorization_denied(sha, config):
    return {
        "ok": False,
        "status": "RELEASE_SHA_NOT_AUTHORIZED",
        "requestedSha": sha,
        "authorization": policy_identity(config),
    }


def run_executable(executable, args, timeout=1200):
    protected(executable)
    result = subprocess.run(
        ["/usr/bin/python3", "-I", str(executable), *args],
        capture_output=True, text=True, timeout=timeout, check=False,
        env={"PATH": "/usr/bin:/bin", "HOME": "/root"},
    )
    return {
        "ok": result.returncode == 0,
        "exitCode": result.returncode,
        "status": "RELEASE_CONTROLLER_COMPLETED" if result.returncode == 0 else "RELEASE_CONTROLLER_FAILED",
        "output": result.stdout[-8192:],
        "diagnostic": result.stderr[-2048:],
    }


def run(controller, args, timeout=1200):
    return run_executable(CONTROLLERS[controller], args, timeout=timeout)


def sealed_candidate(sha):
    """Return an existing candidate only after complete sealed provenance verification."""
    if not isinstance(sha, str) or SHA.fullmatch(sha) is None:
        raise RuntimeError('RELEASE_FULL_SHA_REQUIRED')
    selector = BASE / 'release-store-selector.py'
    installed_verifier = BASE / 'deploy.py'
    protected(BASE)
    protected(selector)
    protected(installed_verifier)
    store = runpy.run_path(str(selector), run_name='broker_store_selector')['store'](BASE)
    protected(store)
    candidate = store / sha
    protected(candidate)
    if candidate.resolve(strict=True).parent != store.resolve(strict=True):
        raise RuntimeError('RELEASE_CANDIDATE_OUTSIDE_PROTECTED_STORE')
    verified = runpy.run_path(str(installed_verifier), run_name='broker_sealed_verifier')['verify'](candidate)
    required = {'sourceCommit', 'buildFingerprint', 'files', 'lockfileSha256'}
    if not isinstance(verified, dict) or set(verified) != required:
        raise RuntimeError('RELEASE_CANDIDATE_MANIFEST_INVALID')
    files = verified.get('files')
    if (verified.get('sourceCommit') != sha
            or not isinstance(verified.get('buildFingerprint'), str)
            or re.fullmatch(r'[0-9a-f]{16}', verified['buildFingerprint']) is None
            or not isinstance(verified.get('lockfileSha256'), str)
            or re.fullmatch(r'[0-9a-f]{64}', verified['lockfileSha256']) is None
            or not isinstance(files, dict) or not files
            or files.get('package-lock.json') != verified['lockfileSha256']):
        raise RuntimeError('RELEASE_CANDIDATE_PROVENANCE_INVALID')
    controller_root = 'ops/ubuntu/deployment/'
    for name in ('prepare.py', 'deploy.py', 'gates.py', 'release-store-selector.py'):
        digest = files.get(controller_root + name)
        if not isinstance(digest, str) or re.fullmatch(r'[0-9a-f]{64}', digest) is None:
            raise RuntimeError('RELEASE_CANDIDATE_PROVENANCE_INVALID')
    return candidate


def sealed_candidate_exists(sha):
    """Check only the protected exact-SHA path; verification is mandatory before reuse."""
    if not isinstance(sha, str) or SHA.fullmatch(sha) is None:
        raise RuntimeError('RELEASE_FULL_SHA_REQUIRED')
    selector = BASE / 'release-store-selector.py'
    protected(BASE)
    protected(selector)
    store = runpy.run_path(str(selector), run_name='broker_store_selector')['store'](BASE)
    protected(store)
    candidate = store / sha
    if candidate.is_symlink():
        raise RuntimeError('RELEASE_CANDIDATE_OUTSIDE_PROTECTED_STORE')
    return candidate.exists()


def sealed_candidate_prepare(sha):
    """Run preparation only from the fully verified protected sealed candidate.

    Installed prepare.py intentionally rejects preparing from BASE. The existing
    installed deploy verifier must authenticate all candidate bytes before any
    candidate controller code is executed as root.
    """
    candidate = sealed_candidate(sha)
    source = candidate / 'ops' / 'ubuntu' / 'deployment'
    for name in ('prepare.py', 'deploy.py', 'gates.py', 'release-store-selector.py'):
        protected(source / name)
    return run_executable(source / 'prepare.py', ['prepare', '--sha', sha])


def registry_status():
    try:
        protected(BASE / "registry.json")
        registry = json.loads((BASE / "registry.json").read_text())
        selected = {key: registry.get(key) for key in ("candidate", "rollback", "sourceSHA")}
    except (FileNotFoundError, ValueError, RuntimeError):
        selected = None
    try:
        journal = json.loads((BASE / "transaction.json").read_text())
        phase = journal.get("phase")
    except (FileNotFoundError, ValueError):
        phase = None
    try:
        result = subprocess.run(
            ["/usr/bin/systemctl", "show", "console-mcp.service", "-p", "MainPID", "-p", "ActiveState",
             "-p", "BindReadOnlyPaths"],
            capture_output=True, text=True, timeout=10, check=False
        )
        unit = dict(line.split("=", 1) for line in result.stdout.splitlines() if "=" in line)
    except (OSError, subprocess.TimeoutExpired):
        unit = {}
    loaded = None
    for binding in unit.get("BindReadOnlyPaths", "").split():
        parts = binding.split(":")
        if len(parts) >= 2 and parts[1] == "/home/alex/smartresponse/mcp/console-mcp/dist":
            identity = Path(parts[0]).parent.name
            if SHA.fullmatch(identity):
                loaded = identity
    return {"ok": True, "status": "RELEASE_BROKER_AVAILABLE", "registry": selected, "transactionPhase": phase,
            "runtime": {"pid": unit.get("MainPID"), "activeState": unit.get("ActiveState"),
                        "loadedRelease": loaded}}


def premerge_process_identity(pid):
    if not re.fullmatch(r'[1-9][0-9]*',str(pid)):raise RuntimeError('RELEASE_PREMERGE_PID_UNKNOWN')
    boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    text=(Path('/proc')/str(pid)/'stat').read_text();end=text.rfind(')')
    if end<0 or text.split(' ',1)[0]!=str(pid) or not re.fullmatch(r'[0-9a-f-]{36}',boot):raise RuntimeError('RELEASE_PREMERGE_PID_UNKNOWN')
    start=text[end+2:].split()[19]
    if not start.isdecimal():raise RuntimeError('RELEASE_PREMERGE_PID_UNKNOWN')
    return {'bootId':boot,'pid':str(pid),'startTicks':start}


def premerge_production_snapshot():
    state=registry_status()
    runtime=state.get('runtime') or {}
    if state.get('ok') is not True or runtime.get('activeState')!='active' or not re.fullmatch(r'[1-9][0-9]*',str(runtime.get('pid'))) or not SHA.fullmatch(str(runtime.get('loadedRelease'))):
        raise RuntimeError('RELEASE_PREMERGE_RUNTIME_IDENTITY_UNKNOWN')
    files={}
    for name in ('registry.json','transaction.json'):
        path=BASE/name
        if path.exists():
            protected(path);files[name]=hashlib.sha256(path.read_bytes()).hexdigest()
        else:files[name]=None
    if files['registry.json'] is None:raise RuntimeError('RELEASE_PREMERGE_REGISTRY_UNKNOWN')
    identity=premerge_process_identity(runtime['pid'])
    if registry_status()!=state or premerge_process_identity(runtime['pid'])!=identity:raise RuntimeError('RELEASE_PREMERGE_RUNTIME_RACE')
    return {'runtime':state,'protectedState':files,'processIdentity':identity}


def run_premerge_executable(operator,args,timeout=1200,lock_fd=None):
    protected(operator)
    command=['/usr/bin/python3','-I','-B',str(operator),*args]
    with subprocess.Popen(command,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,start_new_session=True,pass_fds=() if lock_fd is None else (lock_fd,),env={'PATH':'/usr/bin:/bin','HOME':'/root'}) as proc:
        try:out,err=proc.communicate(timeout=timeout)
        except BaseException:
            try:os.killpg(proc.pid,signal.SIGKILL)
            except ProcessLookupError:pass
            proc.communicate(timeout=10);raise
        return {'ok':proc.returncode==0,'exitCode':proc.returncode,'status':'RELEASE_CONTROLLER_COMPLETED' if proc.returncode==0 else 'RELEASE_CONTROLLER_FAILED','output':out[-8192:],'diagnostic':err[-2048:]}


def premerge_cleanup_helper(sha):
    path=BASE/'premerge-policy.json';helper=BASE/'premerge-provision.py'
    protected(BASE);protected(path);protected(helper)
    p=json.loads(path.read_bytes())
    if p.get('schemaVersion')!=3 or p.get('sha')!=sha or set(p.get('operators',{}))!={'premerge-provision.py','premerge-admission.py','premerge-bwrap-launcher.py'}:
        raise RuntimeError('RELEASE_PREMERGE_ADMIN_POLICY_REQUIRED')
    for name,pin in p['operators'].items():
        file=BASE/name;protected(file)
        if not re.fullmatch(r'[a-f0-9]{64}',str(pin)) or hashlib.sha256(file.read_bytes()).hexdigest()!=pin:raise RuntimeError('RELEASE_PREMERGE_OPERATOR_PIN')
    return runpy.run_path(str(helper),run_name='installed_premerge_cleanup')['cleanup_run']


def execute_operation(operation, sha, config, admission_run=None, lock_fd=None, expected_binding=None):
    if operation == PREMERGE_OPERATION:
        # Only an independently installed, root-owned operator can execute this path.
        # Never import or execute candidate controller code as root.
        current=policy()
        if getattr(current,'generation',None)!=getattr(config,'generation',None) or current.get('premergeAuthorization')!=config.get('premergeAuthorization'):
            return {'ok':False,'status':'RELEASE_PREMERGE_POLICY_CHANGED'}
        lease=current.get('premergeAuthorization')
        if not isinstance(lease,dict) or lease.get('sha')!=sha or authorization_lease_failure({'authorizationLease':lease}):
            return {'ok':False,'status':'RELEASE_PREMERGE_AUTHORIZATION_EXPIRED'}
        operator=BASE/'premerge-admission.py'
        protected(BASE);protected(operator)
        cleanup=premerge_cleanup_helper(sha)
        admission_run=admission_run or 'm7-'+uuid.uuid4().hex[:8]
        if not re.fullmatch(r'm7-[0-9a-f]{8}',admission_run) or os.path.lexists(BASE/'premerge-evidence'/admission_run):raise RuntimeError('RELEASE_PREMERGE_RUN_COLLISION')
        before=premerge_production_snapshot();after=None;failures=[];cleaned=[]
        try:
            result=run_premerge_executable(operator,['--sha',sha,'--run-id',admission_run],timeout=1200,lock_fd=lock_fd)
        except (OSError,ValueError,RuntimeError,subprocess.SubprocessError) as error:
            result={'ok':False,'status':'RELEASE_PREMERGE_CONTROLLER_EXCEPTION','errorType':type(error).__name__}
        finally:
            try:cleaned=cleanup(admission_run)
            except BaseException as error:failures.append('cleanup:'+type(error).__name__)
            try:after=premerge_production_snapshot()
            except BaseException as error:failures.append('continuity:'+type(error).__name__)
        if before!=after or failures:return {'ok':False,'status':'RELEASE_PREMERGE_PRODUCTION_DRIFT' if before!=after else 'RELEASE_PREMERGE_CLEANUP_FAILED','admissionRunId':admission_run,'failures':failures,'productionChanged':None if after is None else before!=after}
        result['admissionRunId']=admission_run;result['cleanedUnits']=cleaned;result['productionChanged']=False
        current=policy()
        if getattr(current,'generation',None)!=getattr(config,'generation',None) or current.get('premergeAuthorization')!=lease or authorization_lease_failure({'authorizationLease':lease}):
            return {'ok':False,'status':'RELEASE_PREMERGE_POLICY_CHANGED'}
        if result.get('ok'):
            try:receipt=json.loads(result['output'])
            except (KeyError,TypeError,ValueError):return {'ok':False,'status':'RELEASE_PREMERGE_RECEIPT_INVALID'}
            if type(receipt) is not dict or receipt.get('status')!='RELEASE_PREMERGE_ACCEPTANCE_PASS' or receipt.get('sourceSHA')!=sha or receipt.get('activationEligible') is not False or receipt.get('productionChanged') is not False or receipt.get('proof',{}).get('expectedBaselineVerified') is not True or not re.fullmatch(r'[a-f0-9]{64}',str(receipt.get('cleanupSha256'))):
                return {'ok':False,'status':'RELEASE_PREMERGE_RECEIPT_INVALID'}
        return result
    if operation == "prepare":
        source = config.get("sourcePath")
        if not isinstance(source, str) or not source.startswith("/home/alex/smartresponse/mcp/.worktrees/"):
            return {"ok": False, "status": "RELEASE_SOURCE_NOT_CONFIGURED"}
        if not sealed_candidate_exists(sha):
            sealed = run("seal", ["--source", source, "--sha", sha, "--seal"])
            if not sealed["ok"]:
                return sealed
        # Preparation, not validation, creates the immutable deployment generation.
        # Bind the transaction only after the sealed candidate controller has
        # created registry.json and its protected rollback checkpoint.
        return sealed_candidate_prepare(sha)
    if operation == "validate":
        current = registry_status()
        registry = current.get("registry") or {}
        if (registry.get("candidate") == sha and registry.get("sourceSHA") == sha
                and current.get("transactionPhase") == "committed"
                and current.get("runtime", {}).get("loadedRelease") == sha
                and current.get("runtime", {}).get("activeState") == "active"):
            return {
                "ok": False,
                "status": "RELEASE_ALREADY_ACTIVE",
                "failedGate": "candidate_must_not_be_loaded_release",
                "subsystem": "release-broker",
                "observedEvidence": {"sourceSHA": sha, "runtimePid": current["runtime"].get("pid")},
                "safeRemedy": "Use read-only full attestation and post-switch health; prepare a different sealed SHA for candidate validation.",
                "humanRequired": False,
                "retryable": False,
            }
        # Validation must not prepare again: doing so replaces the checkpoint
        # already sealed into the transaction's deployment binding.
        return run("prepare", ["validate", "--sha", sha])
    if operation in ("activate", "rollback"):
        current = registry_status()["registry"]
        if not current or current.get("sourceSHA") != sha:
            return {"ok": False, "status": "RELEASE_REGISTRY_SHA_MISMATCH"}
        # Managed activation must never fall back to the legacy Console-only path.
        if 'ownerLifecycle' in config and (operation!='activate' or not isinstance(expected_binding,dict)
                or 'pairedJournalBinding' not in expected_binding or 'browsingPair' not in expected_binding):
            return {"ok":False,"status":"RELEASE_MANAGED_PAIRED_OPERATION_NOT_ADMITTED"}
        # Existing deploy controller retains its own protected lock and gates.
        if expected_binding is not None and 'browsingPair' in expected_binding:
            if operation!='activate' or 'pairedJournalBinding' not in expected_binding:
                return {"ok":False,"status":"RELEASE_PAIRED_OPERATION_NOT_ADMITTED"}
            args=["apply","--registry-sha256",expected_binding["registrySha256"]]
            if 'ownerLifecycle' in config:
                pin=config.get('activationAdmissionSha256')
                if (not isinstance(pin,str) or not re.fullmatch('[a-f0-9]{64}',pin)):
                    return {"ok":False,"status":"RELEASE_TRANSACTION_ACTIVATION_TICKET_INVALID"}
                args.extend(["--activation-admission-sha256",pin])
            return run("deploy",args)
        return run("deploy", ["apply" if operation == "activate" else "rollback"])
    return {"ok": False, "status": "RELEASE_OPERATION_INVALID"}


def record(run_id, payload):
    RUNS.mkdir(mode=0o700, exist_ok=True)
    protected(RUNS)
    target = RUNS / (run_id + ".json")
    temporary = RUNS / (run_id + "." + uuid.uuid4().hex + ".tmp")
    content = (json.dumps(payload, separators=(",", ":")) + "\n").encode()
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, target)
        dir_fd = os.open(RUNS, os.O_DIRECTORY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    finally:
        if temporary.exists():
            temporary.unlink()


def read_record(run_id):
    if not isinstance(run_id, str) or not re.fullmatch(r"[0-9a-f]{32}", run_id):
        return {"ok": False, "status": "RELEASE_RUN_ID_INVALID"}
    try:
        protected(RUNS)
        target = RUNS / (run_id + ".json")
        protected(target)
        data = json.loads(target.read_text())
        return {"ok": True, "status": "RELEASE_OPERATION_STATUS", "run": data}
    except (FileNotFoundError, ValueError, RuntimeError):
        return {"ok": False, "status": "RELEASE_RUN_NOT_FOUND"}


def write_transaction(transaction_id, payload):
    TRANSACTIONS.mkdir(mode=0o700, exist_ok=True)
    protected(TRANSACTIONS)
    target = TRANSACTIONS / (transaction_id + ".json")
    temporary = TRANSACTIONS / (transaction_id + "." + uuid.uuid4().hex + ".tmp")
    content = (json.dumps(payload, separators=(",", ":")) + "\n").encode()
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, target)
        dir_fd = os.open(TRANSACTIONS, os.O_DIRECTORY)
        try:
            os.fsync(dir_fd)
        finally:
            os.close(dir_fd)
    finally:
        if temporary.exists():
            temporary.unlink()


def read_transaction(transaction_id):
    if not isinstance(transaction_id, str) or not re.fullmatch(r"[0-9a-f]{32}", transaction_id):
        return {"ok": False, "status": "RELEASE_TRANSACTION_ID_INVALID"}
    try:
        protected(TRANSACTIONS)
        target = TRANSACTIONS / (transaction_id + ".json")
        protected(target)
        transaction = exact_json(stable_member(target, limit=1024*1024))
        if (type(transaction) is not dict or type(transaction.get("schemaVersion")) is not int
                or transaction["schemaVersion"] != 1 or transaction.get("transactionId") != transaction_id):
            raise RuntimeError("RELEASE_TRANSACTION_EVIDENCE_INVALID")
        return {"ok": True, "status": "RELEASE_TRANSACTION_STATUS", "transaction": transaction}
    except FileNotFoundError:
        return {"ok": False, "status": "RELEASE_TRANSACTION_NOT_FOUND"}
    except (OSError, ValueError, RuntimeError):
        return {"ok": False, "status": "RELEASE_TRANSACTION_EVIDENCE_INVALID"}


def exact_json(raw):
    def unique(pairs):
        result={}
        for k,v in pairs:
            if k in result:raise ValueError('RELEASE_DUPLICATE_JSON')
            result[k]=v
        return result
    def reject_constant(_):raise ValueError('RELEASE_NONFINITE_JSON')
    return json.loads(raw,object_pairs_hook=unique,parse_constant=reject_constant)

def stable_member(path,limit=32*1024*1024):
    protected(path)
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_gid,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
    a=path.lstat()
    if not stat.S_ISREG(a.st_mode) or a.st_nlink!=1 or a.st_size>limit:raise RuntimeError('RELEASE_ADMIN_MEMBER_INVALID')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        if stamp(os.fstat(f.fileno()))!=stamp(a):raise RuntimeError('RELEASE_ADMIN_MEMBER_DRIFT')
        raw=f.read(limit+1)
        if len(raw)!=a.st_size or stamp(os.fstat(f.fileno()))!=stamp(a) or stamp(path.lstat())!=stamp(a):
            raise RuntimeError('RELEASE_ADMIN_MEMBER_DRIFT')
    return raw

def paired_validator(registry):
    # Verify exact installed operator bytes BEFORE importing the pure
    # journal validator and its fixed sibling dependencies.
    h=registry.get('operatorHashes')
    if type(h) is not dict:raise RuntimeError('RELEASE_PAIRED_OPERATOR_HASHES')
    def member(name):
        if not re.fullmatch('[a-z0-9-]+[.](py|mjs|ps1)',name):raise RuntimeError('RELEASE_PAIRED_OPERATOR_SCOPE')
        raw=stable_member(BASE/name)
        if hashlib.sha256(raw).hexdigest()!=h.get(name):raise RuntimeError('RELEASE_PAIRED_OPERATOR_PIN')
        return raw
    tree=ast.parse(member('prepare.py'))
    values=[n.value for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='OPERATORS' for t in n.targets)]
    if len(values)!=1:raise RuntimeError('RELEASE_PAIRED_OPERATOR_DECLARATION')
    names=ast.literal_eval(values[0])
    required={'prepare.py','deploy.py','browsing-pair-cutover.py','browsing-pair-maintenance.py','browsing-pair-resume.py','browsing-pair-journal-adoption.py','browsing-pair-repo-tunnel-transition.py','browsing-pair-guarded-rollback.py','browsing-pair-producer-transition.py','admission-lock.py','browsing-pair-release-fence.py'}
    if type(names) is not tuple or len(names)!=len(set(names)) or set(names)!=set(h) or not required<=set(names):
        raise RuntimeError('RELEASE_PAIRED_OPERATOR_SET')
    for name in names:member(name)
    return runpy.run_path(str(BASE/'browsing-pair-cutover.py'),run_name='broker_paired_journal_validator')

def deployment_binding(sha):
    registry_path = BASE / "registry.json"
    protected(registry_path)
    registry_raw=stable_member(registry_path)
    registry=exact_json(registry_raw)
    checkpoint = registry.get("checkpoint")
    rollback = registry.get("rollback")
    if (registry.get("schemaVersion") != 2 or registry.get("candidate") != sha
            or registry.get("sourceSHA") != sha or not isinstance(checkpoint, str)
            or not re.fullmatch(r"[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}", checkpoint)
            or not isinstance(rollback, str)
            or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]{0,100}", rollback)
            or not isinstance(registry.get("oldPid"), int) or registry["oldPid"] <= 0
            or not isinstance(registry.get("rollbackRegistryFingerprint"), str)
            or not registry["rollbackRegistryFingerprint"]):
        raise RuntimeError("RELEASE_DEPLOYMENT_GENERATION_INVALID")
    checkpoint_path = BASE / "checkpoints" / checkpoint
    protected(checkpoint_path)
    if not checkpoint_path.is_dir():
        raise RuntimeError("RELEASE_ROLLBACK_CHECKPOINT_MISSING")
    binding = {
        "candidate": registry["candidate"],
        "sourceSHA": registry["sourceSHA"],
        "deploymentGeneration": checkpoint,
        "rollbackCheckpoint": checkpoint,
        "rollbackIdentity": rollback,
        "oldPid": registry["oldPid"],
        "rollbackRegistryFingerprint": registry["rollbackRegistryFingerprint"],
    }
    if 'browsingPair' in registry:
        pair=registry['browsingPair']
        fields={'status','consoleSHA','browsingSHA','consoleManifestSha256','browsingManifestSha256','leaseModuleSha256','workerSha256','activationEligible','policySha256'}
        if (type(pair) is not dict or not (set(pair)==fields or (set(pair)==fields|{'workerSource'} and pair['workerSource']=='console')) or pair['status']!='BROWSING_PAIR_INVENTORY_PASS'
                or pair['consoleSHA']!=sha or pair['activationEligible'] is not False
                or not isinstance(pair['browsingSHA'],str) or SHA.fullmatch(pair['browsingSHA']) is None
                or any(not isinstance(pair[n],str) or re.fullmatch('[0-9a-f]{64}',pair[n]) is None for n in fields if n.endswith('Sha256'))):
            raise RuntimeError('RELEASE_PAIR_BINDING_INVALID')
        binding['browsingPair']=pair
        plan=registry.get('browsingRuntimePlan')
        if (type(plan) is not dict or set(plan)!={'schemaVersion','pair','baseline','files','activationEligible'}
                or type(plan['schemaVersion']) is not int or plan['schemaVersion'] not in (1,2) or plan['pair']!=pair
                or plan['activationEligible'] is not False or type(plan['files']) is not dict or len(plan['files'])!=6
                or any(not isinstance(k,str) or not k.startswith('/') or not isinstance(v,str) or re.fullmatch('[0-9a-f]{64}',v) is None for k,v in plan['files'].items())
                or (plan['schemaVersion']==1 and plan['baseline']!={'consolePid':registry['oldPid'],'workerState':'inactive','watchdogState':'inactive','leaseRootExisted':False})
                or (plan['schemaVersion']==2 and registry.get('guardedRollback',{}).get('schemaVersion')!=2)):
            raise RuntimeError('RELEASE_PAIR_RUNTIME_PLAN_INVALID')
        binding['browsingRuntimePlan']=plan
    elif 'browsingRuntimePlan' in registry:
        raise RuntimeError('RELEASE_PAIR_RUNTIME_PLAN_WITHOUT_PAIR')
    # Legacy pair inventory records remain readable but never authorize
    # guarded activation. Any guarded fields require the full contract.
    guarded=('maintenanceBootstrap','guardedRollback','checkpointManifestSha256')
    if any(k in registry for k in guarded):
        if 'browsingPair' not in registry or any(registry.get(k) is None for k in guarded):
            raise RuntimeError('RELEASE_GUARDED_BINDING_INCOMPLETE')
        validator=paired_validator(registry)
        b=validator['binding'](registry)
        if b.get('maintenanceBootstrap') is None or b.get('guardedRollback') is None or b['maintenanceBootstrap']['activationApprovalSha256']!=b['guardedRollback']['admissionSha256']:
            raise RuntimeError('RELEASE_GUARDED_BINDING_INVALID')
        binding['pairedJournalBinding']=b
        binding['pairedJournalBindingSha256']=validator['pin'](b)
        binding['registrySha256']=hashlib.sha256(registry_raw).hexdigest()
        binding['operatorHashes']=registry['operatorHashes']
        if stable_member(registry_path)!=registry_raw:raise RuntimeError('RELEASE_GUARDED_REGISTRY_DRIFT')
    return binding


def exact_prepare_receipt(evidence, binding, sha):
    """Authenticate the controller's claimed prepare result against the binding.

    A successful exit alone is not a prepared-generation receipt.
    This does not grant policy authority or establish continuous live custody.
    """
    if (type(evidence) is not dict or type(binding) is not dict
            or evidence.get('ok') is not True
            or type(evidence.get('exitCode')) is not int or evidence['exitCode']!=0
            or evidence.get('status')!='RELEASE_CONTROLLER_COMPLETED'):
        return False
    output=evidence.get('output')
    if not isinstance(output,str) or len(output)>8192:return False
    try:result=exact_json(output)
    except (ValueError,TypeError,RecursionError):return False
    return (type(result) is dict and result.get('prepared') is True
            and result.get('productionRestarted') is False
            and binding.get('candidate')==binding.get('sourceSHA')==sha
            and result.get('sourceSHA')==sha
            and isinstance(binding.get('rollbackIdentity'),str)
            and result.get('rollback')==binding['rollbackIdentity']
            and isinstance(binding.get('deploymentGeneration'),str)
            and binding['deploymentGeneration']==binding.get('rollbackCheckpoint')
            and result.get('checkpoint')==binding['deploymentGeneration'])

def prepare_evidence_matches(transaction, sha):
    evidence=transaction.get('evidence')
    return (type(evidence) is dict and transaction.get('sha')==sha
            and exact_prepare_receipt(evidence.get('prepare'),transaction.get('deploymentBinding'),sha))

def transaction_generation_matches(transaction, sha):
    expected = transaction.get("deploymentBinding")
    if not isinstance(expected, dict):
        return False
    try:
        return deployment_binding(sha) == expected
    except (FileNotFoundError, ValueError, RuntimeError):
        return False


def validation_retirement_witness():
    # No service effects. Execute only the exact installed, registry-pinned
    # observer bytes; never authorize recovery from PID=0 alone.
    registry_raw=stable_member(BASE/'registry.json')
    registry=exact_json(registry_raw)
    hashes=registry.get('operatorHashes')
    if type(hashes) is not dict:
        raise RuntimeError('RELEASE_VALIDATION_RETIREMENT_PIN_MISSING')
    pinned={}
    for name in ('browsing-pair-release-fence.py','browsing-pair-host-service.py'):
        raw=stable_member(BASE/name)
        if hashlib.sha256(raw).hexdigest()!=hashes.get(name):
            raise RuntimeError('RELEASE_VALIDATION_RETIREMENT_OPERATOR_DRIFT')
        pinned[name]=raw
    if stable_member(BASE/'registry.json')!=registry_raw:
        raise RuntimeError('RELEASE_VALIDATION_RETIREMENT_REGISTRY_DRIFT')
    # Admit and compile the whole observer pair before executing either module.
    compiled={name:compile(raw,str(BASE/name),'exec') for name,raw in pinned.items()}
    modules={}
    for name,code in compiled.items():
        namespace={'__name__':'broker_validation_retirement','__file__':str(BASE/name)}
        exec(code,namespace)
        modules[name]=namespace
    try:
        retired=modules['browsing-pair-release-fence.py']['require_retired'](modules['browsing-pair-host-service.py']['empty'])
    except (OSError,ValueError,RuntimeError,subprocess.SubprocessError) as error:
        raise RuntimeError('RELEASE_VALIDATION_RETIREMENT_UNVERIFIED') from error
    if retired is not True:
        raise RuntimeError('RELEASE_VALIDATION_RETIREMENT_UNVERIFIED')
    if stable_member(BASE/'registry.json')!=registry_raw:
        raise RuntimeError('RELEASE_VALIDATION_RETIREMENT_REGISTRY_DRIFT')
    for name in modules:
        if hashlib.sha256(stable_member(BASE/name)).hexdigest()!=hashes[name]:
            raise RuntimeError('RELEASE_VALIDATION_RETIREMENT_OPERATOR_DRIFT')
    return {'registrySha256':hashlib.sha256(registry_raw).hexdigest(),'unitsRetired':True}


def history_context(observation, owner, transaction_id):
    """Bind review to the live state, not the replaceable broker operator bytes."""
    if type(observation) is not dict or type(observation.get('validatedIncumbent')) is not dict:
        raise RuntimeError('RELEASE_HISTORY_OBSERVATION_INVALID')
    proof=observation['validatedIncumbent']
    context={k:observation.get(k) for k in ('brokerPolicySha256','registrySha256','transactionSha256',
             'loadedRelease','runtime','processIdentity','validatedIncumbent')}
    if (proof.get('transactionId')!=transaction_id or proof.get('activationEligible') is not False
            or proof.get('validationUnitsRetired') is not True
            or any(not re.fullmatch('[a-f0-9]{64}',str(context[k])) for k in ('brokerPolicySha256','registrySha256','transactionSha256'))
            or not re.fullmatch('[a-f0-9]{64}',str(proof.get('transactionSha256')))
            or not isinstance(proof.get('checkpoint'),str)):
        raise RuntimeError('RELEASE_HISTORY_OBSERVATION_INVALID')
    return dict(owner=owner,transactionId=transaction_id,observation=context)


def history_approval(history, observation, owner, transaction_id):
    """Explicit administrator attestation, never inferred from review proposals.

    The installed caller admits the exact private approval document. Review
    of external historical evidence is an administrative responsibility;
    this function checks scope, custody bindings and structural exclusions.
    """
    if (type(history) is not dict or set(history)!={'schemaVersion','purpose','contextSha256','receiptInventorySha256',
            'reviewer','reviewedAt','decisions'} or type(history['schemaVersion']) is not int or history['schemaVersion']!=1
            or history['purpose']!='legacy_retirement_without_replay'
            or not re.fullmatch('[a-f0-9]{64}',str(history['receiptInventorySha256']))
            or not isinstance(history['reviewer'],str) or not re.fullmatch('[A-Za-z0-9_.:@-]{1,128}',history['reviewer'])
            or type(history['reviewedAt']) not in (int,float) or not math.isfinite(history['reviewedAt'])
            or not 0<history['reviewedAt']<=time.time()
            or type(history['decisions']) is not dict or not 0<len(history['decisions'])<=8192):
        raise RuntimeError('RELEASE_HISTORY_APPROVAL_INVALID')
    context=history_context(observation,owner,transaction_id)
    digest=lambda x:hashlib.sha256(json.dumps(x,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
    if history['contextSha256']!=digest(context):
        raise RuntimeError('RELEASE_HISTORY_CONTEXT_DRIFT')
    for key,decision in history['decisions'].items():
        if (not re.fullmatch('(runs|transactions)/[a-f0-9]{32}[.]json',key)
                or key=='transactions/'+transaction_id+'.json' or type(decision) is not dict
                or set(decision)!={'receiptSha256','decision','rationale','evidenceSha256'}
                or decision['decision']!='retire_without_replay'
                or not re.fullmatch('[a-f0-9]{64}',str(decision['receiptSha256']))
                or not isinstance(decision['rationale'],str) or not 32<=len(decision['rationale'].strip())<=4096
                or type(decision['evidenceSha256']) is not list or not 1<=len(decision['evidenceSha256'])<=32
                or any(not isinstance(x,str) or not re.fullmatch('[a-f0-9]{64}',x) for x in decision['evidenceSha256'])
                or len(set(decision['evidenceSha256']))!=len(decision['evidenceSha256'])
                or decision['receiptSha256'] in decision['evidenceSha256']):
            raise RuntimeError('RELEASE_HISTORY_DECISION_INVALID')
    return digest(history)


def historical_receipt_eligible(label,item,validated):
    """No generic skip: exclude live/unknown/managed/review-required records."""
    op=item.get('operation');state=item.get('state')
    if op not in ('prepare','validate','activate') or 'releaseOwner' in item or 'phaseAuthority' in item:
        return False
    evidence=item.get('evidence') if label=='transactions' else {op:item.get('result')}
    if (type(evidence) is not dict or not evidence or any(type(e) is not dict
            or (e.get('authorizationReviewRequired') is not None and e.get('authorizationReviewRequired') is not False)
            or e.get('pairedDisposition')=='review_required'
            or (e.get('automaticRetryAllowed') is not None and e.get('automaticRetryAllowed') is not False) for e in evidence.values())):
        return False
    terminal=evidence.get(op)
    if type(terminal) is not dict or not isinstance(terminal.get('status'),str):
        return False
    if label=='runs':
        return (state=='failed' and terminal.get('ok') is False
                and terminal['status'] in ('RELEASE_CONTROLLER_FAILED','RELEASE_CONTROLLER_EXCEPTION',
                                           'RELEASE_BROKER_WORKER_FAILED'))
    if type(item.get('schemaVersion')) is not int or item['schemaVersion']!=1:
        return False
    binding=item.get('deploymentBinding')
    if binding is not None:
        if (type(binding) is not dict or binding.get('candidate')!=item['sha'] or binding.get('sourceSHA')!=item['sha']
                or not isinstance(binding.get('deploymentGeneration'),str)
                or binding['deploymentGeneration']==validated.get('checkpoint')):
            return False
    if state in ('prepared','validated'):
        return (type(binding) is dict and state=={'prepare':'prepared','validate':'validated'}.get(op)
                and terminal.get('ok') is True and prepare_evidence_matches(item,item['sha']))
    return (state==op+'_failed' and terminal.get('ok') is False
            and terminal['status'] in ('RELEASE_CONTROLLER_FAILED','RELEASE_CONTROLLER_EXCEPTION',
                                       'RELEASE_SOURCE_NOT_CONFIGURED','RELEASE_ALREADY_ACTIVE',
                                       'RELEASE_BROKER_WORKER_FAILED'))


def owner_handoff_receipts(validated=None, *, history=None):
    """Conservative durable inventory: unknown receipts require reconciliation."""
    inventory={}
    matched=False
    retired=set()
    if history is not None and (validated is None or type(history) is not dict or type(history.get('decisions')) is not dict):
        raise RuntimeError('RELEASE_HISTORY_APPROVAL_SCOPE')
    if validated is not None and (type(validated) is not dict
            or not re.fullmatch('[a-f0-9]{32}',str(validated.get('transactionId')))
            or not re.fullmatch('[a-f0-9]{64}',str(validated.get('transactionSha256')))):
        raise RuntimeError('RELEASE_OWNER_VALIDATED_PIN_INVALID')
    for label,folder,field,allowed in (
            ('runs',RUNS,'runId',{'succeeded'}),
            ('transactions',TRANSACTIONS,'transactionId',{'activated','rolled_back'})):
        protected(folder)
        if not folder.is_dir():raise RuntimeError('RELEASE_OWNER_RECEIPT_DIRECTORY')
        entries=sorted(folder.iterdir())
        if len(entries)>4096:raise RuntimeError('RELEASE_OWNER_RECEIPT_CAPACITY')
        for entry in entries:
            if not re.fullmatch('[a-f0-9]{32}[.]json',entry.name):
                raise RuntimeError('RELEASE_OWNER_RECEIPT_UNKNOWN')
            raw=stable_member(entry,limit=1024*1024)
            item=exact_json(raw)
            exact_validated=(validated is not None and label=='transactions'
                and entry.stem==validated['transactionId'] and hashlib.sha256(raw).hexdigest()==validated['transactionSha256']
                and type(item) is dict and item.get('state')=='validated' and item.get('operation')=='validate')
            key=label+'/'+entry.name
            digest=hashlib.sha256(raw).hexdigest()
            approved=history['decisions'].get(key) if history is not None else None
            historical=(approved is not None and not exact_validated and type(item) is dict
                and item.get('state') not in allowed and approved.get('receiptSha256')==digest
                and historical_receipt_eligible(label,item,validated))
            if (type(item) is not dict or item.get(field)!=entry.stem
                    or not isinstance(item.get('sha'),str) or not SHA.fullmatch(item['sha'])
                    or (item.get('state') not in allowed and not exact_validated and not historical)):
                raise RuntimeError('RELEASE_OWNER_TRANSACTION_UNRESOLVED')
            if exact_validated:
                evidence=item.get('evidence')
                if (type(item.get('schemaVersion')) is not int or item['schemaVersion']!=1 or type(evidence) is not dict
                        or set(evidence)!={'prepare','validate'} or any(type(e) is not dict or e.get('ok') is not True
                            or e.get('authorizationReviewRequired') is not False or e.get('dispatchAttempted') is not True
                            for e in evidence.values())):
                    raise RuntimeError('RELEASE_OWNER_TRANSACTION_UNRESOLVED')
                matched=True
            elif historical:
                retired.add(key)
            elif label=='transactions':
                evidence=item.get('evidence')
                operation=item.get('operation')
                terminal=evidence.get(operation) if type(evidence) is dict and isinstance(operation,str) else None
                if (type(item.get('schemaVersion')) is not int or item['schemaVersion']!=1 or type(terminal) is not dict
                        or operation not in ('activate','rollback')
                        or any(type(v) is not dict or v.get('authorizationReviewRequired') is True for v in evidence.values())
                        or (item['state']=='activated' and (operation!='activate' or terminal.get('ok') is not True))
                        or (item['state']=='rolled_back' and not (operation=='rollback' and terminal.get('ok') is True
                            or operation=='activate' and terminal.get('pairedDisposition')=='rolled_back' and terminal.get('journalPhase')=='rolled_back'))):
                    raise RuntimeError('RELEASE_OWNER_TRANSACTION_UNRESOLVED')
            elif type(item.get('result')) is not dict or item['result'].get('ok') is not True or item['result'].get('authorizationReviewRequired') is True:
                raise RuntimeError('RELEASE_OWNER_TRANSACTION_UNRESOLVED')
            inventory[key]=digest
    if validated is not None and not matched:raise RuntimeError('RELEASE_OWNER_VALIDATED_RECEIPT_MISSING')
    if history is not None:
        if retired!=set(history['decisions']) or hashlib.sha256(json.dumps(inventory,sort_keys=True,separators=(',',':')).encode()).hexdigest()!=history['receiptInventorySha256']:
            raise RuntimeError('RELEASE_HISTORY_INVENTORY_DRIFT')
    return inventory



def terminal_receipt_inventory():
    """Pin all records without adopting, retiring, or rewriting them.
    Releasing one expired activation lease is not successor acquisition.
    Other unresolved historical records are retained as independent gates.
    """
    inventory={};unresolved=[]
    for label,folder,field,allowed in (
            ('runs',RUNS,'runId',{'succeeded'}),
            ('transactions',TRANSACTIONS,'transactionId',{'activated','rolled_back'})):
        protected(folder)
        if not folder.is_dir():raise RuntimeError('RELEASE_TERMINAL_RECEIPT_DIRECTORY')
        entries=sorted(folder.iterdir())
        if len(entries)>4096:raise RuntimeError('RELEASE_TERMINAL_RECEIPT_CAPACITY')
        for entry in entries:
            if not re.fullmatch('[a-f0-9]{32}[.]json',entry.name):raise RuntimeError('RELEASE_TERMINAL_RECEIPT_UNKNOWN')
            raw=stable_member(entry,limit=1024*1024);item=exact_json(raw)
            if (type(item) is not dict or item.get(field)!=entry.stem or not SHA.fullmatch(str(item.get('sha')))
                    or not isinstance(item.get('state'),str)
                    or item['state'] in ('accepted','running','queued','pending')
                    or item['state'].endswith('_running')):
                raise RuntimeError('RELEASE_TERMINAL_RECEIPT_BUSY_OR_UNKNOWN')
            key=label+'/'+entry.name;inventory[key]=hashlib.sha256(raw).hexdigest()
            if item['state'] not in allowed:unresolved.append(key)
    return {'pins':inventory,'unresolved':unresolved}

def abandoned_prepare_inventory(config, owner):
    """Read-only evidence for exactly the expired acquired prepare generation."""
    lease=config.get('authorizationLease')
    marker=config.get('ownerLifecycle')
    sha=config.get('authorizedSha')
    source=config.get('sourcePath')
    if (set(config)!={'schemaVersion','authorizedSha','sourcePath','enabledOperations',
                      'authorizationLease','ownerLifecycle'}
            or config.get('enabledOperations')!=['prepare']
            or type(marker) is not dict or marker.get('state')!='held' or marker.get('action')!='acquire'
            or marker.get('owner')!=owner or type(lease) is not dict or lease.get('owner')!=owner
            or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt'])
            or lease['expiresAt']>time.time() or not SHA.fullmatch(str(sha))
            or not isinstance(source,str) or not re.fullmatch('[a-f0-9]{64}',config.generation)):
        raise RuntimeError('RELEASE_ABANDON_PREPARE_SCOPE')
    authority=dict(owner=owner,sourcePathSha256=hashlib.sha256(source.encode()).hexdigest(),
                   sha=sha,operation='prepare',policyGeneration=config.generation,expiresAt=lease['expiresAt'])
    identity={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
    inventory=terminal_receipt_inventory()
    attempts={}
    for key, expected in inventory['pins'].items():
        folder, name=key.split('/')
        raw=stable_member((RUNS if folder=='runs' else TRANSACTIONS)/name,limit=1024*1024)
        if hashlib.sha256(raw).hexdigest()!=expected:
            raise RuntimeError('RELEASE_ABANDON_RECEIPT_DRIFT')
        item=exact_json(raw)
        recorded=item.get('phaseAuthority',{})
        if type(recorded) is not dict:raise RuntimeError('RELEASE_ABANDON_ATTEMPT_UNPROVEN')
        if item['sha']!=sha and recorded.get('policyGeneration')!=config.generation:
            continue
        # Be conservative about all receipts for this SHA, including ones with
        # missing/foreign authority. No matching prepare may have published.
        evidence=item.get('evidence')
        attempt=evidence.get('prepare') if type(evidence) is dict and set(evidence)=={'prepare'} else None
        after=attempt.get('authorizationAfterDispatch') if type(attempt) is dict else None
        if (folder!='transactions' or type(item.get('schemaVersion')) is not int or item['schemaVersion']!=1
                or item.get('state')!='prepare_failed' or item.get('operation')!='prepare'
                or any(k in item for k in ('deploymentBinding','prepareCompletion','failedValidationHandoff'))
                or item.get('releaseOwner')!=identity or item.get('phaseAuthority')!=authority
                or type(attempt) is not dict or attempt.get('ok') is not False
                or attempt.get('status')!='RELEASE_CONTROLLER_FAILED'
                or attempt.get('dispatchAttempted') is not True or attempt.get('automaticRetryAllowed') is not False
                or attempt.get('authorizationReviewRequired') is not False
                or attempt.get('phaseAuthority')!=authority or type(after) is not dict
                or after.get('status')!='unchanged' or after.get('acceptedPolicyGeneration')!=config.generation
                or after.get('observedPolicyGeneration')!=config.generation
                or after.get('automaticRetryAllowed') is not False):
            raise RuntimeError('RELEASE_ABANDON_ATTEMPT_UNPROVEN')
        attempts[key]=expected
    if not attempts or terminal_receipt_inventory()!=inventory:
        raise RuntimeError('RELEASE_ABANDON_INVENTORY_UNPROVEN')
    return inventory,attempts


def terminal_owner_handoff_witness(expected_generation,owner,transaction_id,observer,lock):
    """Exact expired managed activation -> release-only witness.
    Installed owner caller pins observer bytes and holds broker/controller locks.
    No evidence synthesis, automatic retry, registry reconciliation or acquire.
    """
    if (not re.fullmatch('[a-f0-9]{64}',str(expected_generation))
            or not re.fullmatch('[A-Za-z0-9_.:-]{1,128}',str(owner))
            or not re.fullmatch('[a-f0-9]{32}',str(transaction_id)) or not callable(observer)):
        raise RuntimeError('RELEASE_TERMINAL_REQUEST')
    def sample():
        cfg=policy();marker=cfg.get('ownerLifecycle');lease=cfg.get('authorizationLease');sha=cfg.get('authorizedSha')
        if (cfg.generation!=expected_generation or 'premergeAuthorization' in cfg or not SHA.fullmatch(str(sha))
                or type(marker) is not dict or marker.get('state')!='held' or marker.get('action')!='advance_activate'
                or marker.get('owner')!=owner or type(lease) is not dict or lease.get('owner')!=owner
                or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt'])
                or lease['expiresAt']>time.time() or cfg.get('enabledOperations')!=['activate']
                or cfg.get('authorizedTransactionId')!=transaction_id
                or cfg.get('activationAdmissionExpiresAt')!=lease['expiresAt']
                or not re.fullmatch('[a-f0-9]{64}',str(cfg.get('activationAdmissionSha256')))):
            raise RuntimeError('RELEASE_TERMINAL_POLICY')
        baseline=premerge_production_snapshot();runtime=baseline['runtime']['runtime']
        obs=observer(lock);proof=obs.get('terminalGuardedRollback') if type(obs) is dict else None
        if (type(proof) is not dict or proof.get('sealingOnly') is not True or proof.get('activationEligible') is not False
                or obs.get('brokerPolicySha256')!=expected_generation
                or obs.get('registrySha256')!=baseline['protectedState']['registry.json']
                or obs.get('transactionSha256')!=baseline['protectedState']['transaction.json']
                or obs.get('loadedRelease')!=runtime.get('loadedRelease') or proof.get('bridgeSHA')!=runtime.get('loadedRelease')
                or str(obs.get('runtime',{}).get('MainPID'))!=str(runtime.get('pid'))
                or runtime.get('activeState')!='active' or runtime.get('loadedRelease')==sha
                or baseline['runtime'].get('transactionPhase')!='rolled_back'
                or any(obs.get('processIdentity',{}).get(k)!=baseline['processIdentity'].get(k) for k in ('bootId','startTicks'))
                or proof.get('activationAdmissionSha256')!=cfg['activationAdmissionSha256']):
            raise RuntimeError('RELEASE_TERMINAL_LIVE_WITNESS')
        binding=deployment_binding(sha);regraw=stable_member(BASE/'registry.json');jraw=stable_member(BASE/'transaction.json')
        reg=exact_json(regraw);j=exact_json(jraw)
        paired_validator(reg)['validate'](j,reg)
        ar=j['activationAdmission'];b=j['binding']
        if (j.get('phase')!='rolled_back' or j.get('decision')!='rolled_back' or j.get('direction')!='rollback'
                or j.get('intent') is not None or j.get('candidate')!=sha
                or j.get('bindingSha256')!=binding.get('pairedJournalBindingSha256')
                or b!=binding.get('pairedJournalBinding') or proof.get('checkpoint')!=b['checkpoint']
                or proof.get('bindingSha256')!=j['bindingSha256'] or proof.get('bridgeSHA')!=b['guardedRollback']['sourceSHA']
                or ar.get('admissionSha256')!=cfg['activationAdmissionSha256'] or ar.get('expiresAt')!=lease['expiresAt']
                or ar.get('registrySha256')!=hashlib.sha256(regraw).hexdigest()
                or obs['registrySha256']!=hashlib.sha256(regraw).hexdigest() or obs['transactionSha256']!=hashlib.sha256(jraw).hexdigest()):
            raise RuntimeError('RELEASE_TERMINAL_JOURNAL')
        path=TRANSACTIONS/(transaction_id+'.json');raw=stable_member(path,limit=1024*1024)
        tx=exact_json(raw);ev=tx.get('evidence',{});attempt=ev.get('activate',{})
        source=cfg.get('sourcePath')
        if not isinstance(source,str):raise RuntimeError('RELEASE_TERMINAL_SOURCE')
        authority=dict(owner=owner,sourcePathSha256=hashlib.sha256(source.encode()).hexdigest(),
            sha=sha,operation='activate',policyGeneration=expected_generation,expiresAt=lease['expiresAt'])
        owner_binding={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
        if (type(tx.get('schemaVersion')) is not int or tx['schemaVersion']!=1 or tx.get('transactionId')!=transaction_id
                or tx.get('sha')!=sha or tx.get('operation')!='activate' or tx.get('state')!='review_required'
                or tx.get('deploymentBinding')!=binding or tx.get('releaseOwner')!=owner_binding or tx.get('phaseAuthority')!=authority
                or not prepare_evidence_matches(tx,sha)
                or type(attempt) is not dict or attempt.get('ok') is not False
                or attempt.get('status')!='RELEASE_PAIRED_RECOVERY_REQUIRED' or attempt.get('journalPhase')!='pending'
                or attempt.get('durableDecision') is not None or attempt.get('pairedDisposition')!='review_required'
                or attempt.get('dispatchAttempted') is not True or attempt.get('automaticRetryAllowed') is not False
                or attempt.get('authorizationReviewRequired') is not False or attempt.get('phaseAuthority')!=authority):
            raise RuntimeError('RELEASE_TERMINAL_TRANSACTION')
        after=attempt.get('authorizationAfterDispatch')
        if (type(after) is not dict or after.get('acceptedPolicyGeneration')!=expected_generation
                or after.get('observedPolicyGeneration')!=expected_generation or after.get('status')!='unchanged'
                or after.get('automaticRetryAllowed') is not False):
            raise RuntimeError('RELEASE_TERMINAL_DISPATCH')
        inventory=terminal_receipt_inventory();txpin=hashlib.sha256(raw).hexdigest()
        if inventory['pins'].get('transactions/'+transaction_id+'.json')!=txpin:
            raise RuntimeError('RELEASE_TERMINAL_RECEIPT_DRIFT')
        if (stable_member(path,limit=1024*1024)!=raw or stable_member(BASE/'registry.json')!=regraw
                or stable_member(BASE/'transaction.json')!=jraw or premerge_production_snapshot()!=baseline
                or policy().generation!=expected_generation):
            raise RuntimeError('RELEASE_TERMINAL_OBSERVATION_DRIFT')
        invpin=hashlib.sha256(json.dumps(inventory,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
        return dict(schemaVersion=1,kind='terminal-rollback-owner-retirement',phase='rolled_back',owner=owner,
             policyGeneration=expected_generation,transactionId=transaction_id,sha=sha,transactionSha256=txpin,
             activationAdmissionSha256=cfg['activationAdmissionSha256'],baseline=baseline,terminalGuardedRollback=proof,
             receiptInventorySha256=invpin,unresolvedReceiptCount=len(inventory['unresolved']),
             activationEligible=False,automaticRetryAllowed=False)
    result=sample()
    if sample()!=result:raise RuntimeError('RELEASE_TERMINAL_WITNESS_DRIFT')
    return result

def legacy_owner_handoff_witness(expected_generation,owner,transaction_id,observer,*,history=None):
    """Evidence-only expired legacy retirement under both existing locks.

    The installed root caller must independently pin the fixed validated-incumbent
    observer bytes before loading them. No ordinary validated receipt is terminal.
    """
    def configuration():
        cfg=policy();lease=cfg.get('authorizationLease');sha=cfg.get('authorizedSha')
        if (getattr(cfg,'generation',None)!=expected_generation or 'ownerLifecycle' in cfg
                or 'premergeAuthorization' in cfg or 'authorizedTransactionId' in cfg
                or type(lease) is not dict or lease.get('owner')!=owner
                or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt'])
                or lease['expiresAt']>time.time() or cfg.get('enabledOperations')!=['prepare','validate']
                or not isinstance(sha,str) or not SHA.fullmatch(sha)):
            raise RuntimeError('RELEASE_OWNER_LEGACY_POLICY_MISMATCH')
        return cfg
    if (not isinstance(owner,str) or not re.fullmatch('[A-Za-z0-9_.:-]{1,128}',owner)
            or not isinstance(transaction_id,str) or not re.fullmatch('[a-f0-9]{32}',transaction_id)
            or not callable(observer)):
        raise RuntimeError('RELEASE_OWNER_LEGACY_REQUEST_INVALID')
    config=configuration();sha=config['authorizedSha']
    baseline=premerge_production_snapshot()
    runtime=baseline['runtime']['runtime'];phase=baseline['runtime'].get('transactionPhase')
    if phase not in ('committed','rolled_back') or runtime.get('loadedRelease')==sha:
        raise RuntimeError('RELEASE_OWNER_LEGACY_INCUMBENT_INVALID')
    binding=deployment_binding(sha)
    if (runtime.get('loadedRelease')!=binding.get('rollbackIdentity') or str(runtime.get('pid'))!=str(binding.get('oldPid'))
            or baseline['protectedState']['registry.json']!=binding.get('registrySha256')):
        raise RuntimeError('RELEASE_OWNER_LEGACY_INCUMBENT_INVALID')
    observation=observer();proof=observation.get('validatedIncumbent') if type(observation) is dict else None
    if (type(proof) is not dict or proof.get('transactionId')!=transaction_id
            or proof.get('validationUnitsRetired') is not True or proof.get('activationEligible') is not False
            or proof.get('checkpoint')!=binding.get('rollbackCheckpoint')
            or proof.get('checkpointManifestSha256')!=binding.get('pairedJournalBinding',{}).get('checkpointManifestSha256')
            or observation.get('brokerPolicySha256')!=expected_generation
            or observation.get('registrySha256')!=baseline['protectedState']['registry.json']
            or observation.get('transactionSha256')!=baseline['protectedState']['transaction.json']
            or observation.get('loadedRelease')!=runtime.get('loadedRelease')
            or str(observation.get('runtime',{}).get('MainPID'))!=str(runtime.get('pid'))
            or any(observation.get('processIdentity',{}).get(k)!=baseline['processIdentity'].get(k) for k in ('bootId','startTicks'))):
        raise RuntimeError('RELEASE_OWNER_LEGACY_OBSERVATION_UNPROVEN')
    history_pin=history_approval(history,observation,owner,transaction_id) if history is not None else None
    def receipt_inventory():
        return owner_handoff_receipts(proof,history=history) if history is not None else owner_handoff_receipts(proof)
    inventory=receipt_inventory()
    tx=read_transaction(transaction_id).get('transaction')
    if (type(tx) is not dict or tx.get('sha')!=sha or tx.get('deploymentBinding')!=binding
            or 'releaseOwner' in tx or not prepare_evidence_matches(tx,sha)):
        raise RuntimeError('RELEASE_OWNER_LEGACY_TRANSACTION_UNPROVEN')
    if (observer()!=observation or receipt_inventory()!=inventory
            or premerge_production_snapshot()!=baseline or deployment_binding(sha)!=binding
            or configuration()!=config):
        raise RuntimeError('RELEASE_OWNER_LEGACY_WITNESS_DRIFT')
    return dict(schemaVersion=1,owner=owner,policyGeneration=expected_generation,phase=phase,sha=sha,
                legacyTransactionId=transaction_id,baseline=baseline,validatedIncumbent=proof,activationEligible=False,
                **({'historyApprovalSha256':history_pin} if history_pin is not None else {}),
                receiptInventorySha256=hashlib.sha256(json.dumps(inventory,sort_keys=True,separators=(',',':')).encode()).hexdigest())


def owner_handoff_witness(expected_generation,owner):
    """Read-only witness, not a release authorization.

    An admitted root caller must hold broker.lock and controller lock through
    observation AND CAS publication. This function does not acquire ownership,
    clear unresolved receipts, or alter production.
    """
    config=policy()
    lease=config.get('authorizationLease')
    marker=config.get('ownerLifecycle')
    if (getattr(config,'generation',None)!=expected_generation
            or type(lease) is not dict or lease.get('owner')!=owner
            or type(marker) is not dict or marker.get('owner')!=owner or marker.get('state')!='held'):
        raise RuntimeError('RELEASE_OWNER_HANDOFF_POLICY_MISMATCH')
    if not isinstance(owner,str) or not re.fullmatch('[A-Za-z0-9_.:-]{1,128}',owner):
        raise RuntimeError('RELEASE_OWNER_HANDOFF_POLICY_MISMATCH')
    receipts=owner_handoff_receipts()
    baseline=premerge_production_snapshot()
    registry_raw=stable_member(BASE/'registry.json')
    journal_raw=stable_member(BASE/'transaction.json')
    registry=exact_json(registry_raw);journal=exact_json(journal_raw)
    pins={'registry.json':hashlib.sha256(registry_raw).hexdigest(),
          'transaction.json':hashlib.sha256(journal_raw).hexdigest()}
    if pins!=baseline['protectedState']:
        raise RuntimeError('RELEASE_OWNER_HANDOFF_BASELINE_DRIFT')
    if type(registry) is not dict or type(journal) is not dict:
        raise RuntimeError('RELEASE_OWNER_HANDOFF_JOURNAL_INVALID')
    sha=registry.get('candidate')
    if not isinstance(sha,str) or not SHA.fullmatch(sha):
        raise RuntimeError('RELEASE_OWNER_HANDOFF_JOURNAL_INVALID')
    binding=deployment_binding(sha)
    if binding.get('registrySha256')!=pins['registry.json'] or 'pairedJournalBinding' not in binding:
        raise RuntimeError('RELEASE_OWNER_HANDOFF_PAIRED_PROOF_REQUIRED')
    phase=journal.get('phase')
    if phase not in ('committed','rolled_back'):
        raise RuntimeError('RELEASE_OWNER_HANDOFF_JOURNAL_UNRESOLVED')
    paired_validator(registry)['validate'](journal,registry)
    runtime=baseline['runtime']['runtime']
    expected_loaded=sha if phase=='committed' else binding['pairedJournalBinding']['guardedRollback']['sourceSHA']
    if not isinstance(expected_loaded,str) or not SHA.fullmatch(expected_loaded):
        raise RuntimeError('RELEASE_OWNER_HANDOFF_RUNTIME_MISMATCH')
    if runtime.get('loadedRelease')!=expected_loaded or baseline['runtime'].get('transactionPhase')!=phase:
        raise RuntimeError('RELEASE_OWNER_HANDOFF_RUNTIME_MISMATCH')
    name='browsing-pair-checkpoint.py'
    raw=stable_member(BASE/name)
    if hashlib.sha256(raw).hexdigest()!=binding['operatorHashes'].get(name):
        raise RuntimeError('RELEASE_OWNER_HANDOFF_CHECKPOINT_OPERATOR')
    module={'__name__':'broker_owner_checkpoint','__file__':str(BASE/name)}
    exec(compile(raw,str(BASE/name),'exec'),module)
    generation=binding['rollbackCheckpoint']
    pin=binding['pairedJournalBinding']['checkpointManifestSha256']
    if module['verify'](BASE/'checkpoints'/generation,generation,pin) is not True:
        raise RuntimeError('RELEASE_OWNER_HANDOFF_CHECKPOINT_UNVERIFIED')
    if validation_retirement_witness()!={'registrySha256':pins['registry.json'],'unitsRetired':True}:
        raise RuntimeError('RELEASE_OWNER_HANDOFF_SANDBOX_UNVERIFIED')
    if (owner_handoff_receipts()!=receipts or premerge_production_snapshot()!=baseline
            or stable_member(BASE/'registry.json')!=registry_raw or stable_member(BASE/'transaction.json')!=journal_raw
            or stable_member(BASE/name)!=raw or getattr(policy(),'generation',None)!=expected_generation):
        raise RuntimeError('RELEASE_OWNER_HANDOFF_BASELINE_DRIFT')
    return {'schemaVersion':1,'owner':owner,'policyGeneration':expected_generation,
            'phase':phase,'baseline':baseline,'checkpoint':generation,'checkpointManifestSha256':pin,
            'receiptInventorySha256':hashlib.sha256(json.dumps(receipts,sort_keys=True,separators=(',',':')).encode()).hexdigest()}


def prepare_completion_witness(transaction):
    """Read-only paired completion proof under the existing controller lock."""
    sha=transaction.get('sha')
    binding=transaction.get('deploymentBinding',{})
    if not isinstance(sha,str) or not SHA.fullmatch(sha) or 'pairedJournalBinding' not in binding or not prepare_evidence_matches(transaction,sha):
        raise RuntimeError('RELEASE_PREPARE_COMPLETION_UNPROVEN')
    path=BASE/'lock'
    protected(path)
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as lock:
        a=os.fstat(lock.fileno());b=path.lstat()
        if not stat.S_ISREG(a.st_mode) or a.st_uid!=0 or a.st_nlink!=1 or a.st_mode&0o022 or (a.st_dev,a.st_ino)!=(b.st_dev,b.st_ino):
            raise RuntimeError('RELEASE_PREPARE_COMPLETION_LOCK')
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        return _prepare_completion_observation(transaction)


def _prepare_completion_observation(transaction):
    """Caller already holds controller exclusion; no mutations."""
    sha=transaction.get('sha')
    binding=transaction.get('deploymentBinding',{})
    if not isinstance(sha,str) or not SHA.fullmatch(sha) or 'pairedJournalBinding' not in binding or not prepare_evidence_matches(transaction,sha):
        raise RuntimeError('RELEASE_PREPARE_COMPLETION_UNPROVEN')
    if not transaction_generation_matches(transaction,sha):
        raise RuntimeError('RELEASE_PREPARE_COMPLETION_GENERATION')
    baseline=premerge_production_snapshot()
    runtime=baseline['runtime']['runtime']
    if (baseline['runtime'].get('transactionPhase') not in (None,'committed','rolled_back')
            or runtime.get('loadedRelease')!=binding['rollbackIdentity'] or str(runtime.get('pid'))!=str(binding['oldPid'])
            or runtime.get('loadedRelease')==sha or baseline['protectedState']['registry.json']!=binding['registrySha256']):
        raise RuntimeError('RELEASE_PREPARE_COMPLETION_INCUMBENT')
    name='browsing-pair-checkpoint.py'
    raw=stable_member(BASE/name)
    if hashlib.sha256(raw).hexdigest()!=binding['operatorHashes'].get(name):
        raise RuntimeError('RELEASE_PREPARE_COMPLETION_CHECKPOINT_OPERATOR')
    module={'__name__':'broker_completion_checkpoint','__file__':str(BASE/name)}
    exec(compile(raw,str(BASE/name),'exec'),module)
    generation=binding['rollbackCheckpoint']
    pin=binding['pairedJournalBinding']['checkpointManifestSha256']
    plan=binding['pairedJournalBinding'].get('plan',{})
    config_args={'retained_plan':plan} if plan.get('schemaVersion')==2 else {}
    if module['verify_console_config'](BASE/'checkpoints'/generation,generation,pin,
            Path('/etc/systemd/system/console-mcp.service'),Path('/etc/systemd/system/console-mcp.service.d'),
            Path('/etc/console-mcp/console-mcp.env'),**config_args) is not True:
        raise RuntimeError('RELEASE_PREPARE_COMPLETION_CHECKPOINT')
    if config_args:
        lease_operator='browsing-pair-runtime.py'
        member=BASE/lease_operator
        content=stable_member(member)
        if hashlib.sha256(content).hexdigest()!=binding['operatorHashes'].get(lease_operator):
            raise RuntimeError('RELEASE_PREPARE_COMPLETION_LEASE_OPERATOR')
        lease={'__name__':'broker_completion_lease','__file__':str(member)}
        exec(compile(content,str(member),'exec'),lease)
        if (lease['incumbent_lease'](binding['oldPid'],plan['baseline']['leaseRootIdentity']) is not True
                or stable_member(member)!=content):
            raise RuntimeError('RELEASE_PREPARE_COMPLETION_LEASE_DRIFT')
    retired=validation_retirement_witness()
    if retired!={'registrySha256':binding['registrySha256'],'unitsRetired':True} or premerge_production_snapshot()!=baseline or not transaction_generation_matches(transaction,sha):
        raise RuntimeError('RELEASE_PREPARE_COMPLETION_DRIFT')
    return {'schemaVersion':1,'transactionId':transaction['transactionId'],'sha':sha,
            'generation':generation,'checkpointManifestSha256':pin,'baseline':baseline}


def owner_validate_witness(expected_generation,owner,transaction_id):
    """Read-only managed phase admission under both existing locks."""
    config=policy()
    marker=config.get('ownerLifecycle')
    sha=config.get('authorizedSha')
    if (getattr(config,'generation',None)!=expected_generation or type(marker) is not dict
            or marker.get('state')!='held' or marker.get('owner')!=owner
            or config.get('enabledOperations')!=['prepare'] or authorization_lease_failure(config)):
        raise RuntimeError('RELEASE_OWNER_VALIDATE_POLICY_MISMATCH')
    authority=leased_phase_authority(config,'prepare',sha)
    snapshot=read_transaction(transaction_id)
    tx=snapshot.get('transaction')
    if (not snapshot.get('ok') or type(tx) is not dict or tx.get('state')!='prepared'
            or tx.get('operation')!='prepare' or tx.get('sha')!=sha
            or transaction_owner_failure(tx,authority) or not prepare_evidence_matches(tx,sha)):
        raise RuntimeError('RELEASE_OWNER_VALIDATE_TRANSACTION_UNPROVEN')
    evidence=tx['evidence']['prepare']
    if evidence.get('authorizationReviewRequired') is not False or evidence.get('dispatchAttempted') is not True:
        raise RuntimeError('RELEASE_OWNER_VALIDATE_AUTHORIZATION_UNPROVEN')
    # Verify sealed candidate provenance using the installed verifier, never
    # run code from the owner-writable source worktree.
    sealed_candidate(sha)
    completion=_prepare_completion_observation(tx)
    if read_transaction(transaction_id)!=snapshot or getattr(policy(),'generation',None)!=expected_generation:
        raise RuntimeError('RELEASE_OWNER_VALIDATE_WITNESS_DRIFT')
    return dict(schemaVersion=1,owner=owner,policyGeneration=expected_generation,transactionId=transaction_id,
                sha=sha,phase='prepared',completion=completion,transactionSha256=hashlib.sha256(
                    json.dumps(tx,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest())


def owner_activate_witness(expected_generation,owner,transaction_id):
    """Read-only exact paired admission, called under broker and controller locks.
    The owner ticket is supplied independently; this code never creates it."""
    config=policy();marker=config.get('ownerLifecycle');sha=config.get('authorizedSha')
    if (config.generation!=expected_generation or type(marker) is not dict
            or marker.get('state')!='held' or marker.get('owner')!=owner or marker.get('action')!='advance_validate'
            or config.get('enabledOperations')!=['validate'] or config.get('authorizedTransactionId')!=transaction_id
            or authorization_lease_failure(config)):
        raise RuntimeError('RELEASE_OWNER_ACTIVATE_POLICY_MISMATCH')
    authority=leased_phase_authority(config,'validate',sha)
    snapshot=read_transaction(transaction_id);tx=snapshot.get('transaction')
    if (not snapshot.get('ok') or type(tx) is not dict or tx.get('transactionId')!=transaction_id
            or tx.get('state')!='validated' or tx.get('operation')!='validate' or tx.get('sha')!=sha
            or transaction_owner_failure(tx,authority) or tx.get('phaseAuthority')!=authority
            or not prepare_evidence_matches(tx,sha)):
        raise RuntimeError('RELEASE_OWNER_ACTIVATE_TRANSACTION_UNPROVEN')
    ev=tx.get('evidence',{});validate=ev.get('validate',{})
    if (set(ev)!={'prepare','validate'} or any(type(e) is not dict or e.get('ok') is not True
            or e.get('dispatchAttempted') is not True or e.get('authorizationReviewRequired') is not False
            or e.get('automaticRetryAllowed') is not False or e.get('exitCode')!=0
            or e.get('status')!='RELEASE_CONTROLLER_COMPLETED' for e in ev.values())
            or validate.get('phaseAuthority')!=authority
            or exact_json(validate.get('output',''))!={'validated':True,'sourceSHA':sha,'productionRestarted':False}):
        raise RuntimeError('RELEASE_OWNER_ACTIVATE_VALIDATION_UNPROVEN')
    sealed_candidate(sha)
    completion=_prepare_completion_observation(tx)
    if completion!=tx.get('prepareCompletion'):
        raise RuntimeError('RELEASE_OWNER_ACTIVATE_PREPARE_DRIFT')
    binding=tx['deploymentBinding'];registry_raw=stable_member(BASE/'registry.json');reg=exact_json(registry_raw)
    if ('pairedJournalBinding' not in binding or hashlib.sha256(registry_raw).hexdigest()!=binding.get('registrySha256')
            or reg.get('operatorHashes')!=binding.get('operatorHashes')):
        raise RuntimeError('RELEASE_OWNER_ACTIVATE_PAIRED_BINDING_REQUIRED')
    h=reg['operatorHashes'];b=binding['pairedJournalBinding']
    def member(n):
        raw=stable_member(BASE/n)
        if hashlib.sha256(raw).hexdigest()!=h.get(n):
            raise RuntimeError('RELEASE_OWNER_ACTIVATE_OPERATOR_PIN')
        return raw
    def module(n):
        p=BASE/n;ns={'__name__':'broker_activation_admission','__file__':str(p)}
        exec(compile(member(n),str(p),'exec'),ns);return ns
    root=module('browsing-pair-root-session.py')
    scope=root['declared_operator_scope'](member('prepare.py'),h)
    for n in scope:member(n)
    prep=module('prepare.py');deploy=module('deploy.py');gates=module('gates.py')
    admission=module('browsing-pair-activation-admission.py')
    import inspect
    for fn in (deploy['apply'],root['dispatch'],admission['admit_forward']):
        if 'expected_admission_sha256' not in inspect.signature(fn).parameters:
            raise RuntimeError('RELEASE_OWNER_ACTIVATE_CONTROLLER_PROTOCOL')
    # Read-only adapter for the existing admission contract. Both locks are
    # held by the installed provisioning caller; the real root session will
    # independently repeat its own dirfd/fence and admission checks at apply.
    g=b['checkpoint'].rsplit('-',1)[-1]
    if not re.fullmatch('[a-f0-9]{32}',g):raise RuntimeError('RELEASE_OWNER_ACTIVATE_GENERATION')
    allowed={'activation-admission-'+g+'.json','canonical-derivation-'+g+'.json','maintenance-admission-'+g+'.json'}
    class ReadOnly:
        def guard(self):
            if stable_member(BASE/'registry.json')!=registry_raw:raise RuntimeError('RELEASE_OWNER_ACTIVATE_REGISTRY_DRIFT')
        def read_member(self,n):
            if n not in allowed:raise RuntimeError('RELEASE_OWNER_ACTIVATE_MEMBER_SCOPE')
            p=BASE/n;before=p.lstat()
            if stat.S_IMODE(before.st_mode)!=0o600:raise RuntimeError('RELEASE_OWNER_ACTIVATE_PRIVATE_MEMBER')
            raw=stable_member(p,limit=65536)
            after=p.lstat()
            if (before.st_dev,before.st_ino,before.st_mode,before.st_ctime_ns)!=(after.st_dev,after.st_ino,after.st_mode,after.st_ctime_ns):
                raise RuntimeError('RELEASE_OWNER_ACTIVATE_MEMBER_DRIFT')
            return raw
        def pin_member(self,n,pin):
            raw=self.read_member(n)
            if hashlib.sha256(raw).hexdigest()!=pin:raise RuntimeError('RELEASE_OWNER_ACTIVATE_MEMBER_PIN')
            return raw
    session=ReadOnly();session.reg=reg;session.registry_raw=registry_raw
    journal_raw=stable_member(BASE/'transaction.json');prior=exact_json(journal_raw)
    sandbox=prep['admit_sandbox'](reg,deploy,gates)
    raw,basis,pins=admission['read_basis'](session,b,sandbox=sandbox)
    record=admission['forward'](raw,basis,prior,time.time())
    if record['expiresAt']>authority['expiresAt']:
        raise RuntimeError('RELEASE_OWNER_ACTIVATE_TICKET_OUTLIVES_LEASE')
    for n,pin in pins.items():session.pin_member(n,pin)
    for n in scope:member(n)
    if (stable_member(BASE/'transaction.json')!=journal_raw or read_transaction(transaction_id)!=snapshot
            or policy().generation!=expected_generation or _prepare_completion_observation(tx)!=completion):
        raise RuntimeError('RELEASE_OWNER_ACTIVATE_WITNESS_DRIFT')
    session.guard()
    return dict(schemaVersion=1,owner=owner,policyGeneration=expected_generation,transactionId=transaction_id,
                sha=sha,phase='validated',completion=completion,transactionSha256=hashlib.sha256(
                    json.dumps(tx,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest(),
                activationAdmissionSha256=record['admissionSha256'],activationAdmissionExpiresAt=record['expiresAt'],
                canonicalBindingSha256=basis['canonicalBindingSha256'],candidateSandboxSha256=basis['candidateSandboxSha256'],
                rollbackSandboxSha256=basis['rollbackSandboxSha256'],activationAuthorized=False)

def reconcile_completed_prepare(transaction, config):
    """Reclassify only an already witnessed success, never rerun prepare."""
    if transaction.get('state')!='prepare_running' or transaction.get('operation')!='prepare':
        return False
    completion=transaction.get('prepareCompletion')
    evidence=transaction.get('evidence')
    if type(evidence) is not dict or type(evidence.get('prepare')) is not dict:
        return False
    evidence=evidence['prepare']
    authorization=evidence.get('authorizationAfterDispatch')
    if type(authorization) is not dict:return False
    generation=getattr(config,'generation',None)
    if (type(completion) is not dict or not isinstance(generation,str) or not re.fullmatch('[a-f0-9]{64}',generation)
            or authorization.get('status')!='unchanged' or authorization.get('acceptedPolicyGeneration')!=generation
            or authorization.get('observedPolicyGeneration')!=generation or evidence.get('authorizationReviewRequired') is not False
            or evidence.get('dispatchAttempted') is not True):
        return False
    if dispatch_policy_failure(config,'prepare',transaction.get('sha')):
        return False
    try:
        return prepare_completion_witness(transaction)==completion and not dispatch_policy_failure(config,'prepare',transaction.get('sha'))
    except (OSError,ValueError,RuntimeError,KeyError,TypeError,subprocess.SubprocessError):
        return False


def failed_validation_handoff(transaction_id, successor_sha):
    snapshot=read_transaction(transaction_id)
    prior=snapshot.get('transaction') or {}
    previous_sha=prior.get('sha')
    evidence=prior.get('evidence')
    validation=evidence.get('validate') if isinstance(evidence,dict) else None
    if (not isinstance(previous_sha,str) or not SHA.fullmatch(previous_sha) or previous_sha==successor_sha
            or prior.get('state')!='validate_failed' or prior.get('operation')!='validate'
            or not isinstance(validation,dict) or validation.get('ok') is not False
            or not prepare_evidence_matches(prior,previous_sha) or not transaction_generation_matches(prior,previous_sha)):
        raise RuntimeError('RELEASE_FAILED_VALIDATION_HANDOFF_UNPROVEN')
    baseline=premerge_production_snapshot()
    selected=baseline['runtime']
    runtime=selected['runtime']
    binding=prior['deploymentBinding']
    if (selected.get('transactionPhase') not in (None,'committed','rolled_back')
            or runtime.get('loadedRelease')!=binding['rollbackIdentity']
            or str(runtime.get('pid'))!=str(binding['oldPid'])
            or runtime.get('loadedRelease')==previous_sha):
        raise RuntimeError('RELEASE_FAILED_VALIDATION_INCUMBENT_CHANGED')
    retired=validation_retirement_witness()
    if retired['registrySha256']!=baseline['protectedState'].get('registry.json') or premerge_production_snapshot()!=baseline or not transaction_generation_matches(prior,previous_sha):
        raise RuntimeError('RELEASE_FAILED_VALIDATION_RETIREMENT_DRIFT')
    prior_digest=hashlib.sha256(json.dumps(prior,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
    return dict(transactionId=transaction_id,priorSha=previous_sha,transactionSha256=prior_digest,
                checkpoint=binding['rollbackCheckpoint'],incumbent=baseline['processIdentity'],
                incumbentRelease=runtime['loadedRelease'],protectedState=baseline['protectedState'],validationRetirement=retired)


def classify_paired_result(expected,sha,result):
    # Broker lock is held by caller; the deployment lock prevents a
    # cooperating owner from replacing the journal during classification.
    # A subprocess exit code alone is never activation evidence.
    outcome=dict(result)
    def fail(status,**extra):
        return dict(outcome,ok=False,status=status,**extra)
    try:
        with (BASE/'lock').open('rb') as lock:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            if deployment_binding(sha)!=expected:return fail('RELEASE_TRANSACTION_SUPERSEDED',pairedDisposition='review_required')
            registry=exact_json(stable_member(BASE/'registry.json'))
            if hashlib.sha256(stable_member(BASE/'registry.json')).hexdigest()!=expected['registrySha256']:
                return fail('RELEASE_TRANSACTION_SUPERSEDED',pairedDisposition='review_required')
            validator=paired_validator(registry)
            journal_raw=stable_member(BASE/'transaction.json');journal=exact_json(journal_raw)
            validator['validate'](journal,registry)
            if journal['binding']!=expected['pairedJournalBinding'] or journal['bindingSha256']!=expected['pairedJournalBindingSha256']:
                return fail('RELEASE_PAIRED_JOURNAL_BINDING_DRIFT',pairedDisposition='review_required')
            phase=journal['phase'];decision=journal['decision']
            if phase not in ('committed','rolled_back'):
                return fail('RELEASE_PAIRED_RECOVERY_REQUIRED',pairedDisposition='review_required',journalPhase=phase,durableDecision=decision)
            selected=sha if phase=='committed' else journal['binding']['guardedRollback']['sourceSHA']
            runtime=registry_status()['runtime']
            pid=runtime.get('pid')
            if runtime.get('activeState')!='active' or runtime.get('loadedRelease')!=selected or not isinstance(pid,str) or not pid.isdigit() or int(pid)<=0:
                return fail('RELEASE_PAIRED_TERMINAL_RUNTIME_MISMATCH',pairedDisposition='review_required',journalPhase=phase)
            if stable_member(BASE/'transaction.json')!=journal_raw or hashlib.sha256(stable_member(BASE/'registry.json')).hexdigest()!=expected['registrySha256']:
                return fail('RELEASE_PAIRED_TERMINAL_DRIFT',pairedDisposition='review_required')
            evidence=dict(journalPhase=phase,durableDecision=decision,journalSha256=hashlib.sha256(journal_raw).hexdigest(),selectedRuntimeSHA=selected,runtimePid=pid)
            if phase=='rolled_back':
                return fail('RELEASE_ACTIVATION_ROLLED_BACK',pairedDisposition='rolled_back',**evidence)
            if result.get('ok') is not True or result.get('exitCode')!=0:
                return fail('RELEASE_PAIRED_COMMITTED_REVIEW_REQUIRED',pairedDisposition='review_required',**evidence)
            return dict(outcome,ok=True,status='RELEASE_PAIRED_ACTIVATION_COMMITTED',pairedDisposition='activated',**evidence)
    except (OSError,ValueError,RuntimeError,KeyError,TypeError,subprocess.SubprocessError) as error:
        return fail('RELEASE_PAIRED_RESULT_UNVERIFIED',pairedDisposition='review_required',classificationErrorType=type(error).__name__)

def retired_owner_policy_failure(config):
    # Historical policy fields are evidence, not a source of new authority.
    # Premerge uses its separate exact admission contract.
    if any(k in config for k in ('authorizationLease','ownerLifecycle','authorizedTransactionId')):
        return 'RELEASE_OWNER_LIFECYCLE_RETIRED'
    return None


def dispatch_policy_failure(config, operation, sha):
    """Revalidate the accepted request under the worker lock before any effects.
    Each phase is independently authorized; no transaction-wide policy pin.
    Premerge has a distinct exact policy/lease recheck in execute_operation.
    """
    if operation == PREMERGE_OPERATION:
        return None
    try:
        fresh = policy()
    except (OSError, ValueError, RuntimeError, TypeError):
        return "RELEASE_DISPATCH_AUTHORIZATION_UNVERIFIED"
    generation = getattr(config, "generation", None)
    if (not isinstance(generation, str) or not re.fullmatch(r"[0-9a-f]{64}", generation)
            or getattr(fresh, "generation", None) != generation or dict(fresh) != dict(config)
            or fresh.get("authorizedSha") != sha or operation not in fresh.get("enabledOperations", [])):
        return "RELEASE_DISPATCH_POLICY_SUPERSEDED"
    return authorization_lease_failure(fresh) or retired_owner_policy_failure(fresh)


def observe_post_dispatch_authorization(config, operation, sha):
    """Sample policy after effects; never infer continuous authorization or undo effects."""
    accepted = getattr(config, "generation", None)
    evidence = {"acceptedPolicyGeneration": accepted,
                "observedPolicyGeneration": None,
                "status": "unverified",
                "continuousAuthorizationVerified": False,
                "automaticRetryAllowed": False}
    try:
        latest = policy()
        observed = getattr(latest, "generation", None)
        if not isinstance(accepted, str) or not re.fullmatch(r"[a-f0-9]{64}", accepted) or not isinstance(observed, str) or not re.fullmatch(r"[a-f0-9]{64}", observed):
            return evidence
        evidence["observedPolicyGeneration"] = observed
        failure = authorization_lease_failure(latest)
        if failure:
            evidence["status"] = "lease_expired" if failure == "RELEASE_POLICY_LEASE_EXPIRED" else "lease_invalid"
        elif latest.get("authorizedSha") != sha or operation not in latest.get("enabledOperations", []):
            evidence["status"] = "policy_changed"
        elif observed == accepted and dict(latest) == dict(config):
            evidence["status"] = "unchanged"
        else:
            # Renewal is observable only if every other policy field is unchanged.
            # A later expiry does not prove renewal happened before the old expiry.
            old_lease = config.get("authorizationLease")
            new_lease = latest.get("authorizationLease")
            old_rest = {k: val for k, val in config.items() if k != "authorizationLease"}
            new_rest = {k: val for k, val in latest.items() if k != "authorizationLease"}
            if (isinstance(old_lease, dict) and isinstance(new_lease, dict)
                    and old_rest == new_rest
                    and {k: val for k, val in old_lease.items() if k != "expiresAt"} == {k: val for k, val in new_lease.items() if k != "expiresAt"}
                    and type(old_lease.get("expiresAt")) in (int, float)
                    and math.isfinite(old_lease["expiresAt"])
                    and new_lease["expiresAt"] > old_lease["expiresAt"]):
                evidence["status"] = "same_owner_renewal_observed"
            else:
                evidence["status"] = "policy_changed"
    except (OSError, ValueError, RuntimeError, TypeError, KeyError, OverflowError):
        evidence["status"] = "unverified"
    return evidence


def attach_post_dispatch_authorization(result, config, operation, sha):
    """Keep result and paired terminal classification independent of policy observation."""
    observation = observe_post_dispatch_authorization(config, operation, sha)
    result = dict(result, dispatchAttempted=True, authorizationAfterDispatch=observation,
                  automaticRetryAllowed=False,
                  authorizationReviewRequired=observation["status"] != "unchanged")
    return result


def transaction_worker(transaction_id, operation, sha, config):
    try:
        with LOCK.open("a+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            snapshot = read_transaction(transaction_id)
            if not snapshot.get("ok"):
                return
            transaction = snapshot["transaction"]
            if (transaction.get("state") != operation + "_running"
                    or transaction.get("operation") != operation or transaction.get("sha") != sha):
                transaction.update({"state": "review_required", "updatedAt": time.time()})
                write_transaction(transaction_id, transaction)
                return
            attempted = False
            denied = dispatch_policy_failure(config, operation, sha)
            if not denied:denied=managed_phase_failure(config,operation,transaction_id)
            if not denied:
                try:
                    authority=leased_phase_authority(config,operation,sha)
                    denied=transaction_owner_failure(transaction,authority)
                    if not denied and transaction.get('phaseAuthority')!=authority:
                        denied='RELEASE_TRANSACTION_PHASE_AUTHORITY_CHANGED'
                except (RuntimeError,ValueError,TypeError):
                    denied='RELEASE_TRANSACTION_OWNER_BINDING_INVALID'
            handoff=transaction.get('failedValidationHandoff') if operation=='prepare' else None
            if not denied and handoff is not None:
                try:
                    if failed_validation_handoff(handoff['transactionId'],sha)!=handoff:
                        raise RuntimeError('RELEASE_FAILED_VALIDATION_HANDOFF_CHANGED')
                except (OSError, ValueError, RuntimeError, KeyError):
                    denied='RELEASE_FAILED_VALIDATION_HANDOFF_CHANGED'
            if denied:
                result = {"ok": False, "status": denied, "pairedDisposition": "review_required", "dispatchAttempted": False}
            elif operation=="validate" and not prepare_evidence_matches(transaction,sha):
                result={"ok":False,"status":"RELEASE_TRANSACTION_PREPARE_RECEIPT_INVALID","dispatchAttempted":False,"pairedDisposition":"review_required","automaticRetryAllowed":False}
            elif operation != "prepare" and not transaction_generation_matches(transaction, sha):
                result = {"ok": False, "status": "RELEASE_TRANSACTION_SUPERSEDED"}
            else:
                try:
                    attempted = True
                    expected=transaction.get('deploymentBinding',{})
                    if operation in ('activate','rollback') and 'browsingPair' in expected:
                        result=execute_operation(operation,sha,config,expected_binding=expected)
                    else:result = execute_operation(operation, sha, config)
                except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
                    result = {"ok": False, "status": "RELEASE_CONTROLLER_EXCEPTION", "errorType": type(error).__name__}
                if result.get("ok") and operation == "prepare":
                    try:
                        transaction["deploymentBinding"] = deployment_binding(sha)
                        successor=transaction["deploymentBinding"]
                        if handoff is not None and (successor["rollbackCheckpoint"]==handoff["checkpoint"]
                                or successor["rollbackIdentity"]!=handoff["incumbentRelease"]
                                or premerge_process_identity(successor["oldPid"])!=handoff["incumbent"]):
                            raise RuntimeError('RELEASE_FAILED_VALIDATION_SUCCESSOR_DRIFT')
                        if not exact_prepare_receipt(result,transaction["deploymentBinding"],sha):
                            result=dict(result,ok=False,status="RELEASE_TRANSACTION_PREPARE_RECEIPT_INVALID",
                                        controllerStatus=result.get("status"),pairedDisposition="review_required")
                    except (FileNotFoundError, ValueError, RuntimeError) as error:
                        result = {"ok": False, "status": "RELEASE_TRANSACTION_GENERATION_EVIDENCE_MISSING",
                                  "errorType": type(error).__name__}
                elif result.get("ok") and not transaction_generation_matches(transaction, sha):
                    result = {"ok": False, "status": "RELEASE_TRANSACTION_SUPERSEDED"}
            expected=transaction.get('deploymentBinding',{})
            if attempted and operation=='activate' and 'pairedJournalBinding' in expected and result.get('status')!='RELEASE_TRANSACTION_SUPERSEDED':
                result=classify_paired_result(expected,sha,result)
            if attempted:
                result = attach_post_dispatch_authorization(result, config, operation, sha)
            if transaction.get('phaseAuthority') is not None:
                result=dict(result,phaseAuthority=transaction['phaseAuthority'])
            evidence = dict(transaction.get("evidence") or {})
            evidence[operation] = result
            success_states = {"prepare": "prepared", "validate": "validated", "activate": "activated", "rollback": "rolled_back"}
            outcome_state = result.get("pairedDisposition") or (success_states[operation] if result.get("ok") else operation + "_failed")
            # Do not erase a terminal paired journal/runtime witness. For all other
            # attempted operations with drift, prohibit progression from this journal.
            paired_terminal = result.get("pairedDisposition") in ("activated", "rolled_back") and result.get("journalPhase") in ("committed", "rolled_back")
            if result.get("authorizationReviewRequired") and not paired_terminal:
                outcome_state = "review_required"
            # Preserve an already verified paired completion before publishing the
            # terminal broker state. A crash before this durable write is still
            # unknown and never replayed. Failure to observe a completion proof
            # does not fabricate recovery authority.
            if operation=='prepare' and outcome_state=='prepared' and 'pairedJournalBinding' in expected:
                transaction['evidence']=evidence
                try:
                    completion=prepare_completion_witness(transaction)
                except (OSError,ValueError,RuntimeError,KeyError,TypeError,subprocess.SubprocessError):
                    completion=None
                if completion is not None:
                    transaction['prepareCompletion']=completion
                    write_transaction(transaction_id,transaction)
            transaction.update({
                "state": outcome_state,
                "operation": operation,
                "updatedAt": time.time(),
                "evidence": evidence,
            })
            write_transaction(transaction_id, transaction)
    except (OSError, RuntimeError, BlockingIOError):
        snapshot = read_transaction(transaction_id)
        if snapshot.get("ok"):
            transaction = snapshot["transaction"]
            transaction.update({"state": "review_required", "updatedAt": time.time()})
            write_transaction(transaction_id, transaction)
    finally:
        BUSY.release()


def handle_transaction(request):
    if set(request) - {"version", "operation", "sha", "transactionId", "confirmed", "supersedesTransactionId"}:
        return {"ok": False, "status": "RELEASE_BROKER_REQUEST_INVALID"}
    operation = request.get("operation")
    if operation not in OPERATIONS or ("supersedesTransactionId" in request and operation!="prepare"):
        return {"ok": False, "status": "RELEASE_BROKER_REQUEST_INVALID"}
    if operation == "status":
        return read_transaction(request.get("transactionId"))
    if request.get("confirmed") is not True:
        return {"ok": False, "status": "RELEASE_EXPLICIT_CONFIRMATION_REQUIRED"}
    config = policy()
    if operation == "prepare":
        sha = request.get("sha")
        if not isinstance(sha, str) or not SHA.fullmatch(sha):
            return {"ok": False, "status": "RELEASE_FULL_SHA_REQUIRED"}
        transaction_id = uuid.uuid4().hex
        expected_state = None
    else:
        transaction_id = request.get("transactionId")
        snapshot = read_transaction(transaction_id)
        if not snapshot.get("ok"):
            return snapshot
        transaction = snapshot["transaction"]
        sha = transaction.get("sha")
        expected_state = {"validate": "prepared", "activate": "validated", "rollback": ("activated", "activate_failed")}[operation]
        if transaction.get("state") not in ((expected_state,) if isinstance(expected_state, str) else expected_state):
            return {"ok": False, "status": "RELEASE_TRANSACTION_PHASE_MISMATCH",
                    "transactionId": transaction_id, "observedState": transaction.get("state")}
        expected=transaction.get('deploymentBinding',{})
        if 'browsingPair' in expected and (operation=='rollback' or operation=='activate' and 'pairedJournalBinding' not in expected):
            return {"ok":False,"status":"RELEASE_PAIRED_OPERATION_NOT_ADMITTED","transactionId":transaction_id}
        evidence = transaction.get("evidence")
        required = {"validate": "prepare", "activate": "validate", "rollback": "activate"}[operation]
        if not isinstance(evidence, dict) or not isinstance(evidence.get(required), dict):
            return {"ok": False, "status": "RELEASE_TRANSACTION_EVIDENCE_MISSING", "requiredEvidence": required}
        if operation != "rollback" and evidence[required].get("ok") is not True:
            return {"ok": False, "status": "RELEASE_TRANSACTION_EVIDENCE_INVALID", "requiredEvidence": required}
        if operation=="validate" and (transaction.get("operation")!="prepare" or not prepare_evidence_matches(transaction,sha)):
            return {"ok":False,"status":"RELEASE_TRANSACTION_PREPARE_RECEIPT_INVALID","transactionId":transaction_id}
        if not transaction_generation_matches(transaction, sha):
            return {"ok": False, "status": "RELEASE_TRANSACTION_SUPERSEDED", "transactionId": transaction_id}
    lease_failure = authorization_lease_failure(config) or retired_owner_policy_failure(config)
    if lease_failure:
        return {"ok": False, "status": lease_failure, "authorization": policy_identity(config)}
    if sha != config.get("authorizedSha"):
        return authorization_denied(sha, config)
    if operation not in config.get("enabledOperations", []):
        return {"ok": False, "status": "RELEASE_OPERATION_NOT_ENABLED"}
    try:
        authority=leased_phase_authority(config,operation,sha)
    except (RuntimeError,ValueError,TypeError):
        return {'ok':False,'status':'RELEASE_TRANSACTION_OWNER_BINDING_INVALID','authorization':policy_identity(config)}
    failure=managed_phase_failure(config,operation,transaction_id)
    if failure:return {'ok':False,'status':failure,'authorization':policy_identity(config)}
    if operation!='prepare':
        failure=transaction_owner_failure(transaction,authority)
        if failure:return {'ok':False,'status':failure,'transactionId':transaction_id,'authorization':policy_identity(config)}
    handoff=None
    if "supersedesTransactionId" in request:
        try:
            handoff=failed_validation_handoff(request["supersedesTransactionId"],sha)
            prior=read_transaction(request['supersedesTransactionId']).get('transaction') or {}
            prior_owner=prior.get('releaseOwner')
            if prior_owner is not None and (type(prior_owner) is not dict or authority is None or prior_owner.get('owner')!=authority['owner']):
                raise RuntimeError('RELEASE_FAILED_VALIDATION_OWNER_MISMATCH')
        except (OSError, ValueError, RuntimeError, KeyError):
            return {"ok":False,"status":"RELEASE_FAILED_VALIDATION_HANDOFF_UNPROVEN"}
    if not BUSY.acquire(blocking=False):
        return {"ok": False, "status": "RELEASE_OPERATION_BUSY"}
    try:
        if operation == "prepare":
            transaction = {"schemaVersion": 1, "transactionId": transaction_id, "sha": sha,
                           "state": "prepare_running", "operation": operation,
                           "createdAt": time.time(), "updatedAt": time.time(), "evidence": {}}
            if handoff is not None:
                transaction["failedValidationHandoff"]=handoff
        else:
            fresh=read_transaction(transaction_id)
            if not fresh.get('ok') or fresh.get('transaction')!=transaction:
                BUSY.release()
                return {'ok':False,'status':'RELEASE_TRANSACTION_RECEIPT_CHANGED','transactionId':transaction_id}
            transaction.update({"state": operation + "_running", "operation": operation, "updatedAt": time.time()})
        if authority is not None:
            transaction['releaseOwner']={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
            transaction['phaseAuthority']=authority
        if operation=='prepare' and authority is not None:
            protected(LOCK)
            fd=os.open(LOCK,os.O_RDWR|os.O_NOFOLLOW|os.O_CLOEXEC)
            with os.fdopen(fd,'rb') as acceptance_lock:
                try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError:
                    BUSY.release()
                    return {'ok':False,'status':'RELEASE_OPERATION_BUSY'}
                lock_stat=os.fstat(fd); current_lock=LOCK.lstat()
                if (not stat.S_ISREG(lock_stat.st_mode) or lock_stat.st_uid!=0 or lock_stat.st_nlink!=1
                        or lock_stat.st_mode&0o077 or (lock_stat.st_dev,lock_stat.st_ino)!=(current_lock.st_dev,current_lock.st_ino)):
                    raise RuntimeError('RELEASE_BROKER_LOCK_DRIFT')
                denied=dispatch_policy_failure(config,operation,sha)
                if denied:
                    BUSY.release()
                    return {'ok':False,'status':denied}
                write_transaction(transaction_id, transaction)
        else:write_transaction(transaction_id, transaction)
        threading.Thread(target=transaction_worker, args=(transaction_id, operation, sha, config), daemon=True).start()
    except BaseException:
        BUSY.release()
        raise
    return {"ok": True, "status": "RELEASE_TRANSACTION_ACCEPTED", "transactionId": transaction_id,
            "operation": operation, "sha": sha}


def worker(run_id, operation, sha, config):
    try:
        with LOCK.open("a+") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            admission_run='m7-'+run_id[:8] if operation==PREMERGE_OPERATION else None
            record(run_id, {"runId": run_id, "operation": operation, "sha": sha,
                            "state": "running", "startedAt": time.time(), **({'admissionRunId':admission_run} if admission_run else {})})
            attempted = False
            try:
                denied = dispatch_policy_failure(config, operation, sha)
                if denied:
                    result = {"ok": False, "status": denied, "dispatchAttempted": False}
                else:
                    attempted = True
                    result = execute_operation(operation, sha, config, admission_run, lock.fileno()) if admission_run else execute_operation(operation, sha, config)
            except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired) as error:
                result = {"ok": False, "status": "RELEASE_CONTROLLER_EXCEPTION",
                          "errorType": type(error).__name__}
            # Premerge has its own exact post-execution authorization and cleanup proof.
            if attempted and operation != PREMERGE_OPERATION:
                result = attach_post_dispatch_authorization(result, config, operation, sha)
            state = "review_required" if result.get("authorizationReviewRequired") else ("succeeded" if result.get("ok") else "failed")
            record(run_id, {"runId": run_id, "operation": operation, "sha": sha,
                            "state": state,
                            "finishedAt": time.time(), "result": result})
    except (OSError, RuntimeError, BlockingIOError) as error:
        try:
            record(run_id, {"runId": run_id, "operation": operation, "sha": sha,
                            "state": "failed", "result": {"ok": False,
                            "status": "RELEASE_BROKER_WORKER_FAILED",
                            "errorType": type(error).__name__}})
        except OSError:
            pass
    finally:
        BUSY.release()


def recover_interrupted():
    RUNS.mkdir(mode=0o700, exist_ok=True)
    protected(RUNS)
    for path in RUNS.glob("*.json"):
        protected(path)
        item = json.loads(path.read_text())
        if item.get("state") in ("accepted", "running"):
            item["state"] = "interrupted"
            item["result"] = {"ok": False, "status": "RELEASE_OPERATION_INTERRUPTED_REVIEW_REQUIRED"}
            record(path.stem, item)
    TRANSACTIONS.mkdir(mode=0o700, exist_ok=True)
    protected(TRANSACTIONS)
    for path in TRANSACTIONS.glob("*.json"):
        protected(path)
        snapshot=read_transaction(path.stem)
        if not snapshot.get('ok'):
            raise RuntimeError('RELEASE_INTERRUPTED_TRANSACTION_EVIDENCE_INVALID')
        item=snapshot['transaction']
        if str(item.get("state", "")).endswith("_running"):
            recovered=False
            if item.get('state')=='prepare_running' and item.get('prepareCompletion') is not None:
                try:
                    with LOCK.open('a+') as lock:
                        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
                        recovered=reconcile_completed_prepare(item,policy())
                except (OSError,ValueError,RuntimeError,KeyError,TypeError):
                    recovered=False
            item["state"] = "prepared" if recovered else "review_required"
            if recovered:item['prepareCompletionRecovered']=True
            item["updatedAt"] = time.time()
            write_transaction(path.stem, item)


def handle_premerge(request):
    if set(request) != {'version','operation','sha','confirmed'} or request['operation'] != PREMERGE_OPERATION:
        return {'ok':False,'status':'RELEASE_PREMERGE_REQUEST_INVALID'}
    sha=request['sha']
    if type(sha) is not str or not SHA.fullmatch(sha):
        return {'ok':False,'status':'RELEASE_FULL_SHA_REQUIRED'}
    if request['confirmed'] is not True:
        return {'ok':False,'status':'RELEASE_EXPLICIT_CONFIRMATION_REQUIRED'}
    config=policy()
    lease=config.get('premergeAuthorization')
    if type(lease) is not dict or set(lease)!={'sha','expiresAt','owner'} or lease.get('sha')!=sha:
        return {'ok':False,'status':'RELEASE_PREMERGE_SHA_NOT_AUTHORIZED'}
    failure=authorization_lease_failure({'authorizationLease':{'owner':lease['owner'],'expiresAt':lease['expiresAt']}})
    if failure:return {'ok':False,'status':failure}
    if not BUSY.acquire(blocking=False):return {'ok':False,'status':'RELEASE_OPERATION_BUSY'}
    run_id=uuid.uuid4().hex
    try:
        record(run_id,{'runId':run_id,'operation':PREMERGE_OPERATION,'sha':sha,'state':'accepted','acceptedAt':time.time()})
        threading.Thread(target=worker,args=(run_id,PREMERGE_OPERATION,sha,config),daemon=True).start()
    except BaseException:
        BUSY.release();raise
    return {'ok':True,'status':'RELEASE_PREMERGE_ACCEPTED','runId':run_id,'sha':sha}


def handle(request):
    if isinstance(request,dict) and type(request.get('version')) is int and request['version']==3:
        return handle_premerge(request)
    if isinstance(request, dict) and request.get("version") == 2:
        return handle_transaction(request)
    if not isinstance(request, dict) or set(request) - {"version", "operation", "sha", "runId"}:
        return {"ok": False, "status": "RELEASE_BROKER_REQUEST_INVALID"}
    operation = request.get("operation")
    if request.get("version") != 1 or operation not in OPERATIONS:
        return {"ok": False, "status": "RELEASE_BROKER_REQUEST_INVALID"}
    if operation == "status":
        if request.get("runId") is not None:
            return read_record(request.get("runId"))
        result = registry_status()
        result["authorization"] = policy_identity(policy())
        return result
    if operation in ("activate", "rollback"):
        return {"ok": False, "status": "RELEASE_TRANSACTION_ID_REQUIRED"}
    sha = request.get("sha")
    if not isinstance(sha, str) or not SHA.fullmatch(sha):
        return {"ok": False, "status": "RELEASE_FULL_SHA_REQUIRED"}
    config = policy()
    lease_failure = authorization_lease_failure(config) or retired_owner_policy_failure(config)
    if lease_failure:
        return {"ok": False, "status": lease_failure, "authorization": policy_identity(config)}
    if sha != config.get("authorizedSha"):
        return authorization_denied(sha, config)
    if operation not in config.get("enabledOperations", []):
        return {"ok": False, "status": "RELEASE_OPERATION_NOT_ENABLED"}
    if not BUSY.acquire(blocking=False):
        return {"ok": False, "status": "RELEASE_OPERATION_BUSY"}
    run_id = uuid.uuid4().hex
    try:
        record(run_id, {"runId": run_id, "operation": operation, "sha": sha,
                        "state": "accepted", "acceptedAt": time.time()})
        threading.Thread(target=worker, args=(run_id, operation, sha, config),
                         daemon=True).start()
    except BaseException:
        BUSY.release()
        raise
    return {"ok": True, "status": "RELEASE_OPERATION_ACCEPTED", "runId": run_id,
            "operation": operation, "sha": sha}

def serve():
    if os.geteuid() != 0:
        raise SystemExit("RELEASE_BROKER_ROOT_REQUIRED")
    protected(Path(__file__))
    protected(SOCKET.parent)
    policy()
    recover_interrupted()
    service_uid = pwd.getpwnam("console-mcp").pw_uid
    service_gid = pwd.getpwnam("console-mcp").pw_gid
    if SOCKET.exists():
        raise RuntimeError("RELEASE_BROKER_SOCKET_ALREADY_EXISTS")
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(str(SOCKET))
    os.chown(SOCKET, 0, service_gid)
    os.chmod(SOCKET, 0o660)
    server.listen(8)
    while True:
        connection, _ = server.accept()
        with connection:
            connection.settimeout(15)
            uid = struct.unpack("3i", connection.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))[1]
            try:
                if uid != service_uid:
                    response = {"ok": False, "status": "RELEASE_BROKER_PEER_DENIED"}
                else:
                    chunks = []
                    length = 0
                    while length <= MAX_REQUEST:
                        fragment = connection.recv(min(1024, MAX_REQUEST + 1 - length))
                        if not fragment:
                            break
                        chunks.append(fragment)
                        length += len(fragment)
                        if b"\n" in fragment:
                            break
                    data = b"".join(chunks)
                    if len(data) > MAX_REQUEST or data.count(b"\n") != 1 or not data.endswith(b"\n"):
                        response = {"ok": False, "status": "RELEASE_BROKER_REQUEST_INVALID"}
                    else:
                        response = handle(json.loads(data))
            except (OSError, ValueError, RuntimeError, subprocess.TimeoutExpired, BlockingIOError) as error:
                response = {"ok": False, "status": "RELEASE_BROKER_OPERATION_FAILED", "errorType": type(error).__name__}
            connection.sendall((json.dumps(response, separators=(",", ":")) + "\n").encode())


if __name__ == "__main__":
    serve()
