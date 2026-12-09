"""Terminal successor acquire evidence tests; no privileged I/O."""
import copy,fcntl,hashlib,json,os,runpy,tempfile,time,types,unittest
from pathlib import Path
from unittest.mock import patch,Mock
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
O=runpy.run_path(str(D/'release-owner-provision.py'));C=runpy.run_path(str(D/'release-policy-cas.py'))
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':')).encode()
def h(v):return hashlib.sha256(v).hexdigest()
def pin(v):return h(raw(v))
class Fixture(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.root=Path(t.name);self.root.chmod(0o700)
        self.tx='a'*32;self.owner='next-owner';self.oldowner='old-owner';self.sha='b'*40;self.candidate='c'*40;self.bridge='d'*40
        self.proof=dict(bridgeSHA=self.bridge,sealingOnly=True,activationEligible=False)
        self.base=dict(runtime=dict(runtime=dict(activeState='active',loadedRelease=self.bridge,pid='12'),transactionPhase='rolled_back'),protectedState={'registry.json':'1'*64,'transaction.json':'2'*64},processIdentity=dict(bootId='boot',startTicks='10',pid='12'))
        self.old=dict(schemaVersion=1,authorizedSha=self.sha,sourcePath='/home/alex/smartresponse/mcp/.worktrees/old',enabledOperations=['activate'],authorizedTransactionId=self.tx,activationAdmissionSha256='3'*64,activationAdmissionExpiresAt=10,authorizationLease=dict(owner=self.oldowner,expiresAt=10),ownerLifecycle=dict(schemaVersion=1,state='held',action='advance_activate',owner=self.oldowner,previousGeneration='4'*64,transitionId='e'*32,attestationSha256='5'*64))
        k='transactions/'+self.tx+'.json';self.other='runs/'+'f'*32+'.json'
        self.inventory=dict(pins={k:'6'*64,self.other:'7'*64},unresolved=[k,self.other])
        self.w=dict(schemaVersion=1,kind='terminal-rollback-owner-retirement',phase='rolled_back',owner=self.oldowner,policyGeneration=pin(self.old),transactionId=self.tx,sha=self.sha,transactionSha256='6'*64,activationAdmissionSha256='3'*64,baseline=self.base,terminalGuardedRollback=self.proof,receiptInventorySha256=pin(self.inventory),unresolvedReceiptCount=2,activationEligible=False,automaticRetryAllowed=False)
        marker=dict(schemaVersion=1,state='released',action='release',owner=self.oldowner,previousGeneration=pin(self.old),transitionId='b'*32,attestationSha256=pin(self.w))
        class Policy(dict):pass
        self.config=Policy(self.old,enabledOperations=[],ownerLifecycle=marker);self.config.pop('authorizationLease');self.config.generation=pin(self.config)
        self.obs=dict(terminalGuardedRollback=self.proof,brokerPolicySha256=self.config.generation,registrySha256='1'*64,transactionSha256='2'*64,loadedRelease=self.bridge,processIdentity=self.base['processIdentity'])
        self.desired=dict(schemaVersion=1,authorizedSha=self.candidate,sourcePath='/home/alex/smartresponse/mcp/.worktrees/new',enabledOperations=['prepare'])
        self.review=dict(schemaVersion=1,purpose='retain_historical_receipts_without_replay',receiptInventorySha256=pin(self.inventory),reviewer='fixture',reviewedAt=100,decisions={self.other:dict(receiptSha256='7'*64,decision='retain_without_replay',rationale='Fixture independent review evidence for historical receipt.',evidenceSha256=['8'*64])})
        self.put('owner-retirement-policy-'+pin(self.old)+'.json',raw(self.old));self.put('owner-retirement-witness-'+pin(self.w)+'.json',raw(self.w))
        self.broker=types.SimpleNamespace(exact_json=json.loads,terminal_receipt_inventory=lambda:copy.deepcopy(self.inventory))
        self.cas=types.SimpleNamespace(**C);self.fd=os.open(self.root,os.O_RDONLY|os.O_DIRECTORY);self.addCleanup(os.close,self.fd)
    def put(self,n,b):p=self.root/n;p.write_bytes(b);p.chmod(0o600)
    def proof_read(self,**kw):
        fn=O['retired_terminal_proof']
        def member(cas,fd,name,expected):
            b=(self.root/name).read_bytes()
            if h(b)!=expected:raise RuntimeError('FIXTURE_PIN_DRIFT')
            return b
        with patch.dict(fn.__globals__,pinned_private=member):
            return fn(self.cas,self.broker,self.fd,kw.get('config',self.config),kw.get('obs',self.obs),self.base,self.tx,kw.get('review',self.review),kw.get('desired',self.desired))
    def test_exact_retirement_and_history(self):
        got=self.proof_read();self.assertEqual(got['retirementWitnessSha256'],pin(self.w));self.assertFalse(got['automaticRetryAllowed'])
    def test_history_missing_and_changed_receipt_denied(self):
        review=copy.deepcopy(self.review);review['decisions']={}
        with self.assertRaisesRegex(RuntimeError,'HISTORY_SCOPE'):self.proof_read(review=review)
        self.inventory['pins'][self.other]='9'*64
        with self.assertRaisesRegex(RuntimeError,'HISTORY_REVIEW'):self.proof_read()
    def test_no_replay_or_old_candidate(self):
        review=copy.deepcopy(self.review);review['decisions'][self.other]['decision']='replay'
        with self.assertRaisesRegex(RuntimeError,'HISTORY_DECISION'):self.proof_read(review=review)
        with self.assertRaisesRegex(RuntimeError,'INCUMBENT_DRIFT'):self.proof_read(desired=dict(self.desired,authorizedSha=self.sha))
    def test_live_predecessor_drift(self):
        with self.assertRaisesRegex(RuntimeError,'RELEASE_PROOF_DRIFT'):self.proof_read(obs=dict(self.obs,terminalGuardedRollback=dict(self.proof,bridgeSHA='9'*40)))
    def test_successor_still_requires_independent_m7(self):
        f=O['successor_witness'];o=types.SimpleNamespace(seal_snapshot=lambda lock:dict(self.obs,brokerSha256='a'*64))
        b=types.SimpleNamespace(policy=lambda:self.config,premerge_production_snapshot=lambda:self.base)
        req=dict(schemaVersion=2,operators={'release-broker.py':'a'*64},terminalHistory=self.review,desiredPolicy=self.desired,leaseSeconds=60)
        m7=Mock(side_effect=RuntimeError('INDEPENDENT_M7_REQUIRED'))
        with patch.dict(f.__globals__,retired_terminal_proof=lambda *a:{},m7_retired_admission=m7):
            with self.assertRaisesRegex(RuntimeError,'LOCK_REQUIRED'):f(None,b,o,None,self.config.generation,self.owner,self.tx,req,'a'*64)
            with self.assertRaisesRegex(RuntimeError,'INDEPENDENT_M7_REQUIRED'):f(None,b,o,None,self.config.generation,self.owner,self.tx,req,'a'*64,held=object())
            m7.assert_called_once()
    def test_cas_prepare_only_under_existing_locks(self):
        self.put('broker-policy.json',raw(self.config));self.put('broker.lock',b'');self.put('lock',b'')
        p=self.root/'broker-policy.json';l=self.root/'broker.lock';c=self.root/'lock'
        rec=dict(schemaVersion=1,kind='terminal-successor-prepare-only',automaticRetryAllowed=False,owner=self.owner,policyGeneration=self.config.generation,releasedMarker=self.config['ownerLifecycle'],desiredPolicy=self.desired,leaseSeconds=60,phase='released',activationEligible=False)
        def witness(g,o,held):
            self.assertEqual((g,o),(self.config.generation,self.owner))
            self.assertEqual(os.fstat(held.fileno()).st_ino,c.stat().st_ino)
            for path in (l,c):
                with path.open('rb') as fd:
                    with self.assertRaises(BlockingIOError):fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            return rec
        def acquire():
            return C['_acquire_owner_with_witness'](p,l,c,self.config.generation,self.owner,60,self.desired,pin(rec),witness,trusted_uid=os.getuid(),now=200,terminal=True)
        rec['automaticRetryAllowed']=True
        with self.assertRaisesRegex(RuntimeError,'TERMINAL_ACQUIRE_WITNESS_INVALID'):acquire()
        self.assertEqual(p.read_bytes(),raw(self.config))
        rec['automaticRetryAllowed']=False;acquire()
        current=json.loads(p.read_bytes());self.assertEqual(current['enabledOperations'],['prepare']);self.assertNotIn('activationAdmissionSha256',current);self.assertNotIn('authorizedTransactionId',current)
if __name__=='__main__':unittest.main(verbosity=2)
