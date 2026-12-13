"""M4 validation retirement fixture. No live systemd calls or root mutation."""
import hashlib,json,pathlib,runpy,subprocess,tempfile,unittest
from unittest.mock import Mock,patch
D=pathlib.Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
P=runpy.run_path(str(D/'prepare.py'))
F=runpy.run_path(str(D/'browsing-pair-release-fence.py'))
B=runpy.run_path(str(D/'release-broker.py'))
CANDIDATE='console-mcp-candidate-check.service'

class Retirement(unittest.TestCase):
    def props(self,unit):
        return dict(LoadState='loaded',ActiveState='inactive',SubState='dead',MainPID='0',
                    ControlGroup='',Job='',InvocationID='',KillMode='control-group',
                    Restart='no',NeedDaemonReload='no')
    def test_stable_empty_units(self):
        self.assertTrue(F['require_retired'](lambda u:True,self.props))
        for change in ({'MainPID':'123'},{'Job':'1'},{'ActiveState':'activating'},
                       {'Restart':'always'},{'ControlGroup':'/wrong'}):
            with self.assertRaisesRegex(RuntimeError,'RELEASE_CHECK_NOT_RETIRED'):
                F['require_retired'](lambda u:True,lambda u:dict(self.props(u),**change))
        with self.assertRaisesRegex(RuntimeError,'RELEASE_CHECK_CGROUP_NOT_EMPTY'):
            F['require_retired'](lambda u:False,self.props)
        observations=iter([self.props(CANDIDATE),dict(self.props(CANDIDATE),Job='1')])
        with self.assertRaisesRegex(RuntimeError,'RELEASE_CHECK_RETIREMENT_DRIFT'):
            F['require_retired'](lambda u:True,lambda u:next(observations))
    def test_stop_failure_still_witnessed(self):
        ctl=Mock(side_effect=subprocess.TimeoutExpired('stop',45))
        proof=Mock(return_value=True)
        with self.assertRaises(subprocess.TimeoutExpired):
            P['retire_validation_check'](CANDIDATE,{'ctl':ctl},{'require_retired':proof},{'empty':lambda u:True})
        ctl.assert_called_once_with('stop',CANDIDATE)
        proof.assert_called_once()
        proof.reset_mock();proof.side_effect=RuntimeError('populated')
        with self.assertRaisesRegex(RuntimeError,'SANDBOX_RETIREMENT_REVIEW_REQUIRED'):
            P['retire_validation_check'](CANDIDATE,{'ctl':ctl},{'require_retired':proof},{'empty':lambda u:False})
        proof.assert_called_once()
    def test_no_production_stop(self):
        ctl=Mock();proof=Mock()
        with self.assertRaisesRegex(RuntimeError,'SANDBOX_RETIREMENT_SCOPE'):
            P['retire_validation_check']('console-mcp.service',{'ctl':ctl},{'require_retired':proof},{'empty':lambda u:True})
        ctl.assert_not_called();proof.assert_not_called()
    def test_broker_exact_operator_pin_and_registry_drift(self):
        # Exercise the broker byte verification and execution of two inert
        # observer doubles, not the actual root-owned production paths.
        witness=B['validation_retirement_witness'];g=witness.__globals__
        names=('browsing-pair-release-fence.py','browsing-pair-host-service.py')
        with tempfile.TemporaryDirectory() as temp:
            root=pathlib.Path(temp)
            def install(observer):
                members={names[0]:observer,names[1]:b'def empty(unit): return True\n'}
                pins={name:hashlib.sha256(raw).hexdigest() for name,raw in members.items()}
                members['registry.json']=json.dumps({'operatorHashes':pins}).encode()
                for name,raw in members.items():(root/name).write_bytes(raw)
                return members
            members=install(b'def require_retired(empty): return empty("fixture")\n')
            with patch.dict(g,BASE=root,stable_member=lambda p:p.read_bytes()):
                self.assertEqual(witness(),{'registrySha256':hashlib.sha256(members['registry.json']).hexdigest(),'unitsRetired':True})
                (root/names[0]).write_bytes(b'raise AssertionError("must not execute drifted bytes")')
                with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_OPERATOR_DRIFT'):witness()
                install(b'raise AssertionError("first operator must not execute before both pins pass")\n')
                (root/names[1]).write_bytes(b'not the pinned second operator')
                with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_OPERATOR_DRIFT'):witness()
                install(b'def require_retired(empty): return False\n')
                with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_UNVERIFIED'):witness()
                install(b'import subprocess\ndef require_retired(empty): raise subprocess.TimeoutExpired("fixture",10)\n')
                with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_UNVERIFIED'):witness()
                members=install(b'def require_retired(empty): return True\n')
                def drift(path):
                    raw=path.read_bytes()
                    if path.name==names[1]:(root/'registry.json').write_bytes(b'{}')
                    return raw
                with patch.dict(g,stable_member=drift):
                    with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_REGISTRY_DRIFT'):witness()

