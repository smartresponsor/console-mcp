#!/usr/bin/python3
"""Unprivileged broker fixture: no calls to systemd, sudo, or production controller."""
import importlib.util
import json
import pathlib
import tempfile
import time

source = pathlib.Path(__file__).with_name("release-broker.py")
spec = importlib.util.spec_from_file_location("release_broker_under_test", source)
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)
def fixture_snapshot(fields):
    raw=json.dumps(fields,sort_keys=True).encode()
    return mod.PolicySnapshot(fields,mod.hashlib.sha256(raw).hexdigest())
original_execute_operation = mod.execute_operation
original_sealed_candidate_prepare = mod.sealed_candidate_prepare
original_sealed_candidate_exists = mod.sealed_candidate_exists
original_registry_status = mod.registry_status
sha = "a" * 40
# Active identity comes from the actual systemd bind, never the newly prepared registry.
with tempfile.TemporaryDirectory(prefix="broker-runtime-identity-fixture-") as temp:
    root = pathlib.Path(temp)
    (root / "registry.json").write_text(json.dumps({"candidate": sha, "rollback": "old", "sourceSHA": sha}))
    (root / "transaction.json").write_text(json.dumps({"phase": "committed"}))
    original_base = mod.BASE
    original_protected = mod.protected
    original_subprocess_run = mod.subprocess.run
    mod.BASE = root
    mod.protected = lambda path: None
    mod.subprocess.run = lambda *args, **kwargs: type("Result", (), {"stdout": (
        "MainPID=123\nActiveState=active\nBindReadOnlyPaths="
        "/opt/console-mcp-deploy/releases/" + ("b" * 40)
        + "/dist:/home/alex/smartresponse/mcp/console-mcp/dist\n"
    )})()
    assert mod.registry_status()["runtime"]["loadedRelease"] == "b" * 40
    mod.BASE = original_base
    mod.protected = original_protected
    mod.subprocess.run = original_subprocess_run
