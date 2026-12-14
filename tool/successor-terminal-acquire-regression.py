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
    def test_successor_constructor_retired(self):
        self.assertNotIn('successor_witness',O)
        self.assertNotIn('acquire_request',O)
        self.assertNotIn('_acquire_owner_with_witness',C)
    def test_terminal_release_cannot_issue_prepare_authority(self):
        self.put('broker-policy.json',raw(self.config))
        p=self.root/'broker-policy.json';l=self.root/'broker.lock'
        witness=Mock()
        with self.assertRaisesRegex(C['PolicyConflict'],'OWNER_ACQUISITION_RETIRED'):
            C['_replace_if_generation'](p,l,self.config.generation,self.owner,60,self.desired,
                200,os.geteuid(),binding_check=witness,lifecycle='acquire')
        witness.assert_not_called()
        self.assertFalse(l.exists())
        self.assertEqual(p.read_bytes(),raw(self.config))
if __name__=='__main__':unittest.main(verbosity=2)
