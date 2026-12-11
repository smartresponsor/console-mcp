#!/usr/bin/python3
"""Fixture only: no privileged controller calls, no production changes."""
import ast
import copy
import importlib.util
import json
import os
from pathlib import Path
import runpy
import tempfile
import types
import unittest
from unittest.mock import Mock,patch

P=Path(__file__).with_name('pr557-refresh-activation-admin.py')
spec=importlib.util.spec_from_file_location('pr557_fixture',P)
A=importlib.util.module_from_spec(spec);spec.loader.exec_module(A)
D=P.resolve().parents[1]/'ops/ubuntu/deployment'
C=types.SimpleNamespace(**runpy.run_path(str(D/'release-policy-cas.py')))
admission=runpy.run_path(str(D/'browsing-pair-activation-admission.py'))

def fixture():
    proof=dict(console=dict(canonical=A.SHA,signed='a'*40),
               browsing=dict(canonical=A.BROWSING,signed='b'*40),
               consoleManifestSha256='c'*64,browsingManifestSha256='d'*64,
               buildFingerprint='1'*16,workerSource='console',workerSha256='e'*64)
    pair={k:proof[k] for k in ('consoleManifestSha256','browsingManifestSha256','workerSource','workerSha256')}
    b=dict(pair=pair,maintenanceBootstrap=dict(activationApprovalSha256='f'*64),
           guardedRollback=dict(admissionSha256='f'*64))
    reg=dict(checkpoint=A.CHECKPOINT,operatorHashes={'prepare.py':'1'*64})
    sandbox=dict(passed=True,at=1000,buildFingerprint=proof['buildFingerprint'],rollbackProofSha256='2'*64)
    rollback=dict(at=980)
    cfg=dict(authorizationLease=dict(expiresAt=2000))
    return reg,b,proof,sandbox,rollback,cfg,A.canonical(reg)

class Ticket(unittest.TestCase):
    def setUp(self):
        self.reg,self.b,self.proof,self.sandbox,self.rollback,self.cfg,self.rr=fixture()
    def basis(self):return A.basis_from(self.reg,self.b,self.proof,self.sandbox,self.rr)
    def test_exact_ticket_with_real_admission(self):
        b=self.basis();t=A.make_ticket(b,self.cfg,self.sandbox,self.rollback,1100)
        self.assertEqual(t['expiresAt'],1580)
        raw=A.canonical(t)
        d=admission['decode'](raw)
        admission['verify_basis'](d,b)
        r=admission['forward'](raw,b,None,1101)
        self.assertEqual(r['candidate'],A.SHA)
        self.assertEqual(r['admissionSha256'],A.digest(raw))
    def test_no_freshness_extension(self):
        with self.assertRaisesRegex(RuntimeError,'ACTIVATION_TIME_MARGIN'):
            A.make_ticket(self.basis(),self.cfg,self.sandbox,self.rollback,1490)
    def test_expired_proof_denied(self):
        with self.assertRaisesRegex(RuntimeError,'ACTIVATION_TIME_MARGIN'):
            A.make_ticket(self.basis(),self.cfg,self.sandbox,self.rollback,1581)
    def test_lease_caps_ticket(self):
        self.cfg['authorizationLease']['expiresAt']=1300
        self.assertEqual(A.make_ticket(self.basis(),self.cfg,self.sandbox,self.rollback,1100)['expiresAt'],1300)
    def test_short_lease_denied(self):
        self.cfg['authorizationLease']['expiresAt']=1190
        with self.assertRaisesRegex(RuntimeError,'ACTIVATION_TIME_MARGIN'):
            A.make_ticket(self.basis(),self.cfg,self.sandbox,self.rollback,1100)
    def test_wrong_console_identity(self):
        self.proof['console']['canonical']='0'*40
        with self.assertRaisesRegex(RuntimeError,'CANONICAL_PAIR_DRIFT'):self.basis()
    def test_wrong_browsing_identity(self):
        self.proof['browsing']['canonical']='0'*40
        with self.assertRaisesRegex(RuntimeError,'CANONICAL_PAIR_DRIFT'):self.basis()
    def test_wrong_manifest(self):
        self.proof['consoleManifestSha256']='0'*64
        with self.assertRaisesRegex(RuntimeError,'CANONICAL_PAIR_DRIFT'):self.basis()
    def test_wrong_build(self):
        self.sandbox['buildFingerprint']='0'*16
        with self.assertRaisesRegex(RuntimeError,'CANONICAL_PAIR_DRIFT'):self.basis()
    def test_wrong_worker(self):
        self.proof['workerSha256']='0'*64
        with self.assertRaisesRegex(RuntimeError,'CANONICAL_PAIR_DRIFT'):self.basis()
    def test_wrong_maintenance_pin(self):
        self.b['guardedRollback']['admissionSha256']='0'*64
        with self.assertRaisesRegex(RuntimeError,'MAINTENANCE_BINDING'):self.basis()
    def test_pin_changes_with_proof(self):
        before=self.basis()['candidateSandboxSha256'];self.sandbox['at']+=1
        self.assertNotEqual(before,self.basis()['candidateSandboxSha256'])

