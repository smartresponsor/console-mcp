#!/usr/bin/python3
"""Fixture-only: real CAS on temporary private files; no live policy or unit."""
import copy,fcntl,hashlib,importlib.util,json,os,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
def load(p):
    spec=importlib.util.spec_from_file_location(p.stem,p)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
C=load(ROOT/'release-policy-cas.py')
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def pin(v):return hashlib.sha256(raw(v)).hexdigest()
OWNER='fixture-owner';SHA='a'*40;TX='b'*32;APP='c'*64;NOW=1000;EXP=900

class Recovery(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(dir='/tmp',prefix='cmcp-559-cas-')
        self.addCleanup(temp.cleanup)
        base=Path(temp.name);self.p=base/'broker-policy.json';self.bl=base/'broker.lock';self.dl=base/'lock'
        for f in (self.bl,self.dl):f.touch(mode=0o600)
        self.old=dict(schemaVersion=1,authorizedSha=SHA,sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',
            enabledOperations=['validate'],authorizedTransactionId=TX,authorizationLease=dict(owner=OWNER,expiresAt=EXP),
            ownerLifecycle=dict(schemaVersion=1,state='held',action='advance_validate',owner=OWNER,
                previousGeneration='d'*64,transitionId='e'*32,attestationSha256='f'*64))
        self.write()
        self.tx=base/'transaction-fixture.json';self.tx.write_bytes(b'{"state":"validated"}')
        self.before=self.tx.read_bytes()
        self.w=dict(schemaVersion=1,kind='expired-validated-requalification-witness',owner=OWNER,policyGeneration=self.gen,
                    transactionId=TX,sha=SHA,phase='validated',expiredAt=EXP,unitsRetired=True,
                    originalReceiptSha256='1'*64,activationAuthorized=False,automaticRetryAllowed=False)
        self.r=dict(schemaVersion=1,kind='expired-validated-requalification',witness=self.w,approvalSha256=APP,
                    approvalExpiresAt=NOW+600,leaseSeconds=1800,activationAuthorized=False,
                    automaticRetryAllowed=False,continuousAuthorizationVerified=False)
    def write(self):
        self.p.write_bytes(raw(self.old));self.p.chmod(0o600);self.gen=C.generation(self.p.read_bytes())
    def recover(self,**kw):
        a=dict(path=self.p,broker_lock=self.bl,controller_lock=self.dl,expected_generation=self.gen,
            owner=OWNER,transaction_id=TX,expected_witness_sha256=pin(self.w),approval_sha256=APP,
            approval_expires_at=self.r['approvalExpiresAt'],lease_seconds=1800,witness=lambda *_:copy.deepcopy(self.r),
            trusted_uid=os.getuid(),now=NOW)
        a.update(kw);return C._recover_owner_validated(**a)
    def deny(self,regex,**kw):
        before=self.p.read_bytes()
        with self.assertRaisesRegex((RuntimeError,ValueError),regex):self.recover(**kw)
        self.assertEqual(self.p.read_bytes(),before);self.assertEqual(self.tx.read_bytes(),self.before)
    def test_exact_requalification(self):
        r=self.recover();cfg=C._decode(self.p.read_bytes())
        self.assertEqual(cfg['enabledOperations'],['validate'])
        self.assertEqual(cfg['authorizedTransactionId'],TX)
        self.assertEqual(cfg['authorizedSha'],SHA)
        self.assertEqual(cfg['sourcePath'],self.old['sourcePath'])
        self.assertEqual(cfg['authorizationLease'],dict(owner=OWNER,expiresAt=NOW+1800))
        self.assertEqual(cfg['ownerLifecycle']['previousGeneration'],self.gen)
        self.assertEqual(cfg['ownerLifecycle']['attestationSha256'],pin(self.r))
        self.assertEqual(cfg['ownerLifecycle']['action'],'advance_validate')
        self.assertFalse(r['activationAuthorized']);self.assertFalse(r['continuousAuthorizationVerified'])
        self.assertEqual(self.tx.read_bytes(),self.before);self.deny('GENERATION_CONFLICT')
    def test_expired_approval(self):
        self.r['approvalExpiresAt']=NOW;self.deny('RECOVERY_APPROVAL_EXPIRED')
    def test_live_lease(self):
        self.old['authorizationLease']['expiresAt']=NOW+1;self.write();self.deny('EXPIRED_VALIDATED_SCOPE')
    def test_wrong_transaction(self):self.deny('RECOVERY_TRANSACTION',transaction_id='0'*32)
    def test_wrong_owner(self):self.deny('OWNER_MISMATCH',owner='foreign')
    def test_wrong_pin(self):self.deny('WITNESS_DRIFT',expected_witness_sha256='0'*64)
    def test_wrong_approval(self):self.deny('WITNESS_DRIFT',approval_sha256='0'*64)
    def test_wrong_phase(self):
        self.w['phase']='prepared';self.deny('WITNESS_DRIFT')
    def test_unretired(self):
        self.w['unitsRetired']=False;self.deny('WITNESS_DRIFT')
    def test_no_activation(self):
        self.r['activationAuthorized']=True;self.deny('WITNESS_DRIFT')
    def test_no_continuity(self):
        self.r['continuousAuthorizationVerified']=True;self.deny('WITNESS_DRIFT')
    def test_no_automatic_retry(self):
        self.r['automaticRetryAllowed']=True;self.deny('WITNESS_DRIFT')
    def test_wrong_old_phase(self):
        self.old['ownerLifecycle']['action']='acquire';self.write();self.deny('EXPIRED_VALIDATED_SCOPE')
    def test_no_activation_fields(self):
        self.old['activationAdmissionSha256']='1'*64
        self.old['activationAdmissionExpiresAt']=EXP
        self.write()
        with self.assertRaises((RuntimeError,ValueError)):self.recover()
    def test_ordinary_renew_still_denied(self):
        with self.assertRaisesRegex(RuntimeError,'OWNER_RENEWAL_RETIRED'):
            C._check_owner_transition(self.old,self.old,OWNER,'renew',NOW)
    def test_ordinary_activation_still_denied(self):
        with self.assertRaisesRegex(RuntimeError,'LEASE_EXPIRED'):
            C._check_owner_transition(self.old,dict(self.old,enabledOperations=['activate']),OWNER,'advance_activate',NOW)
    def test_controller_busy(self):
        with self.dl.open('rb') as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB);self.deny('CONTROLLER_BUSY')
    def test_both_locks(self):
        def attest(*args):
            for p in (self.bl,self.dl):
                with p.open('rb') as f:
                    with self.assertRaises(BlockingIOError):fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            return self.r
        self.assertTrue(self.recover(witness=attest)['recoveredExpiredLease'])
    def test_expiry_during_witness(self):
        with patch.object(C.time,'time',side_effect=[NOW,self.r['approvalExpiresAt']+1]):
            self.deny('RECOVERY_APPROVAL_EXPIRED',now=None)

if __name__=="__main__":unittest.main(verbosity=2)