class GuardedCheckpointPublication(unittest.TestCase):
    generation='20261201T030000Z-'+'a'*32
    def test_atomic_publish_and_exact_recovery(self):
        module=runpy.run_path(str(D/'browsing-pair-checkpoint.py'))
        publish=P['publish_guarded_checkpoint']
        identity={'schemaVersion':1,'candidate':'b'*40,'checkpoint':self.generation,
                  'incumbent':'c'*40,'processIdentity':{'bootId':'fixture','pid':'123','startTicks':'4'},
                  'guardedIntentSha256':'d'*64}
        origin=identity.copy()
        import os
        uid=os.getuid()
        state={'registry':b'original registry','interrupt':False}
        def capture(generation,pid,*,destination):
            self.assertEqual(generation,self.generation);self.assertEqual(pid,123)
            destination.mkdir(mode=0o700)
            for name in ('dropins','deployment-controller','sandbox-units'):
                (destination/name).mkdir(mode=0o700)
            members={'console-mcp.service':b'unit','environment':b'env','process-environment':b'proc',
                     'dropins/90-versioned-runtime.conf':b'override',
                     'deployment-controller/registry.json':state['registry']}
            for name,data in members.items():
                member=destination/name;member.write_bytes(data);member.chmod(0o600)
            if state['interrupt']:raise RuntimeError('fixture interrupted copy')
            return destination
        with tempfile.TemporaryDirectory(dir='/tmp') as directory:
            root=pathlib.Path(directory)
            with patch.dict(publish.__globals__,B=root):
                final=root/'checkpoints'/self.generation
                invoke=lambda ident:publish(self.generation,123,module,ident,capture=capture,uid=uid)
                state['interrupt']=True
                with self.assertRaisesRegex(RuntimeError,'fixture interrupted copy'):invoke(origin)
                self.assertFalse(final.exists())
                self.assertEqual(list(final.parent.iterdir()),[])
                state['interrupt']=False
                path,pin,reused=invoke(origin)
                self.assertEqual(path,final);self.assertFalse(reused)
                self.assertTrue(module['verify'](path,self.generation,pin,uid))
                original={f.relative_to(final):f.read_bytes() for f in final.rglob('*') if f.is_file()}
                ino=final.stat().st_ino
                self.assertEqual(invoke(origin),(final,pin,True))
                self.assertEqual(final.stat().st_ino,ino)
                for changed in (dict(origin,candidate='e'*40),
                                dict(origin,guardedIntentSha256='f'*64),
                                dict(origin,processIdentity=dict(origin['processIdentity'],startTicks='5'))):
                    with self.assertRaisesRegex(RuntimeError,'PREPARE_CHECKPOINT_REVIEW_REQUIRED'):invoke(changed)
                state['registry']=b'partially published successor'
                with self.assertRaisesRegex(RuntimeError,'PREPARE_CHECKPOINT_REVIEW_REQUIRED'):invoke(origin)
                self.assertEqual({f.relative_to(final):f.read_bytes() for f in final.rglob('*') if f.is_file()},original)
                self.assertEqual(list(final.parent.iterdir()),[final])
                # A historical directory without a sealed manifest cannot be
                # adopted or repaired into an apparently valid checkpoint.
                (final/'checkpoint-manifest.json').unlink()
                state['registry']=b'original registry'
                with self.assertRaisesRegex(RuntimeError,'PREPARE_CHECKPOINT_REVIEW_REQUIRED'):invoke(origin)
                self.assertFalse((final/'checkpoint-manifest.json').exists())

class CompletedPrepareRecovery(unittest.TestCase):
    def test_only_exact_durable_witness_can_reconcile(self):
        from types import SimpleNamespace
        reconcile=B['reconcile_completed_prepare'];g=reconcile.__globals__
        policy=SimpleNamespace(generation='a'*64)
        completed={'schemaVersion':1,'transactionId':'b'*32,'sha':'c'*40,'generation':'fixture'}
        evidence={'dispatchAttempted':True,'authorizationReviewRequired':False,
                  'authorizationAfterDispatch':{'status':'unchanged','acceptedPolicyGeneration':policy.generation,
                                                'observedPolicyGeneration':policy.generation}}
        tx=dict(state='prepare_running',operation='prepare',sha='c'*40,prepareCompletion=completed,evidence={'prepare':evidence})
        witness=Mock(return_value=completed);authorize=Mock(return_value=None)
        with patch.dict(g,prepare_completion_witness=witness,dispatch_policy_failure=authorize):
            self.assertTrue(reconcile(tx,policy))
            self.assertEqual(authorize.call_count,2)
            for changed in (dict(tx,state='activate_running'),dict(tx,prepareCompletion=None),dict(tx,operation='validate'),
                            dict(tx,evidence={'prepare':dict(evidence,authorizationReviewRequired=True)}),
                            dict(tx,evidence={'prepare':dict(evidence,dispatchAttempted=False)})):
                self.assertFalse(reconcile(changed,policy))
            self.assertFalse(reconcile(tx,SimpleNamespace(generation='d'*64)))
            authorize.return_value='RELEASE_POLICY_LEASE_EXPIRED'
            self.assertFalse(reconcile(tx,policy))
            authorize.return_value=None
            witness.return_value=dict(completed,generation='new')
            self.assertFalse(reconcile(tx,policy))
            witness.side_effect=BlockingIOError('controller active')
            self.assertFalse(reconcile(tx,policy))
            witness.side_effect=None;witness.return_value=completed
            authorize.side_effect=[None,'RELEASE_DISPATCH_POLICY_SUPERSEDED']
            self.assertFalse(reconcile(tx,policy))

    def test_restart_persists_only_witnessed_completion(self):
        from types import SimpleNamespace
        recover=B['recover_interrupted'];g=recover.__globals__
        policy=SimpleNamespace(generation='a'*64)
        with tempfile.TemporaryDirectory(dir='/tmp') as temp:
            root=pathlib.Path(temp);runs=root/'runs';transactions=root/'transactions'
            evidence={'dispatchAttempted':True,'authorizationReviewRequired':False,
                      'authorizationAfterDispatch':{'status':'unchanged','acceptedPolicyGeneration':policy.generation,
                                                    'observedPolicyGeneration':policy.generation}}
            completed={'schemaVersion':1,'transactionId':'b'*32,'sha':'c'*40,'generation':'fixture'}
            base=dict(schemaVersion=1,state='prepare_running',operation='prepare',sha='c'*40,evidence={'prepare':evidence})
            with patch.dict(g,RUNS=runs,TRANSACTIONS=transactions,LOCK=root/'broker.lock',protected=lambda path:None,
                            policy=lambda:policy,dispatch_policy_failure=lambda *args:None,
                            prepare_completion_witness=lambda tx:completed):
                B['write_transaction']('b'*32,dict(base,transactionId='b'*32,prepareCompletion=completed))
                B['write_transaction']('d'*32,dict(base,transactionId='d'*32))
                B['write_transaction']('e'*32,dict(base,transactionId='e'*32,prepareCompletion=dict(completed,generation='other')))
                B['write_transaction']('f'*32,dict(base,transactionId='f'*32,operation='activate',state='activate_running'))
                recover()
                result=B['read_transaction']('b'*32)['transaction']
                self.assertEqual(result['state'],'prepared')
                self.assertIs(result['prepareCompletionRecovered'],True)
                self.assertEqual(result['evidence'],base['evidence'])
                for key in ('d','e','f'):
                    self.assertEqual(B['read_transaction'](key*32)['transaction']['state'],'review_required')

