#!/usr/bin/python3
import copy,json,os,runpy,tempfile,time,unittest
from pathlib import Path
from unittest.mock import patch
ROOT=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
G=runpy.run_path(str(ROOT/'gates.py'));P=runpy.run_path(str(ROOT/'prepare.py'))
class Proofs(unittest.TestCase):
 def setUp(self):
  self.now=time.time();self.reg=dict(candidate='a'*40,sourceSHA='a'*40,rollback='b'*40,oldPid=42,checkpoint='fixture',rollbackRegistryFingerprint='registry')
  self.inc=dict(pid=42,release=self.reg['rollback'],buildFingerprint='old',registryFingerprint='registry',processIdentity={'bootId':'a'*36,'startTicks':'42'})
  self.names=sorted(['read_.system.console.health','read_.system.console.describe','read_.repo.workspace.status'])
  self.m={'candidate':{'buildFingerprint':'new','expectedCatalog':self.names},'rollback':{'buildFingerprint':'old','expectedCatalog':self.names}}
  self.proofs={}
  for role in self.m:
   self.proofs[role]=dict(passed=True,at=self.now-2 if role=='rollback' else self.now-1,validationId='c'*32,checkpoint='fixture',sourceSHA=self.reg['sourceSHA'],registrySha256=G['proof_digest'](self.reg),incumbent=copy.deepcopy(self.inc),pid=43 if role=='candidate' else 44,registryFingerprint='registry',buildFingerprint=self.m[role]['buildFingerprint'],**G['catalog_witness'](self.names,self.names),**{role:self.reg[role]})
  self.pin()
 def pin(self):self.proofs['candidate']['rollbackProofSha256']=G['proof_digest'](self.proofs['rollback'])
 def verify(self):return G['verify_sandbox_set'](self.reg,self.inc,self.m,self.proofs['candidate'],self.proofs['rollback'],self.now)
 def deny(self):
  with self.assertRaises((RuntimeError,ValueError)):self.verify()
 def test_exact(self):self.assertEqual(self.verify(),self.proofs['candidate'])
 def test_invalid_variants(self):
  for role in self.proofs:
   for key,value in [('passed',1),('at',self.now+1),('at',self.now-601),('checkpoint','other'),('sourceSHA','other'),('validationId','d'*32),('registrySha256','bad'),('incumbent',{}),('pid',42),('buildFingerprint','bad')]:
    with self.subTest(role=role,key=key,value=value):
     old=copy.deepcopy(self.proofs);self.proofs[role][key]=value
     if role=='rollback':self.pin()
     self.deny();self.proofs=old
 def test_catalog_binding(self):
  for role in self.proofs:
   for key,val in [('authenticatedMcpSmoke',False),('advertisedToolCount',4),('advertisedCatalogSha256','bad')]:
    old=copy.deepcopy(self.proofs);self.proofs[role][key]=val
    if role=='rollback':self.pin()
    self.deny();self.proofs=old
  for result in [{'tools':[{'name':n} for n in self.names]+[{'name':self.names[0]}]}, {'nextCursor':'more','tools':[{'name':n} for n in self.names]}, {'tools':[{'name':'missing'}]}]:
   with self.assertRaises(RuntimeError):G['catalog_names'](result)
  with self.assertRaises(RuntimeError):G['catalog_witness'](self.names+['write.extra'],self.names)
 def test_mixed_publication(self):
  self.proofs['rollback']['pid']=55;self.deny()
 def test_pid_reuse(self):
  self.inc['processIdentity']['startTicks']='43';self.deny()
 def test_pair_bridge(self):
  self.reg.update(browsingPair={'pair':1},browsingRuntimePlan={'plan':1},guardedRollback={'sourceSHA':'d'*40},maintenanceBootstrap={'boot':'x'})
  for role,proof in self.proofs.items():
   proof.update({k:self.reg[k] for k in ('browsingPair','browsingRuntimePlan','guardedRollback','maintenanceBootstrap')})
   proof.update(registrySha256=G['proof_digest'](self.reg),runtimeSHA=self.reg['candidate'] if role=='candidate' else 'd'*40)
  self.pin();self.verify()
  self.proofs['rollback']['runtimeSHA']=self.reg['rollback'];self.pin();self.deny()
 def test_native_identity(self):
  if not Path('/proc/sys/kernel/random/boot_id').is_file():
   with self.assertRaises(OSError):G['process_identity'](os.getpid())
   self.skipTest('Native boot identity inaccessible in service proc namespace; production denial preserved')
  first=G['process_identity'](os.getpid());self.assertEqual(first,G['process_identity'](os.getpid()))
 def test_process_identity_drift(self):
  actual=Path.read_text;boot='a'*8+'-'+'b'*4+'-'+'c'*4+'-'+'d'*4+'-'+'e'*12
  def fake(path,*args,**kw):
   if str(path)=='/proc/sys/kernel/random/boot_id':return boot
   if str(path)==f'/proc/{os.getpid()}/stat':return actual(path,*args,**kw)
   raise AssertionError(str(path))
  with patch.object(Path,'read_text',fake):
   one=G['process_identity'](os.getpid());self.assertEqual(one['bootId'],boot)
  counter=[]
  def drift(path,*args,**kw):
   if str(path)=='/proc/sys/kernel/random/boot_id':
    counter.append(True);return boot if len(counter)==1 else 'f'+boot[1:]
   return fake(path,*args,**kw)
  with patch.object(Path,'read_text',drift):
   with self.assertRaisesRegex(RuntimeError,'INCUMBENT_PROCESS_DRIFT'):G['process_identity'](os.getpid())
 def test_actual_admission_rechecks(self):
  calls=[]
  def record(role):
   calls.append(role);return copy.deepcopy(self.proofs[role])
  dep={'release':lambda reg,k:Path('/fixture')/reg[k],'verify':lambda tree:self.m['candidate' if tree.name==self.reg['candidate'] else 'rollback']}
  gates={**G,'sandbox_record':record,'expected_catalog':lambda _:self.names}
  with patch.dict(P['admit_sandbox'].__globals__,attest_incumbent=lambda *_:self.inc):
   self.assertEqual(P['admit_sandbox'](self.reg,dep,gates),self.proofs['candidate'])
   self.assertEqual(calls,['candidate','rollback','candidate','rollback'])
   def changed(role):
    item=record(role)
    if len(calls)>6:item['pid']=99
    return item
   with self.assertRaisesRegex(RuntimeError,'SANDBOX_ADMISSION_DRIFT'):P['admit_sandbox'](self.reg,dep,{**gates,'sandbox_record':changed})
 def test_nonroot_custody(self):
  with tempfile.TemporaryDirectory() as td:
   base=Path(td);(base/'sandbox-result.json').write_text('{}')
   with patch.dict(G['sandbox_record'].__globals__,B=base):
    if os.geteuid()!=0:
     with self.assertRaisesRegex(RuntimeError,'SANDBOX_ROOT_CUSTODY'):G['sandbox_record']('candidate')
 def test_dispatch_source_order(self):
  source=(ROOT/'browsing-pair-root-session.py').read_text()
  pos=source.index('prep[\'admit_sandbox\'](reg,deploy,gates)')
  recovery=source.index("authority['admit_recovery'](session,b,state)")
  self.assertLess(recovery,source.index("return cut['recover']",recovery))
  self.assertLess(source.index("return cut['recover']",recovery),pos)
  self.assertLess(pos,source.index("authority['admit_forward']",pos))
  self.assertLess(source.index("authority['admit_forward']",pos),source.index("return cut['apply']",pos))
  self.assertIn('activation_admission=admit',source)
  self.assertIn('PRESERVATION_CUTOVER_ENABLED = False',(ROOT/'deploy.py').read_text())
if __name__=='__main__':unittest.main()