assert mod.handle({"version": 1, "operation": "prepare", "sha": "x"})["status"] == "RELEASE_FULL_SHA_REQUIRED"
assert mod.handle({"version": 1, "operation": "activate", "sha": sha})["status"] == "RELEASE_TRANSACTION_ID_REQUIRED"
assert mod.handle({"version": 2, "operation": "status"})["status"] == "RELEASE_TRANSACTION_ID_INVALID"
assert mod.handle({"version": 1, "operation": "prepare", "sha": sha, "other": 1})["status"] == "RELEASE_BROKER_REQUEST_INVALID"
with tempfile.TemporaryDirectory(prefix="cmcp-release-broker-") as temporary:
    root = pathlib.Path(temporary)
    mod.BASE = root
    mod.RUNS = root / "runs"
    mod.TRANSACTIONS = root / "transactions"
    mod.LOCK = root / "lock"
    mod.protected = lambda path: None
    mod.policy = lambda: fixture_snapshot({"schemaVersion": 1, "authorizedSha": sha, "enabledOperations": []})
    assert mod.handle({"version": 1, "operation": "prepare", "sha": sha})["status"] == "RELEASE_OPERATION_NOT_ENABLED"
    mod.policy = lambda: fixture_snapshot({"schemaVersion": 1, "authorizedSha": sha, "enabledOperations": ["prepare"]})
    mod.execute_operation = lambda operation, sha, config: {"ok": True, "status": "FAKE_ONLY"}
    response = mod.handle({"version": 1, "operation": "prepare", "sha": sha})
    assert response["status"] == "RELEASE_OPERATION_ACCEPTED", response
    run_id = response["runId"]
    assert len(run_id) == 32
    for _ in range(100):
        snapshot = mod.read_record(run_id)
        if snapshot["run"]["state"] == "succeeded":
            break
        time.sleep(0.01)
    assert snapshot["run"]["result"]["status"] == "FAKE_ONLY", snapshot
    mod.record("b" * 32, {"runId": "b" * 32, "state": "running"})
    mod.recover_interrupted()
    assert mod.read_record("b" * 32)["run"]["state"] == "interrupted"
    assert mod.read_record("../x")["status"] == "RELEASE_RUN_ID_INVALID"

    mod.policy = lambda: fixture_snapshot({"schemaVersion": 1, "authorizedSha": sha,
                          "enabledOperations": ["prepare", "validate", "activate", "rollback"]})
    planned = {"generation": 1, "rollback": "original-release"}
    transaction_calls = []
    def set_deployment(candidate, generation, rollback):
        checkpoint = "20261108T050000Z-" + format(generation, "032x")
        (root / "checkpoints" / checkpoint).mkdir(parents=True, exist_ok=True)
        (root / "registry.json").write_text(__import__("json").dumps({
            "schemaVersion": 2, "candidate": candidate, "sourceSHA": candidate,
            "checkpoint": checkpoint, "rollback": rollback, "oldPid": 123,
            "rollbackRegistryFingerprint": "registry-" + rollback,
        }))
    def execute_transaction(operation, candidate, config):
        transaction_calls.append((operation, candidate))
        if operation == "prepare":
            # Model the real controller: sealing alone does not touch the registry;
            # sealed candidate preparation creates the deployment generation.
            set_deployment(candidate, planned["generation"], planned["rollback"])
        elif operation == "validate":
            # Validation must preserve the checkpoint sealed by prepare.
            assert mod.deployment_binding(candidate)["deploymentGeneration"] == (
                "20261108T050000Z-" + format(planned["generation"], "032x")
            )
        if operation=="prepare":
            binding=mod.deployment_binding(candidate)
            receipt=dict(prepared=True,sourceSHA=candidate,rollback=binding['rollbackIdentity'],
                         checkpoint=binding['deploymentGeneration'],productionRestarted=False)
            return {"ok":True,"status":"RELEASE_CONTROLLER_COMPLETED","exitCode":0,"output":json.dumps(receipt)}
        return {"ok": True, "status": "FAKE_" + operation.upper()}
    def wait_for_state(transaction_id, expected):
        for _ in range(100):
            transaction = mod.read_transaction(transaction_id)
            if transaction["transaction"]["state"] == expected:
                # The receipt is durable before the worker releases BUSY.
                # Observe worker completion, not just the state publication.
                assert mod.BUSY.acquire(timeout=3), 'fixture worker did not retire'
                mod.BUSY.release()
                return transaction
            time.sleep(0.01)
        raise AssertionError((transaction_id, expected, transaction))
    mod.execute_operation = execute_transaction
    assert mod.handle({"version": 2, "operation": "prepare", "sha": sha})["status"] == "RELEASE_EXPLICIT_CONFIRMATION_REQUIRED"
    prepared = mod.handle({"version": 2, "operation": "prepare", "sha": sha, "confirmed": True})
    assert prepared["status"] == "RELEASE_TRANSACTION_ACCEPTED", prepared
    transaction_id = prepared["transactionId"]
    transaction = wait_for_state(transaction_id, "prepared")
    assert transaction["transaction"]["evidence"]["prepare"]["ok"] is True, transaction
    assert transaction["transaction"]["deploymentBinding"]["rollbackIdentity"] == "original-release"
    assert mod.handle({"version": 2, "operation": "activate", "transactionId": transaction_id,
                       "confirmed": True})["status"] == "RELEASE_TRANSACTION_PHASE_MISMATCH"
    assert mod.handle({"version": 2, "operation": "validate", "transactionId": "f" * 32,
                       "confirmed": True})["status"] == "RELEASE_TRANSACTION_NOT_FOUND"
    # Root ownership is fixture-substituted, not the receipt semantics.
    import copy
    original=copy.deepcopy(transaction["transaction"])
    before=len(transaction_calls)
    for change in ("wrong-sha","wrong-checkpoint","wrong-rollback","restarted","duplicate","nonfinite","bad-exit","bad-status","missing-output","bool-exit"):
        changed=copy.deepcopy(original)
        ev=changed["evidence"]["prepare"];payload=json.loads(ev["output"])
        if change=="wrong-sha":payload["sourceSHA"]="b"*40
        elif change=="wrong-checkpoint":payload["checkpoint"]="wrong"
        elif change=="wrong-rollback":payload["rollback"]="wrong"
        elif change=="restarted":payload["productionRestarted"]=True
        ev["output"]=json.dumps(payload)
        if change=="duplicate":ev["output"]='{"prepared":true,"prepared":true}'
        elif change=="nonfinite":ev["output"]=ev["output"][:-1]+',"extra":NaN}'
        elif change=="bad-exit":ev["exitCode"]=1
        elif change=="bad-status":ev["status"]="FAKE"
        elif change=="missing-output":del ev["output"]
        elif change=="bool-exit":ev["exitCode"]=False
        mod.write_transaction(transaction_id,changed)
        denied=mod.handle({"version":2,"operation":"validate","transactionId":transaction_id,"confirmed":True})
        assert denied["status"]=="RELEASE_TRANSACTION_PREPARE_RECEIPT_INVALID",(change,denied)
        assert len(transaction_calls)==before
    mod.write_transaction(transaction_id,original)
    # Actual durable transaction read denies aliases, malformed and oversized JSON.
    path=mod.TRANSACTIONS/(transaction_id+".json")
    alias=root/"tx-alias"
    mod.os.link(path,alias)
    assert mod.read_transaction(transaction_id)["status"]=="RELEASE_TRANSACTION_EVIDENCE_INVALID"
    alias.unlink()
    path.write_text('{"schemaVersion":1,"schemaVersion":1}')
    assert mod.read_transaction(transaction_id)["status"]=="RELEASE_TRANSACTION_EVIDENCE_INVALID"
    path.write_bytes(b'x'*(1024*1024+1))
    assert mod.read_transaction(transaction_id)["status"]=="RELEASE_TRANSACTION_EVIDENCE_INVALID"
    mod.write_transaction(transaction_id,original)
    validated = mod.handle({"version": 2, "operation": "validate", "transactionId": transaction_id,
                            "confirmed": True})
    assert validated["status"] == "RELEASE_TRANSACTION_ACCEPTED", validated
    transaction = wait_for_state(transaction_id, "validated")
    assert transaction["transaction"]["evidence"]["validate"]["ok"] is True, transaction
    assert mod.handle({"version": 2, "operation": "activate", "transactionId": transaction_id})["status"] == "RELEASE_EXPLICIT_CONFIRMATION_REQUIRED"

    # Validation admission already occurred, but a changed durable prepare
    # receipt before the worker obtains its lock must not reach the controller.
    changed=copy.deepcopy(original);changed.update(state="validate_running",operation="validate")
    changed["evidence"]["prepare"]["output"]="{}"
    mod.write_transaction(transaction_id,changed)
    assert mod.BUSY.acquire(timeout=3)
    before=len(transaction_calls)
    mod.transaction_worker(transaction_id,"validate",sha,mod.policy())
    denied=mod.read_transaction(transaction_id)["transaction"]
    assert denied["state"]=="review_required" and denied["evidence"]["validate"]["dispatchAttempted"] is False
    assert len(transaction_calls)==before
    mod.write_transaction(transaction_id,transaction["transaction"])
    # A newer preparation for the same SHA supersedes the old deployment generation.
    set_deployment(sha, 2, "newer-rollback")
    calls_before_stale_activation = len(transaction_calls)
    stale_activation = mod.handle({"version": 2, "operation": "activate", "transactionId": transaction_id,
                                   "confirmed": True})
    assert stale_activation["status"] == "RELEASE_TRANSACTION_SUPERSEDED", stale_activation
    assert len(transaction_calls) == calls_before_stale_activation, "stale activation reached the controller"

    # Prepare and activate T1, then simulate A -> B -> A with a different rollback checkpoint.
    planned.update({"generation": 3, "rollback": "original-release"})
    prepared = mod.handle({"version": 2, "operation": "prepare", "sha": sha, "confirmed": True})
    transaction_id = prepared["transactionId"]
    wait_for_state(transaction_id, "prepared")
    mod.handle({"version": 2, "operation": "validate", "transactionId": transaction_id, "confirmed": True})
    wait_for_state(transaction_id, "validated")
    activated = mod.handle({"version": 2, "operation": "activate", "transactionId": transaction_id,
                            "confirmed": True})
    assert activated["status"] == "RELEASE_TRANSACTION_ACCEPTED", activated
    wait_for_state(transaction_id, "activated")
    set_deployment("b" * 40, 4, sha)
    set_deployment(sha, 5, "b" * 40)
    calls_before_stale_rollback = len(transaction_calls)
    stale_rollback = mod.handle({"version": 2, "operation": "rollback", "transactionId": transaction_id,
                                 "confirmed": True})
    assert stale_rollback["status"] == "RELEASE_TRANSACTION_SUPERSEDED", stale_rollback
    assert len(transaction_calls) == calls_before_stale_rollback, "stale rollback reached the controller"

    # A current transaction remains able to activate and roll back its own exact checkpoint.
    planned.update({"generation": 6, "rollback": "b" * 40})
    prepared = mod.handle({"version": 2, "operation": "prepare", "sha": sha, "confirmed": True})
    transaction_id = prepared["transactionId"]
    wait_for_state(transaction_id, "prepared")
    mod.handle({"version": 2, "operation": "validate", "transactionId": transaction_id, "confirmed": True})
    wait_for_state(transaction_id, "validated")
    mod.handle({"version": 2, "operation": "activate", "transactionId": transaction_id, "confirmed": True})
    wait_for_state(transaction_id, "activated")
    rolled_back = mod.handle({"version": 2, "operation": "rollback", "transactionId": transaction_id,
                              "confirmed": True})
    assert rolled_back["status"] == "RELEASE_TRANSACTION_ACCEPTED", rolled_back
    transaction = wait_for_state(transaction_id, "rolled_back")
    assert transaction["transaction"]["evidence"]["rollback"]["ok"] is True, transaction
    assert mod.handle({"version": 2, "operation": "status", "transactionId": transaction_id})["transaction"]["state"] == "rolled_back"
    mod.write_transaction("c" * 32, {"schemaVersion": 1, "transactionId": "c" * 32, "sha": sha,
                                     "state": "validated", "evidence": {}})
    assert mod.handle({"version": 2, "operation": "activate", "transactionId": "c" * 32,
                       "confirmed": True})["status"] == "RELEASE_TRANSACTION_EVIDENCE_MISSING"
    mod.write_transaction("d" * 32, {"schemaVersion": 1, "transactionId": "d" * 32, "sha": sha,
                                     "state": "activate_running", "evidence": transaction["transaction"]["evidence"],
                                     "deploymentBinding": transaction["transaction"]["deploymentBinding"]})
    mod.recover_interrupted()
    assert mod.read_transaction("d" * 32)["transaction"]["state"] == "review_required"
    for operation in ("activate", "rollback"):
        interrupted = mod.handle({"version": 2, "operation": operation, "transactionId": "d" * 32,
                                  "confirmed": True})
        assert interrupted["status"] == "RELEASE_TRANSACTION_PHASE_MISMATCH", interrupted
    # Explicit supersession pins the prior terminal failure and keeps it read-only.
    incumbent="b"*40
    successor="e"*40
    planned.update(generation=7,rollback=incumbent)
    prior_id=mod.handle({"version":2,"operation":"prepare","sha":sha,"confirmed":True})["transactionId"]
    prior=wait_for_state(prior_id,"prepared")["transaction"]
    prior.update(operation="validate",state="validate_failed")
    prior["evidence"]["validate"]={"ok":False,"status":"FIXTURE_FAILED_VALIDATION"}
    mod.write_transaction(prior_id,prior)
    identity={"bootId":"fixture","pid":"123","startTicks":"999"}
    saved_snapshot=mod.premerge_production_snapshot
    saved_identity=mod.premerge_process_identity
    saved_retirement=mod.validation_retirement_witness
    mod.validation_retirement_witness=lambda:dict(registrySha256='pin',unitsRetired=True)
    mod.premerge_process_identity=lambda pid: identity
    mod.premerge_production_snapshot=lambda: dict(runtime=dict(transactionPhase="committed",
        runtime=dict(loadedRelease=incumbent,pid="123")),protectedState={"registry.json":"pin"},processIdentity=identity)
    request=dict(version=2,operation="prepare",sha=successor,confirmed=True,supersedesTransactionId=prior_id)
    assert mod.handle(request)["status"]=="RELEASE_SHA_NOT_AUTHORIZED"
    mod.policy=lambda: fixture_snapshot({"schemaVersion":1,"authorizedSha":successor,"enabledOperations":["prepare"]})
    running=dict(prior,state="validate_running")
    mod.write_transaction(prior_id,running)
    assert mod.handle(request)["status"]=="RELEASE_FAILED_VALIDATION_HANDOFF_UNPROVEN"
    mod.write_transaction(prior_id,prior)
    original_prior=(mod.TRANSACTIONS/(prior_id+'.json')).read_bytes()
    planned.update(generation=8,rollback=incumbent)
    def unretired():raise RuntimeError('RELEASE_CHECK_NOT_RETIRED')
    mod.validation_retirement_witness=unretired
    assert mod.handle(request)['status']=='RELEASE_FAILED_VALIDATION_HANDOFF_UNPROVEN'
    assert (mod.TRANSACTIONS/(prior_id+'.json')).read_bytes()==original_prior
    mod.validation_retirement_witness=lambda:dict(registrySha256='pin',unitsRetired=True)
    accepted=mod.handle(request)
    assert accepted["status"]=="RELEASE_TRANSACTION_ACCEPTED",accepted
    new=wait_for_state(accepted["transactionId"],"prepared")["transaction"]
    assert new["failedValidationHandoff"]["transactionId"]==prior_id
    assert new["deploymentBinding"]["rollbackCheckpoint"]!=prior["deploymentBinding"]["rollbackCheckpoint"]
    assert (mod.TRANSACTIONS/(prior_id+'.json')).read_bytes()==original_prior
    assert mod.handle(request)["status"]=="RELEASE_FAILED_VALIDATION_HANDOFF_UNPROVEN"
    assert mod.handle(dict(request,operation="status"))["status"]=="RELEASE_BROKER_REQUEST_INVALID"
    mod.premerge_production_snapshot=saved_snapshot
    mod.premerge_process_identity=saved_identity
    mod.validation_retirement_witness=saved_retirement
    # A leased transaction cannot be adopted by another release owner or
    # silently downgraded to an unleased policy. Phase renewal is explicit.
    planned.update(generation=9,rollback=incumbent)
    source_path='/home/alex/smartresponse/mcp/.worktrees/fixture-owner'
    expiry=time.time()+600
    def leased(operation,owner='fixture-owner',source=source_path,expires=expiry):
        return fixture_snapshot(dict(schemaVersion=1,authorizedSha=sha,sourcePath=source,
            enabledOperations=[operation],authorizationLease=dict(owner=owner,expiresAt=expires)))
    mod.policy=lambda:leased('prepare')
    assert mod.handle(dict(version=1,operation='prepare',sha=sha))['status']=='RELEASE_TRANSACTION_ID_REQUIRED'
    request=dict(version=2,operation='prepare',sha=sha,confirmed=True)
    accepted=mod.handle(request)
    assert accepted['status']=='RELEASE_TRANSACTION_ACCEPTED',accepted
    tid=accepted['transactionId']
    tx=wait_for_state(tid,'prepared')['transaction']
    assert tx['releaseOwner']['owner']=='fixture-owner'
    assert tx['phaseAuthority']['policyGeneration']==mod.policy().generation
    assert tx['phaseAuthority']['operation']=='prepare'
    before=len(transaction_calls)
    request=dict(version=2,operation='validate',transactionId=tid,confirmed=True)
    for policy_factory,status in (
        (lambda:leased('validate',owner='other'),'RELEASE_TRANSACTION_OWNER_MISMATCH'),
        (lambda:leased('validate',source=source_path+'-other'),'RELEASE_TRANSACTION_OWNER_MISMATCH'),
        (lambda:fixture_snapshot(dict(schemaVersion=1,authorizedSha=sha,enabledOperations=['validate'])),'RELEASE_TRANSACTION_OWNER_REVIEW_REQUIRED'),
        (lambda:leased('validate',expires=time.time()-1),'RELEASE_POLICY_LEASE_EXPIRED')):
        mod.policy=policy_factory
        assert mod.handle(request)['status']==status
        assert len(transaction_calls)==before
        assert mod.read_transaction(tid)['transaction']==tx
    def managed_validate(pin):
        return fixture_snapshot(dict(leased('validate',expires=expiry+60),
            ownerLifecycle=dict(owner='fixture-owner',state='held'),authorizedTransactionId=pin))
    mod.policy=lambda:managed_validate('f'*32)
    assert mod.handle(request)['status']=='RELEASE_TRANSACTION_PHASE_PIN_MISMATCH'
    assert len(transaction_calls)==before
    assert mod.read_transaction(tid)['transaction']==tx
    mod.policy=lambda:managed_validate(tid)
    accepted=mod.handle(request)
    assert accepted['status']=='RELEASE_TRANSACTION_ACCEPTED',accepted
    validated=wait_for_state(tid,'validated')['transaction']
    assert validated['releaseOwner']==tx['releaseOwner']
    assert validated['phaseAuthority']['operation']=='validate'
    assert validated['phaseAuthority']['policyGeneration']==mod.policy().generation
    assert validated['phaseAuthority']['policyGeneration']!=tx['phaseAuthority']['policyGeneration']
    assert validated['evidence']['prepare']['phaseAuthority']==tx['phaseAuthority']
    assert validated['evidence']['validate']['phaseAuthority']==validated['phaseAuthority']
