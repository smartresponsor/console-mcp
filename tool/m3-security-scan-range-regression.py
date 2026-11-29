import os,pathlib,subprocess,tempfile,unittest
SCRIPT=pathlib.Path(__file__).resolve().with_name("security-scan-range.sh")
class TestRange(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(prefix="m3-scan-range-")
  self.addCleanup(self.tmp.cleanup)
  self.root=pathlib.Path(self.tmp.name)
  self.env={"PATH":"/usr/bin:/bin","HOME":str(self.root),"GIT_CONFIG_NOSYSTEM":"1","GIT_CONFIG_GLOBAL":"/dev/null","GIT_AUTHOR_NAME":"Fixture","GIT_AUTHOR_EMAIL":"fixture@invalid.example","GIT_COMMITTER_NAME":"Fixture","GIT_COMMITTER_EMAIL":"fixture@invalid.example"}
  self.git("init","--quiet","--template=")
  self.git("commit","--quiet","--allow-empty","-m","base")
  self.base=self.git("rev-parse","HEAD")
  self.git("commit","--quiet","--allow-empty","-m","head")
  self.head=self.git("rev-parse","HEAD")
 def git(self,*args):
  return subprocess.check_output(["git",*args],cwd=self.root,env=self.env,text=True,timeout=20).strip()
 def plan(self,**kw):
  env={**self.env,"SCAN_EVENT":"pull_request","SCAN_BASE_PR":self.base,"SCAN_HEAD":self.head,"SCAN_FULL_HISTORY":"false",**kw}
  return subprocess.run(["bash",str(SCRIPT),"plan"],env=env,cwd=self.root,text=True,capture_output=True,timeout=20)
 def test_workflow_checkout_contract(self):
  text=(SCRIPT.parent.parent/".github/workflows/security-reusable.yml").read_text()
  self.assertEqual(text.count("actions/checkout@v4"),2)
  self.assertEqual(text.count("fetch-depth: 0"),2)
  self.assertEqual(text.count("persist-credentials: false"),2)
  self.assertNotIn("cache: pip",text)
  self.assertIn("bash tool/security-scan-range.sh gitleaks",text)
  self.assertIn("bash tool/security-scan-range.sh semgrep",text)
 def test_pr(self):
  q=self.plan();self.assertEqual(q.returncode,0,q.stderr);self.assertIn("BASE="+self.base,q.stdout)
 def test_initial_push(self):
  q=self.plan(SCAN_EVENT="push",SCAN_BASE_PUSH="0"*40);self.assertEqual(q.returncode,0,q.stderr);self.assertIn("BASE=\n",q.stdout)
 def test_push(self):
  q=self.plan(SCAN_EVENT="push",SCAN_BASE_PUSH=self.base);self.assertEqual(q.returncode,0,q.stderr);self.assertIn("BASE="+self.base,q.stdout)
 def test_full(self):
  q=self.plan(SCAN_EVENT="workflow_dispatch",SCAN_FULL_HISTORY="true");self.assertEqual(q.returncode,0,q.stderr);self.assertIn("FULL=true",q.stdout)
 def test_nonexistent_base(self):
  self.assertNotEqual(self.plan(SCAN_BASE_PR="a"*40).returncode,0)
 def test_invalid_base(self):
  self.assertNotEqual(self.plan(SCAN_BASE_PR="--all").returncode,0)
 def test_missing_base(self):
  self.assertNotEqual(self.plan(SCAN_BASE_PR="").returncode,0)
 def test_head_drift(self):
  self.assertNotEqual(self.plan(SCAN_HEAD=self.base).returncode,0)
 def test_invalid_full(self):
  self.assertNotEqual(self.plan(SCAN_FULL_HISTORY="yes").returncode,0)
if __name__=="__main__":unittest.main(verbosity=2)