class Refresh(unittest.TestCase):
    def setUp(self):
        self.broker=types.SimpleNamespace(exact_json=json.loads)
        self.success=dict(ok=True,exitCode=0,status='RELEASE_CONTROLLER_COMPLETED',
             output=json.dumps(dict(validated=True,sourceSHA=A.SHA,productionRestarted=False)))
    def test_success(self):A.verify_refresh_result(self.broker,self.success)
    def test_nonzero_exit(self):
        self.success['exitCode']=1
        with self.assertRaisesRegex(RuntimeError,'REFRESH_FAILED'):A.verify_refresh_result(self.broker,self.success)
    def test_wrong_sha(self):
        self.success['output']=json.dumps(dict(validated=True,sourceSHA='0'*40,productionRestarted=False))
        with self.assertRaisesRegex(RuntimeError,'REFRESH_FAILED'):A.verify_refresh_result(self.broker,self.success)
    def test_production_restart_denied(self):
        self.success['output']=json.dumps(dict(validated=True,sourceSHA=A.SHA,productionRestarted=True))
        with self.assertRaisesRegex(RuntimeError,'REFRESH_FAILED'):A.verify_refresh_result(self.broker,self.success)

class Queue(unittest.TestCase):
    def setUp(self):
        self.rows=[dict(id='fixture',disposition='preserve_unknown')]
        self.expected=A.pin(self.rows)
    def scan(self,results,times=None):
        w=dict(outstanding=Mock(side_effect=results),digest=A.pin)
        if times is None:return A.warm_queue(w,self.expected)
        with patch.object(A.time,'monotonic',side_effect=times):return A.warm_queue(w,self.expected)
    def test_two_full_scans(self):self.assertEqual(self.scan([self.rows,self.rows])['records'],1)
    def test_cold_scan_then_full(self):
        self.assertEqual(self.scan([RuntimeError('HOST_WITNESS_QUEUE_BUDGET'),self.rows,self.rows])['digest'],self.expected)
    def test_partial_denied(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_CHANGED'):self.scan([[]])
    def test_timeout_only_denied(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_WARMUP_UNPROVEN'):self.scan([RuntimeError('HOST_WITNESS_QUEUE_BUDGET')]*4)
    def test_other_error_not_retried(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_COVERAGE'):self.scan([RuntimeError('HOST_WITNESS_QUEUE_COVERAGE')])
    def test_slow_scan_not_counted(self):
        with self.assertRaisesRegex(RuntimeError,'QUEUE_WARMUP_UNPROVEN'):self.scan([self.rows]*4,[0,20,21,41,42,62,63,83])

class Archive(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(dir='/tmp',prefix='pr557-fixture-')
        self.addCleanup(self.temp.cleanup)
        self.path=Path(self.temp.name);self.fd=os.open(self.path,os.O_RDONLY|os.O_DIRECTORY)
        self.addCleanup(os.close,self.fd)
        self.cas=types.SimpleNamespace(_read_regular_at=lambda fd,n,u:C._read_regular_at(fd,n,os.getuid()),
                                       _write_atomic_at=C._write_atomic_at)
    def test_exact_bytes(self):
        data=b'{"passed":true}'
        self.assertEqual(A.publish(self.cas,self.fd,'proof.json',data),A.digest(data))
        self.assertEqual((self.path/'proof.json').read_bytes(),data)
        self.assertEqual((self.path/'proof.json').stat().st_mode&0o777,0o600)
        self.assertEqual(A.publish(self.cas,self.fd,'proof.json',data),A.digest(data))
    def test_no_overwrite(self):
        A.publish(self.cas,self.fd,'proof.json',b'old')
        with self.assertRaisesRegex(RuntimeError,'IMMUTABLE_MEMBER_CONFLICT'):A.publish(self.cas,self.fd,'proof.json',b'new')
        self.assertEqual((self.path/'proof.json').read_bytes(),b'old')

class Scope(unittest.TestCase):
    def test_only_existing_validation_controller(self):
        tree=ast.parse(P.read_text())
        calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)
               and isinstance(n.func.value,ast.Name) and n.func.value.id=='broker' and n.func.attr=='run']
        self.assertEqual(len(calls),1)
        self.assertEqual(ast.literal_eval(calls[0].args[0]),'prepare')
        self.assertEqual(calls[0].args[1].elts[0].value,'validate')
    def test_no_receipt_rewrite_or_direct_apply(self):
        tree=ast.parse(P.read_text())
        calls=[n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        self.assertNotIn('write_transaction',calls)
        self.assertNotIn('execute_operation',calls)
        self.assertNotIn('handle_transaction',calls)
        self.assertFalse(any(isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)
                         and n.func.attr=='replace' and isinstance(n.func.value,ast.Name)
                         and n.func.value.id=='os' for n in ast.walk(tree)))

if __name__=='__main__':unittest.main(verbosity=2)
