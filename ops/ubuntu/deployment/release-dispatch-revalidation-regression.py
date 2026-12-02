#!/usr/bin/python3
# Real worker functions with only fixture-controlled filesystem/controller effects.
import ast, pathlib, tempfile, types, threading, fcntl, time, subprocess, copy, unittest, hashlib
from unittest.mock import patch
SOURCE=pathlib.Path(__file__).with_name('release-broker.py')
NAMES={'PolicySnapshot','authorization_lease_failure','dispatch_policy_failure','observe_post_dispatch_authorization','attach_post_dispatch_authorization','leased_phase_authority','managed_phase_failure','transaction_owner_failure','worker','transaction_worker'}
class Tests(unittest.TestCase):
 def run_worker(self,mode,scenario):
  import math,re
  code=ast.parse(SOURCE.read_text())
  ns=dict(math=math,re=re,fcntl=fcntl,time=time,subprocess=subprocess,Path=pathlib.Path,hashlib=hashlib,PREMERGE_OPERATION='premerge-accept')
  exec(compile(ast.Module(body=[n for n in code.body if isinstance(n,(ast.FunctionDef,ast.ClassDef)) and n.name in NAMES],type_ignores=[]),str(SOURCE),'exec'),ns)
  sha='a'*40;op='activate' if mode=='v2' else 'prepare'
  old=ns['PolicySnapshot']({'schemaVersion':1,'authorizedSha':sha,'enabledOperations':[op],'sourcePath':'/home/alex/smartresponse/mcp/.worktrees/fixture','authorizationLease':{'owner':'fixture','expiresAt':time.time()+120}},'b'*64)
  fresh=ns['PolicySnapshot'](copy.deepcopy(dict(old)),old.generation)
  if scenario=='generation':fresh.generation='c'*64
  if scenario=='expired':
   old['authorizationLease']['expiresAt']=1;fresh['authorizationLease']['expiresAt']=1
  if scenario=='disabled':fresh['enabledOperations']=[]
  if scenario=='sha':fresh['authorizedSha']='c'*40
  if scenario=='missing':fresh=copy.deepcopy(dict(old))
  if scenario=='premerge':op='premerge-accept'
  tx={'state':op+'_running','operation':op,'sha':sha,'deploymentBinding':{'pairedJournalBinding':{},'browsingPair':{}},'evidence':{}}
  if mode=='v2' and scenario!='expired':
   authority=ns['leased_phase_authority'](old,op,sha)
   tx.update(releaseOwner={k:authority[k] for k in ('owner','sourcePathSha256','sha')},phaseAuthority=authority)
   if scenario=='phase_tampered':tx['phaseAuthority']['policyGeneration']='d'*64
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
   else:self.assertEqual(result.get('status'),'RELEASE_DISPATCH_AUTHORIZATION_UNVERIFIED' if scenario=='unreadable' else 'RELEASE_DISPATCH_POLICY_SUPERSEDED' if scenario in ('generation','disabled','sha','missing') else 'RELEASE_TRANSACTION_PHASE_AUTHORITY_CHANGED' if scenario=='phase_tampered' else 'RELEASE_POLICY_LEASE_EXPIRED')
 def test_v1(self):
  for s in ('ok','generation','expired','disabled','sha','missing','unreadable','premerge'):
   with self.subTest(s=s):self.run_worker('v1',s)
 def test_v2(self):
  for s in ('ok','generation','expired','disabled','sha','missing','unreadable','wrong_state','phase_tampered'):
   with self.subTest(s=s):self.run_worker('v2',s)
 def test_post_dispatch_lifecycle(self):
  import math,re
  code=ast.parse(SOURCE.read_text())
  for mode in ('v1','v2'):
   for scenario in ('unchanged','renewed','expired','revoked','owner_changed','scope_changed','unreadable','controller_error','paired_rollback','paired_uncertain','unpaired'):
    if mode=='v1' and scenario in ('paired_rollback','paired_uncertain','unpaired'):continue
    with self.subTest(mode=mode,scenario=scenario):
     ns=dict(math=math,re=re,fcntl=fcntl,time=time,subprocess=subprocess,Path=pathlib.Path,hashlib=hashlib,PREMERGE_OPERATION='premerge-accept')
     exec(compile(ast.Module(body=[n for n in code.body if isinstance(n,(ast.FunctionDef,ast.ClassDef)) and n.name in NAMES],type_ignores=[]),str(SOURCE),'exec'),ns)
     sha='a'*40;op='activate' if mode=='v2' else 'prepare'
     old=ns['PolicySnapshot']({'schemaVersion':1,'authorizedSha':sha,'enabledOperations':[op],'sourcePath':'/home/alex/smartresponse/mcp/.worktrees/fixture','authorizationLease':{'owner':'fixture','expiresAt':time.time()+120}},'b'*64)
     latest=ns['PolicySnapshot'](copy.deepcopy(dict(old)),old.generation)
     if scenario!='unchanged' and scenario!='controller_error':latest.generation='c'*64
     if scenario=='renewed':latest['authorizationLease']['expiresAt']+=120
     elif scenario=='expired':latest['authorizationLease']['expiresAt']=1
     elif scenario=='owner_changed':latest['authorizationLease']['owner']='other'
     elif scenario=='scope_changed':latest['sourcePath']='/fixture/other';latest['authorizationLease']['expiresAt']+=120
     elif scenario not in ('unchanged','unreadable','controller_error'):latest['enabledOperations']=[]
     reads=[];effects=[];records=[]
     def policy():
      reads.append(True)
      if len(reads)==1:return old
      if scenario=='unreadable':raise OSError('fixture policy unavailable')
      return latest
     def controller(*args,**kwargs):
      effects.append(True)
      if scenario=='controller_error':raise RuntimeError('fixture controller exception')
      return {'ok':True,'status':'FIXTURE_CONTROLLER_COMPLETED','exitCode':0}
     def paired(expected,sha,result):
      if scenario=='paired_rollback':return dict(result,ok=False,status='RELEASE_ACTIVATION_ROLLED_BACK',pairedDisposition='rolled_back',journalPhase='rolled_back')
      if scenario=='paired_uncertain' or scenario=='controller_error':return dict(result,ok=False,status='RELEASE_PAIRED_RESULT_UNVERIFIED',pairedDisposition='review_required')
      return dict(result,ok=True,status='RELEASE_PAIRED_ACTIVATION_COMMITTED',pairedDisposition='activated',journalPhase='committed')
     binding={} if scenario=='unpaired' else {'pairedJournalBinding':{},'browsingPair':{}}
     tx={'state':op+'_running','operation':op,'sha':sha,'deploymentBinding':binding,'evidence':{}}
     if mode=='v2':
      authority=ns['leased_phase_authority'](old,op,sha)
      tx.update(releaseOwner={k:authority[k] for k in ('owner','sourcePathSha256','sha')},phaseAuthority=authority)
     with tempfile.TemporaryDirectory() as td:
      lock=threading.Lock();lock.acquire()
      ns.update(LOCK=pathlib.Path(td)/'lock',BUSY=lock,policy=policy,record=lambda _id,d:records.append(copy.deepcopy(d)),read_transaction=lambda _: {'ok':True,'transaction':copy.deepcopy(tx)},write_transaction=lambda _id,d:records.append(copy.deepcopy(d)),transaction_generation_matches=lambda *_:True,deployment_binding=lambda _: {},execute_operation=controller,classify_paired_result=paired)
      if mode=='v2':ns['transaction_worker']('d'*32,op,sha,old)
      else:ns['worker']('d'*32,op,sha,old)
      self.assertFalse(lock.locked())
     self.assertEqual(len(effects),1);self.assertEqual(len(reads),2)
     last=records[-1];result=last['evidence'][op] if mode=='v2' else last['result']
     status={'unchanged':'unchanged','controller_error':'unchanged','renewed':'same_owner_renewal_observed','expired':'lease_expired','unreadable':'unverified'}.get(scenario,'policy_changed')
     observed=result['authorizationAfterDispatch']
     self.assertEqual(observed['status'],status)
     self.assertIs(observed['continuousAuthorizationVerified'],False)
     self.assertIs(result['automaticRetryAllowed'],False)
     self.assertIs(result['dispatchAttempted'],True)
     self.assertEqual(result['authorizationReviewRequired'],status!='unchanged')
     if mode=='v2':
      expected='rolled_back' if scenario=='paired_rollback' else 'review_required' if scenario in ('paired_uncertain','controller_error','unpaired') else 'activated'
      self.assertEqual(last['state'],expected)
      if expected=='activated':self.assertEqual(result['status'],'RELEASE_PAIRED_ACTIVATION_COMMITTED')
      if expected=='rolled_back':self.assertEqual(result['status'],'RELEASE_ACTIVATION_ROLLED_BACK')
     else:
      self.assertEqual(last['state'],'failed' if scenario=='controller_error' else 'succeeded' if scenario=='unchanged' else 'review_required')
      self.assertEqual(result['status'],'RELEASE_CONTROLLER_EXCEPTION' if scenario=='controller_error' else 'FIXTURE_CONTROLLER_COMPLETED')

if __name__=='__main__':unittest.main()
