"""Unprivileged M7 regression; no root controller installation or service calls."""
import hashlib
import importlib.util
import json
import pathlib
import subprocess
import tempfile
import time
import unittest
from unittest.mock import patch

ROOT=pathlib.Path(__file__).resolve().parent.parent
def load(name,file):
    spec=importlib.util.spec_from_file_location(name,ROOT/file)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
a=load('m7_admission','ops/ubuntu/deployment/premerge-admission.py')
b=load('m7_broker','ops/ubuntu/deployment/release-broker.py')
d=load('m7_deploy','ops/ubuntu/deployment/deploy.py')
c=load('m7_client','tool/m7-premerge-client.py')
REAL_PROTECTED=a.protected
p=load('m7_provision','ops/ubuntu/deployment/premerge-provision.py')
REAL_PROVISION_PROTECT=p.protect
owner=load('m7_owner_finalize','tool/m7-owner-finalize.py')
SHA='a'*40
def digest(raw):return hashlib.sha256(raw).hexdigest()

class Broker(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
        self.root=pathlib.Path(self.temp.name)
        self.cfg=b.PolicySnapshot({'schemaVersion':1,'authorizedSha':'b'*40,'enabledOperations':['prepare','validate','activate','rollback'],
            'premergeAuthorization':{'sha':SHA,'expiresAt':time.time()+600,'owner':'fixture'}},'a'*64)
        for key,value in {'BASE':self.root,'RUNS':self.root/'runs','TRANSACTIONS':self.root/'transactions','LOCK':self.root/'lock',
                          'protected':lambda p:None,'policy':lambda:self.cfg,'premerge_cleanup_helper':lambda sha:lambda run:[],'premerge_process_identity':lambda pid:{'bootId':'fixture','pid':pid,'startTicks':'1'}}.items():
            p=patch.object(b,key,value);p.start();self.addCleanup(p.stop)
    def req(self,**kw):
        return b.handle(dict(version=3,operation='premerge-accept',sha=SHA,confirmed=True,**kw))
    def test_no_legacy_bypass(self):
        self.assertEqual(b.handle({'version':1,'operation':'prepare','sha':SHA})['status'],'RELEASE_SHA_NOT_AUTHORIZED')
        self.assertEqual(b.handle({'version':2,'operation':'premerge-accept','sha':SHA,'confirmed':True})['status'],'RELEASE_BROKER_REQUEST_INVALID')
        self.assertEqual(self.req(transactionId='a'*32)['status'],'RELEASE_PREMERGE_REQUEST_INVALID')
    def test_request_schema(self):
        self.assertEqual(b.handle(dict(version=3,operation='premerge-accept',sha='HEAD',confirmed=True))['status'],'RELEASE_FULL_SHA_REQUIRED')
        self.assertEqual(b.handle(dict(version=3,operation='premerge-accept',sha=SHA,confirmed=False))['status'],'RELEASE_EXPLICIT_CONFIRMATION_REQUIRED')
        self.assertEqual(b.handle(dict(version=3,operation='activate',sha=SHA,confirmed=True))['status'],'RELEASE_PREMERGE_REQUEST_INVALID')
        self.assertEqual(self.req(path='/tmp/evil')['status'],'RELEASE_PREMERGE_REQUEST_INVALID')
    def test_lease(self):
        self.cfg['premergeAuthorization']['expiresAt']=time.time()-1
        self.assertEqual(self.req()['status'],'RELEASE_POLICY_LEASE_EXPIRED')
        self.cfg.pop('premergeAuthorization')
        self.assertEqual(self.req()['status'],'RELEASE_PREMERGE_SHA_NOT_AUTHORIZED')
    def test_evidence_run_not_transaction(self):
        with patch.object(b,'execute_operation',return_value={'ok':True,'status':'fixture'}):
            response=self.req();self.assertEqual(response['status'],'RELEASE_PREMERGE_ACCEPTED')
            run=response['runId']
            for _ in range(100):
                snap=b.read_record(run)
                if snap.get('run',{}).get('state')=='succeeded':break
                time.sleep(.01)
            self.assertEqual(snap['run']['state'],'succeeded')
            self.assertEqual(b.handle(dict(version=2,operation='activate',transactionId=run,confirmed=True))['status'],'RELEASE_TRANSACTION_NOT_FOUND')
            self.assertFalse((self.root/'registry.json').exists())
    def test_operator_receipt_and_production_drift(self):
        receipt=dict(status='RELEASE_PREMERGE_ACCEPTANCE_PASS',sourceSHA=SHA,activationEligible=False,productionChanged=False,proof={'expectedBaselineVerified':True},cleanupSha256='a'*64)
        with patch.object(b,'premerge_production_snapshot',return_value={'runtime':{'pid':'1'}}),patch.object(b,'run_premerge_executable',return_value={'ok':True,'output':json.dumps(receipt)}) as run:
            self.assertTrue(b.execute_operation(b.PREMERGE_OPERATION,SHA,self.cfg)['ok'])
            self.assertEqual(run.call_args.args[0],self.root/'premerge-admission.py')
            self.assertEqual(run.call_args.args[1][:3],['--sha',SHA,'--run-id'])
        receipt['activationEligible']=True
        with patch.object(b,'premerge_production_snapshot',return_value={}),patch.object(b,'run_premerge_executable',return_value={'ok':True,'output':json.dumps(receipt)}):
            self.assertEqual(b.execute_operation(b.PREMERGE_OPERATION,SHA,self.cfg)['status'],'RELEASE_PREMERGE_RECEIPT_INVALID')
        with patch.object(b,'premerge_production_snapshot',side_effect=[{'pid':1},{'pid':2}]),patch.object(b,'run_premerge_executable',return_value={'ok':True,'output':'{}'}):
            self.assertEqual(b.execute_operation(b.PREMERGE_OPERATION,SHA,self.cfg)['status'],'RELEASE_PREMERGE_PRODUCTION_DRIFT')
    def test_protected_state_snapshot(self):
        with patch.object(b,'registry_status',return_value={'ok':True,'runtime':{'pid':'1','activeState':'active','loadedRelease':SHA}}):
            with self.assertRaisesRegex(RuntimeError,'RELEASE_PREMERGE_REGISTRY_UNKNOWN'):b.premerge_production_snapshot()
            f=self.root/'registry.json';f.write_text('{}')
            x=b.premerge_production_snapshot();f.write_text('{"extra":true}')
            self.assertNotEqual(x,b.premerge_production_snapshot())
        with patch.object(b,'registry_status',return_value={'ok':True,'runtime':{}}):
            with self.assertRaisesRegex(RuntimeError,'RELEASE_PREMERGE_RUNTIME_IDENTITY_UNKNOWN'):b.premerge_production_snapshot()
    def test_timeout_still_checks_cleanup_and_continuity(self):
        with patch.object(b,'premerge_production_snapshot',return_value={'pid':1}) as snap,patch.object(b,'premerge_cleanup_helper') as helper,patch.object(b,'run_premerge_executable',side_effect=subprocess.TimeoutExpired('fixture',1)):
            cleanup=helper.return_value;cleanup.return_value=['fixture-unit']
            result=b.execute_operation(b.PREMERGE_OPERATION,SHA,self.cfg,'m7-12345678')
            self.assertEqual(result['status'],'RELEASE_PREMERGE_CONTROLLER_EXCEPTION')
            self.assertEqual(snap.call_count,2);cleanup.assert_called_once_with('m7-12345678')
            self.assertFalse(result['productionChanged'])
    def test_pid_reuse_detected(self):
        (self.root/'registry.json').write_text('{}')
        state={'ok':True,'runtime':{'pid':'1','activeState':'active','loadedRelease':SHA}}
        with patch.object(b,'registry_status',return_value=state),patch.object(b,'premerge_process_identity',side_effect=[{'startTicks':'1'},{'startTicks':'2'}]):
            with self.assertRaisesRegex(RuntimeError,'RELEASE_PREMERGE_RUNTIME_RACE'):b.premerge_production_snapshot()
    def test_changed_policy(self):
        old=b.PolicySnapshot(dict(self.cfg),'b'*64)
        with patch.object(b,'run_premerge_executable') as run:
            self.assertEqual(b.execute_operation(b.PREMERGE_OPERATION,SHA,old)['status'],'RELEASE_PREMERGE_POLICY_CHANGED')
            run.assert_not_called()

class FailedValidationIncumbent(unittest.TestCase):
    def test_snapshot_preserves_failed_generation_and_incumbent(self):
        candidate='b'*40
        checkpoint='20261130T120000Z-'+'c'*32
        transaction_id='d'*32
        selected=dict(schemaVersion=2,candidate=candidate,sourceSHA=candidate,rollback=SHA,
                      oldPid=123,checkpoint=checkpoint,rollbackRegistryFingerprint='e'*64)
        binding=dict(candidate=candidate,sourceSHA=candidate,rollbackIdentity=SHA,oldPid=123,
                     deploymentGeneration=checkpoint,rollbackCheckpoint=checkpoint,
                     rollbackRegistryFingerprint='e'*64)
        failed=dict(schemaVersion=1,transactionId=transaction_id,sha=candidate,operation='validate',
                    state='validate_failed',deploymentBinding=binding,evidence={'validate':{'ok':False}})
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            archive=root/'checkpoints'/checkpoint/'deployment-controller'/'registry.json'
            archive.parent.mkdir(parents=True)
            store=root/'broker-transactions'
            store.mkdir()
            tx=store/(transaction_id+'.json')
            archive.write_text(json.dumps({'candidate':SHA}))
            (root/'registry.json').write_text(json.dumps(selected))
            for name in ('release-broker.py','broker-policy.json'):
                (root/name).write_text('fixture')
            tx.write_text(json.dumps(failed))
            runtime=f'MainPID=123\nActiveState=active\nBindReadOnlyPaths=/fixture/{SHA}/dist:/home/alex/smartresponse/mcp/console-mcp/dist\n'
            with patch.object(p,'BASE',root),patch.object(p,'protect',side_effect=lambda path,*args:path),patch.object(p.subprocess,'check_output',return_value=runtime),patch.object(p,'process_identity',return_value={'pid':'123','startTicks':'42'}):
                originals={path:path.read_bytes() for path in (archive,tx,root/'registry.json')}
                result=p.snapshot()
                self.assertEqual(result['loadedRelease'],SHA)
                self.assertEqual(result['failedValidation']['transactionId'],transaction_id)
                self.assertEqual(result['failedValidation']['checkpoint'],checkpoint)
                self.assertEqual({path:path.read_bytes() for path in originals},originals)
                for state in ('validate_running','validated','review_required'):
                    tx.write_text(json.dumps(dict(failed,state=state)))
                    with self.assertRaisesRegex(RuntimeError,'PROVISION_FAILED_VALIDATION_UNPROVEN'):
                        p.snapshot()
                tx.write_bytes(originals[tx])
                (root/'transaction.json').write_text('{"phase":"pending"}')
                with self.assertRaisesRegex(RuntimeError,'PROVISION_CONTROLLER_NOT_QUIESCENT'):
                    p.snapshot()
                (root/'transaction.json').unlink()
                archive.write_text(json.dumps({'candidate':candidate}))
                with self.assertRaisesRegex(RuntimeError,'PROVISION_ROLLBACK_REGISTRY_MISMATCH'):
                    p.snapshot()
                # A terminal observation of metadata drift is not admissibility.
                (root/'transaction.json').write_text('{"phase":"committed"}')
                tx.write_text(json.dumps(dict(failed,state='validated',evidence={'validate':{'ok':True}})))
                observed=p.retirement_observation()
                self.assertTrue(observed['observationOnly'])
                self.assertEqual(observed['loadedRelease'],SHA)
                self.assertNotIn('failedValidation',observed)
                with self.assertRaisesRegex(RuntimeError,'PROVISION_ROLLBACK_REGISTRY_MISMATCH'):
                    p.snapshot()
                (root/'transaction.json').write_text('{"phase":"pending"}')
                with self.assertRaisesRegex(RuntimeError,'OBSERVATION_NOT_QUIESCENT'):
                    p.retirement_observation()

class GuardedValidatedIncumbent(unittest.TestCase):
    def test_exact_generation_and_native_observer_boundary(self):
        with tempfile.TemporaryDirectory() as directory:
            root=pathlib.Path(directory)
            candidate='b'*40; generation='20261201T005122Z-'+'c'*32
            txid='d'*32; identity={'bootId':'9260d1b5-4499-482b-83a5-a40f6c84663f','pid':'123','startTicks':'42'}
            def canon(x):return digest(json.dumps(x,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
            def put(path,obj):
                path.write_text(json.dumps(obj));return path.read_bytes()
            cp=root/'checkpoints'/generation/'deployment-controller'
            cp.mkdir(parents=True)
            # Actual topology: prior selected candidate was never loaded.
            put(cp/'registry.json',{'candidate':'e'*40,'rollback':SHA})
            store=root/'broker-transactions';store.mkdir()
            operators={
                'browsing-pair-checkpoint.py':b"def verify_console_config(*args): return not (args[0]/'deny-checkpoint').exists()\n",
                'browsing-pair-release-fence.py':b"def require_retired(empty): return empty('fixture')\n",
                'browsing-pair-host-service.py':b"from pathlib import Path\ndef empty(unit): return not Path(__file__).with_name('deny-retired').exists()\n"}
            for n,raw in operators.items():(root/n).write_bytes(raw)
            hashes={n:digest(raw) for n,raw in operators.items()}
            boot=dict(incumbentSHA=SHA,incumbentPid=123,bootId=identity['bootId'],incumbentStartTicks='42',activationApprovalSha256='1'*64)
            guarded=dict(incumbentSHA=SHA,sourceSHA='f'*40,admissionSha256='1'*64)
            pair=dict(consoleSHA=candidate,activationEligible=False)
            plan=dict(pair=pair,activationEligible=False,baseline={'consolePid':123})
            selected=dict(schemaVersion=2,candidate=candidate,sourceSHA=candidate,rollback=SHA,oldPid=123,
                          checkpoint=generation,checkpointManifestSha256='2'*64,rollbackRegistryFingerprint='3'*16,
                          operatorHashes=hashes,maintenanceBootstrap=boot,guardedRollback=guarded,
                          browsingPair=pair,browsingRuntimePlan=plan)
            registry=root/'registry.json'
            reg_raw=put(registry,selected)
            paired=dict(candidate=candidate,rollback=SHA,sourceSHA=candidate,checkpoint=generation,
                        checkpointManifestSha256='2'*64,pair=pair,plan=plan,maintenanceBootstrap=boot,guardedRollback=guarded)
            binding=dict(candidate=candidate,sourceSHA=candidate,deploymentGeneration=generation,rollbackCheckpoint=generation,
                         rollbackIdentity=SHA,oldPid=123,rollbackRegistryFingerprint='3'*16,browsingPair=pair,
                         browsingRuntimePlan=plan,pairedJournalBinding=paired,pairedJournalBindingSha256=canon(paired),
                         registrySha256=digest(reg_raw),operatorHashes=hashes)
            def receipt(**fields):
                return dict(ok=True,exitCode=0,status='RELEASE_CONTROLLER_COMPLETED',
                            output=json.dumps(dict(sourceSHA=candidate,productionRestarted=False,**fields)))
            tx=dict(schemaVersion=1,transactionId=txid,sha=candidate,state='validated',operation='validate',deploymentBinding=binding,
                    evidence=dict(prepare=receipt(prepared=True,rollback=SHA,checkpoint=generation,checkpointManifestSha256='2'*64),
                                  validate=receipt(validated=True)))
            member=store/(txid+'.json');tx_raw=put(member,tx)
            inc=dict(release=SHA,pid=123,processIdentity={'bootId':identity['bootId'],'startTicks':'42'},registryFingerprint='3'*16)
            common=dict(passed=True,sourceSHA=candidate,checkpoint=generation,registrySha256=canon(selected),
                        authenticatedMcpSmoke=True,incumbent=inc,validationId='4'*32,registryFingerprint='3'*16,
                        browsingPair=pair,browsingRuntimePlan=plan,guardedRollback=guarded,maintenanceBootstrap=boot)
            rollback=dict(common,rollback=SHA,runtimeSHA=guarded['sourceSHA'])
            rollback_path=root/'rollback-sandbox-result.json'
            rollback_raw=put(rollback_path,rollback)
            proof=dict(common,candidate=candidate,runtimeSHA=candidate,rollbackProofSha256=canon(rollback))
            proof_path=root/'sandbox-result.json';proof_raw=put(proof_path,proof)
            put(root/'transaction.json',{'phase':'committed'})
            for n in ('release-broker.py','broker-policy.json'):(root/n).write_text('fixture')
            runtime=f'MainPID=123\nActiveState=active\nBindReadOnlyPaths=/fixture/{SHA}/dist:/home/alex/smartresponse/mcp/console-mcp/dist\n'
            with patch.object(p,'BASE',root),patch.object(p,'protect',side_effect=lambda path,*args:path),patch.object(p.subprocess,'check_output',return_value=runtime),patch.object(p,'process_identity',return_value=identity):
                before={q:q.read_bytes() for q in (member,registry,proof_path,rollback_path,cp/'registry.json')}
                snap=p.snapshot()
                self.assertEqual(snap['validatedIncumbent']['transactionId'],txid)
                self.assertFalse(snap['validatedIncumbent']['activationEligible'])
                self.assertEqual(snap['loadedRelease'],SHA)
                self.assertEqual({q:q.read_bytes() for q in before},before)
                # Exact historical prepare contract has no manifest field;
                # the transaction binding and independent checkpoint remain mandatory.
                legacy=receipt(prepared=True,rollback=SHA,checkpoint=generation)
                put(member,dict(tx,evidence=dict(tx['evidence'],prepare=legacy)))
                self.assertEqual(p.snapshot()['validatedIncumbent']['checkpointManifestSha256'],'2'*64)
                for invalid in (
                    receipt(prepared=True,rollback=SHA,checkpoint=generation,checkpointManifestSha256='0'*64),
                    receipt(prepared=True,rollback=SHA,checkpoint=generation,checkpointManifestSha256=None),
                    receipt(prepared=True,rollback=SHA,checkpoint=generation,unexpected=True),
                    receipt(prepared=True,rollback=SHA,checkpoint='wrong')):
                    put(member,dict(tx,evidence=dict(tx['evidence'],prepare=invalid)))
                    with self.assertRaisesRegex(RuntimeError,'RECEIPT_INVALID'):p.snapshot()
                member.write_bytes(tx_raw)
                put(member,dict(tx,state='validate_running'))
                with self.assertRaises(RuntimeError):p.snapshot()
                member.write_bytes(tx_raw)
                put(member,dict(tx,deploymentBinding=dict(binding,registrySha256='0'*64)))
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_BINDING'):p.snapshot()
                member.write_bytes(tx_raw)
                put(member,dict(tx,evidence=dict(tx['evidence'],validate=receipt(validated=False))))
                with self.assertRaisesRegex(RuntimeError,'RECEIPT_INVALID'):p.snapshot()
                member.write_bytes(tx_raw)
                put(proof_path,dict(proof,rollbackProofSha256='0'*64))
                with self.assertRaisesRegex(RuntimeError,'SANDBOX_PAIR'):p.snapshot()
                proof_path.write_bytes(proof_raw)
                put(rollback_path,dict(rollback,authenticatedMcpSmoke=False))
                with self.assertRaisesRegex(RuntimeError,'SANDBOX_BINDING'):p.snapshot()
                rollback_path.write_bytes(rollback_raw)
                with patch.object(p,'process_identity',return_value=dict(identity,startTicks='99')):
                    with self.assertRaisesRegex(RuntimeError,'INCUMBENT_UNPROVEN'):p.snapshot()
                (store/('5'*32+'.json')).write_bytes(tx_raw)
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_AMBIGUOUS'):p.snapshot()
                (store/('5'*32+'.json')).unlink()
                (root/'browsing-pair-host-service.py').write_text('raise AssertionError("untrusted")')
                with self.assertRaisesRegex(RuntimeError,'OPERATOR_PIN'):p.snapshot()
                (root/'browsing-pair-host-service.py').write_bytes(operators['browsing-pair-host-service.py'])
                deny=cp.parent/'deny-checkpoint';deny.touch()
                with self.assertRaisesRegex(RuntimeError,'CHECKPOINT_UNVERIFIED'):p.snapshot()
                deny.unlink()
                deny=root/'deny-retired';deny.touch()
                with self.assertRaisesRegex(RuntimeError,'UNITS_UNVERIFIED'):p.snapshot()
                deny.unlink()
                put(root/'transaction.json',{'phase':'pending'})
                with self.assertRaisesRegex(RuntimeError,'CONTROLLER_NOT_QUIESCENT'):p.snapshot()

class Artifact(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup);self.root=pathlib.Path(self.temp.name)
        # Exercise the real byte/inventory/signature code with unprivileged files.
        # Host UID 0 path admission is separately tested negatively.
        p=patch.object(a,'protected',side_effect=lambda path,directory=False:pathlib.Path(path))
        p.start();self.addCleanup(p.stop)
    def tree(self):
        t=self.root/'artifact';t.mkdir()
        data={'package-lock.json':b'{}','package.json':b'{"type":"module"}','tsconfig.json':b'{}','dist/engine/preservation-baseline.js':b'fixture','tool/m5-manifest.json':b'{}'}
        for name,raw in data.items():
            p=t/name;p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(raw)
        h=hashlib.sha256();h.update(b'engine/preservation-baseline.js\0fixture\0')
        m=dict(sourceCommit=SHA,files={n:digest(raw) for n,raw in data.items()},buildFingerprint=h.hexdigest()[:16],lockfileSha256=digest(data['package-lock.json']))
        raw=json.dumps(m).encode();(t/'release.json').write_bytes(raw)
        return t,m,digest(raw)
    def test_root_boundary_and_client_payload(self):
        f=self.root/'unprivileged';f.write_text('fixture')
        with self.assertRaises(PermissionError):REAL_PROTECTED(f)
        self.assertEqual(c.payload('accept',SHA,confirmed=True),dict(version=3,operation='premerge-accept',sha=SHA,confirmed=True))
        self.assertEqual(c.payload('status',run_id='a'*32),dict(version=1,operation='status',runId='a'*32))
        with self.assertRaisesRegex(ValueError,'RELEASE_EXPLICIT_CONFIRMATION_REQUIRED'):c.payload('accept',SHA)
        with self.assertRaisesRegex(ValueError,'RELEASE_FULL_SHA_REQUIRED'):c.payload('accept','HEAD',confirmed=True)
        with self.assertRaisesRegex(ValueError,'RELEASE_PREMERGE_REQUEST_INVALID'):c.payload('activate',SHA,confirmed=True)
    def test_inventory(self):
        t,m,pin=self.tree()
        self.assertEqual(a.verify_inventory(t,SHA,pin),m)
        with self.assertRaisesRegex(ValueError,'PREMERGE_INVENTORY_PIN'):a.verify_inventory(t,SHA,'0'*64)
        (t/'dist/engine/preservation-baseline.js').write_text('changed')
        with self.assertRaisesRegex(ValueError,'PREMERGE_INVENTORY_MISMATCH'):a.verify_inventory(t,SHA,pin)
    def test_link_and_extra(self):
        t,m,pin=self.tree();(t/'extra').symlink_to('/etc/passwd')
        with self.assertRaisesRegex(ValueError,'PREMERGE_INVENTORY_LINK'):a.verify_inventory(t,SHA,pin)
        (t/'extra').unlink();(t/'extra').write_text('extra')
        with self.assertRaisesRegex(ValueError,'PREMERGE_INVENTORY_MISMATCH'):a.verify_inventory(t,SHA,pin)
    def test_real_signed_source(self):
        repo=self.root/'repo';repo.mkdir()
        key=self.root/'signing'
        subprocess.run(['/usr/bin/ssh-keygen','-q','-t','ed25519','-N','','-f',str(key)],check=True)
        key.chmod(0o600) # Inherited workspace ACL must not expose fixture signing key.
        signers=self.root/'signers';signers.write_text('fixture@example.invalid '+key.with_suffix('.pub').read_text())
        fingerprint=subprocess.check_output(['/usr/bin/ssh-keygen','-lf',str(key.with_suffix('.pub'))],text=True).split()[1]
        def g(*args):
            try:return subprocess.check_output([a.GIT,'-C',str(repo),*args],env=a.ENV,stderr=subprocess.PIPE,timeout=20)
            except subprocess.CalledProcessError as e:raise AssertionError(e.stderr.decode(errors='replace')) from e
        g('init','-q','--template=','-b','premerge')
        t,m,pin=self.tree()
        for n in ('package.json','package-lock.json','tsconfig.json','tool/m5-manifest.json'):
            f=repo/n;f.parent.mkdir(exist_ok=True);f.write_bytes((t/n).read_bytes())
        g('add','--all')
        g('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','gpg.format=ssh','-c','user.signingkey='+str(key),'-c','core.hooksPath=/dev/null','commit','-S','-qm','fixture')
        sha=g('rev-parse','HEAD').decode().strip()
        bundle=self.root/'source.bundle';g('bundle','create',str(bundle),'refs/heads/premerge')
        with patch.object(a,'SIGNERS',signers):
            bare=self.root/'bare';self.assertEqual(a.verify_source(bundle,sha,fingerprint,bare),sha)
            a.verify_source_members(bare,t,sha,m['files'])
            target=self.root/'snapshot';names=a.snapshot_source(bare,target,sha)
            self.assertEqual(names,{'package.json','package-lock.json','tsconfig.json','tool/m5-manifest.json'})
            self.assertEqual((target/'package.json').read_bytes(),(t/'package.json').read_bytes())
            self.assertFalse((target/'dist').exists())
            with self.assertRaisesRegex(ValueError,'PREMERGE_SIGNATURE'):a.verify_source(bundle,sha,'SHA256:'+'A'*43,self.root/'wrong-signer')
            with self.assertRaisesRegex(ValueError,'PREMERGE_SOURCE_SHA'):a.verify_source(bundle,SHA,fingerprint,self.root/'wrong-sha')
            empty=self.root/'empty-signers';empty.write_text('')
            with patch.object(a,'SIGNERS',empty):
                with self.assertRaisesRegex(RuntimeError,'PREMERGE_GIT_FAILED:verify-commit:exit='):a.verify_source(bundle,sha,fingerprint,self.root/'unknown-principal')
            changed=dict(m['files']);changed['package.json']='0'*64
            with self.assertRaisesRegex(ValueError,'PREMERGE_SOURCE_MEMBER_MISMATCH'):a.verify_source_members(bare,t,sha,changed)
    def test_rollback_never_inherits_premerge(self):
        old=self.root/'old';old.mkdir()
        rendered=d.override(old)
        self.assertIn(b'UnsetEnvironment=CONSOLE_MCP_PRESERVATION_SOCKET CONSOLE_MCP_PRESERVATION_BUNDLE_SHA256 CONSOLE_MCP_PRESERVATION_CONFIG_SHA256',rendered)
        self.assertFalse(d.PRESERVATION_CUTOVER_ENABLED)
    def test_bwrap_version_gate(self):
        with patch.object(a.subprocess,'check_output',return_value='bubblewrap 0.8.0'):
            with self.assertRaisesRegex(RuntimeError,'PREMERGE_BWRAP_UNAVAILABLE'):a.require_isolation()
        with patch.object(a.subprocess,'check_output',return_value='bubblewrap 0.9.0'):a.require_isolation()
    def test_bwrap_fixed_mount_and_identity(self):
        l=load('m7_launcher','ops/ubuntu/deployment/premerge-bwrap-launcher.py')
        run=self.root
        cfg=dict(role='engine',artifact='/opt/console-mcp-deploy/premerge-inputs/'+SHA+'/artifact',command=['/usr/bin/node','fixture'],env={})
        with patch.object(l,'protected',side_effect=lambda p,directory=False:p),patch.object(l,'private_mount',side_effect=lambda p,u,m:p):
            cmd=l.arguments(run,cfg,9,{'pid':'pid:[1]'})
            for flag in ('--unshare-pid','--unshare-net','--unshare-ipc','--unshare-uts','--unshare-cgroup','--as-pid-1','--new-session','--die-with-parent','--clearenv','--remount-ro','--seccomp'):
                self.assertIn(flag,cmd)
            self.assertNotIn('--unshare-user',cmd)
            self.assertNotIn('--ro-bind-try',cmd)
            self.assertNotIn('/home/alex',cmd)
            self.assertIn('--reuid=993',cmd);self.assertIn('--regid=1001',cmd);self.assertIn('--clear-groups',cmd)
            self.assertIn('--bounding-set=-all',cmd);self.assertIn('--no-new-privs',cmd)
            index=cmd.index('/fixture');self.assertEqual(cmd[index-2],'--ro-bind')
            cfg['role']='owner';owner=l.arguments(run,cfg,9,{'pid':'pid:[1]'})
            self.assertIn('--reuid=1000',owner);self.assertEqual(owner[owner.index('/fixture')-2],'--bind')
            cfg['role']='denied';denied=l.arguments(run,cfg,9,{'pid':'pid:[1]'})
            self.assertIn('--reuid=1000',denied);self.assertEqual(denied[denied.index('/fixture')-2],'--ro-bind')
            cfg.update(role='build',artifact=None)
            build=l.arguments(run,cfg,9,{'pid':'pid:[1]'})
            self.assertNotIn('/fixture',build);self.assertIn('/work',build);self.assertIn('/cache',build)
    def test_seccomp_real_bpf(self):
        l=load('m7_launcher_filter','ops/ubuntu/deployment/premerge-bwrap-launcher.py')
        with tempfile.TemporaryFile() as f:
            l.seccomp_program(f.fileno())
            raw=f.read()
            self.assertGreater(len(raw),64);self.assertEqual(len(raw)%8,0)
    def test_expected_baseline_against_real_git(self):
        import os
        repo=self.root/'oracle';repo.mkdir()
        env=dict(a.ENV,GIT_AUTHOR_DATE='1700000000 +0000',GIT_COMMITTER_DATE='1700000000 +0000')
        def g(*args):return subprocess.check_output([a.GIT,'-C',str(repo),*args],env=env,stderr=subprocess.PIPE)
        g('init','-q','--template=','--object-format=sha1','-b','fixture')
        g('config','user.name','Fixture');g('config','user.email','fixture@example.invalid')
        (repo/'a').write_bytes(b'baseline\n');(repo/'a').chmod(0o600)
        g('add','a');g('-c','commit.gpgsign=false','-c','core.hooksPath=/dev/null','commit','-qm','fixture')
        (repo/'a').write_bytes(b'modified\n');(repo/'untracked').write_bytes(b'new\n');(repo/'untracked').chmod(0o600)
        head=g('rev-parse','HEAD').decode().strip()
        status=g('status','--porcelain=v1','-z','--ignore-submodules=all')
        staged=g('diff','--cached','--no-ext-diff','--no-textconv','--ignore-submodules=all','--binary','HEAD','--','.')
        unstaged=g('diff','--no-ext-diff','--no-textconv','--ignore-submodules=all','--binary','--','.')
        name=b'untracked';raw=len(name).to_bytes(8,'big')+name+(repo/'untracked').stat().st_mode.to_bytes(4,'big')+hashlib.sha256(b'new\n').digest()
        fp=digest(b'preservation-v3\0'+b''.join(len(part).to_bytes(8,'big')+part for part in (status,staged,unstaged,raw)))
        expected=a.expected_fixture_baseline()
        self.assertEqual(expected['head'],head);self.assertEqual(expected['statusHash'],digest(status));self.assertEqual(expected['worktreeFingerprint'],'preservation-v3:'+fp)
    def test_private_projection_preserves_racy_index_cutoff(self):
        # Model a same-size dirty file whose stat cache matches exactly.
        # A copied index with a later timestamp hides it; the original
        # index timestamp triggers Git's racy-clean content check.
        import os,sys,struct,shutil
        sys.path.insert(0,str(ROOT/'tool'))
        try:identity=load('m78_identity','tool/preservation_identity.py')
        finally:sys.path.pop(0)
        repo=self.root/'racy';repo.mkdir()
        def g(*args):
            return subprocess.check_output([a.GIT,'-C',str(repo),*args],env=a.ENV,stderr=subprocess.PIPE)
        g('init','-q','--template=','--object-format=sha1','-b','fixture')
        g('config','user.name','Fixture');g('config','user.email','fixture@example.invalid')
        (repo/'a').write_bytes(b'baseline\n');g('add','a')
        g('-c','commit.gpgsign=false','commit','-qm','fixture')
        (repo/'a').write_bytes(b'modified\n');st=(repo/'a').stat()
        gitdir=repo/'.git';index=gitdir/'index';raw=bytearray(index.read_bytes())
        self.assertEqual(struct.unpack('!4sII',raw[:12]),(b'DIRC',2,1))
        raw[12:52]=struct.pack('!10I',st.st_ctime_ns//10**9,st.st_ctime_ns%10**9,st.st_mtime_ns//10**9,st.st_mtime_ns%10**9,st.st_dev&0xffffffff,st.st_ino&0xffffffff,0o100644,st.st_uid,st.st_gid,st.st_size)
        raw[-20:]=hashlib.sha1(raw[:-20]).digest();index.write_bytes(raw)
        os.utime(index,ns=(st.st_mtime_ns,st.st_mtime_ns))
        (repo/'untracked').write_bytes(b'new\n')
        expected=b' M a\0?? untracked\0'
        self.assertEqual(g('status','--porcelain=v1','-z'),expected)
        common=gitdir.stat()
        info=dict(common=str(gitdir),gitdir=str(gitdir),config_sha256=digest((gitdir/'config').read_bytes()),common_device=common.st_dev,common_inode=common.st_ino)
        shadow=self.root/'shadow';shadow.mkdir()
        identity.isolated_git_config(info,str(shadow),a.ENV)
        self.assertEqual((shadow/'index').stat().st_mtime_ns,index.stat().st_mtime_ns)
        def status():
            return g('--git-dir='+str(shadow),'--work-tree='+str(repo),'status','--porcelain=v1','-z')
        self.assertEqual(status(),expected)
        # Negative control: emulate the previous freshly copied index.
        os.utime(shadow/'index',ns=(st.st_mtime_ns+2*10**9,st.st_mtime_ns+2*10**9))
        self.assertEqual(status(),b'?? untracked\0')
        self.assertEqual(index.read_bytes(),bytes(raw))
    def test_false_green_rejected(self):
        expected=a.expected_fixture_baseline()
        evidence=dict(ownerDenied=True,socketUid=1000,socketGid=1001,engine=dict(status='PREMERGE_ENGINE_HANDSHAKE_PASS',baseline=expected),wire=expected)
        self.assertEqual(a.validate_handshake_evidence(evidence)['baseline'],expected)
        for field,value in [('head','0'*40),('statusHash','0'*64),('worktreeFingerprint','preservation-v3:'+'0'*64)]:
            forged=dict(expected,**{field:value});evidence['engine']['baseline']=forged;evidence['wire']=forged
            with self.assertRaisesRegex(ValueError,'PREMERGE_EXPECTED_BASELINE_MISMATCH'):a.validate_handshake_evidence(evidence)
    def test_synthetic_identity_files_and_mounts(self):
        l=load('m77_identity','ops/ubuntu/deployment/premerge-bwrap-launcher.py')
        with patch.object(l,'protected',side_effect=lambda p,directory=False:p),patch.object(l,'private_mount',side_effect=lambda p,u,m:p):
            l.prepare_identity(self.root);l.prepare_identity(self.root)
            directory=self.root/'identity'
            self.assertEqual(directory.stat().st_mode & 0o777,0o700)
            self.assertEqual(set(p.name for p in directory.iterdir()),{'passwd','group','nsswitch.conf'})
            accounts=[x.split(':') for x in (directory/'passwd').read_text().splitlines()]
            self.assertEqual([(a[0],a[2],a[3]) for a in accounts],[('root','0','0'),('console-mcp','993','1001'),('owner','1000','1001')])
            self.assertTrue(all(a[1]=='x' and a[5]=='/nonexistent' for a in accounts))
            self.assertEqual((directory/'nsswitch.conf').read_text(),'passwd: files\ngroup: files\nhosts: files\n')
            for role in l.ROLES:
                cfg=dict(role=role,artifact='/artifact-source',command=['/usr/bin/python3'],env={})
                cmd=l.arguments(self.root,cfg,9,{'pid':'pid:[1]'})
                for name in l.IDENTITY_FILES:
                    dest='/etc/'+name;i=cmd.index(dest)
                    self.assertEqual(cmd[i-2:i],['--ro-bind',str(directory/name)])
                    self.assertEqual((directory/name).stat().st_mode & 0o777,0o644)
                self.assertNotIn('/etc/shadow',cmd)
            (directory/'passwd').write_text('tampered\n')
            with self.assertRaisesRegex(PermissionError,'BWRAP_IDENTITY_FILE'):l.prepare_identity(self.root)
    def test_git_failure_preserves_bounded_stderr(self):
        detail=b'x'*3000+b'No user exists for uid 993\n\x1b[0m'
        error=subprocess.CalledProcessError(1,['git'],stderr=detail)
        with patch.object(a.subprocess,'check_output',side_effect=error):
            with self.assertRaisesRegex(RuntimeError,'PREMERGE_GIT_FAILED:verify-commit:exit=1:stderr=') as cm:a.git(self.root,'verify-commit',SHA)
        self.assertIn('No user exists for uid 993',str(cm.exception))
        self.assertNotIn('\x1b',str(cm.exception))
        self.assertLess(len(str(cm.exception)),2200)
    def test_explicit_traversal_permissions_all_roles(self):
        l=load('m76_mount_modes','ops/ubuntu/deployment/premerge-bwrap-launcher.py')
        with patch.object(l,'protected',side_effect=lambda p,directory=False:p),patch.object(l,'private_mount',side_effect=lambda p,u,m:p):
            for role in l.ROLES:
                cfg=dict(role=role,artifact='/artifact-source',command=['/usr/bin/python3'],env={})
                cmd=l.arguments(self.root,cfg,9,{'pid':'pid:[1]'})
                for path in ('/usr','/etc','/opt','/home','/run'):
                    i=cmd.index(path)
                    self.assertEqual(cmd[i-3:i],['--perms','0755','--dir'],(role,path))
                self.assertLess(cmd.index('/usr'),cmd.index('/usr/bin'))
                self.assertLess(cmd.index('--remount-ro'),cmd.index('--seccomp'))
                self.assertLess(cmd.index('--seccomp'),cmd.index('/usr/bin/setpriv'))
    def test_source_sandbox_has_no_live_repo_mount(self):
        l=load('m75_source_launcher','ops/ubuntu/deployment/premerge-bwrap-launcher.py')
        cfg=dict(role='source',artifact=None,command=['/usr/bin/python3','-I','-B','/source-input/admission.py','--parse-source','--sha',SHA,'--signer','SHA256:'+'A'*43],env={})
        with patch.object(l,'protected',side_effect=lambda p,directory=False:p),patch.object(l,'private_mount',side_effect=lambda p,u,m:p):
            cmd=l.arguments(self.root,cfg,9,{'pid':'pid:[1]'})
            self.assertIn('--reuid=993',cmd);self.assertIn('/source-input',cmd);self.assertIn('/work',cmd)
            self.assertNotIn('/artifact',cmd);self.assertNotIn('/fixture',cmd);self.assertNotIn('/home/alex',cmd)
    def test_root_git_rejected_before_subprocess(self):
        with patch.object(a.os,'geteuid',return_value=0),patch.object(a.subprocess,'run') as run,patch.object(a.subprocess,'check_output') as output:
            with self.assertRaisesRegex(PermissionError,'PREMERGE_GIT_ROOT_FORBIDDEN'):a.verify_source(self.root/'bundle',SHA,'fixture',self.root/'repo')
            with self.assertRaisesRegex(PermissionError,'PREMERGE_GIT_ROOT_FORBIDDEN'):a.git(self.root,'show')
            run.assert_not_called();output.assert_not_called()
    def test_handshake_plan_generation(self):
        import types
        run=self.root/'proof';run.mkdir()
        baseline=a.expected_fixture_baseline()
        proof={'status':'PREMERGE_ENGINE_HANDSHAKE_PASS','baseline':baseline}
        def fake(name,path,role):
            self.assertEqual((path,role),(run,'proof'))
            plans={k:json.loads((run/('launch-'+k+'.json')).read_bytes()) for k in ('owner','denied','engine','wire')}
            for k,p in plans.items():
                self.assertEqual(p['role'],k);self.assertEqual(p['artifact'],str(ROOT))
                self.assertEqual((run/('launch-'+k+'.json')).stat().st_mode&0o777,0o600)
                if k!='engine':compile(p['command'][4],k,'exec')
            self.assertEqual(plans['engine']['env']['CONSOLE_MCP_PRESERVATION_SOCKET'],'/fixture/s')
            self.assertEqual(plans['engine']['command'][-2:],['/artifact/dist/engine/preservation-baseline.js','/fixture/repo'])
            cfg=json.loads((run/'etc/preservation-audit.json').read_bytes())
            self.assertEqual(cfg['allowed_uids'],[993]);self.assertEqual(cfg['repositories'],{'fixture':'/fixture/repo'})
            return types.SimpleNamespace(stdout=json.dumps(dict(ownerDenied=True,socketUid=1000,socketGid=1001,engine=proof,wire=baseline)))
        with patch.object(a,'launch_unit',side_effect=fake),patch.object(a,'stop') as stop:
            out=a.handshake(ROOT,run,{})
            self.assertTrue(out['ownerDenied']);self.assertTrue(out['independentWireWitness'])
            self.assertEqual(out['isolationBackend'],'bubblewrap');stop.assert_called_once()
    def test_automated_artifact_construction_orchestration(self):
        import types
        run=self.root/'build';run.mkdir()
        source=self.root/'inputs';source.mkdir();cache=source/'npm-cache';cache.mkdir()
        (cache/'object').write_bytes(b'cached package')
        raw=json.dumps({'object':digest(b'cached package')}).encode()
        (source/'npm-cache.json').write_bytes(raw)
        def snapshot(tree):
            tree.mkdir();(tree/'tool').mkdir()
            (tree/'package.json').write_text(json.dumps({'scripts':{'build':'tsc -p tsconfig.json'}}))
            (tree/'package-lock.json').write_text(json.dumps({'packages':{'':{},'node_modules/typescript':{'integrity':'sha512-'+'A'*86+'==','resolved':'https://registry.npmjs.org/typescript/-/typescript.tgz'}}}))
            (tree/'tsconfig.json').write_text('{}');(tree/'tool/m5-manifest.json').write_text('{}')
        def fake_unit(name,root,role,artifact,command,wait):
            self.assertEqual((root,role,artifact,wait),(run,'build',None,True))
            compile(command[4],'fixed-build','exec')
            self.assertFalse(any((run/'private-build').iterdir()))
            self.assertEqual((run/'cache-input/object').read_bytes(),b'cached package')
            output=run/'artifact/dist/engine';output.mkdir(parents=True)
            (output/'preservation-baseline.js').write_bytes(b'compiled fixture')
            return types.SimpleNamespace(stdout='PREMERGE_OFFLINE_BUILD_PASS\n')
        signed=run/'source-snapshot';snapshot(signed)
        with patch.object(a,'unit',side_effect=fake_unit),patch.object(a,'stop') as stop,patch.object(a,'verify_snapshot_members',wraps=a.verify_snapshot_members) as members:
            tree,pin=a.build_artifact(signed,source,run,SHA,{'cacheManifestSha256':digest(raw)})
            m=a.verify_inventory(tree,SHA,pin)
            self.assertEqual(m['files']['dist/engine/preservation-baseline.js'],digest(b'compiled fixture'))
            self.assertEqual(m['sourceCommit'],SHA);members.assert_called_once();stop.assert_called_once()
    def test_actual_lock_contract(self):
        a.lock_contract(ROOT)
    def test_tmpfs_required_and_fixed_unit(self):
        l=load('m7_launcher_tmpfs','ops/ubuntu/deployment/premerge-bwrap-launcher.py')
        with self.assertRaisesRegex(PermissionError,'BWRAP_TMPFS_REQUIRED'):l.bounded_tmpfs(self.root,1024*1024*1024)
        for role,mount in [('source',':rw,size=1G,mode=0700,nodev,nosuid,noexec'),('build',':rw,size=1G,mode=0700,nodev,nosuid,noexec'),('proof',':rw,size=64M,mode=2710,uid=1000,gid=1001,nodev,nosuid,noexec')]:
            with patch.object(a.subprocess,'run',return_value=object()) as run:
                a.launch_unit('cmcp-premerge-'+role+'-'+'a'*12,self.root,role)
                args=run.call_args.args[0]
                self.assertIn('--uid=0',args);self.assertIn('--property=NoNewPrivileges=yes',args)
                self.assertIn('--property=KillMode=control-group',args)
                self.assertEqual('--property=KillSignal=SIGKILL' in args,role=='proof')
                self.assertTrue(any(x.startswith('--property=TemporaryFileSystem=') and x.endswith(mount) for x in args))
                self.assertIn(str(a.BASE/'premerge-bwrap-launcher.py'),args)
                self.assertNotIn('console-mcp.service',args)
    def test_unit_failure_preserves_diagnostic(self):
        name='cmcp-premerge-build-'+'b'*12
        detail='x'*5000+'\nsetpriv: synthetic permission denied\x1b[0m'
        error=subprocess.CalledProcessError(126,['systemd-run'],stderr=detail)
        with patch.object(a.subprocess,'run',side_effect=error):
            with self.assertRaisesRegex(RuntimeError,'PREMERGE_UNIT_FAILED:build:exit=126:stderr=') as cm:
                a.launch_unit(name,self.root,'build')
        self.assertIn('synthetic permission denied',str(cm.exception))
        self.assertNotIn('\x1b',str(cm.exception))
        proof=self.root/('failure-'+name+'.json')
        self.assertEqual(json.loads(proof.read_text()),{'unit':name,'role':'build','exitCode':126,'stderr':detail[-4096:]})
        self.assertEqual(proof.stat().st_mode & 0o777,0o600)
    def test_live_seccomp_filter(self):
        # Load a real generated BPF filter only in a disposable child process.
        # Never change the runner or host seccomp policy.
        import sys
        code='''import ctypes as C,importlib.util,os,socket,sys,tempfile
spec=importlib.util.spec_from_file_location("launcher",sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
with tempfile.TemporaryFile() as f:
 m.seccomp_program(f.fileno());raw=f.read()
class Prog(C.Structure):_fields_=[("len",C.c_ushort),("filter",C.c_void_p)]
buf=C.create_string_buffer(raw);prog=Prog(len(raw)//8,C.addressof(buf))
lib=C.CDLL(None,use_errno=True);lib.prctl.argtypes=[C.c_int,C.c_ulong,C.c_ulong,C.c_ulong,C.c_ulong];lib.prctl.restype=C.c_int
def filters():return int(next(x.split(":")[1] for x in open("/proc/self/status") if x.startswith("Seccomp_filters:")))
before=filters();assert lib.prctl(38,1,0,0,0)==0
assert lib.prctl(22,2,C.addressof(prog),0,0)==0,C.get_errno()
assert filters()==before+1
with socket.socket(socket.AF_UNIX):pass
try:socket.socket(socket.AF_INET)
except PermissionError:pass
else:raise AssertionError("INET socket allowed")
assert lib.unshare(0)==-1 and C.get_errno()==1
print("M7_BPF_KERNEL_ENFORCEMENT_PASS")
'''
        out=subprocess.check_output([sys.executable,'-I','-B','-c',code,str(ROOT/'ops/ubuntu/deployment/premerge-bwrap-launcher.py')],text=True,timeout=10)
        self.assertEqual(out.strip(),'M7_BPF_KERNEL_ENFORCEMENT_PASS')
    def test_offline_lock_contract(self):
        t=self.root/'lock';t.mkdir()
        (t/'package.json').write_text(json.dumps({'scripts':{'build':'tsc -p tsconfig.json'}}))
        good={'packages':{'':{},'node_modules/typescript':{'integrity':'sha512-'+'A'*86+'==','resolved':'https://registry.npmjs.org/typescript/-/typescript.tgz'}}}
        (t/'package-lock.json').write_text(json.dumps(good));a.lock_contract(t)
        good['packages']['node_modules/typescript']['resolved']='https://evil.invalid/tsc.tgz'
        (t/'package-lock.json').write_text(json.dumps(good))
        with self.assertRaisesRegex(ValueError,'PREMERGE_UNPINNED_DEPENDENCY'):a.lock_contract(t)
    def test_cache_copy_and_tamper(self):
        source=self.root/'cache';source.mkdir();(source/'data').write_bytes(b'cache')
        manifest={'data':digest(b'cache')}
        self.assertEqual(a.inventory_copy(source,self.root/'copy',expected=manifest),manifest)
        (source/'data').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'PREMERGE_CACHE_DIGEST'):a.inventory_copy(source,self.root/'changed',expected=manifest)
        (source/'link').symlink_to('/etc/passwd')
        with self.assertRaisesRegex(ValueError,'PREMERGE_COPY_FILE'):a.inventory_copy(source,self.root/'link-copy')
    def test_build_output_rejects_hardlink_and_special(self):
        import os
        source=self.root/'output';source.mkdir();(source/'a').write_bytes(b'fixture');os.link(source/'a',source/'b')
        with self.assertRaisesRegex(ValueError,'PREMERGE_COPY_FILE'):a.inventory_copy(source,self.root/'hardlink')
        (source/'b').unlink();os.mkfifo(source/'fifo')
        with self.assertRaisesRegex(ValueError,'PREMERGE_COPY_FILE'):a.inventory_copy(source,self.root/'special')
    def test_production_sealer_still_master_only(self):
        source=(ROOT/'ops/ubuntu/script/prepare-console-release.py').read_text()
        self.assertIn("git(source,'merge-base','--is-ancestor',sha,origin)",source)
        self.assertIn("ref('rev-parse','--verify','refs/remotes/origin/master')",source)

class Provision(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.addCleanup(self.tmp.cleanup)
        self.root=pathlib.Path(self.tmp.name)
        mock=patch.object(p,'protect',side_effect=lambda path,directory=False:pathlib.Path(path))
        mock.start();self.addCleanup(mock.stop)
        self.incoming=self.root/'capsule';self.incoming.mkdir()
        (self.incoming/'source.bundle').write_bytes(b'fixture bundle')
        cache=self.incoming/'npm-cache'/'_cacache';cache.mkdir(parents=True)
        (cache/'entry').write_bytes(b'fixture cache')
        self.cache={'_cacache/entry':digest(b'fixture cache')}
        (self.incoming/'npm-cache.json').write_text(json.dumps(self.cache))
        self.approved={}
        for name in p.OPS:
            raw=name.encode();(self.incoming/name).write_bytes(raw);self.approved[name]=digest(raw)
        self.signer='SHA256:'+'A'*43
        self.manifest=dict(schemaVersion=1,sourceSHA=SHA,signerFingerprint=self.signer,lockfileSha256='b'*64,sourceBundleSha256=digest(b'fixture bundle'),cacheManifestSha256=digest((self.incoming/'npm-cache.json').read_bytes()),operators=self.approved)
        raw=json.dumps(self.manifest).encode();(self.incoming/'capsule.json').write_bytes(raw);self.pin=digest(raw)
    def check(self):
        return p.validate_capsule(self.incoming,SHA,self.pin,self.signer,self.approved)
    def test_exact_capsule_pins(self):
        self.assertEqual(self.check(),self.manifest)
        (self.incoming/'premerge-admission.py').write_bytes(b'wrong')
        with self.assertRaisesRegex(ValueError,'PROVISION_OPERATOR_PIN'):self.check()
    def test_capsule_extra_and_bad_pin(self):
        with self.assertRaisesRegex(ValueError,'PROVISION_CAPSULE_PIN'):
            p.validate_capsule(self.incoming,SHA,'0'*64,self.signer,self.approved)
        (self.incoming/'extra').write_bytes(b'x')
        with self.assertRaisesRegex(ValueError,'PROVISION_CAPSULE_MEMBERS'):self.check()
    def test_cache_inventory_and_tampering(self):
        target=self.root/'copy';target.mkdir()
        p.cache_inventory(self.incoming/'npm-cache',self.cache,target)
        self.assertEqual((target/'_cacache/entry').read_bytes(),b'fixture cache')
        (self.incoming/'npm-cache/_cacache/entry').write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'PROVISION_CACHE_DIGEST'):p.cache_inventory(self.incoming/'npm-cache',self.cache)
    def test_root_owned_import_required(self):
        with self.assertRaises(PermissionError):REAL_PROVISION_PROTECT(self.incoming,True)
    def admin_fixture(self):
        import types
        # Real journal/input publication to disposable directories. Systemd
        # and privileged admission are mocked; no host state is touched.
        self.incoming.rename(self.root/SHA);self.incoming=self.root/SHA
        base=self.root/'admin';base.mkdir(mode=0o700)
        signers=base/'signers';signers.write_text('fixture signer')
        actual=(ROOT/'ops/ubuntu/deployment/premerge-provision.py').read_bytes()
        (self.incoming/'premerge-provision.py').write_bytes(actual)
        self.approved['premerge-provision.py']=digest(actual)
        raw=json.dumps(self.manifest).encode();(self.incoming/'capsule.json').write_bytes(raw);self.pin=digest(raw)
        for key,value in {'BASE':base,'INCOMING':self.root,'INPUT':base/'inputs','EVIDENCE':base/'evidence','POLICY':base/'policy.json','SIGNERS':signers}.items():
            mock=patch.object(p,key,value);mock.start();self.addCleanup(mock.stop)
        return types.SimpleNamespace(sha=SHA,capsule_sha=self.pin,signer=self.signer,admission_sha=self.approved['premerge-admission.py'],launcher_sha=self.approved['premerge-bwrap-launcher.py'],provision_sha=self.approved['premerge-provision.py'],lease_seconds=3600,accept=True,resume=False)
    def test_timeout_recovery_real_journal(self):
        import types,contextlib,io
        args=self.admin_fixture();before={'processIdentity':{'bootId':'fixture','pid':'1','startTicks':'1'}}
        journal=p.BASE/'premerge-journals'/(SHA+'.json')
        success=dict(status='RELEASE_PREMERGE_ACCEPTANCE_PASS',sourceSHA=SHA,activationEligible=False,productionChanged=False,proof={'expectedBaselineVerified':True})
        with patch.object(p,'snapshot',return_value=before) as snap,patch.object(p,'cleanup_run',return_value=['fixture-unit']) as cleanup,patch.object(p,'invoke_admission',side_effect=[subprocess.TimeoutExpired('fixture',1),types.SimpleNamespace(returncode=0,stdout=json.dumps(success))]),contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(subprocess.TimeoutExpired):p.administer(args)
            failed=p.read_json(journal);self.assertEqual(failed['phase'],'failed')
            evidence=p.read_json(pathlib.Path(failed['receiptPath']));self.assertEqual(evidence['errorType'],'TimeoutExpired');self.assertFalse(evidence['productionChanged'])
            old_policy=p.read_json(p.POLICY)
            args.resume=True;p.administer(args)
            accepted=p.read_json(journal);self.assertEqual(accepted['phase'],'accepted');self.assertEqual(accepted['attempt'],2)
            self.assertEqual(p.read_json(p.POLICY)['bundleSha256'],old_policy['bundleSha256'])
            self.assertEqual(p.read_json(pathlib.Path(accepted['receiptPath']))['acceptance'],success)
            self.assertEqual(snap.call_count,4);self.assertEqual(cleanup.call_count,2)
    def accepted_retirement_fixture(self,*,expired=False):
        import contextlib
        import io
        import types
        args=self.admin_fixture()
        before={'fixtureProduction':'unchanged','loadedRelease':'f'*40,'processIdentity':{'bootId':'fixture','pid':'123','startTicks':'456'},'registrySha256':'1'*64,'transactionSha256':'2'*64,'brokerSha256':'3'*64,'brokerPolicySha256':'4'*64}
        units=['cmcp-premerge-'+role+'-'+'a'*12 for role in ('build','proof','source')]
        journal=p.BASE/'premerge-journals'/(SHA+'.json')
        def admit(*unused):
            j=p.read_json(journal);run=p.EVIDENCE/j['runId'];run.mkdir(mode=0o700)
            cleanup=dict(status='M7_ADMISSION_CLEANUP_PASS',sourceSHA=SHA,runId=j['runId'],
                before=before,after=before,cleanedUnits=units,failures=[],errorType=None,activationEligible=False)
            p.atomic_json(run/'cleanup.json',cleanup)
            success=dict(status='RELEASE_PREMERGE_ACCEPTANCE_PASS',sourceSHA=SHA,activationEligible=False,
                productionChanged=False,proof={'expectedBaselineVerified':True},signerFingerprint=args.signer,
                sourceBundleSha256=self.manifest['sourceBundleSha256'],cacheManifestSha256=self.manifest['cacheManifestSha256'],
                cleanupSha256=digest((run/'cleanup.json').read_bytes()))
            p.atomic_json(run/'receipt.json',success)
            return types.SimpleNamespace(returncode=0,stdout=json.dumps(dict(success,receiptPath=str(run/'receipt.json'))))
        with patch.object(p,'snapshot',return_value=before),patch.object(p,'cleanup_run',return_value=units),patch.object(p,'invoke_admission',side_effect=admit),contextlib.redirect_stdout(io.StringIO()),patch.object(p.time,'time',return_value=time.time()-7200 if expired else time.time()):
            p.administer(args)
        return args,before,units,journal
    def test_retire_accepted_lease_and_recover_interrupted_intent(self):
        args,before,units,journal=self.accepted_retirement_fixture()
        original=p.POLICY.read_bytes()
        args.retire_policy_sha=digest(original)
        j=p.read_json(journal)
        receipt=pathlib.Path(j['receiptPath'])
        run=p.EVIDENCE/j['runId']
        history={f:f.read_bytes() for f in (journal,receipt,run/'receipt.json',run/'cleanup.json')}
        self.assertGreater(p.read_json(p.POLICY)['expiresAt'],time.time())
        with patch.object(p,'cleanup_run',side_effect=RuntimeError('live cgroup')):
            with self.assertRaisesRegex(RuntimeError,'live cgroup'):
                p.retire_accepted_policy(args)
        self.assertEqual(p.POLICY.read_bytes(),original)
        with patch.object(p,'cleanup_run',return_value=units),patch.object(p,'snapshot',return_value=before):
            (run/'cleanup.json').write_bytes(b'{}')
            with self.assertRaisesRegex(RuntimeError,'RUN_EVIDENCE_INVALID'):
                p.retire_accepted_policy(args)
            (run/'cleanup.json').write_bytes(history[run/'cleanup.json'])
        with patch.object(p,'cleanup_run',return_value=units),patch.object(p,'snapshot',return_value={'drift':True}):
            with self.assertRaisesRegex(RuntimeError,'PRODUCTION_DRIFT'):p.retire_accepted_policy(args)
        with patch.object(p,'cleanup_run',return_value=units) as quiescent,patch.object(p,'snapshot',return_value=before):
            rename=p.os.rename
            def interrupt(src,dst):
                if src==p.POLICY:raise RuntimeError('interrupted before move')
                return rename(src,dst)
            with patch.object(p.os,'rename',side_effect=interrupt):
                with self.assertRaisesRegex(RuntimeError,'interrupted before move'):
                    p.retire_accepted_policy(args)
            self.assertEqual(p.POLICY.read_bytes(),original)
            retired=p.retire_accepted_policy(args)
            self.assertFalse(p.POLICY.exists())
            self.assertFalse(retired['activationEligible'])
            self.assertEqual(quiescent.call_count,4)
            self.assertTrue(all(call.kwargs=={'verify_only':True} for call in quiescent.call_args_list))
        p.POLICY.write_text('new policy')
        self.assertEqual(p.retire_accepted_policy(args),retired)
        self.assertEqual(p.POLICY.read_text(),'new policy')
        self.assertEqual({f:f.read_bytes() for f in history},history)
        archived=p.BASE/'premerge-retired'/(SHA+'-'+args.retire_policy_sha+'.cleanup.json')
        archived.write_bytes(b'{}')
        with self.assertRaisesRegex(RuntimeError,'PROVISION_RETIRE_ARCHIVE_MISMATCH'):
            p.retire_accepted_policy(args)
        self.assertEqual(p.POLICY.read_text(),'new policy')

    def test_stale_retirement_review_is_exact_and_not_admission(self):
        args,before,units,journal=self.accepted_retirement_fixture(expired=True)
        original=p.POLICY.read_bytes()
        args.retire_policy_sha=digest(original)
        args.inspect_stale_retirement=True
        args.retire_stale_review_sha=None
        current=dict(before,registrySha256='5'*64,brokerPolicySha256='6'*64,observationOnly=True)
        with patch.object(p,'cleanup_run',return_value=units),patch.object(p,'snapshot',side_effect=AssertionError('must not use admission snapshot')) as strict,patch.object(p,'retirement_observation',return_value=current) as observe:
            review=p.retire_accepted_policy(args)
            self.assertEqual(review['status'],'M7_STALE_RETIREMENT_REVIEW')
            self.assertFalse(review['successorAdmissionAuthorized'])
            self.assertFalse((p.BASE/'premerge-retired').exists())
            self.assertEqual(p.POLICY.read_bytes(),original)
            args.inspect_stale_retirement=False
            args.retire_stale_review_sha='0'*64
            with self.assertRaisesRegex(RuntimeError,'REVIEW_MISMATCH'):p.retire_accepted_policy(args)
            self.assertEqual(p.POLICY.read_bytes(),original)
            args.retire_stale_review_sha=review['reviewSha256']
            observe.return_value=dict(current,brokerPolicySha256='7'*64)
            with self.assertRaisesRegex(RuntimeError,'REVIEW_MISMATCH'):p.retire_accepted_policy(args)
            observe.return_value=dict(current,processIdentity=dict(current['processIdentity'],startTicks='999'))
            with self.assertRaisesRegex(RuntimeError,'STALE_BASELINE_UNPROVEN'):p.retire_accepted_policy(args)
            observe.return_value=current
            with patch.object(p.time,'time',return_value=1):
                with self.assertRaisesRegex(RuntimeError,'NOT_EXPIRED'):p.retire_accepted_policy(args)
            self.assertEqual(p.POLICY.read_bytes(),original)
            result=p.retire_accepted_policy(args)
            self.assertEqual(result['status'],'M7_ADMIN_STALE_POLICY_RETIRED')
            self.assertFalse(result['successorAdmissionAuthorized'])
            self.assertFalse(p.POLICY.exists())
            intent=p.BASE/'premerge-retired'/(SHA+'-'+args.retire_policy_sha+'.intent.json')
            self.assertEqual(p.read_json(intent)['staleRetirement']['currentObservation'],current)
            self.assertEqual(p.read_json(journal)['before'],before)
            self.assertEqual(p.retire_accepted_policy(args),result)
            args.retire_stale_review_sha=None
            with self.assertRaisesRegex(RuntimeError,'REVIEW_MISMATCH'):p.retire_accepted_policy(args)
            strict.assert_not_called()

    def test_cleanup_failure_blocks_resume(self):
        import contextlib,io
        args=self.admin_fixture()
        with patch.object(p,'snapshot',return_value={'pid':1}),patch.object(p,'cleanup_run',side_effect=RuntimeError('fixture')),patch.object(p,'invoke_admission',side_effect=subprocess.TimeoutExpired('fixture',1)),contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError,'PROVISION_MANUAL_REVIEW_REQUIRED'):p.administer(args)
            journal=p.read_json(p.BASE/'premerge-journals'/(SHA+'.json'));self.assertEqual(journal['phase'],'blocked')
            self.assertIn('cleanup:RuntimeError',p.read_json(pathlib.Path(journal['receiptPath']))['failures'])
            args.resume=True
            with self.assertRaisesRegex(RuntimeError,'PROVISION_MANUAL_REVIEW_REQUIRED'):p.administer(args)
    def test_continuity_failure_not_false_green(self):
        import contextlib,io
        args=self.admin_fixture()
        with patch.object(p,'snapshot',side_effect=[{'pid':'1','start':'1'},{'pid':'1','start':'2'}]),patch.object(p,'cleanup_run',return_value=[]),patch.object(p,'invoke_admission',side_effect=subprocess.TimeoutExpired('fixture',1)),contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(RuntimeError,'PROVISION_MANUAL_REVIEW_REQUIRED'):p.administer(args)
            j=p.read_json(p.BASE/'premerge-journals'/(SHA+'.json'));self.assertEqual(j['phase'],'blocked')
            self.assertTrue(p.read_json(pathlib.Path(j['receiptPath']))['productionChanged'])
    def test_interrupted_journal_before_policy_publication(self):
        import types,contextlib,io
        args=self.admin_fixture();before={'pid':1}
        # Simulated hard interruption: journal fsynced but nothing published.
        journals=p.BASE/'premerge-journals';journals.mkdir(mode=0o700);journals.chmod(0o700)
        journal=journals/(SHA+'.json')
        p.atomic_json(journal,dict(identity=p.journal_identity(args,self.manifest),phase='prepared',attempt=1,before=before,runId='m7-12345678',priorPolicyExpiresAt=None,policyExpiresAt=time.time()-1))
        args.resume=True;args.accept=False
        with patch.object(p,'snapshot',return_value=before),patch.object(p,'cleanup_run',return_value=[]) as cleanup,patch.object(p,'invoke_admission') as invoke,contextlib.redirect_stdout(io.StringIO()):
            p.administer(args)
            recovered=p.read_json(journal);self.assertEqual(recovered['phase'],'provisioned');self.assertEqual(recovered['attempt'],2)
            prior=p.read_json(journals/(SHA+'-attempt-1.json'));self.assertEqual(prior['status'],'M7_ADMIN_ATTEMPT_FAILED')
            self.assertGreater(p.read_json(p.POLICY)['expiresAt'],time.time());invoke.assert_not_called()
            cleanup.assert_any_call('m7-12345678')
    def test_owner_finalize_contract(self):
        self.assertEqual(owner.BASE,'8af30ef2bf4d4d293409ca91c1f0278bd2e73612')
        self.assertIn('ops/ubuntu/deployment/premerge-admission.py',owner.FILES)
        self.assertNotIn('ops/ubuntu/deployment/premerge-bwrap-launcher.py',owner.FILES)
        self.assertEqual(len(owner.FILES),len(set(owner.FILES)))
        self.assertNotIn('tool/m7-bwrap-probe.ps1',owner.FILES)

if __name__=='__main__':unittest.main()