class OwnerHandoffWitness(unittest.TestCase):
    def test_receipt_inventory_denies_unresolved_history(self):
        fn=B['owner_handoff_receipts'];g=fn.__globals__
        with tempfile.TemporaryDirectory(dir='/tmp') as temp:
            root=pathlib.Path(temp);runs=root/'runs';transactions=root/'transactions'
            runs.mkdir();transactions.mkdir()
            run=runs/('a'*32+'.json');tx=transactions/('b'*32+'.json')
            run.write_text(json.dumps(dict(runId=run.stem,sha='c'*40,state='succeeded',result={'ok':True})))
            terminal=dict(schemaVersion=1,transactionId=tx.stem,sha='d'*40,state='activated',operation='activate',evidence={'activate':{'ok':True}})
            tx.write_text(json.dumps(terminal))
            with patch.dict(g,RUNS=runs,TRANSACTIONS=transactions,protected=lambda p:None,stable_member=lambda p,**kw:p.read_bytes()):
                inventory=fn();self.assertEqual(len(inventory),2)
                for state in ('prepared','validated','prepare_failed','validate_failed','activate_running','review_required'):
                    tx.write_text(json.dumps(dict(terminal,state=state)))
                    with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):fn()
                tx.write_text(json.dumps(dict(terminal,evidence={'activate':{'authorizationReviewRequired':True}})))
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):fn()
                tx.write_text(json.dumps(terminal))
                (transactions/'orphan.tmp').touch()
                with self.assertRaisesRegex(RuntimeError,'RECEIPT_UNKNOWN'):fn()
    def test_single_validated_receipt_exception(self):
        fn=B['owner_handoff_receipts'];g=fn.__globals__
        with tempfile.TemporaryDirectory(dir='/tmp') as temp:
            root=pathlib.Path(temp);runs=root/'runs';transactions=root/'transactions'
            runs.mkdir();transactions.mkdir();tx=transactions/('b'*32+'.json')
            success=dict(ok=True,authorizationReviewRequired=False,dispatchAttempted=True)
            record=dict(schemaVersion=1,transactionId=tx.stem,sha='d'*40,state='validated',operation='validate',evidence={'prepare':success,'validate':success})
            def write(value):
                tx.write_text(json.dumps(value));return dict(transactionId=tx.stem,transactionSha256=hashlib.sha256(tx.read_bytes()).hexdigest())
            proof=write(record)
            with patch.dict(g,RUNS=runs,TRANSACTIONS=transactions,protected=lambda p:None,stable_member=lambda p,**kw:p.read_bytes()):
                self.assertEqual(len(fn(proof)),1)
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):fn()
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):fn(dict(proof,transactionSha256='f'*64))
                other=transactions/('c'*32+'.json');other.write_text(json.dumps(dict(record,transactionId=other.stem)))
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):fn(proof)
                other.unlink()
                bad=write(dict(record,evidence={'prepare':success,'validate':dict(success,authorizationReviewRequired=True)}))
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):fn(bad)
                tx.unlink()
                with self.assertRaisesRegex(RuntimeError,'RECEIPT_MISSING'):fn(proof)
    def test_history_approval_context_and_inventory_scope(self):
        inventory=B['owner_handoff_receipts'];g=inventory.__globals__
        approval=B['history_approval']
        digest=lambda x:hashlib.sha256(json.dumps(x,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()
        with tempfile.TemporaryDirectory(dir='/tmp') as temp:
            root=pathlib.Path(temp);runs=root/'runs';transactions=root/'transactions'
            runs.mkdir();transactions.mkdir()
            tx=transactions/('a'*32+'.json');failed=transactions/('b'*32+'.json')
            good=dict(ok=True,authorizationReviewRequired=False,dispatchAttempted=True)
            tx.write_text(json.dumps(dict(schemaVersion=1,transactionId=tx.stem,sha='c'*40,state='validated',operation='validate',evidence={'prepare':good,'validate':good})))
            historical=dict(schemaVersion=1,transactionId=failed.stem,sha='d'*40,state='prepare_failed',operation='prepare',
                            evidence={'prepare':dict(ok=False,status='RELEASE_SOURCE_NOT_CONFIGURED')})
            failed.write_text(json.dumps(historical))
            pin=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
            proof=dict(transactionId=tx.stem,transactionSha256=pin(tx),checkpoint='current',
                       validationUnitsRetired=True,activationEligible=False)
            obs=dict(validatedIncumbent=proof,brokerPolicySha256='1'*64,registrySha256='2'*64,
                     transactionSha256='3'*64,loadedRelease='e'*40,runtime={'MainPID':'42'},
                     processIdentity={'bootId':'boot','startTicks':'17'})
            key='transactions/'+failed.name
            manifest=dict(schemaVersion=1,purpose='legacy_retirement_without_replay',
                          contextSha256=digest(B['history_context'](obs,'one',tx.stem)),
                          receiptInventorySha256=digest({'transactions/'+tx.name:pin(tx),key:pin(failed)}),
                          reviewer='admin',reviewedAt=1,decisions={key:dict(receiptSha256=pin(failed),
                          decision='retire_without_replay',rationale='Independent fixture review of historical source rejection.',
                          evidenceSha256=['4'*64])})
            with patch.dict(g,RUNS=runs,TRANSACTIONS=transactions,protected=lambda p:None,stable_member=lambda p,**kw:p.read_bytes()):
                self.assertEqual(approval(manifest,obs,'one',tx.stem),digest(manifest))
                self.assertEqual(len(inventory(proof,history=manifest)),2)
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):inventory(proof)
                with self.assertRaisesRegex(RuntimeError,'CONTEXT_DRIFT'):approval(manifest,dict(obs,registrySha256='5'*64),'one',tx.stem)
                with self.assertRaisesRegex(RuntimeError,'APPROVAL_SCOPE'):inventory(history=manifest)
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):inventory(proof,history=dict(manifest,decisions={}))
                with self.assertRaisesRegex(RuntimeError,'INVENTORY_DRIFT'):inventory(proof,history=dict(manifest,receiptInventorySha256='6'*64))
                decision=manifest['decisions'][key]
                extra='transactions/'+tx.name
                with self.assertRaisesRegex(RuntimeError,'DECISION_INVALID'):
                    approval(dict(manifest,decisions={key:decision,extra:decision}),obs,'one',tx.stem)
                for change in ({'state':'prepare_running'},{'state':'review_required'},
                               {'releaseOwner':'one'},{'phaseAuthority':{}},
                               {'deploymentBinding':dict(candidate='d'*40,sourceSHA='d'*40,deploymentGeneration='current')},
                               {'evidence':{'prepare':dict(ok=False,status='RELEASE_CONTROLLER_FAILED',authorizationReviewRequired=True)}}):
                    failed.write_text(json.dumps(dict(historical,**change)))
                    updated=dict(manifest,decisions={key:dict(decision,receiptSha256=pin(failed))},
                                 receiptInventorySha256=digest({'transactions/'+tx.name:pin(tx),key:pin(failed)}))
                    with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):inventory(proof,history=updated)
                failed.write_text(json.dumps(historical))
                failed.write_text(failed.read_text()+' ')
                with self.assertRaisesRegex(RuntimeError,'TRANSACTION_UNRESOLVED'):inventory(proof,history=manifest)
                failed.write_text(json.dumps(historical))
                (runs/('f'*32+'.json')).write_text(json.dumps(dict(runId='f'*32,sha='d'*40,state='succeeded',result={'ok':True})))
                with self.assertRaisesRegex(RuntimeError,'INVENTORY_DRIFT'):inventory(proof,history=manifest)
    def test_legacy_witness_requires_exact_independent_observation(self):
        witness=B['legacy_owner_handoff_witness'];g=witness.__globals__
        sha='a'*40;old='b'*40;generation='c'*64;txid='d'*32;registry='e'*64;journal='f'*64
        config=B['PolicySnapshot'](dict(authorizedSha=sha,enabledOperations=['prepare','validate'],authorizationLease={'owner':'one','expiresAt':1}),generation)
        baseline=dict(runtime=dict(runtime=dict(loadedRelease=old,pid='42'),transactionPhase='committed'),protectedState={'registry.json':registry,'transaction.json':journal},processIdentity=dict(bootId='boot',startTicks='17'))
        binding=dict(rollbackIdentity=old,oldPid=42,registrySha256=registry,rollbackCheckpoint='fixture',pairedJournalBinding=dict(checkpointManifestSha256='1'*64))
        proof=dict(transactionId=txid,transactionSha256='2'*64,validationUnitsRetired=True,activationEligible=False,checkpoint='fixture',checkpointManifestSha256='1'*64)
        obs=dict(validatedIncumbent=proof,brokerPolicySha256=generation,registrySha256=registry,transactionSha256=journal,loadedRelease=old,runtime={'MainPID':'42'},processIdentity=baseline['processIdentity'])
        observer=Mock(return_value=obs);inventory=Mock(return_value={'fixture':'3'*64})
        tx=dict(sha=sha,deploymentBinding=binding)
        with patch.dict(g,policy=lambda:config,premerge_production_snapshot=lambda:baseline,deployment_binding=lambda s:binding,owner_handoff_receipts=inventory,read_transaction=lambda t:{'transaction':tx},prepare_evidence_matches=lambda *args:True):
            result=witness(generation,'one',txid,observer)
            self.assertEqual(result['legacyTransactionId'],txid);self.assertIs(result['activationEligible'],False)
            self.assertEqual(observer.call_count,2)
            with self.assertRaisesRegex(RuntimeError,'POLICY_MISMATCH'):witness(generation,'two',txid,observer)
            with self.assertRaisesRegex(RuntimeError,'OBSERVATION_UNPROVEN'):witness(generation,'one','4'*32,observer)
            for change in ({'loadedRelease':sha},{'registrySha256':'4'*64},{'brokerPolicySha256':'4'*64}):
                observer.return_value=dict(obs,**change)
                with self.assertRaisesRegex(RuntimeError,'OBSERVATION_UNPROVEN'):witness(generation,'one',txid,observer)
            observer.return_value=obs
            inventory.side_effect=[{}, {'new':'5'*64}]
            with self.assertRaisesRegex(RuntimeError,'WITNESS_DRIFT'):witness(generation,'one',txid,observer)
    def test_exact_paired_witness_and_drift(self):
        witness=B['owner_handoff_witness'];g=witness.__globals__
        sha='a'*40;old='b'*40;policy_pin='c'*64;pin='d'*64
        generation='20261201T000000Z-'+'e'*32
        policy=B['PolicySnapshot']({'authorizationLease':{'owner':'one','expiresAt':1},'ownerLifecycle':{'owner':'one','state':'held'}},policy_pin)
        registry={'candidate':sha};journal={'phase':'committed'}
        operator=b'def verify(*args): return True\n'
        raw={'registry.json':json.dumps(registry).encode(),'transaction.json':json.dumps(journal).encode(),'browsing-pair-checkpoint.py':operator}
        def pins():return {n:hashlib.sha256(raw[n]).hexdigest() for n in ('registry.json','transaction.json')}
        baseline=dict(runtime={'runtime':{'loadedRelease':sha},'transactionPhase':'committed'},protectedState=pins(),processIdentity={'pid':'42'})
        binding=dict(registrySha256=pins()['registry.json'],rollbackIdentity=old,rollbackCheckpoint=generation,pairedJournalBinding={'checkpointManifestSha256':pin},operatorHashes={'browsing-pair-checkpoint.py':hashlib.sha256(operator).hexdigest()})
        inventory=Mock(return_value={'fixture':'f'*64});snapshot=Mock(return_value=baseline)
        retirement=Mock(return_value={'registrySha256':pins()['registry.json'],'unitsRetired':True})
        validator=Mock()
        with patch.dict(g,policy=lambda:policy,stable_member=lambda p:raw[p.name],owner_handoff_receipts=inventory,premerge_production_snapshot=snapshot,
                        deployment_binding=lambda s:binding,paired_validator=lambda r:{'validate':validator},validation_retirement_witness=retirement):
            result=witness(policy_pin,'one')
            self.assertEqual(result['checkpointManifestSha256'],pin);self.assertEqual(result['phase'],'committed')
            validator.assert_called_once_with(journal,registry)
            with self.assertRaisesRegex(RuntimeError,'POLICY_MISMATCH'):witness(policy_pin,'two')
            with self.assertRaisesRegex(RuntimeError,'POLICY_MISMATCH'):witness('f'*64,'one')
            baseline['runtime']['runtime']['loadedRelease']=old
            with self.assertRaisesRegex(RuntimeError,'RUNTIME_MISMATCH'):witness(policy_pin,'one')
            baseline['runtime']['runtime']['loadedRelease']=sha
            raw['browsing-pair-checkpoint.py']=b'raise AssertionError("untrusted bytes")'
            with self.assertRaisesRegex(RuntimeError,'CHECKPOINT_OPERATOR'):witness(policy_pin,'one')
            raw['browsing-pair-checkpoint.py']=operator
            retirement.return_value={'unitsRetired':False}
            with self.assertRaisesRegex(RuntimeError,'SANDBOX_UNVERIFIED'):witness(policy_pin,'one')
            retirement.return_value={'registrySha256':pins()['registry.json'],'unitsRetired':True}
            inventory.side_effect=[{}, {'new':'f'*64}]
            with self.assertRaisesRegex(RuntimeError,'BASELINE_DRIFT'):witness(policy_pin,'one')

