#!/usr/bin/python3
import os,runpy,tempfile,subprocess,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]
S=runpy.run_path(str(ROOT/'ops/ubuntu/script/prepare-console-release.py'))
P=runpy.run_path(str(ROOT/'ops/ubuntu/deployment/prepare.py'))
class Source(unittest.TestCase):
 def setUp(self):
  self.temp=tempfile.TemporaryDirectory();self.addCleanup(self.temp.cleanup)
  self.repo=Path(self.temp.name)/'repo';self.repo.mkdir(mode=0o700)
  self.git('init','-b','master');(self.repo/'tracked').write_text('a')
  self.git('add','tracked');self.git('commit','-m','initial')
  self.sha=self.git('rev-parse','HEAD');self.git('update-ref','refs/remotes/origin/master',self.sha)
 def git(self,*args):
  return subprocess.check_output(['/usr/bin/git','-c','user.name=Fixture','-c','user.email=fixture@invalid.example','-c','commit.gpgSign=false','-c','core.hooksPath=/dev/null','-C',str(self.repo),*args],env={'PATH':'/usr/bin:/bin','HOME':str(self.temp.name),'GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null'},stderr=subprocess.PIPE,timeout=15).decode().strip()
 def check(self):return S['source_attestation'](self.repo,self.sha)
 def test_exact(self):
  result=self.check();self.assertEqual(result['sha'],self.sha);self.assertEqual(result['tree'],self.git('rev-parse','HEAD^{tree}'))
 def test_untracked(self):
  (self.repo/'untracked').write_text('x')
  with self.assertRaisesRegex(RuntimeError,'SOURCE_NOT_CLEAN'):self.check()
 def test_modified(self):
  (self.repo/'tracked').write_text('x')
  with self.assertRaisesRegex(RuntimeError,'SOURCE_NOT_CLEAN'):self.check()
 def test_symlink(self):
  alias=self.repo.with_name('alias');alias.symlink_to(self.repo)
  with self.assertRaisesRegex(RuntimeError,'SOURCE_PATH_UNTRUSTED'):S['source_attestation'](alias,self.sha)
 def test_writable(self):
  self.repo.chmod(0o770)
  with self.assertRaisesRegex(RuntimeError,'SOURCE_OWNERSHIP_INVALID'):self.check()
 def test_missing_remote(self):
  self.git('update-ref','-d','refs/remotes/origin/master')
  with self.assertRaises(subprocess.CalledProcessError):self.check()
 def test_advanced_remote(self):
  self.git('commit','--allow-empty','-m','advance');new=self.git('rev-parse','HEAD');self.git('update-ref','refs/remotes/origin/master',new);self.git('checkout','--detach',self.sha)
  self.assertEqual(self.check()['originMaster'],new)
 def test_diverged_remote(self):
  self.git('checkout','--orphan','other');self.git('commit','--allow-empty','-m','other');self.git('update-ref','refs/remotes/origin/master',self.git('rev-parse','HEAD'));self.git('checkout','--detach',self.sha)
  with self.assertRaises(subprocess.CalledProcessError):self.check()
 def test_inherited_git_dir(self):
  with patch.dict(os.environ,GIT_DIR='/invalid',GIT_CONFIG_COUNT='1',GIT_CONFIG_KEY_0='safe.directory',GIT_CONFIG_VALUE_0='*'):
   self.check()
class Incumbent(unittest.TestCase):
 def test_bound(self):
  expected=Path('/fixture/rollback');reg={'rollback':'rollback','oldPid':42,'rollbackRegistryFingerprint':'registry'}
  for mode in ('ok','inactive','pid','mount','health','build','registry','late-pid'):
   with self.subTest(mode=mode):
    reads=[]
    def show(unit,key):
     if key=='ActiveState':return 'inactive' if mode=='inactive' else 'active'
     reads.append(key);return '43' if mode=='pid' or (mode=='late-pid' and len(reads)>1) else '42'
    def rpc(*args):return {'ok':mode!='health','pid':42,'buildFingerprint':'bad' if mode=='build' else 'build','canonicalRegistryFingerprint':'bad' if mode=='registry' else 'registry'}
    deploy={'release':lambda *_:expected,'verify':lambda *_:{'buildFingerprint':'build'}}
    with patch.dict(P['attest_incumbent'].__globals__,current_release=lambda _:Path('/wrong') if mode=='mount' else expected):
     if mode=='ok':self.assertEqual(P['attest_incumbent'](reg,deploy,{'show':show,'rpc':rpc,'process_identity':lambda _: {'bootId':'a'*36,'startTicks':'42'}})['release'],'rollback')
     else:
      with self.assertRaisesRegex(RuntimeError,'VALIDATE_INCUMBENT_'):P['attest_incumbent'](reg,deploy,{'show':show,'rpc':rpc,'process_identity':lambda _: {'bootId':'a'*36,'startTicks':'42'}})
if __name__=='__main__':unittest.main()
