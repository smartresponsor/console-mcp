"""Isolated managed activation tests; no host policy or service effects."""
import copy,fcntl,hashlib,json,os,runpy,tempfile,time,unittest
from pathlib import Path
from unittest.mock import Mock,patch
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
C=runpy.run_path(str(D/'release-policy-cas.py'))
B=runpy.run_path(str(D/'release-broker.py'))
A=runpy.run_path(str(D/'browsing-pair-activation-admission.py'))
def pin(v):return hashlib.sha256(json.dumps(v,sort_keys=True,separators=(',',':')).encode()).hexdigest()
class Transition(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='m8-managed-activation-',dir='/tmp')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.root.chmod(0o700)
        self.policy=self.root/'broker-policy.json';self.lock=self.root/'broker.lock';self.controller=self.root/'lock'
        for p in (self.lock,self.controller):p.touch(mode=0o600);p.chmod(0o600)
        self.tx='e'*32;self.sha='a'*40;self.owner='fixture';self.ticket='d'*64;self.now=100
        self.old=dict(schemaVersion=1,authorizedSha=self.sha,sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',enabledOperations=['validate'],authorizedTransactionId=self.tx,authorizationLease=dict(owner=self.owner,expiresAt=180),ownerLifecycle=dict(schemaVersion=1,state='held',action='advance_validate',owner=self.owner,previousGeneration='b'*64,transitionId='c'*32,attestationSha256='d'*64))
        self.raw=json.dumps(self.old).encode();self.policy.write_bytes(self.raw);self.policy.chmod(0o600)
        self.generation=hashlib.sha256(self.raw).hexdigest()
        self.record=dict(schemaVersion=1,owner=self.owner,policyGeneration=self.generation,transactionId=self.tx,sha=self.sha,phase='validated',activationAdmissionSha256=self.ticket,activationAdmissionExpiresAt=160,activationAuthorized=False)
    def witness(self,*args):
        self.assertEqual(args,(self.generation,self.owner,self.tx))
        for p in (self.lock,self.controller):
            with p.open('rb') as f:
                with self.assertRaises(BlockingIOError):fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        return self.record
    def advance(self,**kw):
        return C['_advance_owner_activate'](self.policy,self.lock,self.controller,kw.get('generation',self.generation),kw.get('owner',self.owner),kw.get('tx',self.tx),kw.get('witness_pin',pin(self.record)),kw.get('ticket',self.ticket),kw.get('expiry',160),self.witness,trusted_uid=os.geteuid(),now=kw.get('now',self.now))
    def test_success_caps_lease_and_scope(self):
        r=self.advance();self.assertEqual(r['expiresAt'],160)
        p=json.loads(self.policy.read_bytes())
        self.assertEqual(p['enabledOperations'],['activate']);self.assertEqual(p['authorizedTransactionId'],self.tx)
        self.assertEqual(p['activationAdmissionSha256'],self.ticket)
        self.assertEqual(p['ownerLifecycle']['action'],'advance_activate')
        self.assertEqual(p['authorizedSha'],self.sha)
        with self.assertRaisesRegex(C['PolicyConflict'],'GENERATION_CONFLICT'):self.advance()
        with self.assertRaisesRegex(C['PolicyConflict'],'ACTIVATION_RENEWAL_DENIED'):
            C['_check_owner_transition'](p,p,self.owner,'renew',110)
    def test_denies_wrong_witness_and_ticket(self):
        with self.assertRaisesRegex(C['PolicyConflict'],'ACTIVATION_WITNESS_DRIFT'):self.advance(witness_pin='0'*64)
        with self.assertRaisesRegex(RuntimeError,'ACTIVATION_WITNESS_INVALID'):self.advance(ticket='0'*64)
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_denies_wrong_transaction_and_expiry(self):
        with self.assertRaisesRegex(C['PolicyConflict'],'TRANSACTION_MISMATCH'):self.advance(tx='f'*32)
        with self.assertRaisesRegex(C['PolicyConflict'],'ACTIVATION_SCOPE_CHANGED'):self.advance(now=161)
        with self.assertRaisesRegex(C['PolicyConflict'],'LEASE_EXPIRED'):self.advance(now=181,expiry=200)
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_ticket_cannot_outlive_existing_owner(self):
        self.record['activationAdmissionExpiresAt']=181
        with self.assertRaisesRegex(C['PolicyConflict'],'ACTIVATION_SCOPE_CHANGED'):
            self.advance(expiry=181)
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_denies_lock_contention(self):
        with self.controller.open('rb') as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaisesRegex(C['PolicyConflict'],'CONTROLLER_BUSY'):self.advance()
        self.assertEqual(self.policy.read_bytes(),self.raw)
    def test_denies_prepare_jump_and_wrong_owner(self):
        desired=dict(self.old,enabledOperations=['activate'],activationAdmissionSha256=self.ticket,activationAdmissionExpiresAt=160)
        with self.assertRaisesRegex(C['PolicyConflict'],'ACTIVATION_SCOPE_CHANGED'):
            C['_check_owner_transition'](dict(self.old,enabledOperations=['prepare']),desired,self.owner,'advance_activate',100)
        with self.assertRaisesRegex(C['PolicyConflict'],'OWNER_MISMATCH'):C['_check_owner_transition'](self.old,desired,'other','advance_activate',100)
    def test_broker_exact_phase_and_ticket(self):
        p=dict(self.old,enabledOperations=['activate'],activationAdmissionSha256=self.ticket,activationAdmissionExpiresAt=160,authorizationLease=dict(owner=self.owner,expiresAt=160),ownerLifecycle=dict(self.old['ownerLifecycle'],action='advance_activate'))
        with patch('time.time',return_value=100):
            f=B['managed_phase_failure'];self.assertIsNone(f(p,'activate',self.tx))
            self.assertEqual(f(p,'activate','f'*32),'RELEASE_TRANSACTION_PHASE_PIN_MISMATCH')
            self.assertEqual(f(dict(p,activationAdmissionSha256='bad'),'activate',self.tx),'RELEASE_TRANSACTION_ACTIVATION_TICKET_INVALID')
            self.assertEqual(f(dict(p,activationAdmissionExpiresAt=99),'activate',self.tx),'RELEASE_TRANSACTION_ACTIVATION_TICKET_INVALID')
            self.assertEqual(f(dict(p,authorizationLease=dict(owner=self.owner,expiresAt=159)),'activate',self.tx),'RELEASE_TRANSACTION_ACTIVATION_TICKET_INVALID')
            self.assertEqual(f(dict(p,ownerLifecycle=self.old['ownerLifecycle']),'activate',self.tx),'RELEASE_TRANSACTION_MANAGED_PHASE_NOT_ADMITTED')
            self.assertEqual(f(dict(p,enabledOperations=['rollback']),'rollback',self.tx),'RELEASE_TRANSACTION_MANAGED_PHASE_NOT_ADMITTED')
        run=Mock(return_value={'ok':True});fn=B['execute_operation']
        with patch.dict(fn.__globals__,registry_status=lambda:{'registry':{'sourceSHA':self.sha}},run=run):
            self.assertFalse(fn('activate',self.sha,p,expected_binding={})['ok']);run.assert_not_called()
            self.assertFalse(fn('rollback',self.sha,p,expected_binding={'browsingPair':{},'pairedJournalBinding':{},'registrySha256':'a'*64})['ok']);run.assert_not_called()
            self.assertTrue(fn('activate',self.sha,p,expected_binding={'browsingPair':{},'pairedJournalBinding':{},'registrySha256':'a'*64})['ok'])
            run.assert_called_once_with('deploy',['apply','--registry-sha256','a'*64,'--activation-admission-sha256',self.ticket])
class Canonical(unittest.TestCase):
    def setUp(self):
        def git(s,c):return dict(signed=s,canonical=c,tree='7'*40,parents=['8'*40,s],pr=1,signedObjectSha256='9'*64,canonicalObjectSha256='a'*64)
        self.doc=dict(schemaVersion=1,kind='canonical-pair-derivation',console=git('e'*40,'a'*40),browsing=git('f'*40,'b'*40),originalConsoleManifestSha256='b'*64,originalBrowsingManifestSha256='c'*64,consoleManifestSha256='1'*64,browsingManifestSha256='2'*64,consolePayloadSha256='d'*64,browsingPayloadSha256='e'*64,buildFingerprint='f'*16,recompiled=False,activationEligible=False,productionChanged=False,rootCanonicalBindingSha256='1'*64,pairedSealReceiptSha256='2'*64)
    def test_exact_worker_extension(self):
        f=A['decode_derivation'];raw=A['canonical']
        self.assertEqual(f(raw(self.doc)),self.doc)
        newer=dict(self.doc,workerSource='console',workerSha256='3'*64)
        self.assertEqual(f(raw(newer)),newer)
        for q in (dict(self.doc,workerSource='console'),dict(newer,workerSource='browsing'),dict(newer,workerSha256='bad'),dict(newer,extra=True)):
            with self.assertRaises(ValueError):f(raw(q))
        q=copy.deepcopy(newer);q['console']['canonical']=q['console']['signed']
        with self.assertRaisesRegex(ValueError,'ADMISSION_GIT_BINDING_SHA'):f(raw(q))
    def test_broker_pin_mismatch_no_bind(self):
        session=Mock();fn=A['admit_forward']
        with patch.dict(fn.__globals__,read_basis=lambda *a,**kw:(b'actual',{},{})):
            with self.assertRaisesRegex(ValueError,'ADMISSION_BROKER_TICKET_PIN'):
                fn(session,{}, {},100,expected_admission_sha256='0'*64)
        session.bind_activation.assert_not_called()
class Witness(unittest.TestCase):
    def setUp(self):
        # Use the existing state-machine fixture for the actual admission
        # documents. Native sandbox observations are stubbed; no live I/O.
        import ast
        F=runpy.run_path(str(D.parents[2]/'tool/browsing-pair-activation-admission-regression.py'))
        self.f=F['Fixture']('test_exact_guarded_forward')
        self.f.setUp();self.addCleanup(self.f.doCleanups)
        f=self.f;f.bind_console_worker()
        names=next(ast.literal_eval(x.value) for x in ast.parse((D/'prepare.py').read_text()).body
                   if isinstance(x,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='OPERATORS' for t in x.targets))
        self.members={n:b'# fixture operator\n' for n in names}
        self.members['browsing-pair-root-session.py']=(D/'browsing-pair-root-session.py').read_bytes()
        self.members['browsing-pair-activation-admission.py']=(D/'browsing-pair-activation-admission.py').read_bytes()
        self.members['deploy.py']=b'def apply(reg,*,lock=None,expected_admission_sha256=None): raise AssertionError("effect")\n'
        self.members['prepare.py']=('OPERATORS='+repr(names)+'\ndef admit_sandbox(reg,deploy,gates): return '+repr(f.sandbox)+'\n').encode()
        f.reg['operatorHashes']={n:hashlib.sha256(v).hexdigest() for n,v in self.members.items()}
        f.b=F['C']['binding'](f.reg);f.registry=F['raw'](f.reg);f.put('registry.json',f.registry)
        f.ticket.update(registrySha256=F['h'](f.registry),bindingSha256=F['C']['pin'](f.b),
                        controllerInventorySha256=F['h'](F['raw'](f.reg['operatorHashes'])))
        f.put(f.ticketname,F['raw'](f.ticket));f.put('transaction.json',b'{"phase":"committed"}')
        self.txid='e'*32;self.sha=f.reg['candidate'];self.owner='fixture';self.gen='1'*64
        self.cfg=B['PolicySnapshot'](dict(schemaVersion=1,authorizedSha=self.sha,sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',enabledOperations=['validate'],authorizedTransactionId=self.txid,authorizationLease=dict(owner=self.owner,expiresAt=f.now+200),ownerLifecycle=dict(state='held',owner=self.owner,action='advance_validate')),self.gen)
        self.auth=B['leased_phase_authority'](self.cfg,'validate',self.sha);self.completion={'fixture':'same incumbent and checkpoint'}
        ev=dict(ok=True,exitCode=0,status='RELEASE_CONTROLLER_COMPLETED',dispatchAttempted=True,authorizationReviewRequired=False,automaticRetryAllowed=False)
        self.tx=dict(transactionId=self.txid,sha=self.sha,state='validated',operation='validate',releaseOwner={k:self.auth[k] for k in ('owner','sourcePathSha256','sha')},phaseAuthority=self.auth,evidence={'prepare':dict(ev),'validate':dict(ev,phaseAuthority=self.auth,output=json.dumps(dict(validated=True,sourceSHA=self.sha,productionRestarted=False)))},prepareCompletion=self.completion,deploymentBinding=dict(registrySha256=F['h'](f.registry),operatorHashes=f.reg['operatorHashes'],pairedJournalBinding=f.b))
        self.read=Mock(side_effect=lambda p,limit=0:self.members[p.name] if p.name in self.members else p.read_bytes())
        fn=B['owner_activate_witness']
        self.ctx=patch.dict(fn.__globals__,BASE=f.root,policy=lambda:self.cfg,read_transaction=lambda _:dict(ok=True,transaction=self.tx),prepare_evidence_matches=lambda *a:True,sealed_candidate=Mock(),_prepare_completion_observation=lambda _:self.completion,stable_member=self.read)
        self.ctx.start();self.addCleanup(self.ctx.stop)
    def observe(self):return B['owner_activate_witness'](self.gen,self.owner,self.txid)
    def test_exact_witness_and_no_effect(self):
        r=self.observe()
        self.assertEqual(r,self.observe())
        self.assertEqual(r['activationAdmissionSha256'],hashlib.sha256((self.f.root/self.f.ticketname).read_bytes()).hexdigest())
        self.assertEqual(r['activationAdmissionExpiresAt'],self.f.ticket['expiresAt'])
        self.assertIs(r['activationAuthorized'],False)
        self.assertEqual(self.tx['state'],'validated')
        self.assertEqual((self.f.root/'transaction.json').read_bytes(),b'{"phase":"committed"}')
    def test_operator_pin_drift(self):
        self.members['deploy.py']+=b'# drift\n'
        with self.assertRaisesRegex(RuntimeError,'OPERATOR_PIN'):self.observe()
    def test_wrong_transaction_evidence(self):
        self.tx['evidence']['validate']['ok']=False
        with self.assertRaisesRegex(RuntimeError,'VALIDATION_UNPROVEN'):self.observe()
    def test_missing_independent_ticket(self):
        (self.f.root/self.f.ticketname).unlink()
        with self.assertRaises(FileNotFoundError):self.observe()
if __name__=='__main__':unittest.main(verbosity=2)
