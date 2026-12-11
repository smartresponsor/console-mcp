"""Fixture-only signed subject and metadata gate tests."""
import ast,hashlib,json,runpy,unittest
from pathlib import Path
from unittest.mock import patch
P=Path(__file__).with_name('pr561-successor-m7-admission.py')
A=runpy.run_path(str(P));G=A['signed_scope'].__globals__
class Scope(unittest.TestCase):
    def setUp(self):
        self.head='d'*40;self.tree='e'*40
        self.paths={'ops/ubuntu/deployment/release-owner-provision.py',
          'tool/pr561-successor-admission-regression.py','tool/pr561-successor-admission-regression.ps1',
          'tool/pr561-successor-m7-admission.py','tool/pr561-successor-m7-regression.py','tool/pr561-successor-m7-regression.ps1'}
        self.refs={('rev-parse','origin/master'):A['MASTER'],('rev-parse','refs/remotes/origin/'+A['BRANCH']):self.head,
           ('rev-parse','refs/heads/'+A['BRANCH']):self.head,('show','-s','--format=%P',self.head):A['PARENT'],
           ('merge-base','--is-ancestor',A['MASTER'],self.head):'',('rev-parse',self.head+'^{tree}'):self.tree,
           ('rev-parse',A['MASTER']+'^{tree}'):'f'*40,('diff','--name-only','-z',A['PARENT'],self.head):'\0'.join(sorted(self.paths))+'\0'}
        self.meta=dict(kind='prepared-generation-metadata-retirement',policyGeneration=A['RELEASED'],
             retirementWitnessSha256=A['WITNESS'],predecessorRegistrySha256=A['REGISTRY'],terminalJournalSha256=A['JOURNAL'],
             activationAuthorized=False,successorAcquireAuthorized=False,productionRestarted=False)
    def git(self,*args):return self.refs[args].encode()
    def test_exact_signed_scope(self):self.assertEqual(A['signed_scope'](self.git,self.head),self.tree)
    def test_master_drift(self):
        self.refs[('rev-parse','origin/master')]='0'*40
        with self.assertRaisesRegex(RuntimeError,'MASTER_DRIFT'):A['signed_scope'](self.git,self.head)
    def test_signed_parent_drift(self):
        self.refs[('show','-s','--format=%P',self.head)]='0'*40
        with self.assertRaisesRegex(RuntimeError,'SIGNED_PARENT'):A['signed_scope'](self.git,self.head)
    def test_unreviewed_paths_denied(self):
        self.refs[('diff','--name-only','-z',A['PARENT'],self.head)]+='src/index.ts\0'
        with self.assertRaisesRegex(RuntimeError,'SIGNED_CHANGE_SCOPE'):A['signed_scope'](self.git,self.head)
    def test_same_tree_denied(self):
        self.refs[('rev-parse',A['MASTER']+'^{tree}')]=self.tree
        with self.assertRaisesRegex(RuntimeError,'NEW_TREE_REQUIRED'):A['signed_scope'](self.git,self.head)
    def test_exact_metadata_scope(self):
        data=json.dumps(self.meta).encode()
        with patch.dict(G,METADATA=hashlib.sha256(data).hexdigest()):
            self.assertEqual(A['metadata_scope'](data),self.meta)
            with self.assertRaisesRegex(RuntimeError,'RETIREMENT_PIN'):A['metadata_scope'](data+b' ')
    def test_metadata_scope_denies_authority_and_restart(self):
        for k in ('activationAuthorized','successorAcquireAuthorized','productionRestarted'):
            data=json.dumps(dict(self.meta,**{k:True})).encode()
            with self.subTest(k=k),patch.dict(G,METADATA=hashlib.sha256(data).hexdigest()),self.assertRaisesRegex(RuntimeError,'RETIREMENT_SCOPE'):
                A['metadata_scope'](data)
    def test_no_direct_deploy_dispatch(self):
        tree=ast.parse(P.read_text())
        calls=[n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        for n in ('_acquire_owner_with_witness','_advance_owner_activate','execute_operation','write_transaction'):
            self.assertNotIn(n,calls)
        text=P.read_text()
        self.assertIn("new['administer']",text);self.assertIn("new['retire_accepted_policy']",text)
        self.assertIn("QUALIFY SIGNED CONSOLE ONLY",text)
if __name__=='__main__':unittest.main(verbosity=2)
