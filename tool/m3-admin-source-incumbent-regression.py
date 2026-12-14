#!/usr/bin/python3
import runpy,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]
P=runpy.run_path(str(ROOT/'ops/ubuntu/deployment/prepare.py'))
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