mod.execute_operation = original_execute_operation
calls = []
mod.registry_status = lambda: {"registry": {"candidate": sha, "sourceSHA": sha},
                               "transactionPhase": "committed",
                               "runtime": {"activeState": "active", "pid": "123", "loadedRelease": sha}}
result = mod.execute_operation('validate', sha, {'enabledOperations': ['validate']})
assert result['status'] == 'RELEASE_ALREADY_ACTIVE' and result['failedGate'] == 'candidate_must_not_be_loaded_release', result
assert result['humanRequired'] is False and result['retryable'] is False, result
calls = []
mod.registry_status = lambda: {"registry": {"candidate": sha, "sourceSHA": sha},
                               "transactionPhase": "committed",
                               "runtime": {"activeState": "active", "pid": "123", "loadedRelease": "b" * 40}}
mod.run = lambda controller, args, timeout=1200: (calls.append((controller, args)) or {'ok': True, 'status': 'VALIDATED'})
result = mod.execute_operation('validate', sha, {'enabledOperations': ['validate']})
assert result['status'] == 'VALIDATED', result
assert calls == [('prepare', ['validate', '--sha', sha])], calls
calls.clear()
mod.registry_status = lambda: {"registry": None, "transactionPhase": None, "runtime": {}}
mod.sealed_candidate_prepare = lambda sha: (calls.append(('sealed', sha)) or {'ok': True, 'status': 'SEALED_PREPARED'})
mod.run = lambda controller, args, timeout=1200: (calls.append(('installed', controller, args)) or {'ok': True, 'status': 'VALIDATED'})
result = mod.execute_operation('validate', sha, {'enabledOperations': ['validate']})
assert result['status'] == 'VALIDATED', result
assert calls == [('installed', 'prepare', ['validate', '--sha', sha])], calls
calls.clear()
mod.sealed_candidate_prepare = lambda sha: (calls.append(('prepared', sha)) or {'ok': True, 'status': 'PREPARED'})
mod.sealed_candidate_exists = lambda sha: False
mod.run = lambda controller, args, timeout=1200: (
    calls.append(('controller', controller, args)) or {'ok': True, 'status': 'SEALED'}
)
result = mod.execute_operation('prepare', sha, {'sourcePath': '/home/alex/smartresponse/mcp/.worktrees/test'})
assert result['status'] == 'PREPARED', result
assert calls == [
    ('controller', 'seal', ['--source', '/home/alex/smartresponse/mcp/.worktrees/test', '--sha', sha, '--seal']),
    ('prepared', sha),
], calls
calls.clear()
# A retry reuses an existing sealed candidate only through the same complete
# verification path, and never invokes the immutable sealer again.
mod.sealed_candidate_exists = lambda sha: True
result = mod.execute_operation('prepare', sha, {'sourcePath': '/home/alex/smartresponse/mcp/.worktrees/test'})
assert result['status'] == 'PREPARED', result
assert calls == [('prepared', sha)], calls
calls.clear()
mod.sealed_candidate_exists = lambda sha: False
mod.run = lambda controller, args, timeout=1200: (
    calls.append(('controller', controller, args)) or {'ok': False, 'status': 'SEAL_FAILED'}
)
result = mod.execute_operation('prepare', sha, {'sourcePath': '/home/alex/smartresponse/mcp/.worktrees/test'})
assert result['status'] == 'SEAL_FAILED' and calls == [
    ('controller', 'seal', ['--source', '/home/alex/smartresponse/mcp/.worktrees/test', '--sha', sha, '--seal'])
], calls
calls.clear()
mod.run = lambda controller, args, timeout=1200: (
    calls.append(('controller', controller, args)) or {'ok': True, 'status': 'SEALED'}
)
mod.sealed_candidate_prepare = lambda sha: (calls.append(('prepared', sha)) or {'ok': False, 'status': 'PREPARATION_FAILED'})
result = mod.execute_operation('prepare', sha, {'sourcePath': '/home/alex/smartresponse/mcp/.worktrees/test'})
assert result['status'] == 'PREPARATION_FAILED' and calls == [
    ('controller', 'seal', ['--source', '/home/alex/smartresponse/mcp/.worktrees/test', '--sha', sha, '--seal']),
    ('prepared', sha),
], calls

