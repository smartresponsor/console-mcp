import pathlib,runpy,tempfile,os,subprocess,sys,unittest,copy,ast
R=pathlib.Path(__file__).resolve().parents[1];D=R/'ops/ubuntu/deployment'
M=runpy.run_path(str(D/'browsing-pair-release-fence.py'))
H=runpy.run_path(str(D/'admission-lock.py'))
GOOD=dict(LoadState="loaded",ActiveState="inactive",SubState="dead",MainPID="0",ControlGroup="",Job="",InvocationID="",KillMode="control-group",Restart="no",NeedDaemonReload="no")
class Tests(unittest.TestCase):
 def test_retired(self):
  self.assertTrue(M['require_retired'](lambda u:True,lambda u:dict(GOOD)))
 def test_denials(self):
  for key,bad in [('LoadState','not-found'),('ActiveState','active'),('SubState','failed'),('MainPID','77'),('ControlGroup','/unexpected'),('Job','55'),('InvocationID','bad'),('KillMode','process'),('Restart','always'),('NeedDaemonReload','yes')]:
   with self.subTest(key=key):
    with self.assertRaisesRegex(RuntimeError,'RELEASE_CHECK_NOT_RETIRED'):M['require_retired'](lambda u:True,lambda u:{**GOOD,key:bad})
 def test_residual(self):
  with self.assertRaisesRegex(RuntimeError,'CGROUP_NOT_EMPTY'):M['require_retired'](lambda u:False,lambda u:dict(GOOD))
 def test_drift(self):
  rows=iter([dict(GOOD),{**GOOD,'InvocationID':'a'*32}])
  with self.assertRaisesRegex(RuntimeError,'RETIREMENT_DRIFT'):M['require_retired'](lambda u:True,lambda u:next(rows))
 def test_cgroup_drift(self):
  states=iter([True,False])
  with self.assertRaisesRegex(RuntimeError,'RETIREMENT_DRIFT'):M['require_retired'](lambda u:next(states),lambda u:dict(GOOD))
 def test_exclusive_lifetime(self):
  with tempfile.TemporaryDirectory(prefix='release-fence-fixture-') as td:
   root=pathlib.Path(td);lock=root/'admission.lock';lock.touch();lock.chmod(0o640);markers=root/'admission-inflight';markers.mkdir(mode=0o700)
   b=H['Boundary'](root,os.getuid(),os.getuid(),os.getgid())
   calls=[]
   def retired():calls.append('retired');return True
   with M['exclusive_session'](H,b,retired,timeout=.3) as fence:
    fence.assert_empty()
    with self.assertRaisesRegex(H['AdmissionError'],'ADMISSION_BUSY'):
     with H['Fence'](b,'shared',.1):pass
   self.assertEqual(calls,['retired','retired'])
   with H['Fence'](b,'shared',.1):pass
   (markers/'retained').write_text('unknown')
   with self.assertRaisesRegex(H['AdmissionError'],'ADMISSION_INFLIGHT_NOT_EMPTY'):
    with M['exclusive_session'](H,b,retired,timeout=.3):self.fail('callback entered')
   self.assertEqual(calls,['retired','retired'])
 def test_no_callback_on_live_unit(self):
  with tempfile.TemporaryDirectory(prefix='release-fence-fixture-') as td:
   root=pathlib.Path(td);lock=root/'admission.lock';lock.touch();lock.chmod(0o640);(root/'admission-inflight').mkdir(mode=0o700)
   b=H['Boundary'](root,os.getuid(),os.getuid(),os.getgid())
   with self.assertRaisesRegex(RuntimeError,'RETIREMENT_UNVERIFIED'):
    with M['exclusive_session'](H,b,lambda:False,timeout=.3):self.fail('callback entered')
   with H['Fence'](b,'shared',.1):pass
 def test_post_guard(self):
  with tempfile.TemporaryDirectory(prefix='release-fence-fixture-') as td:
   root=pathlib.Path(td);lock=root/'admission.lock';lock.touch();lock.chmod(0o640);(root/'admission-inflight').mkdir(mode=0o700)
   b=H['Boundary'](root,os.getuid(),os.getuid(),os.getgid());states=iter([True,False])
   with self.assertRaisesRegex(RuntimeError,'RETIREMENT_UNVERIFIED'):
    with M['exclusive_session'](H,b,lambda:next(states),timeout=.3):pass
 def test_dispatch_and_pin_scope(self):
  root=(D/'browsing-pair-root-session.py').read_text();prep=(D/'prepare.py').read_text()
  tree=ast.parse(prep);names=next(ast.literal_eval(n.value) for n in tree.body if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='OPERATORS' for t in n.targets))
  self.assertTrue({'admission-lock.py','browsing-pair-release-fence.py'}<=set(names))
  dispatch=next(n for n in ast.parse(root).body if isinstance(n,ast.FunctionDef) and n.name=='dispatch')
  context=next(n for n in ast.walk(dispatch) if isinstance(n,ast.With) and 'exclusive_session' in ast.unparse(n.items[0].context_expr))
  self.assertIn("cut['recover']",ast.unparse(context));self.assertIn("cut['apply']",ast.unparse(context))
  self.assertIn('fence.assert_empty()',root)
  self.assertLess(prep.index("fence['require_retired'](service['empty'])"),prep.index("proofs['candidate']['rollbackProofSha256']"))
  self.assertIn('PRESERVATION_CUTOVER_ENABLED = False',(D/'deploy.py').read_text())
if __name__=='__main__':unittest.main(verbosity=2)
