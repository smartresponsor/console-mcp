#!/usr/bin/python3
# Real worker functions with only fixture-controlled filesystem/controller effects.
import ast, pathlib, tempfile, types, threading, fcntl, time, subprocess, copy, unittest
from unittest.mock import patch
SOURCE=pathlib.Path(__file__).with_name('release-broker.py')
NAMES={'PolicySnapshot','authorization_lease_failure','dispatch_policy_failure','worker','transaction_worker'}
class Tests(unittest.TestCase):
 def run_worker(self,mode,scenario):
  import math,re
  code=ast.parse(SOURCE.read_text())
  ns=dict(math=math,re=re,fcntl=fcntl,time=time,subprocess=subprocess,PREMERGE_OPERATION='premerge-accept')
  exec(compile(ast.Module(body=[n for n in code.body if isinstance(n,(ast.FunctionDef,ast.ClassDef)) and n.name in NAMES],type_ignores=[]),str(SOURCE),'exec'),ns)
  sha='a'*40;op='activate' if mode=='v2' else 'prepare'
  old=ns['PolicySnapshot']({'schemaVersion':1,'authorizedSha':sha,'enabledOperations':[op],'authorizationLease':{'owner':'fixture','expiresAt':time.time()+120}},'b'*64)
  fresh=ns['PolicySnapshot'](copy.deepcopy(dict(old)),old.generation)
  if scenario=='generation':fresh.generation='c'*64
  if scenario=='expired':
   old['authorizationLease']['expiresAt']=1;fresh['authorizationLease']['expiresAt']=1
  if scenario=='disabled':fresh['enabledOperations']=[]
  if scenario=='sha':fresh['authorizedSha']='c'*40
  if scenario=='missing':fresh=copy.deepcopy(dict(old))
  if scenario=='premerge':op='premerge-accept'
  tx={'state':op+'_running','operation':op,'sha':sha,'deploymentBinding':{'pairedJournalBinding':{},'browsingPair':{}},'evidence':{}}
  if scenario=='wrong_state':tx['state']='validated'
  records=[];calls=[];classify=[]
  def controller(*a,**kw):
   calls.append(a[0]);return {'ok':True,'status':'FIXTURE_EFFECT'}
  def paired(expected,sha,result):
   classify.append(True);return dict(result,pairedDisposition='activated')
  with tempfile.TemporaryDirectory() as td:
   lock=threading.Lock();lock.acquire()
   ns.update(LOCK=pathlib.Path(td)/'lock',BUSY=lock,policy=lambda:fresh,record=lambda _id,d:records.append(copy.deepcopy(d)),read_transaction=lambda _: {'ok':True,'transaction':copy.deepcopy(tx)},write_transaction=lambda _id,d:records.append(copy.deepcopy(d)),transaction_generation_matches=lambda *_:True,deployment_binding=lambda _: {},execute_operation=controller,classify_paired_result=paired)
   if scenario=='unreadable':
    def fail():raise OSError('fixture')
    ns['policy']=fail
   if mode=='v2':ns['transaction_worker']('d'*32,op,sha,old)
   else:ns['worker']('d'*32,op,sha,old)
   self.assertFalse(lock.locked());self.assertTrue(records)
  last=records[-1];result=last.get('result') or last.get('evidence',{}).get(op,{})
  if scenario=='ok' or scenario=='premerge':
   self.assertEqual(calls,[op]);self.assertEqual(last['state'],'activated' if mode=='v2' else 'succeeded');self.assertEqual(bool(classify),mode=='v2')
  else:
   self.assertEqual(calls,[]);self.assertEqual(classify,[])
   if scenario=='wrong_state':self.assertEqual(last['state'],'review_required')
   else:self.assertEqual(result.get('status'),'RELEASE_DISPATCH_AUTHORIZATION_UNVERIFIED' if scenario=='unreadable' else 'RELEASE_DISPATCH_POLICY_SUPERSEDED' if scenario in ('generation','disabled','sha','missing') else 'RELEASE_POLICY_LEASE_EXPIRED')
 def test_v1(self):
  for s in ('ok','generation','expired','disabled','sha','missing','unreadable','premerge'):
   with self.subTest(s=s):self.run_worker('v1',s)
 def test_v2(self):
  for s in ('ok','generation','expired','disabled','sha','missing','unreadable','wrong_state'):
   with self.subTest(s=s):self.run_worker('v2',s)
if __name__=='__main__':unittest.main()
