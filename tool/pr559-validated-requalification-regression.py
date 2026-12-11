#!/usr/bin/python3
"""Fixture-only: real CAS on temporary private files; no live policy or unit."""
import copy,fcntl,hashlib,importlib.util,json,os,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
P=Path(__file__).with_name('pr559-requalify-validated-admin.py')
ROOT=P.resolve().parents[1]/'ops/ubuntu/deployment'
def load(p):
    spec=importlib.util.spec_from_file_location(p.stem,p)
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
A=load(P);C=load(ROOT/'release-policy-cas.py')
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
        self.p.write_bytes(A.raw(self.old));self.p.chmod(0o600);self.gen=C.generation(self.p.read_bytes())
    def recover(self,**kw):
        a=dict(path=self.p,broker_lock=self.bl,controller_lock=self.dl,expected_generation=self.gen,
            owner=OWNER,transaction_id=TX,expected_witness_sha256=A.pin(self.w),approval_sha256=APP,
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
        self.assertEqual(cfg['ownerLifecycle']['attestationSha256'],A.pin(self.r))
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
        with self.assertRaisesRegex(RuntimeError,'LEASE_EXPIRED'):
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

class Receipt(unittest.TestCase):
    def setUp(self):
        self.cfg=dict(sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',
            authorizationLease=dict(owner=A.OWNER,expiresAt=1796955364.2724884))
        authority=A.original_authority(self.cfg)
        def ev(a):return dict(ok=True,exitCode=0,status='RELEASE_CONTROLLER_COMPLETED',dispatchAttempted=True,
             authorizationReviewRequired=False,automaticRetryAllowed=False,phaseAuthority=a,
             authorizationAfterDispatch=dict(status='unchanged',acceptedPolicyGeneration=A.GEN,
                 observedPolicyGeneration=A.GEN,automaticRetryAllowed=False))
        p=ev(dict(authority,operation='prepare',policyGeneration=A.PREP_GEN))
        v=ev(authority);v['output']=json.dumps(dict(validated=True,sourceSHA=A.SHA,productionRestarted=False))
        self.tx=dict(schemaVersion=1,transactionId=A.TX,sha=A.SHA,state='validated',operation='validate',
            phaseAuthority=authority,releaseOwner={k:authority[k] for k in ('owner','sourcePathSha256','sha')},
            updatedAt=1796953227.7856002,evidence=dict(prepare=p,validate=v),prepareCompletion=dict(fixture=True),
            deploymentBinding=dict(fixture=True),validationRetry=dict(approvalSha256='5b348e3a7b0dc7985d8058b778203ca53b58e1cd5fb188940640c35dd0d1d499'))
    def build(self):return A.build_requalification(self.tx,self.cfg,'1'*64,'2'*64,'3'*64,'4'*64,1796970000)
    def test_original_receipt_retained(self):
        original=copy.deepcopy(self.tx);r=self.build()
        self.assertEqual(self.tx,original)
        self.assertEqual(r['state'],'prepared')
        self.assertEqual(r['operation'],'prepare')
        self.assertEqual(r['evidence'],{'prepare':original['evidence']['prepare']})
        self.assertEqual(r['phaseAuthority'],original['evidence']['prepare']['phaseAuthority'])
        self.assertEqual(r['validationRequalification']['originalValidate'],original['evidence']['validate'])
        for k in ('validationRetry','prepareCompletion','deploymentBinding','releaseOwner'):self.assertEqual(r[k],original[k])
        self.assertFalse(r['validationRequalification']['activationAuthorized'])
        self.assertFalse(r['validationRequalification']['automaticRetryAllowed'])
    def test_different_state_denied(self):
        self.tx['state']='validate_failed'
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_SCOPE'):self.build()
    def test_unknown_dispatch_denied(self):
        self.tx['evidence']['validate']['authorizationReviewRequired']=True
        with self.assertRaisesRegex(RuntimeError,'EVIDENCE_SCOPE'):self.build()
    def test_wrong_policy_denied(self):
        self.tx['evidence']['validate']['authorizationAfterDispatch']['observedPolicyGeneration']='0'*64
        with self.assertRaisesRegex(RuntimeError,'AUTHORITY_SCOPE'):self.build()
    def test_recovery_already_present_denied(self):
        self.tx['validationRequalification']={}
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_SCOPE'):self.build()
    def test_exact_new_cas_pin(self):
        # Historical incident helper must never silently accept new bytes.
        import ast
        actual=A.digest((ROOT/'release-policy-cas.py').read_bytes())
        if actual==A.NEW_CAS:return
        tree=ast.parse(P.with_name('failed-validation-owner-retirement-regression.py').read_text())
        versions={n.targets[0].id:ast.literal_eval(n.value) for n in tree.body
                  if isinstance(n,ast.Assign) and len(n.targets)==1 and isinstance(n.targets[0],ast.Name)
                  and n.targets[0].id in ('PREVIOUS_CAS','CURRENT_CAS')}
        self.assertEqual(A.NEW_CAS,versions['PREVIOUS_CAS'])
        self.assertEqual(actual,versions['CURRENT_CAS'])
        self.assertNotEqual(actual,A.NEW_CAS)
class Resume(unittest.TestCase):
    def test_watchdog_natural_completion_full_observation(self):
        from unittest.mock import Mock
        fn=Mock(side_effect=[ValueError('PAIR_WATCHDOG_IN_FLIGHT'),ValueError('PAIR_WATCHDOG_IN_FLIGHT'),'full-pass'])
        ticks=[0.0]
        sleeps=[]
        def sleep(n):sleeps.append(n);ticks[0]+=n
        self.assertEqual(A.wait_prepared_successor(fn,deadline=3,clock=lambda:ticks[0],sleep=sleep),'full-pass')
        self.assertEqual(fn.call_count,3)
        self.assertEqual(sleeps,[0.5,0.5])
    def test_watchdog_timeout_never_grants(self):
        ticks=[0.0]
        def check():raise ValueError('PAIR_WATCHDOG_IN_FLIGHT')
        def sleep(n):ticks[0]+=n
        with self.assertRaisesRegex(RuntimeError,'WATCHDOG_OBSERVATION_TIMEOUT'):
            A.wait_prepared_successor(check,deadline=1,clock=lambda:ticks[0],sleep=sleep)
    def test_other_errors_not_resampled(self):
        from unittest.mock import Mock
        for err in (ValueError('PAIR_RUNTIME_PLAN_DRIFT'),RuntimeError('SUCCESSOR_VALIDATE_ARCHIVE_DRIFT'),ValueError('PAIR_WATCHDOG_IN_FLIGHT_EXTRA')):
            fn=Mock(side_effect=err);sleep=Mock()
            with self.assertRaises(type(err)):A.wait_prepared_successor(fn,deadline=1,clock=lambda:0,sleep=sleep)
            self.assertEqual(fn.call_count,1);sleep.assert_not_called()
    def test_late_success_denied(self):
        ticks=[0.]
        def check():ticks[0]=2;return True
        with self.assertRaisesRegex(RuntimeError,'WATCHDOG_OBSERVATION_TIMEOUT'):
            A.wait_prepared_successor(check,deadline=1,clock=lambda:ticks[0])
    def test_exact_installed_successor_resume(self):
        from types import SimpleNamespace
        prior=b'fixture old';new=b'fixture new';receipt=b'original validated';policy=b'expired policy';rp=A.digest(receipt)
        with patch.object(A,'OLD_CAS',A.digest(prior)),patch.object(A,'NEW_CAS',A.digest(new)):
            members={'pr559-prior-cas-'+A.OLD_CAS+'.bin':prior,
                     'pr559-original-validated-'+rp+'.json':receipt,
                     'pr559-expired-policy-'+A.GEN+'.json':policy}
            cas=SimpleNamespace(_read_regular_at=lambda fd,n,uid:members[n])
            self.assertEqual(A.prior_cas_bytes(cas,0,new,new,rp,receipt,policy),prior)
            self.assertEqual(A.prior_cas_bytes(cas,0,prior,new,rp,receipt,policy),prior)
            for n in list(members):
                old=members[n];members[n]=b'corrupt'
                with self.subTest(n=n),self.assertRaisesRegex(RuntimeError,'ARCHIVE_DRIFT'):
                    A.prior_cas_bytes(cas,0,new,new,rp,receipt,policy)
                members[n]=old
            with self.assertRaisesRegex(RuntimeError,'CAS_INSTALL_DRIFT'):
                A.prior_cas_bytes(cas,0,b'foreign',new,rp,receipt,policy)
if __name__=='__main__':unittest.main(verbosity=2)