class ManagedValidateProvision(unittest.TestCase):
    def test_broker_witness_and_exact_transaction_pin(self):
        from types import SimpleNamespace
        witness=B['owner_validate_witness'];g=witness.__globals__
        sha='a'*40;txid='b'*32;generation='c'*64
        import time
        cfg=B['PolicySnapshot'](dict(schemaVersion=1,authorizedSha=sha,sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',
            enabledOperations=['prepare'],authorizationLease=dict(owner='one',expiresAt=time.time()+120),ownerLifecycle=dict(owner='one',state='held')),generation)
        authority=B['leased_phase_authority'](cfg,'prepare',sha)
        tx=dict(transactionId=txid,sha=sha,state='prepared',operation='prepare',
                releaseOwner={k:authority[k] for k in ('owner','sourcePathSha256','sha')},
                evidence={'prepare':{'authorizationReviewRequired':False,'dispatchAttempted':True}})
        read=Mock(return_value={'ok':True,'transaction':tx})
        seal=Mock();completion=Mock(return_value={'generation':'fixture'})
        with patch.dict(g,policy=lambda:cfg,read_transaction=read,prepare_evidence_matches=lambda *a:True,
                        sealed_candidate=seal,_prepare_completion_observation=completion):
            record=witness(generation,'one',txid)
            self.assertEqual(record['transactionId'],txid);seal.assert_called_once_with(sha)
            completion.assert_called_once_with(tx)
            with self.assertRaisesRegex(RuntimeError,'POLICY_MISMATCH'):witness(generation,'other',txid)
            tx['evidence']['prepare']['authorizationReviewRequired']=True
            with self.assertRaisesRegex(RuntimeError,'AUTHORIZATION_UNPROVEN'):witness(generation,'one',txid)
        validate=dict(cfg,enabledOperations=['validate'],authorizedTransactionId=txid)
        check=B['managed_phase_failure']
        self.assertIsNone(check(validate,'validate',txid))
        self.assertEqual(check(validate,'validate','d'*32),'RELEASE_TRANSACTION_PHASE_PIN_MISMATCH')
        self.assertEqual(check(dict(validate,enabledOperations=['activate']),'activate',txid),'RELEASE_TRANSACTION_MANAGED_PHASE_NOT_ADMITTED')
        self.assertEqual(check(dict(validate,authorizationLease=None),'validate',txid),'RELEASE_TRANSACTION_MANAGED_POLICY_INVALID')
    def test_checkout_entrypoint_not_admitted(self):
        result=subprocess.run(['/usr/bin/python3','-I','-B',str(D/'release-owner-provision.py'),'inspect-validate'],
                              capture_output=True,text=True,timeout=10)
        self.assertNotEqual(result.returncode,0)
        self.assertIn('OWNER_PROVISION_INSTALLED_ROOT_REQUIRED',result.stderr)

