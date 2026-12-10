#!/usr/bin/python3
"""Private-filesystem tests for the uniquely scoped issue #392 migration."""
import copy
import json
import runpy
import unittest
import types
from unittest.mock import Mock

from pathlib import Path
F=runpy.run_path(str(Path(__file__).with_name('successor-prepare-abandonment-regression.py')))
O,C,B,pin,encode=(F[k] for k in ('O','C','B','pin','encode'))

class Legacy(F['Abandonment']):
    def setUp(self):
        super().setUp()
        self.broker.RUNS=self.root/"runs"
        self.witness_path=self.root/self.acquisition_file
        self.witness_path.unlink()
        self.fixture_cas=types.SimpleNamespace(**vars(C));self.fixture_cas._read_regular_at=self.read_private
        self.patches(C._release_owner_with_witness.__globals__,LEGACY_PREPARE_GENERATION=self.cfg.generation,
                     LEGACY_PREPARE_OWNER=self.owner)
        marker=self.cfg['ownerLifecycle']
        tx='7'*32
        prior=dict(self.desired,authorizedSha='e'*40,enabledOperations=['activate'],authorizedTransactionId=tx,
                   activationAdmissionSha256='9'*64,ownerLifecycle={'action':'advance_activate'},
                   authorizationLease={'owner':'predecessor'})
        prior_raw=encode(prior,policy=True); prior_pin=pin(prior_raw)
        self.put('owner-retirement-policy-'+prior_pin+'.json',prior_raw)
        key='transactions/'+tx+'.json'
        success='runs/'+'8'*32+'.json'
        self.put(success,dict(runId='8'*32,sha='e'*40,state='succeeded',finishedAt=6))
        prior_inv=dict(pins={k:pin((self.root/k).read_bytes()) for k in (key,success)},unresolved=[key])
        w=dict(kind='terminal-rollback-owner-retirement',phase='rolled_back',policyGeneration=prior_pin,
               transactionId=tx,sha=prior['authorizedSha'],activationAdmissionSha256=prior['activationAdmissionSha256'],
               owner='predecessor',baseline=self.base,terminalGuardedRollback=self.proof,activationEligible=False,
               automaticRetryAllowed=False,transactionSha256=prior_inv['pins'][key],receiptInventorySha256=pin(prior_inv))
        self.put('owner-retirement-witness-'+pin(w)+'.json',w)
        self.patches(O['qualify_legacy_prepare'].__globals__,LEGACY_PREPARE=dict(
            generation=self.cfg.generation,owner=self.owner,acquisition=marker['attestationSha256'],
            released=marker['previousGeneration'],retired=prior_pin,retirement=pin(w),terminal=tx,
            sha=self.old_sha,attempts=('5'*32,'6'*32)))
        signer='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo'
        self.original=dict(schemaVersion=2,purpose='independently_admitted_terminal_successor_acquire',
            owner=self.owner,policyGeneration=marker['previousGeneration'],terminalTransactionId=tx,desiredPolicy=self.desired,
            leaseSeconds=3600,sourceTree='e2dbdf177486b526677fd72e7ecd42418d75e23f',originMaster=self.old_sha,
            sealerSha256='1'*64,operators={'fixture':'2'*64},brokerProcessIdentity=dict(bootId='3'*36,pid='7',startTicks='10'),
            m7=dict(signedSourceSHA='b47dd1a3dd571972d4e488e82e67029d587abaab',signerFingerprint=signer),
            terminalHistory=dict(schemaVersion=1,purpose='retain_historical_receipts_without_replay',
                receiptInventorySha256=pin(prior_inv),reviewer='fixture',reviewedAt=10,decisions={}))
        self.put('successor-acquire-approval.json',self.original)
        self.m7=Mock(return_value=self.original['m7'])
        self.patches(O['qualify_legacy_prepare'].__globals__,m7_retired_admission=self.m7)
        inventory=self.broker.terminal_receipt_inventory()
        self.review['receiptInventorySha256']=pin(inventory)

    def read_private(self, fd, name, uid=0):
        # Fixture custody is owned by the invoking OS account.
        return self.native_read(fd,name,__import__('os').getuid())

    native_read=staticmethod(C._read_regular_at)

    def qualify(self):
        return O['qualify_legacy_prepare'](self.fixture_cas,self.broker,object(),self.fd,self.cfg,self.base,
                                         dict(self.obs,brokerPolicySha256=self.cfg.generation))

    def migration(self,q):
        approval=dict(schemaVersion=1,purpose='approve_one_time_legacy_prepare_abandonment_without_replay',
                      qualificationSha256=pin(q),history=self.review,brokerProcessIdentity={},brokerSha256='b'*64)
        return approval,O['legacy_migration_record'](q,approval,pin(approval),
                                             self.broker.terminal_receipt_inventory(),self.cfg)

    def test_qualification_is_not_acquisition_preimage_or_approval(self):
        q=self.qualify()
        self.assertFalse(q['historicalWitnessRecovered'])
        self.assertNotIn('acquisitionWitnessSha256',q)
        self.assertNotIn('phase',q)
        self.assertFalse(self.witness_path.exists())
        self.assertEqual(self.policy_path.read_bytes(),self.policy_raw)
        self.m7.assert_called_once()

    def test_original_witness_if_present_rejects_migration(self):
        self.witness_path.write_bytes(b'already present')
        self.witness_path.chmod(0o600)
        with self.assertRaisesRegex(RuntimeError,'USE_ORIGINAL_WITNESS'):
            self.qualify()

    def test_historical_inventory_must_match_original_commitment(self):
        path=self.root/('runs/'+'8'*32+'.json')
        value=json.loads(path.read_bytes())
        path.write_bytes(encode(dict(value,finishedAt=50)))
        with self.assertRaisesRegex(RuntimeError,'HISTORY_REVIEW'):
            self.qualify()

    def test_historical_m7_cannot_be_skipped(self):
        self.m7.side_effect=RuntimeError('M7_DRIFT')
        with self.assertRaisesRegex(RuntimeError,'M7_DRIFT'):
            self.qualify()

    def test_explicit_approval_separate_from_original(self):
        q=self.qualify()
        approval,_=self.migration(q)
        for supplied in (self.original,dict(approval,qualificationSha256='0'*64)):
            with self.assertRaisesRegex(RuntimeError,'MIGRATION_APPROVAL'):
                O['legacy_migration_record'](q,supplied,pin(supplied),self.broker.terminal_receipt_inventory(),self.cfg)
        self.assertEqual(self.policy_path.read_bytes(),self.policy_raw)

    def test_exact_cas_once_and_reacquisition_preserves_denial(self):
        import os
        q=self.qualify(); approval,record=self.migration(q)
        def witness(*_):
            O['archive_retirement'](C,self.fd,record,pin(record),self.policy_raw,encode(approval),trusted_uid=os.getuid())
            return record
        def release(flag):
            return C._release_owner_with_witness(self.policy_path,self.broker_lock,self.controller_lock,self.cfg.generation,
                        self.owner,pin(record),witness if flag else lambda *_:record,trusted_uid=os.getuid(),
                        abandon_prepare=True,legacy_prepare_migration=flag)
        with self.assertRaisesRegex(RuntimeError,'ABANDON_WITNESS_INVALID'):
            release(False)
        result=release(True)
        with self.assertRaisesRegex(RuntimeError,'GENERATION_CONFLICT'):
            release(True)
        cfg=B.PolicySnapshot(json.loads(self.policy_path.read_bytes()),result['generation'])
        self.assertEqual(cfg['enabledOperations'],[])
        self.assertNotIn('authorizationLease',cfg)
        for sha,ok in ((self.old_sha,False),(self.next_sha,True)):
            args=(self.fixture_cas,self.broker,self.fd,cfg,dict(self.obs,brokerPolicySha256=cfg.generation),
                  self.base,pin(record),dict(self.desired,authorizedSha=sha))
            if not ok:
                with self.assertRaisesRegex(RuntimeError,'REACQUIRE_SCOPE'):
                    O['retired_prepare_abandonment'](*args,migration_observer=object())
            else:
                self.assertFalse(O['retired_prepare_abandonment'](*args,migration_observer=object())['automaticRetryAllowed'])
                with self.assertRaisesRegex(RuntimeError,'OWNER_ABANDON_REVIEW_SCOPE'):
                    O['retired_prepare_abandonment'](*args)
        self.assertFalse(self.witness_path.exists())
        self.assertEqual(json.loads((self.root/'successor-acquire-approval.json').read_bytes()),self.original)

if __name__=='__main__':
    suite=unittest.TestSuite(Legacy(name) for name in Legacy.__dict__ if name.startswith('test_'))
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    raise SystemExit(not result.wasSuccessful())
