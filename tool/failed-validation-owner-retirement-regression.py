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
PREVIOUS_CAS='178db135cd066516b34598b7e2f075036d943857b37494257af9525b12d139af'
CURRENT_CAS='c3dfab4264a6f9481cb2c64911732ddc35127c4fc7c6315fb20837635d24fd03'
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
    def test_current_cas_pin(self):self.assertEqual(hashlib.sha256((ROOT/'release-policy-cas.py').read_bytes()).hexdigest(),CURRENT_CAS)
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
class AdminWitness(unittest.TestCase):
    def setUp(self):
        self.a=load(Path(__file__).with_name('pr560-release-failed-owner-admin.py'))
        self.tx={'transactionId':self.a.TX,'state':'validate_failed'}
        self.fp='a'*64
        self.intent=dict(schemaVersion=1,kind='sandbox-retirement-reconciliation',transactionId=self.a.TX,
             policyGeneration=self.a.GEN,transactionSha256=self.a.pin(self.tx),failureReceiptSha256=self.fp,
             unit=self.a.ROLLBACK,action='reset-failed',activationAuthorized=False,productionRestarted=False)
        self.ret=dict(schemaVersion=1,originalValidateRetained=True,failedValidateRetained=True,
             failedReceiptSha256=self.fp,witness={'registrySha256':self.a.REG,'unitsRetired':True},
             activationAuthorized=False,leaseRenewed=False,productionRestarted=False)
    def test_exact_retirement(self):self.a.verify_retirement(self.ret,self.intent,self.tx,self.fp)
    def test_retirement_drift_denied(self):
        for target,key,value in [(self.ret,'failedReceiptSha256','b'*64),(self.ret,'originalValidateRetained',False),
                  (self.ret,'failedValidateRetained',False),(self.ret,'activationAuthorized',True),
                  (self.ret,'leaseRenewed',True),(self.ret,'productionRestarted',True),
                  (self.ret,'witness',{'unitsRetired':False}),(self.intent,'unit','console-mcp.service'),
                  (self.intent,'transactionSha256','c'*64),(self.intent,'policyGeneration','d'*64)]:
            with self.subTest(key=key):
                before=target[key];target[key]=value
                with self.assertRaisesRegex(RuntimeError,'RETIREMENT_SCOPE'):
                    self.a.verify_retirement(self.ret,self.intent,self.tx,self.fp)
                target[key]=before
    def test_approval_retains_history_and_does_not_acquire(self):
        inv={'pins':{'transactions/fixture':'a'*64},'unresolved':['transactions/fixture']}
        result=self.a.make_approval(inv,self.fp,'b'*64,1000)
        self.assertEqual(result['receiptInventorySha256'],self.a.pin(inv))
        self.assertTrue(result['retainAllReceipts'])
        for key in ('historyResolved','automaticRetryAllowed','activationEligible','successorAcquireAuthorized'):
            self.assertFalse(result[key])
        self.assertEqual(result['expiresAt'],1600)
    def test_pinned_cas_lineage(self):
        self.assertEqual(self.a.OLD_CAS,PREVIOUS_CAS);self.assertEqual(self.a.NEW_CAS,CURRENT_CAS)
    def test_no_dispatch_or_receipt_mutation(self):
        import ast
        tree=ast.parse(Path(self.a.__file__).read_text())
        calls=[n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        self.assertNotIn('write_transaction',calls)
        self.assertNotIn('handle_transaction',calls)
        self.assertNotIn('execute_operation',calls)
        self.assertNotIn('_acquire_owner_with_witness',calls)
        self.assertNotIn('_advance_owner_activate',calls)
        self.assertNotIn('_recover_owner_validated',calls)
        self.assertEqual(calls.count('_release_owner_with_witness'),1)
if __name__=='__main__':unittest.main(verbosity=2)