class ProvisionOperatorCustody(unittest.TestCase):
    def test_exact_bytes_and_alias_denials(self):
        import os
        module=runpy.run_path(str(D/'release-owner-provision.py'))
        read=module['read_pinned'];load=module['load_verified']
        with tempfile.TemporaryDirectory(dir='/tmp') as temp:
            root=pathlib.Path(temp);path=root/'release-broker.py'
            raw=b'VALUE=42\n';path.write_bytes(raw);path.chmod(0o600)
            digest=hashlib.sha256(raw).hexdigest()
            fd=os.open(root,os.O_DIRECTORY|os.O_RDONLY)
            try:
                self.assertEqual(read(fd,path.name,digest,trusted_uid=os.geteuid()),raw)
                self.assertEqual(load(path.name,raw).VALUE,42)
                with self.assertRaisesRegex(RuntimeError,'PIN_MISMATCH'):
                    read(fd,path.name,'f'*64,trusted_uid=os.geteuid())
                with self.assertRaisesRegex(ValueError,'PIN_INVALID'):
                    read(fd,'arbitrary.py',digest,trusted_uid=os.geteuid())
                alias=root/'alias';os.link(path,alias)
                with self.assertRaisesRegex(RuntimeError,'CUSTODY'):
                    read(fd,path.name,digest,trusted_uid=os.geteuid())
                alias.unlink();path.chmod(0o666)
                with self.assertRaisesRegex(RuntimeError,'CUSTODY'):
                    read(fd,path.name,digest,trusted_uid=os.geteuid())
                path.chmod(0o600);path.rename(alias);path.symlink_to(alias)
                with self.assertRaises(OSError):
                    read(fd,path.name,digest,trusted_uid=os.geteuid())
            finally:os.close(fd)
    def test_retirement_archive_exact_idempotency_and_conflict(self):
        import os,types
        provision=runpy.run_path(str(D/'release-owner-provision.py'))
        cas=types.SimpleNamespace(**runpy.run_path(str(D/'release-policy-cas.py')))
        archive=provision['archive_retirement'];pin=provision['pin']
        digest=lambda b:hashlib.sha256(b).hexdigest()
        policy=b'{"old":true}\n';history=b'{"reviewed":true}\n'
        record=dict(activationEligible=False,policyGeneration=digest(policy),historyApprovalFileSha256=digest(history))
        with tempfile.TemporaryDirectory(dir='/tmp') as temp:
            root=pathlib.Path(temp);fd=os.open(root,os.O_DIRECTORY|os.O_RDONLY)
            try:
                uid=os.geteuid()
                with self.assertRaisesRegex(RuntimeError,'ARCHIVE_PIN_MISMATCH'):
                    archive(cas,fd,record,'f'*64,policy,history,trusted_uid=uid)
                self.assertEqual(list(root.iterdir()),[])
                names=archive(cas,fd,record,pin(record),policy,history,trusted_uid=uid)
                self.assertEqual(len(names),3)
                self.assertEqual(names,archive(cas,fd,record,pin(record),policy,history,trusted_uid=uid))
                for name in names:
                    self.assertEqual((root/name).stat().st_mode&0o777,0o600)
                witness=root/('owner-retirement-witness-'+pin(record)+'.json')
                self.assertEqual(digest(witness.read_bytes()),pin(record))
                witness.write_bytes(b'conflict')
                with self.assertRaisesRegex(RuntimeError,'ARCHIVE_CONFLICT'):
                    archive(cas,fd,record,pin(record),policy,history,trusted_uid=uid)
                self.assertEqual(witness.read_bytes(),b'conflict')
                with self.assertRaisesRegex(RuntimeError,'ARCHIVE_PIN_MISMATCH'):
                    archive(cas,fd,record,pin(record),policy,b'changed',trusted_uid=uid)
            finally:os.close(fd)

    def test_retirement_archives_inside_cas_callback(self):
        import ast
        tree=ast.parse((D/'release-owner-provision.py').read_text())
        main=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='main')
        releases=[n for n in ast.walk(main) if isinstance(n,ast.Call)
                  and isinstance(n.func,ast.Attribute) and n.func.attr=='_release_owner_with_witness']
        routes={'legacy_transaction_id':'witnessed_archive', 'terminal_transaction_id':'witnessed_archive',
                'abandon_prepare':'attest_abandonment'}
        self.assertEqual(len(releases),len(routes))
        for route,name in routes.items():
            release,=[n for n in releases if any(k.arg==route for k in n.keywords)]
            self.assertTrue(any(isinstance(x,ast.Name) and x.id==name for x in release.args))
        callbacks=[n for n in ast.walk(main) if isinstance(n,ast.FunctionDef) and n.name in routes.values()]
        self.assertEqual(len(callbacks),len(routes))
        for callback in callbacks:
            self.assertTrue(any(isinstance(n,ast.Call) and isinstance(n.func,ast.Name)
                    and n.func.id=='archive_retirement' for n in ast.walk(callback)))
    def test_acquire_request_scope_and_operator_pins(self):
        import types
        provision=runpy.run_path(str(D/'release-owner-provision.py'))
        fn=provision['acquire_request'];broker=types.SimpleNamespace(exact_json=B['exact_json'])
        generation='a'*64;transaction='b'*32
        pins={k:'c'*64 for k in ('release-broker.py','release-policy-cas.py','premerge-provision.py','release-owner-provision.py')}
        request=dict(schemaVersion=1,purpose='independently_admitted_prepare_only_acquire',
            policyGeneration=generation,owner='two',legacyTransactionId=transaction,
            desiredPolicy=dict(schemaVersion=1,authorizedSha='d'*40,
                sourcePath='/home/alex/smartresponse/mcp/.worktrees/successor',enabledOperations=['prepare']),
            leaseSeconds=120,sourceTree='e'*40,originMaster='f'*40,sealerSha256='1'*64,
            operators=pins,brokerProcessIdentity=dict(bootId='2'*36,pid='17',startTicks='100'),m7={})
        def verify(r=request):return fn(json.dumps(r).encode(),broker,generation,'two',transaction,pins)
        self.assertEqual(verify(),request)
        with self.assertRaisesRegex(RuntimeError,'OWNER_ACQUIRE_REQUEST_INVALID'):
            verify(dict(request,schemaVersion=4))
        with self.assertRaisesRegex(RuntimeError,'OWNER_LEGACY_MIGRATION_RETIRED'):
            provision['successor_witness'](None,None,None,None,generation,'two',transaction,dict(schemaVersion=4),'0'*64)
        for change in ({'owner':'one'},{'leaseSeconds':3601},{'policyGeneration':'3'*64},
                       {'operators':{}},{'legacyTransactionId':'4'*32},
                       {'brokerProcessIdentity':dict(request['brokerProcessIdentity'],pid='0')}):
            with self.assertRaises(RuntimeError):verify(dict(request,**change))
        for change in ({'enabledOperations':['prepare','validate']},{'sourcePath':'/tmp/source'},
                       {'sourcePath':'/home/alex/smartresponse/mcp/.worktrees/../unsafe'}):
            with self.assertRaisesRegex(RuntimeError,'SCOPE_INVALID'):
                verify(dict(request,desiredPolicy=dict(request['desiredPolicy'],**change)))

    def test_acquire_retirement_archive_binds_live_baseline_and_inventory(self):
        import types
        provision=runpy.run_path(str(D/'release-owner-provision.py'))
        fn=provision['retired_legacy_proof'];g=fn.__globals__;pin=provision['pin']
        tx='a'*32;current='b'*64;sha='c'*40;reg='d'*64;journal='e'*64
        old=dict(schemaVersion=1,authorizedSha=sha,sourcePath='/fixture',enabledOperations=['prepare','validate'],
                 authorizationLease=dict(owner='one',expiresAt=1))
        old_raw=json.dumps(old).encode();previous=hashlib.sha256(old_raw).hexdigest()
        identity=dict(bootId='boot',pid='42',startTicks='17')
        baseline=dict(protectedState={'registry.json':reg,'transaction.json':journal},processIdentity=identity,
                      runtime={'runtime':{'loadedRelease':'f'*40}})
        proof=dict(transactionId=tx,validationUnitsRetired=True,activationEligible=False)
        inventory={'transactions/'+tx+'.json':'1'*64}
        witness=dict(schemaVersion=1,owner='one',policyGeneration=previous,sha=sha,
                     legacyTransactionId=tx,activationEligible=False,phase='committed',baseline=baseline,
                     validatedIncumbent=proof,receiptInventorySha256=pin(inventory))
        witness_raw=json.dumps(witness,sort_keys=True,separators=(',',':')).encode();wp=hashlib.sha256(witness_raw).hexdigest()
        marker=dict(schemaVersion=1,state='released',action='release',owner='one',previousGeneration=previous,
                    transitionId='2'*32,attestationSha256=wp)
        released=dict(old,enabledOperations=[],ownerLifecycle=marker);released.pop('authorizationLease')
        config=B['PolicySnapshot'](released,current)
        observation=dict(validatedIncumbent=proof,brokerPolicySha256=current,registrySha256=reg,
                         transactionSha256=journal,processIdentity=identity,loadedRelease='f'*40)
        members={'owner-retirement-policy-'+previous+'.json':old_raw,'owner-retirement-witness-'+wp+'.json':witness_raw}
        def member(cas,fd,name,expected):
            raw=members[name]
            if hashlib.sha256(raw).hexdigest()!=expected:raise RuntimeError('PIN_MISMATCH')
            return raw
        broker=types.SimpleNamespace(exact_json=B['exact_json'],owner_handoff_receipts=Mock(return_value=inventory))
        cas=types.SimpleNamespace(_decode=json.loads)
        with patch.dict(g,pinned_private=member):
            self.assertEqual(fn(cas,broker,None,config,observation,baseline,tx)['retirementWitnessSha256'],wp)
            with self.assertRaisesRegex(RuntimeError,'RELEASE_REQUIRED'):
                fn(cas,broker,None,B['PolicySnapshot'](old,current),observation,baseline,tx)
            with self.assertRaisesRegex(RuntimeError,'INCUMBENT_DRIFT'):
                fn(cas,broker,None,config,dict(observation,registrySha256='3'*64),baseline,tx)
            with self.assertRaisesRegex(RuntimeError,'RELEASE_PROOF_DRIFT'):
                fn(cas,broker,None,config,observation,dict(baseline,extra=True),tx)
            broker.owner_handoff_receipts.return_value={}
            with self.assertRaisesRegex(RuntimeError,'RECEIPT_DRIFT'):
                fn(cas,broker,None,config,observation,baseline,tx)
            members['owner-retirement-witness-'+wp+'.json']=b'corrupt'
            with self.assertRaisesRegex(RuntimeError,'PIN_MISMATCH'):
                fn(cas,broker,None,config,observation,baseline,tx)

    def test_acquire_m7_archive_chain_and_retired_units(self):
        import types
        provision=runpy.run_path(str(D/'release-owner-provision.py'))
        fn=provision['m7_retired_admission'];g=fn.__globals__
        digest=lambda data:hashlib.sha256(data).hexdigest()
        enc=lambda value:json.dumps(value,sort_keys=True).encode()
        sha='a'*40;run='m7-'+'b'*8;signer='SHA256:'+'C'*43
        identity=dict(bootId='boot',pid='42',startTicks='17')
        baseline=dict(loadedRelease='d'*40,processIdentity=identity)
        units=['cmcp-premerge-'+role+'-'+'e'*12 for role in ('build','proof','source')]
        bundle=b'fixture source bundle';cache=b'fixture cache manifest'
        policy=dict(schemaVersion=3,sha=sha,bundleSha256=digest(bundle),cacheManifestSha256=digest(cache),signerFingerprint=signer)
        capsule=enc(dict(sourceSHA=sha));pol=enc(dict(policy,expiresAt=1))
        ident=dict(sourceSHA=sha,signerFingerprint=signer,capsuleSha256=digest(capsule),policy=policy)
        j=enc(dict(phase='accepted',runId=run,attempt=1,identity=ident,policyExpiresAt=1,before=baseline))
        c=enc(dict(status='M7_ADMISSION_CLEANUP_PASS',runId=run,sourceSHA=sha,failures=[],errorType=None,
                   activationEligible=False,before=baseline,after=baseline,cleanedUnits=units))
        receipt=dict(status='RELEASE_PREMERGE_ACCEPTANCE_PASS',sourceSHA=sha,signerFingerprint=signer,
            sourceBundleSha256=digest(bundle),cacheManifestSha256=digest(cache),cleanupSha256=digest(c),
            activationEligible=False,productionChanged=False,proof=dict(expectedBaselineVerified=True,
            independentWireWitness=True,ownerDenied=True,ownerUid=1000,clientUid=993,isolationBackend='bubblewrap'))
        with tempfile.TemporaryDirectory(dir='/tmp') as temp:
            root=pathlib.Path(temp)
            r=enc(receipt)
            a=enc(dict(status='M7_ADMIN_ATTEMPT_PASS',sourceSHA=sha,runId=run,attempt=1,failures=[],errorType=None,
                activationEligible=False,productionChanged=False,before=baseline,after=baseline,cleanedUnits=units,
                acceptance=dict(receipt,receiptPath=str(root/'premerge-evidence'/run/'receipt.json'))))
            members={'journal':j,'attempt':a,'run-receipt':r,'cleanup':c,'capsule':capsule,'cache-manifest':cache}
            intent=enc(dict(identity=ident,archiveMembers={k:digest(v) for k,v in members.items()},
                policySha256=digest(pol),runId=run,attempt=1,journalSha256=digest(j),receiptSha256=digest(a),
                sourceBundleSha256=digest(bundle),cacheManifestSha256=digest(cache),quiescentUnits=units))
            stem=sha+'-'+digest(pol)
            paths={root/'premerge-retired'/(stem+'.'+k+'.json'):v for k,v in dict(members,policy=pol,intent=intent).items()}
            paths[root/'premerge-inputs'/sha/'source.bundle']=bundle
            paths[root/'premerge-inputs'/sha/'npm-cache.json']=cache
            for p,raw in paths.items():p.parent.mkdir(parents=True,exist_ok=True);p.write_bytes(raw)
            m7=dict(retiredPolicySha256=digest(pol),retiredIntentSha256=digest(intent),capsuleSha256=digest(capsule),
                bundleSha256=digest(bundle),cacheManifestSha256=digest(cache),journalSha256=digest(j),
                attemptSha256=digest(a),receiptSha256=digest(r),cleanupSha256=digest(c),runId=run,signerFingerprint=signer)
            req=dict(m7=m7,desiredPolicy=dict(authorizedSha=sha))
            observer=types.SimpleNamespace(raw=lambda path,limit:path.read_bytes(),
                        policy_identity=lambda cap:policy,cleanup_run=Mock(return_value=units))
            broker=types.SimpleNamespace(exact_json=B['exact_json'])
            with patch.dict(g,BASE=root):
                self.assertEqual(fn(observer,broker,req,baseline)['cleanedUnits'],units)
                (root/'premerge-policy.json').touch()
                with self.assertRaisesRegex(RuntimeError,'M7_RETIREMENT_REQUIRED'):fn(observer,broker,req,baseline)
                (root/'premerge-policy.json').unlink()
                with self.assertRaisesRegex(RuntimeError,'M7_CHAIN_INVALID'):
                    fn(observer,broker,req,dict(baseline,loadedRelease='f'*40))
                observer.cleanup_run.return_value=units[:2]
                with self.assertRaisesRegex(RuntimeError,'M7_UNITS_DRIFT'):fn(observer,broker,req,baseline)
                observer.cleanup_run.return_value=units
                (root/'premerge-inputs'/sha/'source.bundle').write_bytes(b'changed')
                with self.assertRaisesRegex(RuntimeError,'M7_PIN_DRIFT'):fn(observer,broker,req,baseline)

    def test_successor_witness_rechecks_every_observation(self):
        import types
        provision=runpy.run_path(str(D/'release-owner-provision.py'))
        fn=provision['successor_witness'];g=fn.__globals__
        generation='a'*64;marker={'state':'released'}
        config=B['PolicySnapshot']({'ownerLifecycle':marker},generation)
        request=dict(operators={'release-broker.py':'b'*64},desiredPolicy={'enabledOperations':['prepare']},leaseSeconds=120)
        observer=types.SimpleNamespace(snapshot=Mock(return_value={'brokerSha256':'b'*64}))
        broker=types.SimpleNamespace(policy=Mock(return_value=config),premerge_production_snapshot=Mock(return_value={'baseline':1}))
        retirement=Mock(return_value={'retired':True});m7=Mock(return_value={'m7':True})
        source=Mock(return_value={'source':1});process=Mock(return_value={'pid':'42'})
        with patch.dict(g,retired_legacy_proof=retirement,m7_retired_admission=m7,source_witness=source,broker_process_witness=process):
            record=fn(None,broker,observer,None,generation,'two','c'*32,request,'d'*64)
            self.assertIs(record['activationEligible'],False)
            self.assertEqual(record['releasedMarker'],marker)
            for m in (retirement,m7,source,process):self.assertEqual(m.call_count,2)
            source.side_effect=[{'source':1},{'source':2}]
            with self.assertRaisesRegex(RuntimeError,'WITNESS_DRIFT'):
                fn(None,broker,observer,None,generation,'two','c'*32,request,'d'*64)

    def test_both_pins_before_module_execution(self):
        import ast
        tree=ast.parse((D/'release-owner-provision.py').read_text())
        main=next(n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name=='main')
        reads=sorted(n.lineno for n in ast.walk(main) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='read_pinned')
        loads=sorted(n.lineno for n in ast.walk(main) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name) and n.func.id=='load_verified')
        # Three initial reads (observer is conditional) precede all module loads.
        self.assertLess(reads[2],min(loads))
        initial=sorted((n.lineno,n.args[1].value) for n in ast.walk(main)
                       if isinstance(n,ast.Call) and isinstance(n.func,ast.Name)
                       and n.func.id=='read_pinned' and n.lineno in reads[:3])
        self.assertEqual([name for _,name in initial],
                         ['release-broker.py','release-policy-cas.py','premerge-provision.py'])
        # Check terminal witness separately: every admitted operator is
        # rechecked both before and after collecting the live rollback proof.
        terminal=next(n for n in ast.walk(main) if isinstance(n,ast.FunctionDef) and n.name=='witness'
                      and any(isinstance(c,ast.Call) and isinstance(c.func,ast.Attribute)
                              and c.func.attr=='terminal_owner_handoff_witness' for c in ast.walk(n)))
        guard=next(n for n in terminal.body if isinstance(n,ast.FunctionDef) and n.name=='verify_inputs')
        loop=next(n for n in guard.body if isinstance(n,ast.For))
        self.assertEqual([item.elts[0].value for item in loop.iter.elts],
                         ['release-broker.py','release-policy-cas.py','premerge-provision.py','release-owner-provision.py'])
        guard_reads=[n for n in ast.walk(loop) if isinstance(n,ast.Call) and isinstance(n.func,ast.Name)
                     and n.func.id=='read_pinned']
        self.assertEqual(len(guard_reads),1)
        self.assertEqual([n.id for n in guard_reads[0].args],['fd','name','expected'])
        self.assertTrue(any(isinstance(n,ast.Raise) for n in ast.walk(loop)))
        checks=sorted(n.lineno for n in ast.walk(terminal) if isinstance(n,ast.Call)
                      and isinstance(n.func,ast.Name) and n.func.id=='verify_inputs')
        observation=next(n.lineno for n in ast.walk(terminal) if isinstance(n,ast.Call)
                         and isinstance(n.func,ast.Attribute) and n.func.attr=='terminal_owner_handoff_witness')
        self.assertEqual(len(checks),2)
        self.assertLess(checks[0],observation);self.assertLess(observation,checks[1])
        activation=next(n for n in ast.walk(main) if isinstance(n,ast.FunctionDef) and n.name=='activation_witness')
        calls=sorted((n.lineno,n.args[1].value) for n in ast.walk(activation) if isinstance(n,ast.Call)
                     and isinstance(n.func,ast.Name) and n.func.id=='read_pinned')
        witness=next(n.lineno for n in ast.walk(activation) if isinstance(n,ast.Call)
                     and isinstance(n.func,ast.Attribute) and n.func.attr=='owner_activate_witness')
        self.assertEqual([n for _,n in calls],['release-broker.py','release-policy-cas.py']*2)
        self.assertLess(calls[1][0],witness);self.assertLess(witness,calls[2][0])

if __name__=='__main__':unittest.main(verbosity=2)