# A sealed candidate is only executable after the pinned installed verifier
# attests its complete release manifest, source SHA and protected paths.
mod.sealed_candidate_prepare = original_sealed_candidate_prepare
mod.sealed_candidate_exists = original_sealed_candidate_exists
mod.registry_status = original_registry_status
with tempfile.TemporaryDirectory(prefix="broker-seal-source-fixture-") as temp:
    root = pathlib.Path(temp)
    store = root / "sealed"
    candidate = store / sha
    source_path = candidate / "ops/ubuntu/deployment"
    source_path.mkdir(parents=True)
    mod.BASE = root
    mod.protected = lambda path: None
    original_runpy_path = mod.runpy.run_path
    original_run_executable = mod.run_executable
    seen = []
    def fake_run_path(path, run_name=None):
        if path == str(root / "release-store-selector.py"):
            return {"store": lambda _: store}
        if path == str(root / "deploy.py"):
            return {"verify": lambda selected: seen.append(("verified", selected)) or {
                "sourceCommit": sha,
                "buildFingerprint": "1" * 16,
                "lockfileSha256": "2" * 64,
                "files": {
                    "package-lock.json": "2" * 64,
                    **{"ops/ubuntu/deployment/" + name: "3" * 64 for name in (
                        "prepare.py", "deploy.py", "gates.py", "release-store-selector.py")},
                },
            }}
        raise AssertionError("Unexpected executable: " + path)
    mod.runpy.run_path = fake_run_path
    mod.run_executable = lambda executable, args, timeout=1200: (
        seen.append(("executed", executable, args)) or {"ok": True, "status": "SEALED_EXECUTED"}
    )
    assert mod.sealed_candidate_prepare(sha)["status"] == "SEALED_EXECUTED"
    assert seen == [
        ("verified", candidate),
        ("executed", source_path / "prepare.py", ["prepare", "--sha", sha]),
    ], seen
    seen.clear()
    mod.runpy.run_path = lambda path, run_name=None: (
        {"store": lambda _: store} if path == str(root / "release-store-selector.py")
        else {"verify": lambda selected: {
            "sourceCommit": "f" * 40,
            "buildFingerprint": "1" * 16,
            "lockfileSha256": "2" * 64,
            "files": {"package-lock.json": "2" * 64},
        }}
    )
    try:
        mod.sealed_candidate_prepare(sha)
        raise AssertionError("Must reject misattributed sealed candidate")
    except RuntimeError as error:
        assert str(error) == "RELEASE_CANDIDATE_PROVENANCE_INVALID"
    assert not seen, "SHA mismatch must never execute a candidate controller"
    for invalid_manifest in (
        # Complete manifest evidence is mandatory.
        {"sourceCommit": sha, "buildFingerprint": "1" * 16, "files": {}},
        # The separately attested lockfile digest must match the verified inventory.
        {"sourceCommit": sha, "buildFingerprint": "1" * 16, "lockfileSha256": "2" * 64,
         "files": {"package-lock.json": "4" * 64}},
        # Provenance-critical controllers must be members of the verified inventory.
        {"sourceCommit": sha, "buildFingerprint": "1" * 16, "lockfileSha256": "2" * 64,
         "files": {"package-lock.json": "2" * 64}},
    ):
        mod.runpy.run_path = lambda path, run_name=None, manifest=invalid_manifest: (
            {"store": lambda _: store} if path == str(root / "release-store-selector.py")
            else {"verify": lambda selected: manifest}
        )
        try:
            mod.sealed_candidate_prepare(sha)
            raise AssertionError("Incomplete or inconsistent provenance must fail closed")
        except RuntimeError as error:
            assert str(error) in (
                "RELEASE_CANDIDATE_MANIFEST_INVALID", "RELEASE_CANDIDATE_PROVENANCE_INVALID"
            ), error
    # Integrity failures from the installed complete-inventory verifier propagate
    # and candidate code is never executed.
    mod.runpy.run_path = lambda path, run_name=None: (
        {"store": lambda _: store} if path == str(root / "release-store-selector.py")
        else {"verify": lambda selected: (_ for _ in ()).throw(RuntimeError("release inventory/hash mismatch"))}
    )
    try:
        mod.sealed_candidate_prepare(sha)
        raise AssertionError("Integrity failure must fail closed")
    except RuntimeError as error:
        assert str(error) == "release inventory/hash mismatch"
    assert not seen, "Invalid sealed evidence must never execute a candidate controller"
    mod.runpy.run_path = original_runpy_path
    mod.run_executable = original_run_executable

print("RELEASE_BROKER_ASYNC_AND_SEALED_PREPARE_FIXTURE_GREEN")
