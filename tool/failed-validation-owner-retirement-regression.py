#!/usr/bin/python3
"""Private-fixture-only CAS tests for retirement of a failed validate lease."""
import copy,fcntl,hashlib,importlib.util,json,os,tempfile,unittest
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
def load(path):
    spec=importlib.util.spec_from_file_location(path.stem,path)
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module)
    return module
C=load(ROOT/'release-policy-cas.py')
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def pin(v):return hashlib.sha256(raw(v)).hexdigest()
OWNER='fixture-owner';SHA='a'*40;TX='b'*32;NOW=1000;EXP=900
class Retirement(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory(dir='/tmp',prefix='failed-validation-retirement-')
        self.addCleanup(tmp.cleanup)
        self.path=Path(tmp.name)/'broker-policy.json'
        self.bl=self.path.with_name('broker.lock');self.dl=self.path.with_name('lock')
        for p in (self.bl,self.dl):p.touch(mode=0o600)
        self.old=dict(schemaVersion=1,authorizedSha=SHA,sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',
            enabledOperations=['validate'],authorizedTransactionId=TX,authorizationLease=dict(owner=OWNER,expiresAt=EXP),
            ownerLifecycle=dict(schemaVersion=1,state='held',action='advance_validate',owner=OWNER,
                previousGeneration='c'*64,transitionId='d'*32,attestationSha256='e'*64))
        self.write()
        self.receipt=self.path.with_name('receipt.json');self.receipt.write_bytes(b'{"state":"validate_failed"}')
        self.before=self.receipt.read_bytes()
        self.w=dict(schemaVersion=1,kind='failed-validation-owner-retirement',phase='validate_failed',
                    transactionId=TX,sha=SHA,owner=OWNER,policyGeneration=self.gen,expiredAt=EXP,
                    activationEligible=False,automaticRetryAllowed=False,unitsRetired=True,originalReceiptRetained=True,
                    transactionSha256='1'*64,receiptInventorySha256='2'*64,retirementReceiptSha256='3'*64,historyApprovalFileSha256='4'*64)
    def write(self):
        self.path.write_bytes(raw(self.old));self.path.chmod(0o600);self.gen=C.generation(self.path.read_bytes())
    def release(self,**kw):
        args=dict(path=self.path,broker_lock=self.bl,controller_lock=self.dl,expected_generation=self.gen,owner=OWNER,
                  expected_witness_sha256=pin(self.w),witness=lambda *_:copy.deepcopy(self.w),
                  trusted_uid=os.getuid(),now=NOW,failed_validation_transaction_id=TX)
        args.update(kw);return C._release_owner_with_witness(**args)
    def deny(self,regex,**kw):
        before=self.path.read_bytes()
        with self.assertRaisesRegex((RuntimeError,ValueError),regex):self.release(**kw)
        self.assertEqual(self.path.read_bytes(),before);self.assertEqual(self.receipt.read_bytes(),self.before)
    def test_release_disables_every_operation_and_retains_original(self):
        r=self.release();cfg=C._decode(self.path.read_bytes())
        self.assertEqual(cfg['enabledOperations'],[])
        self.assertNotIn('authorizationLease',cfg)
        self.assertEqual(cfg['authorizedTransactionId'],TX)
        self.assertEqual(cfg['authorizedSha'],SHA)
        self.assertEqual(cfg['ownerLifecycle']['state'],'released')
        self.assertEqual(cfg['ownerLifecycle']['previousGeneration'],self.gen)
        self.assertEqual(cfg['ownerLifecycle']['attestationSha256'],pin(self.w))
        self.assertIsNone(r['expiresAt']);self.assertEqual(self.receipt.read_bytes(),self.before)
        self.deny('GENERATION_CONFLICT')
    def test_live_lease_denied(self):
        self.old['authorizationLease']['expiresAt']=NOW+1;self.write();self.deny('FAILED_VALIDATION_RELEASE_SCOPE')
    def test_foreign_transaction_denied(self):self.deny('FAILED_VALIDATION_RELEASE_SCOPE',failed_validation_transaction_id='0'*32)
    def test_foreign_owner_denied(self):self.deny('FAILED_VALIDATION_RELEASE_SCOPE',owner='foreign')
    def test_conflicting_retirement_modes_denied(self):
        for fields in (dict(abandon_prepare=True),dict(terminal_transaction_id=TX),dict(legacy_transaction_id=TX),dict(legacy_prepare_migration=True)):
            with self.subTest(fields=fields):self.deny('SCOPE',**fields)
    def test_no_prepare_or_activate_scope(self):
        self.old['enabledOperations']=['prepare'];self.write();self.deny('FAILED_VALIDATION_RELEASE_SCOPE')
    def test_no_phase_forgery(self):
        self.w['phase']='rolled_back';self.deny('HANDOFF_WITNESS_INVALID')
    def test_wrong_witness_fields(self):
        for k,v in [('kind','terminal-rollback-owner-retirement'),('transactionId','f'*32),('expiredAt',1),
                    ('sha','f'*40),('unitsRetired',False),('activationEligible',True),('automaticRetryAllowed',True),
                    ('originalReceiptRetained',False),('transactionSha256','bad'),('receiptInventorySha256','bad'),
                    ('retirementReceiptSha256','bad'),('historyApprovalFileSha256','bad')]:
            with self.subTest(k=k):
                before=self.w[k];self.w[k]=v
                self.deny('FAILED_VALIDATION_RELEASE_WITNESS_INVALID')
                self.w[k]=before
    def test_witness_pin_drift(self):self.deny('WITNESS_DRIFT',expected_witness_sha256='0'*64)
    def test_both_locks(self):
        def witness(*args):
            for p in (self.bl,self.dl):
                with p.open('rb') as f:
                    with self.assertRaises(BlockingIOError):fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            return self.w
        self.assertIsNone(self.release(witness=witness)['expiresAt'])
    def test_controller_busy(self):
        with self.dl.open('rb') as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB);self.deny('CONTROLLER_BUSY')
    def test_missing_lock(self):
        self.bl.unlink();before=self.path.read_bytes()
        with self.assertRaises(FileNotFoundError):self.release()
        self.assertEqual(self.path.read_bytes(),before)

if __name__=="__main__":unittest.main(verbosity=2)
