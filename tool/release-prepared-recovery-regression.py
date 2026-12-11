#!/usr/bin/python3
"""Fixture-only expiry recovery regression. Never touches installed operators."""
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import time
import types
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
def load(name):
    p=ROOT/name
    m=types.ModuleType(name)
    m.__file__=str(p)
    exec(compile(p.read_bytes(),str(p),'exec'),m.__dict__)
    return m
cas=load('release-policy-cas.py')
prov=load('release-owner-provision.py')
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def pin(v):return hashlib.sha256(raw(v)).hexdigest()
OWNER='fixture-owner';SHA='a'*40;TX='b'*32;APP='c'*64
SOURCE='/home/alex/smartresponse/mcp/.worktrees/fixture'
NOW=1000;EXPIRED=900

def policy(expiry=EXPIRED):
    return dict(schemaVersion=1,authorizedSha=SHA,sourcePath=SOURCE,enabledOperations=['prepare'],
                authorizationLease=dict(owner=OWNER,expiresAt=expiry),
                ownerLifecycle=dict(schemaVersion=1,state='held',action='acquire',owner=OWNER,
                    previousGeneration='d'*64,transitionId='e'*32,attestationSha256='f'*64))

class RecoveryCas(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='cmcp-expired-prepared-test-',dir='/tmp')
        self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name)
        self.path=self.base/'broker-policy.json';self.bl=self.base/'broker.lock';self.dl=self.base/'lock'
        for p in (self.bl,self.dl):p.touch(mode=0o600)
        self.old=policy();self.write_policy()
        self.receipt=self.base/'transaction-fixture.json'
        self.receipt.write_bytes(b'{"state":"prepared"}')
        self.before=self.receipt.read_bytes()
        self.approval_expiry=NOW+600
        self.witness=dict(schemaVersion=1,kind='expired-prepared-validate-witness',owner=OWNER,
                          policyGeneration=self.gen,transactionId=TX,sha=SHA,phase='prepared',expiredAt=EXPIRED)
        self.record=dict(schemaVersion=1,kind='expired-prepared-validate-recovery',witness=self.witness,
                         approvalSha256=APP,approvalExpiresAt=self.approval_expiry,leaseSeconds=3600,
                         activationAuthorized=False,continuousAuthorizationVerified=False)
    def write_policy(self):
        self.path.write_bytes(raw(self.old));self.path.chmod(0o600);self.gen=cas.generation(self.path.read_bytes())
    def recover(self,**kw):
        a=dict(path=self.path,broker_lock=self.bl,controller_lock=self.dl,expected_generation=self.gen,
               owner=OWNER,transaction_id=TX,expected_witness_sha256=pin(self.witness),
               approval_sha256=APP,approval_expires_at=self.approval_expiry,lease_seconds=3600,
               witness=lambda *_:copy.deepcopy(self.record),trusted_uid=os.getuid(),now=NOW)
        a.update(kw)
        return cas._recover_owner_validate(**a)
    def denied(self,regex,**kw):
        before=self.path.read_bytes()
        with self.assertRaisesRegex((RuntimeError,ValueError),regex):self.recover(**kw)
        self.assertEqual(self.path.read_bytes(),before)
        self.assertEqual(self.receipt.read_bytes(),self.before)
    def test_success_exact_validate_only(self):
        r=self.recover()
        cfg=cas._decode(self.path.read_bytes())
        self.assertEqual(cfg['enabledOperations'],['validate'])
        self.assertEqual(cfg['authorizedTransactionId'],TX)
        self.assertEqual(cfg['authorizedSha'],SHA)
        self.assertEqual(cfg['authorizationLease'],dict(owner=OWNER,expiresAt=NOW+3600))
        self.assertEqual(cfg['ownerLifecycle']['action'],'advance_validate')
        self.assertEqual(cfg['ownerLifecycle']['previousGeneration'],self.gen)
        self.assertEqual(cfg['ownerLifecycle']['attestationSha256'],pin(self.record))
        self.assertTrue(r['recoveredExpiredLease'])
        self.assertFalse(r['continuousAuthorizationVerified'])
        self.assertEqual(self.receipt.read_bytes(),self.before)
        self.denied('GENERATION_CONFLICT')
    def test_ordinary_advance_denied(self):
        before=self.path.read_bytes()
        with self.assertRaisesRegex(RuntimeError,'LEASE_EXPIRED'):
            cas._advance_owner_validate(self.path,self.bl,self.dl,self.gen,OWNER,TX,pin(self.witness),
                   lambda *_:self.witness,trusted_uid=os.getuid(),now=NOW)
        self.assertEqual(before,self.path.read_bytes())
    def test_ordinary_renew_denied(self):
        with self.assertRaisesRegex(RuntimeError,'LEASE_EXPIRED'):
            cas._check_owner_transition(self.old,self.old,OWNER,'renew',NOW)
    def test_live_lease_not_recoverable(self):
        self.old=policy(NOW+1);self.write_policy();self.denied('EXPIRED_PREPARED_SCOPE')
    def test_expired_approval(self):
        self.approval_expiry=NOW;self.record['approvalExpiresAt']=NOW
        self.denied('RECOVERY_APPROVAL_EXPIRED')
    def test_wrong_witness_pin(self):self.denied('WITNESS_DRIFT',expected_witness_sha256='0'*64)
    def test_wrong_approval_pin(self):self.denied('WITNESS_DRIFT',approval_sha256='0'*64)
    def test_wrong_tx(self):self.denied('WITNESS_DRIFT',transaction_id='0'*32)
    def test_wrong_owner(self):self.denied('OWNER_MISMATCH',owner='other')
    def test_wrong_scope(self):
        self.old['enabledOperations']=['validate'];self.write_policy();self.denied('OWNER_SCOPE_CHANGED')
    def test_wrong_generation(self):self.denied('GENERATION_CONFLICT',expected_generation='0'*64)
    def test_bad_phase(self):
        self.witness['phase']='prepare_failed';self.denied('WITNESS_DRIFT')
    def test_no_activation(self):
        self.record['activationAuthorized']=True;self.denied('WITNESS_DRIFT')
    def test_no_continuity_claim(self):
        self.record['continuousAuthorizationVerified']=True;self.denied('WITNESS_DRIFT')
    def test_controller_busy(self):
        with self.dl.open('rb') as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            self.denied('CONTROLLER_BUSY')
    def test_missing_broker_lock(self):
        self.bl.unlink();before=self.path.read_bytes()
        with self.assertRaises(FileNotFoundError):self.recover()
        self.assertEqual(self.path.read_bytes(),before)
    def test_bad_duration(self):self.denied('RECOVERY_REQUEST_INVALID',lease_seconds=3601)
    def test_approval_expires_during_attestation(self):
        with patch.object(cas.time,'time',side_effect=[NOW,self.approval_expiry+1]):
            self.denied('RECOVERY_APPROVAL_EXPIRED',now=None)
    def test_both_locks_held(self):
        def witness(*args):
            for p in (self.bl,self.dl):
                with p.open('rb') as f:
                    with self.assertRaises(BlockingIOError):fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            return self.record
        self.assertTrue(self.recover(witness=witness)['recoveredExpiredLease'])

