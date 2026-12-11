#!/usr/bin/python3
"""Fixture-only PR556 retry transition and queue warm-up tests."""
import copy
import hashlib
import importlib.util
import os
from pathlib import Path
import tempfile
import types
import unittest
from unittest.mock import patch
import runpy

spec=importlib.util.spec_from_file_location('pr556_fixture',Path(__file__).with_name('pr556-validate-retry-admin.py'))
R=importlib.util.module_from_spec(spec);spec.loader.exec_module(R)
C=types.SimpleNamespace(**runpy.run_path(str(Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment/release-policy-cas.py')))

def fixture():
    authority=dict(owner=R.OWNER,sourcePathSha256='a'*64,sha=R.SHA,operation='validate',
                   policyGeneration=R.GEN,expiresAt=1796955364.2724884)
    prep=dict(authority,operation='prepare',policyGeneration=R.PREP_GEN,expiresAt=1796946535.2193284)
    p=dict(ok=True,exitCode=0,status='RELEASE_CONTROLLER_COMPLETED',dispatchAttempted=True,
           authorizationReviewRequired=False,automaticRetryAllowed=False,phaseAuthority=prep)
    v=dict(ok=False,exitCode=1,status='RELEASE_CONTROLLER_FAILED',output='',diagnostic='\n'.join(R.FAIL_STACK)+'\n',
           phaseAuthority=authority,dispatchAttempted=True,automaticRetryAllowed=False,authorizationReviewRequired=False,
           authorizationAfterDispatch=dict(status='unchanged',acceptedPolicyGeneration=R.GEN,
                                           observedPolicyGeneration=R.GEN,automaticRetryAllowed=False))
    tx=dict(schemaVersion=1,transactionId=R.TX,sha=R.SHA,state='validate_failed',operation='validate',updatedAt=R.FAIL_AT,
            createdAt=1796946074.0489895,phaseAuthority=authority,releaseOwner={k:authority[k] for k in ('owner','sourcePathSha256','sha')},
            evidence={'prepare':p,'validate':v},
            deploymentBinding=dict(registrySha256=R.REG,rollbackCheckpoint=R.CHECKPOINT,
                pairedJournalBinding=dict(maintenanceBootstrap=dict(outstandingInventorySha256=R.QUEUE))),
            prepareCompletion=dict(transactionId=R.TX,sha=R.SHA,generation=R.CHECKPOINT,
                baseline=dict(protectedState={'registry.json':R.REG,'transaction.json':R.JOURNAL})))
    return tx,authority

class Transition(unittest.TestCase):
    def setUp(self):self.tx,self.auth=fixture()
    def build(self):return R.build_retry(self.tx,self.auth,'1'*64,'2'*64,'3'*64,1796952100)
    def denied(self,msg):
        before=R.raw(self.tx)
        with self.assertRaisesRegex(RuntimeError,msg):self.build()
        self.assertEqual(before,R.raw(self.tx))
    def test_exact_explicit_retry_preserves_failure(self):
        before=R.raw(self.tx);r=self.build()
        self.assertEqual(R.raw(self.tx),before)
        self.assertEqual(r['state'],'prepared');self.assertEqual(r['operation'],'prepare')
        self.assertEqual(r['evidence'],{'prepare':self.tx['evidence']['prepare']})
        self.assertEqual(r['phaseAuthority'],self.tx['evidence']['prepare']['phaseAuthority'])
        self.assertEqual(r['deploymentBinding'],self.tx['deploymentBinding'])
        self.assertEqual(r['prepareCompletion'],self.tx['prepareCompletion'])
        self.assertEqual(r['validationRetry']['failedValidation'],self.tx['evidence']['validate'])
        self.assertEqual(r['validationRetry']['failedReceiptSha256'],'1'*64)
        self.assertEqual(r['validationRetry']['approvalSha256'],'3'*64)
        self.assertFalse(r['validationRetry']['automaticRetryAllowed'])
        self.assertFalse(r['validationRetry']['activationAuthorized'])
        with self.assertRaisesRegex(RuntimeError,'FAILED_RECEIPT_SCOPE'):
            R.build_retry(r,self.auth,'1'*64,'2'*64,'3'*64,1796952200)
    def test_foreign_transaction(self):self.tx['transactionId']='f'*32;self.denied('FAILED_RECEIPT_SCOPE')
    def test_other_failure_timestamp(self):self.tx['updatedAt']+=1;self.denied('FAILED_RECEIPT_SCOPE')
    def test_already_retried(self):self.tx['validationRetry']={};self.denied('FAILED_RECEIPT_SCOPE')
    def test_wrong_owner(self):self.tx['releaseOwner']['owner']='other';self.denied('FAILED_RECEIPT_SCOPE')
    def test_review_required(self):self.tx['evidence']['validate']['authorizationReviewRequired']=True;self.denied('FAILURE_EVIDENCE_SCOPE')
    def test_policy_changed_during_failure(self):self.tx['evidence']['validate']['authorizationAfterDispatch']['status']='changed';self.denied('FAILURE_EVIDENCE_SCOPE')
    def test_wrong_timeout(self):self.tx['evidence']['validate']['diagnostic']='RuntimeError: OTHER';self.denied('FAILURE_NOT_PRE_SANDBOX_TIMEOUT')
    def test_post_sandbox_timeout(self):
        self.tx['evidence']['validate']['diagnostic']=self.tx['evidence']['validate']['diagnostic'].replace('line 609, in validate','line 645, in validate')
        self.denied('FAILURE_NOT_PRE_SANDBOX_TIMEOUT')
    def test_prepare_failed(self):self.tx['evidence']['prepare']['ok']=False;self.denied('PREPARE_EVIDENCE_SCOPE')
    def test_registry_drift(self):self.tx['deploymentBinding']['registrySha256']='0'*64;self.denied('COMPLETION_SCOPE')
    def test_queue_pin_drift(self):self.tx['deploymentBinding']['pairedJournalBinding']['maintenanceBootstrap']['outstandingInventorySha256']='0'*64;self.denied('COMPLETION_SCOPE')
    def test_unknown_current_state(self):self.tx['state']='review_required';self.denied('FAILED_RECEIPT_SCOPE')

class Queue(unittest.TestCase):
    def setUp(self):self.rows=[dict(id='fixture',disposition='preserve_unknown')];self.expected=R.pin(self.rows)
    def run_scan(self,results,times=None,attempts=4):
        from unittest.mock import Mock
        scan=Mock(side_effect=results);w={'outstanding':scan,'digest':R.pin}
        if times is None:return R.warm_queue(w,self.expected,max_attempts=attempts)
        with patch.object(R.time,'monotonic',side_effect=times):
            return R.warm_queue(w,self.expected,max_attempts=attempts)
    def test_two_exact_passes(self):
        self.assertEqual(self.run_scan([self.rows,self.rows])['records'],1)
    def test_cold_budget_then_full_passes(self):
        self.assertEqual(self.run_scan([RuntimeError('HOST_WITNESS_QUEUE_BUDGET'),self.rows,self.rows])['digest'],self.expected)
    def test_non_budget_failure_is_not_retried(self):
        with self.assertRaisesRegex(RuntimeError,'HOST_WITNESS_QUEUE_COVERAGE'):
            self.run_scan([RuntimeError('HOST_WITNESS_QUEUE_COVERAGE'),self.rows,self.rows])
    def test_never_accept_partial_or_changed_inventory(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_CHANGED'):self.run_scan([[]])
    def test_budget_only_denied(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_WARMUP_UNPROVEN'):
            self.run_scan([RuntimeError('HOST_WITNESS_QUEUE_BUDGET')]*4)
    def test_slow_pass_not_counted(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_WARMUP_UNPROVEN'):
            self.run_scan([self.rows]*4,[0,20,21,41,42,62,63,83])
    def test_need_two_consecutive_full_passes(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_WARMUP_UNPROVEN'):
            self.run_scan([self.rows,RuntimeError('HOST_WITNESS_QUEUE_BUDGET'),self.rows,RuntimeError('HOST_WITNESS_QUEUE_BUDGET')])

class Archive(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/tmp',prefix='pr556-fixture-')
        self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name)
        self.fd=os.open(self.path,os.O_RDONLY|os.O_DIRECTORY)
        self.addCleanup(os.close,self.fd)
        self.cas=types.SimpleNamespace(_read_regular_at=lambda fd,n,u:C._read_regular_at(fd,n,os.getuid()),
                                       _write_atomic_at=C._write_atomic_at)
    def test_exact_archive_bytes_and_idempotency(self):
        data=b'{"state":"validate_failed"}\n'
        p=R.archive(self.cas,self.fd,'failure.json',data)
        self.assertEqual(p,hashlib.sha256(data).hexdigest())
        self.assertEqual((self.path/'failure.json').read_bytes(),data)
        self.assertEqual(R.archive(self.cas,self.fd,'failure.json',data),p)
        self.assertEqual((self.path/'failure.json').stat().st_mode&0o777,0o600)
    def test_conflict_never_overwritten(self):
        R.archive(self.cas,self.fd,'failure.json',b'original')
        with self.assertRaisesRegex(RuntimeError,'ARCHIVE_CONFLICT'):
            R.archive(self.cas,self.fd,'failure.json',b'changed')
        self.assertEqual((self.path/'failure.json').read_bytes(),b'original')

if __name__=='__main__':unittest.main(verbosity=2)
