"""Fixture-only tests of exact retirement preflight; no live writes."""
import ast,copy,runpy,unittest
from pathlib import Path
from unittest.mock import patch
P=Path(__file__).with_name('pr561-predecessor-retirement-preflight.py')
A=runpy.run_path(str(P))
class Scope(unittest.TestCase):
    def test_identical_operator_maps(self):
        m={'prepare.py':'a'*64}
        self.assertEqual(A['describe_delta'](m,m),dict(changed={},predecessorOnly={},preparedOnly={},identicalCount=1,operatorMapsIdentical=True))
    def test_different_maps_classified(self):
        a={'prepare.py':'a'*64,'gates.py':'b'*64,'new.py':'c'*64}
        b={'prepare.py':'d'*64,'gates.py':'b'*64,'old.py':'e'*64}
        self.assertEqual(A['describe_delta'](a,b),dict(changed={'prepare.py':dict(current='a'*64,predecessor='d'*64)},
            predecessorOnly={'old.py':'e'*64},preparedOnly={'new.py':'c'*64},identicalCount=1,operatorMapsIdentical=False))
    def test_unsafe_names_or_hashes_denied(self):
        for m in ({},{'../prepare.py':'a'*64},{'prepare.py':'bad'},{'registry.json':'a'*64},{'prepare.py':False}):
            with self.subTest(m=m),self.assertRaisesRegex(RuntimeError,'OPERATOR_SCOPE'):
                A['describe_delta'](m,{'prepare.py':'a'*64})
    def test_exact_released_scope(self):
        self.fixture()
        A['released_scope'](*self.args)
    def fixture(self):
        class Policy(dict):generation=A['RELEASED']
        old=dict(authorizedSha=A['SHA'],authorizedTransactionId=A['TX'],enabledOperations=['validate'],authorizationLease={'owner':A['OWNER']})
        cfg=Policy(old);cfg.pop('authorizationLease');cfg.update(enabledOperations=[],ownerLifecycle=dict(state='released',action='release',owner=A['OWNER'],previousGeneration=A['OLD_POLICY'],attestationSha256=A['WITNESS']))
        tx=dict(transactionId=A['TX'],sha=A['SHA'],state='validate_failed',operation='validate',prepareCompletion={'proof':True})
        key='transactions/'+A['TX']+'.json';tp='a'*64;inv=dict(pins={key:tp},unresolved=[key])
        w=dict(kind='failed-validation-owner-retirement',owner=A['OWNER'],phase='validate_failed',policyGeneration=A['OLD_POLICY'],
            transactionId=A['TX'],sha=A['SHA'],transactionSha256=tp,receiptInventorySha256=A['pin'](inv),
            prepareCompletion=tx['prepareCompletion'],originalReceiptRetained=True,unitsRetired=True,automaticRetryAllowed=False,
            activationEligible=False,successorAcquireAuthorized=False)
        self.args=(cfg,old,w,inv,tx,tp)
    def test_release_drift(self):
        for key,value in [('enabledOperations',['prepare']),('authorizationLease',{}),('authorizedTransactionId','wrong')]:
            self.fixture();self.args[0][key]=value
            with self.subTest(key=key),self.assertRaisesRegex(RuntimeError,'PR561_RELEASE'):
                A['released_scope'](*self.args)
    def test_inventory_and_receipt_drift(self):
        for key,value in [('unitsRetired',False),('originalReceiptRetained',False),('activationEligible',True),
                    ('automaticRetryAllowed',True),('successorAcquireAuthorized',True),('transactionSha256','b'*64),
                    ('receiptInventorySha256','c'*64)]:
            self.fixture();self.args[2][key]=value
            with self.subTest(key=key),self.assertRaisesRegex(RuntimeError,'RETIREMENT_SCOPE'):
                A['released_scope'](*self.args)
    def test_only_read_only_watchdog_transient_resampled(self):
        tick=[0];count=[0]
        def clock():return tick[0]
        def sleep(s):tick[0]+=s
        def sample():
            count[0]+=1
            if count[0]==1:raise ValueError('PAIR_WATCHDOG_IN_FLIGHT')
            return True
        self.assertTrue(A['wait_prepared_successor'](sample,deadline=3,clock=clock,sleep=sleep))
        self.assertEqual(count[0],2)
        def denial():raise ValueError('OTHER')
        with self.assertRaisesRegex(ValueError,'OTHER'):
            A['wait_prepared_successor'](denial,deadline=3,clock=clock,sleep=sleep)
    def test_no_mutating_calls(self):
        tree=ast.parse(P.read_text())
        calls=[n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        for n in ('_write_atomic_at','_replace_if_generation','_release_owner_with_witness','_acquire_owner_with_witness','execute_operation','write_transaction','unlink','mkdir','write_bytes','write_text'):
            self.assertNotIn(n,calls)
        # str.replace is used only to form module names; os.replace is forbidden.
        self.assertFalse(any(isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute) and n.func.attr=='replace'
                             and isinstance(n.func.value,ast.Name) and n.func.value.id=='os' for n in ast.walk(tree)))
if __name__=='__main__':unittest.main(verbosity=2)
