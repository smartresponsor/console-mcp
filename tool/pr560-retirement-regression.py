import ast, copy, importlib.util, unittest
from pathlib import Path
P=Path(__file__).with_name('pr560-reconcile-rollback-retirement-admin.py')
spec=importlib.util.spec_from_file_location('fixture',P)
A=importlib.util.module_from_spec(spec);spec.loader.exec_module(A)
def props(unit=A.ROLLBACK):
    v={k:'' for k in A.BASE_FIELDS+A.EXTRA}
    v.update(LoadState='loaded',ActiveState='failed',SubState='failed',MainPID='0',NeedDaemonReload='no',
             Restart='no',KillMode='control-group',FragmentPath='/run/systemd/system/'+unit,Result='exit-code',
             InvocationID='a'*32,ControlGroup='/system.slice/'+unit)
    return v
def fixture():
    cfg=dict(sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',authorizationLease=dict(owner=A.OWNER,expiresAt=1796970583.7761817))
    auth=dict(owner=A.OWNER,sourcePathSha256=A.digest(cfg['sourcePath'].encode()),sha=A.SHA,operation='validate',
              policyGeneration=A.GEN,expiresAt=cfg['authorizationLease']['expiresAt'])
    ev=dict(ok=False,exitCode=1,status='RELEASE_CONTROLLER_FAILED',output='',phaseAuthority=auth,dispatchAttempted=True,
            authorizationReviewRequired=False,automaticRetryAllowed=False,
            authorizationAfterDispatch=dict(status='unchanged',acceptedPolicyGeneration=A.GEN,observedPolicyGeneration=A.GEN,automaticRetryAllowed=False),
            diagnostic="restart', 'console-mcp-rollback-check.service\nRELEASE_CHECK_NOT_RETIRED:"+A.ROLLBACK+"\nRuntimeError: SANDBOX_RETIREMENT_REVIEW_REQUIRED")
    tx=dict(schemaVersion=1,transactionId=A.TX,sha=A.SHA,state='validate_failed',operation='validate',updatedAt=1796968873.6144428,
            phaseAuthority=auth,releaseOwner={k:auth[k] for k in ('owner','sourcePathSha256','sha')},
            evidence=dict(prepare=dict(ok=True),validate=ev),
            validationRequalification=dict(newPolicyGeneration=A.GEN,originalReceiptSha256=A.ORIGINAL,
            approvalSha256=A.APPROVAL,activationAuthorized=False,automaticRetryAllowed=False))
    return tx,cfg
class Scope(unittest.TestCase):
    def test_exact_rollback(self):self.assertEqual(A.safe_scope(A.ROLLBACK,props(),True),'reset-failed')
    def test_candidate_failed_denied(self):
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_UNIT_FAILURE'):A.safe_scope(A.CANDIDATE,props(A.CANDIDATE),True)
    def test_inactive(self):
        p=props();p.update(ActiveState='inactive',SubState='dead')
        self.assertEqual(A.safe_scope(A.ROLLBACK,p,True),'retired')
    def test_foreign_unit_denied(self):
        with self.assertRaisesRegex(RuntimeError,'UNIT_SCOPE'):A.safe_scope('console-mcp.service',props(),True)
    def test_nonempty_denied(self):
        with self.assertRaisesRegex(RuntimeError,'UNIT_NOT_SAFE'):A.safe_scope(A.ROLLBACK,props(),False)
    def test_unsafe_fields(self):
        for k,v in [('Job','123'),('MainPID','123'),('NeedDaemonReload','yes'),('Restart','always'),('KillMode','process'),
                    ('RequiredBy','console-mcp.service'),('BoundBy','x'),('PropagatesStopTo','x'),('ConsistsOf','x'),
                    ('ConflictedBy','x'),('UpheldBy','x'),('Triggers','x'),('TriggeredBy','x'),('ControlGroup','/other'),
                    ('FragmentPath','/etc/systemd/system/console-mcp.service'),('InvocationID','unknown')]:
            with self.subTest(k=k):
                p=props();p[k]=v
                with self.assertRaisesRegex(RuntimeError,'UNIT_NOT_SAFE'):A.safe_scope(A.ROLLBACK,p,True)
    def test_running_denied(self):
        p=props();p.update(ActiveState='active',SubState='running')
        with self.assertRaisesRegex(RuntimeError,'UNEXPECTED_UNIT_FAILURE'):A.safe_scope(A.ROLLBACK,p,True)
    def test_exact_failure(self):A.verify_failure(*fixture())
    def test_foreign_failure(self):
        for k,v in [('state','validated'),('updatedAt',0),('transactionId','d'*32),('sha','a'*40)]:
            tx,cfg=fixture();tx[k]=v
            with self.subTest(k=k),self.assertRaisesRegex(RuntimeError,'FAILURE_SCOPE'):A.verify_failure(tx,cfg)
    def test_failed_receipt_scope(self):
        for k,v in [('ok',True),('automaticRetryAllowed',True),('authorizationReviewRequired',True),('dispatchAttempted',False),('diagnostic','unrelated failure')]:
            tx,cfg=fixture();tx['evidence']['validate'][k]=v
            with self.subTest(k=k),self.assertRaisesRegex(RuntimeError,'FAILURE_RECEIPT_SCOPE'):A.verify_failure(tx,cfg)
    def test_original_receipt_required(self):
        tx,cfg=fixture();tx['validationRequalification']['originalReceiptSha256']='f'*64
        with self.assertRaisesRegex(RuntimeError,'REQUALIFICATION_SCOPE'):A.verify_failure(tx,cfg)
    def test_no_start_no_policy_or_receipt_write(self):
        tree=ast.parse(P.read_text());calls=[n for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        self.assertFalse(any(n.func.attr in ('write_transaction','execute_operation','handle_transaction','_replace_if_generation','_advance_owner_validate','_recover_owner_validated','_advance_owner_activate') for n in calls))
        syscalls=[n.args[0] for n in calls if n.func.attr=='run' and isinstance(n.func.value,ast.Name) and n.func.value.id=='subprocess']
        self.assertEqual(sorted(n.elts[1].value for n in syscalls),['reset-failed','show'])
        reset=next(n for n in syscalls if n.elts[1].value=='reset-failed')
        self.assertEqual(reset.elts[2].id,'ROLLBACK')
if __name__=='__main__':unittest.main(verbosity=2)
