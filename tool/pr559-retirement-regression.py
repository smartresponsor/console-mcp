import ast, importlib.util, unittest
from pathlib import Path
P=Path(__file__).with_name('pr559-reconcile-check-retirement-admin.py')
spec=importlib.util.spec_from_file_location('fixture',P)
A=importlib.util.module_from_spec(spec);spec.loader.exec_module(A)
def props(unit=A.CANDIDATE):
    v={k:'' for k in A.BASE_FIELDS+A.EXTRA}
    v.update(LoadState='loaded',ActiveState='failed',SubState='failed',MainPID='0',NeedDaemonReload='no',
             Restart='no',KillMode='control-group',FragmentPath='/run/systemd/system/'+unit,Result='exit-code',
             InvocationID='a'*32,ControlGroup='/system.slice/'+unit)
    return v
def receipt():
    return dict(schemaVersion=1,requestSha256=A.REQUEST,result=dict(ok=False,exitCode=1,status='RELEASE_CONTROLLER_FAILED',
       diagnostic="restart', 'console-mcp-candidate-check.service\nRELEASE_CHECK_NOT_RETIRED:"+A.CANDIDATE+"\nSANDBOX_RETIREMENT_REVIEW_REQUIRED"))
def request():
    return dict(transactionId=A.TX,sha=A.SHA,policyGeneration=A.GEN,kind='owner-approved-sandbox-refresh',
                activationAuthorized=False,prepareRepeated=False)
class Scope(unittest.TestCase):
    def test_exact_failed_candidate(self):self.assertEqual(A.safe_scope(A.CANDIDATE,props(),True),'reset-failed')
    def test_inactive(self):
        p=props();p.update(ActiveState='inactive',SubState='dead')
        self.assertEqual(A.safe_scope(A.CANDIDATE,p,True),'retired')
    def test_rollback_failed_denied(self):
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_UNIT_FAILURE'):A.safe_scope(A.ROLLBACK,props(A.ROLLBACK),True)
    def test_foreign_unit_denied(self):
        with self.assertRaisesRegex(RuntimeError,'UNIT_SCOPE'):A.safe_scope('console-mcp.service',props(),True)
    def test_populated_denied(self):
        with self.assertRaisesRegex(RuntimeError,'UNIT_NOT_SAFE'):A.safe_scope(A.CANDIDATE,props(),False)
    def test_unsafe_fields(self):
        for k,v in [('Job','123'),('MainPID','123'),('NeedDaemonReload','yes'),('Restart','always'),
                    ('KillMode','process'),('RequiredBy','console-mcp.service'),('BoundBy','x'),('PropagatesStopTo','x'),
                    ('ConsistsOf','x'),('ConflictedBy','x'),('UpheldBy','x'),('Triggers','x'),('TriggeredBy','x'),
                    ('ControlGroup','/other'),('FragmentPath','/etc/systemd/system/console-mcp.service'),
                    ('InvocationID','unknown')]:
            with self.subTest(k=k):
                p=props();p[k]=v
                with self.assertRaisesRegex(RuntimeError,'UNIT_NOT_SAFE'):A.safe_scope(A.CANDIDATE,p,True)
    def test_running_denied(self):
        p=props();p.update(ActiveState='active',SubState='running')
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_UNIT_FAILURE'):A.safe_scope(A.CANDIDATE,p,True)
    def test_other_failure_denied(self):
        p=props();p['Result']='timeout'
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_UNIT_FAILURE'):A.safe_scope(A.CANDIDATE,p,True)
    def test_exact_receipt(self):A.verify_failure(receipt(),request())
    def test_wrong_request(self):
        for k,v in [('sha','b'*40),('policyGeneration','c'*64),('transactionId','d'*32),('activationAuthorized',True),('prepareRepeated',True)]:
            with self.subTest(k=k):
                r=request();r[k]=v
                with self.assertRaisesRegex(RuntimeError,'FAILURE_RECEIPT_SCOPE'):A.verify_failure(receipt(),r)
    def test_wrong_diagnostic(self):
        r=receipt();r['result']['diagnostic']='unrelated error'
        with self.assertRaisesRegex(RuntimeError,'FAILURE_RECEIPT_SCOPE'):A.verify_failure(r,request())
    def test_no_start_no_policy_write(self):
        tree=ast.parse(P.read_text())
        calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        self.assertFalse(any(n.func.attr in ('write_transaction','execute_operation','handle_transaction','_replace_if_generation','_advance_owner_validate','_recover_owner_validate','_advance_owner_activate') for n in calls))
        syscalls=[n.args[0] for n in calls if n.func.attr=='run' and isinstance(n.func.value,ast.Name) and n.func.value.id=='subprocess']
        self.assertEqual(len(syscalls),2)
        self.assertEqual(sorted(n.elts[1].value for n in syscalls),['reset-failed','show'])
if __name__=='__main__':unittest.main(verbosity=2)