class RecoveryWitness(unittest.TestCase):
    def setUp(self):
        self.cfg=policy()
        self.gen=pin(self.cfg)
        class Snapshot(dict):pass
        self.cfg=Snapshot(self.cfg);self.cfg.generation=self.gen
        authority=dict(owner=OWNER,sourcePathSha256=hashlib.sha256(SOURCE.encode()).hexdigest(),sha=SHA,
                       operation='prepare',policyGeneration=self.gen,expiresAt=EXPIRED)
        identity={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
        self.tx=dict(transactionId=TX,sha=SHA,state='prepared',operation='prepare',updatedAt=EXPIRED-1,
                    phaseAuthority=authority,releaseOwner=identity,
                    evidence=dict(prepare=dict(ok=True,exitCode=0,status='RELEASE_CONTROLLER_COMPLETED',
                    dispatchAttempted=True,automaticRetryAllowed=False,authorizationReviewRequired=False,
                    phaseAuthority=authority,authorizationAfterDispatch=dict(status='unchanged',
                    acceptedPolicyGeneration=self.gen,observedPolicyGeneration=self.gen,automaticRetryAllowed=False))))
        self.baseline=dict(processIdentity=dict(pid='42',bootId='fixture',startTicks='1'),
                      protectedState={'registry.json':'r','transaction.json':'j'},
                      runtime=dict(runtime=dict(pid='42',loadedRelease='old',activeState='active'),transactionPhase='rolled_back'))
        self.completion=dict(schemaVersion=1,baseline=self.baseline)
        self.tx['prepareCompletion']=copy.deepcopy(self.completion)
        self.key='transactions/'+TX+'.json';self.prior=dict(pins={'runs/'+'1'*32+'.json':'x'},unresolved=[])
        self.inventory=dict(pins=dict(self.prior['pins'],**{self.key:'y'}),unresolved=[self.key])
        self.desired={k:self.cfg[k] for k in ('schemaVersion','authorizedSha','sourcePath','enabledOperations')}
        self.source=dict(sha=SHA);self.broker_identity=dict(pid='2')
        self.request=dict(desiredPolicy=self.desired)
        self.acq=dict(schemaVersion=1,kind='abandoned-successor-prepare-only',phase='released',
            owner=OWNER,policyGeneration=self.cfg['ownerLifecycle']['previousGeneration'],desiredPolicy=self.desired,
            activationEligible=False,automaticRetryAllowed=False,acquireRequestSha256='1'*64,
            source=self.source,brokerProcessIdentity=self.broker_identity,baseline=copy.deepcopy(self.baseline),
            retirement=dict(receiptInventorySha256=pin(self.prior)))
        self.members={'browsing-pair-root-session.py':b"def declared_operator_scope(raw,h):return tuple(h)\n",
                      'prepare.py':b"def verify_prepared_successor(reg,source,deploy,held):return None\n",
                      'deploy.py':b"PASS=True\n"}
        hashes={k:hashlib.sha256(v).hexdigest() for k,v in self.members.items()}
        reg=raw(dict(operatorHashes=hashes))
        self.members['registry.json']=reg
        self.tx['deploymentBinding']=dict(registrySha256=hashlib.sha256(reg).hexdigest(),operatorHashes=hashes,pairedJournalBinding={})
        self.broker=types.SimpleNamespace(policy=lambda:self.cfg,SHA=re.compile('[a-f0-9]{40}'),
            authorization_lease_failure=lambda _:'RELEASE_POLICY_LEASE_EXPIRED',
            read_transaction=lambda _:{'ok':True,'transaction':copy.deepcopy(self.tx)},
            prepare_evidence_matches=lambda *_:True,exact_json=json.loads,
            sealed_candidate=lambda _:None,_prepare_completion_observation=lambda _:copy.deepcopy(self.completion),
            terminal_receipt_inventory=lambda:copy.deepcopy(self.inventory),stable_member=lambda p:self.members[p.name])
        for key,value in dict(pinned_private=lambda c,f,n,p:raw(self.acq if n.startswith('owner-acquisition') else self.request),
                              source_witness=lambda *_:self.source,broker_process_witness=lambda *_:self.broker_identity,
                              read_pinned=lambda *_:b'fixture').items():
            original=getattr(prov,key);setattr(prov,key,value)
            self.addCleanup(setattr,prov,key,original)
    def witness(self):return prov.expired_prepared_witness(cas,self.broker,0,self.gen,OWNER,TX,None,{})
    def test_exact_receipt(self):
        w=self.witness()
        self.assertEqual(w['phase'],'prepared');self.assertEqual(w['transactionId'],TX)
        self.assertFalse(w['continuousAuthorizationVerified'])
        self.assertFalse(w['activationAuthorized'])
    def test_failed_receipt(self):
        self.tx['state']='prepare_failed'
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_SCOPE'):self.witness()
    def test_foreign_phase_authority(self):
        self.tx['phaseAuthority']['owner']='other'
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_SCOPE'):self.witness()
    def test_review_required(self):
        self.tx['evidence']['prepare']['authorizationReviewRequired']=True
        with self.assertRaisesRegex(RuntimeError,'AUTHORITY_UNPROVEN'):self.witness()
    def test_completed_after_expiry(self):
        self.tx['updatedAt']=EXPIRED+1
        with self.assertRaisesRegex(RuntimeError,'AUTHORITY_UNPROVEN'):self.witness()
    def test_completion_drift(self):
        self.completion['baseline']['processIdentity']['pid']='43'
        with self.assertRaisesRegex(RuntimeError,'COMPLETION_DRIFT'):self.witness()
    def test_historical_inventory_drift(self):
        self.inventory['pins']['runs/'+'1'*32+'.json']='changed'
        with self.assertRaisesRegex(RuntimeError,'HISTORY_DRIFT'):self.witness()
    def test_operator_drift(self):
        self.members['deploy.py']=b'changed'
        with self.assertRaisesRegex(RuntimeError,'OPERATOR_DRIFT'):self.witness()
    def test_source_drift(self):
        self.source=dict(sha='0'*40)
        with self.assertRaisesRegex(RuntimeError,'SOURCE_OR_BROKER_DRIFT'):self.witness()

class RecoveryApproval(unittest.TestCase):
    def setUp(self):
        self.gen='d'*64;self.witness='e'*64
        self.approval=dict(schemaVersion=1,kind='expired-prepared-validate-approval',
            policyGeneration=self.gen,owner=OWNER,transactionId=TX,sha=SHA,
            witnessSha256=self.witness,leaseSeconds=3600,expiresAt=time.time()+120)
    def read(self):
        with patch.object(prov,'pinned_private',return_value=raw(self.approval)) as fn:
            result=prov.recovery_approval(cas,0,self.gen,OWNER,TX,self.witness,pin(self.approval))
            fn.assert_called_once_with(cas,0,'prepared-recovery-approval-'+TX+'.json',pin(self.approval))
            return result
    def test_exact_root_approval_scope(self):self.assertEqual(self.read(),(raw(self.approval),self.approval))
    def test_expired(self):
        self.approval['expiresAt']=time.time()-1
        with self.assertRaisesRegex(RuntimeError,'APPROVAL_INVALID'):self.read()
    def test_wrong_witness(self):
        self.approval['witnessSha256']='0'*64
        with self.assertRaisesRegex(RuntimeError,'APPROVAL_INVALID'):self.read()
    def test_wrong_tx(self):
        self.approval['transactionId']='0'*32
        with self.assertRaisesRegex(RuntimeError,'APPROVAL_INVALID'):self.read()
    def test_approval_deadline_bounded(self):
        self.approval['expiresAt']=time.time()+901
        with self.assertRaisesRegex(RuntimeError,'APPROVAL_INVALID'):self.read()
    def test_missing_approval(self):
        with patch.object(prov,'pinned_private',side_effect=FileNotFoundError):
            with self.assertRaises(FileNotFoundError):
                prov.recovery_approval(cas,0,self.gen,OWNER,TX,self.witness,'f'*64)

class AdminHelper(unittest.TestCase):
    def setUp(self):
        p=Path(__file__).with_name('pr555-recovery-admin.py')
        self.admin=types.ModuleType('pr555_admin_fixture')
        self.admin.__file__=str(p)
        exec(compile(p.read_bytes(),str(p),'exec'),self.admin.__dict__)
        self.temp=tempfile.TemporaryDirectory(prefix='pr555-admin-fixture-',dir='/tmp')
        self.addCleanup(self.temp.cleanup)
        self.base=Path(self.temp.name)
        self.fd=os.open(self.base,os.O_RDONLY|os.O_DIRECTORY)
        self.addCleanup(os.close,self.fd)
    def test_exact_reviewed_pins(self):
        for name,expected in self.admin.NEW.items():
            data=(ROOT/name).read_bytes()
            actual=hashlib.sha256(data).hexdigest()
            if name=='release-policy-cas.py' and actual!=expected:
                # #555 is a historical one-shot operator, not a mutable trust
                # pin. The explicitly reviewed #559 successor must not be
                # accepted by it. Admit only this exact versioned pin chain.
                successor=Path(__file__).with_name('pr559-requalify-validated-admin.py')
                ns={'__name__':'pr559_pin_fixture','__file__':str(successor)}
                exec(compile(successor.read_bytes(),str(successor),'exec'),ns)
                self.assertEqual(expected,ns['OLD_CAS'])
                if actual!=ns['NEW_CAS']:
                    # The next version has a separately reviewed fixture pin.
                    import ast
                    tree=ast.parse(Path(__file__).with_name('failed-validation-owner-retirement-regression.py').read_text())
                    versions={n.targets[0].id:ast.literal_eval(n.value) for n in tree.body
                              if isinstance(n,ast.Assign) and len(n.targets)==1 and isinstance(n.targets[0],ast.Name)
                              and n.targets[0].id in ('PREVIOUS_CAS','CURRENT_CAS')}
                    self.assertEqual(ns['NEW_CAS'],versions['PREVIOUS_CAS'])
                    self.assertEqual(actual,versions['CURRENT_CAS'])
                self.admin.approval_file(self.fd,'successor-cas',data)
                with self.assertRaisesRegex(RuntimeError,'MEMBER_PIN'):
                    self.admin.member(self.fd,'successor-cas',{expected},uid=os.getuid())
            else:
                self.assertEqual(actual,expected)
    def test_atomic_operator_publication(self):
        self.admin.atomic_replace(self.fd,'operator',b'first',os.getuid(),os.getgid(),0o500)
        data,s=self.admin.member(self.fd,'operator',{hashlib.sha256(b'first').hexdigest()},uid=os.getuid())
        self.assertEqual(data,b'first');self.assertEqual(s.st_mode&0o777,0o500)
        self.admin.atomic_replace(self.fd,'operator',b'second',os.getuid(),os.getgid(),0o500)
        self.assertEqual((self.base/'operator').read_bytes(),b'second')
        self.assertEqual([x.name for x in self.base.iterdir()],['operator'])
    def test_exclusive_approval(self):
        self.admin.approval_file(self.fd,'approval',b'first')
        with self.assertRaises(FileExistsError):self.admin.approval_file(self.fd,'approval',b'second')
        self.assertEqual((self.base/'approval').read_bytes(),b'first')
        self.assertEqual((self.base/'approval').stat().st_mode&0o777,0o600)
    def test_no_symlink_member(self):
        self.admin.approval_file(self.fd,'real',b'fixture')
        (self.base/'alias').symlink_to('real')
        with self.assertRaises(OSError):
            self.admin.member(self.fd,'alias',{hashlib.sha256(b'fixture').hexdigest()},uid=os.getuid())
    def test_wrong_operator_pin(self):
        self.admin.approval_file(self.fd,'operator',b'fixture')
        with self.assertRaisesRegex(RuntimeError,'MEMBER_PIN'):
            self.admin.member(self.fd,'operator',{'0'*64},uid=os.getuid())

if __name__=='__main__':unittest.main(verbosity=2)
