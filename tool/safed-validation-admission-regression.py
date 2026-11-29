import ast,pathlib,runpy,unittest
from unittest.mock import patch
D=pathlib.Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
P=runpy.run_path(str(D/'prepare.py'))
class Test(unittest.TestCase):
 def test_main_routes_under_existing_lock(self):
  root=ast.parse((D/'prepare.py').read_text())
  main=next(x for x in root.body if isinstance(x,ast.FunctionDef) and x.name=='main')
  text=ast.unparse(main)
  locked=next(x for x in ast.walk(main) if isinstance(x,ast.With) and any("B / 'lock'" in ast.unparse(i.context_expr) for i in x.items))
  acquire=next(x for x in ast.walk(locked) if isinstance(x,ast.Call) and ast.unparse(x.func)=="fcntl.flock")
  invoke=next(x for x in ast.walk(locked) if isinstance(x,ast.Call) and ast.unparse(x.func)=="validate_with_admission")
  self.assertLess(acquire.lineno,invoke.lineno)
  wrapper=next(x for x in root.body if isinstance(x,ast.FunctionDef) and x.name=='validate_with_admission')
  held=next(x for x in ast.walk(wrapper) if isinstance(x,ast.With) and 'module.Fence' in ast.unparse(x.items[0].context_expr))
  self.assertIn('validate(sha, deploy, gates, admission=fence)',ast.unparse(held))
  self.assertLess(ast.unparse(wrapper).index('VALIDATION_ADMISSION_HELPER_PIN'),ast.unparse(wrapper).index('exec(compile(raw'))
 def test_missing_fence_rejected_before_effect(self):
  class Deny:
   def assert_empty(self):raise RuntimeError('FENCE_REQUIRED')
  with patch.dict(P['validate'].__globals__,check_pending=lambda: self.fail('validation entered before admission')):
   with self.assertRaisesRegex(RuntimeError,'FENCE_REQUIRED'):P['validate']('a'*40,{}, {},admission=Deny())
 def test_publication_order(self):
  source=(D/'prepare.py').read_text();start=source.index('def validate(');end=source.index('def validate_with_admission(')
  v=source[start:end];self.assertLess(v.index('admission.assert_empty()'),v.index('check_pending()'))
  self.assertLess(v.rindex('admission.assert_empty()'),v.index("proofs['candidate']['rollbackProofSha256']"))
  self.assertLess(v.index("fence['require_retired']"),v.rindex('admission.assert_empty()'))
if __name__=='__main__':unittest.main(verbosity=2)
