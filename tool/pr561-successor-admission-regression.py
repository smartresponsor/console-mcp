"""Independent schema-5 failed metadata admission fixtures, no production I/O."""
import copy,hashlib,json,os,runpy,tempfile,types,unittest
from pathlib import Path
from unittest.mock import patch,Mock
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
O=runpy.run_path(str(D/'release-owner-provision.py'));C=runpy.run_path(str(D/'release-policy-cas.py'))
G=O['failed_metadata_archive'].__globals__
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def h(v):return hashlib.sha256(v).hexdigest()
def pin(v):return h(raw(v))
class Policy(dict):pass
class Admission(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory(dir='/tmp');self.addCleanup(t.cleanup);self.root=Path(t.name)
        self.txid='a'*32;self.sha='b'*40;self.incumbent='c'*40;self.candidate='d'*40
        self.owner='new-owner';self.oldowner='old-owner'
        self.prepared='1'*64;self.previous='2'*64;self.journal='3'*64;self.hold='4'*64;self.checkpoint='5'*64
        proc=dict(bootId='fixture',pid='12',startTicks='10')
        live=dict(activeState='active',loadedRelease=self.incumbent,pid='12')
        self.base=dict(runtime=dict(runtime=live,transactionPhase='rolled_back'),protectedState={'registry.json':self.previous,'transaction.json':self.journal},processIdentity=proc)
        self.proof=dict(bridgeSHA=self.incumbent,sealingOnly=True,activationEligible=False,replayHoldSha256=self.hold)
        self.completion=dict(baseline=dict(self.base,protectedState={'registry.json':self.prepared,'transaction.json':self.journal}))
        self.tx=dict(schemaVersion=1,transactionId=self.txid,sha=self.sha,state='validate_failed',operation='validate',
             prepareCompletion=self.completion,evidence=dict(prepare=dict(ok=True),validate=dict(ok=False)),deploymentBinding=dict(registrySha256=self.prepared))
        self.key='transactions/'+self.txid+'.json';self.other='runs/'+'f'*32+'.json'
        self.other_bytes=raw(dict(sha='e'*40))
        self.inventory=dict(pins={self.key:pin(self.tx),self.other:h(self.other_bytes)},unresolved=[self.key,self.other])
        self.old=dict(schemaVersion=1,authorizedSha=self.sha,sourcePath='/home/alex/smartresponse/mcp/.worktrees/old',enabledOperations=['validate'],
            authorizedTransactionId=self.txid,authorizationLease=dict(owner=self.oldowner,expiresAt=10),
            ownerLifecycle=dict(schemaVersion=1,state='held',action='advance_validate',owner=self.oldowner,previousGeneration='6'*64,transitionId='a'*32,attestationSha256='7'*64))
        self.approval=dict(kind='owner-approved-failed-validation-release-only',receiptInventorySha256=pin(self.inventory),historyResolved=False,retainAllReceipts=True,successorAcquireAuthorized=False)
        self.w=dict(schemaVersion=1,kind='failed-validation-owner-retirement',owner=self.oldowner,phase='validate_failed',transactionId=self.txid,sha=self.sha,
             policyGeneration=pin(self.old),expiredAt=10,receiptInventorySha256=pin(self.inventory),unitsRetired=True,originalReceiptRetained=True,
             automaticRetryAllowed=False,activationEligible=False,successorAcquireAuthorized=False,transactionSha256=pin(self.tx),
             prepareCompletion=self.completion,historyApprovalFileSha256=pin(self.approval))
        marker=dict(schemaVersion=1,state='released',action='release',owner=self.oldowner,previousGeneration=pin(self.old),transitionId='b'*32,attestationSha256=pin(self.w))
        self.config=Policy(self.old,enabledOperations=[],ownerLifecycle=marker);self.config.pop('authorizationLease')
        self.config.generation=h((json.dumps(self.config,indent=2,sort_keys=True,allow_nan=False)+'\n').encode())
        self.obs=dict(terminalGuardedRollback=self.proof,brokerPolicySha256=self.config.generation,
            registrySha256=self.previous,transactionSha256=self.journal,loadedRelease=self.incumbent,processIdentity=proc,
            runtime=dict(MainPID='12'),brokerSha256='8'*64)
        common=dict(schemaVersion=1,transactionId=self.txid,policyGeneration=self.config.generation,
            retirementWitnessSha256=pin(self.w),receiptInventorySha256=pin(self.inventory),preparedRegistrySha256=self.prepared,
            predecessorRegistrySha256=self.previous,terminalJournalSha256=self.journal,automaticRetryAllowed=False,
            activationAuthorized=False,successorAcquireAuthorized=False)
        self.intent=dict(common,kind='prepared-generation-metadata-retirement-intent',failedReceiptSha256=pin(self.tx),
            checkpointManifestSha256=self.checkpoint,replayHoldSha256=self.hold)
        self.metadata=dict(common,kind='prepared-generation-metadata-retirement',intentSha256=pin(self.intent),
             observation=self.obs,productionRestarted=False)
        self.incident=dict(policy=self.config.generation,witness=pin(self.w),receipt=pin(self.metadata),transaction=self.txid,
            preparedRegistry=self.prepared,predecessorRegistry=self.previous,journal=self.journal,checkpoint=self.checkpoint,hold=self.hold,inventory=pin(self.inventory))
        self.patch=patch.dict(G,FAILED_METADATA_RETIREMENT=self.incident,pinned_private=self.pinned);self.patch.start();self.addCleanup(self.patch.stop)
        self.put('owner-retirement-policy-'+pin(self.old)+'.json',raw(self.old))
        self.put('owner-retirement-witness-'+pin(self.w)+'.json',raw(self.w))
        self.put('owner-retirement-history-'+pin(self.approval)+'.json',raw(self.approval))
        self.put('pr560-failed-validation-'+pin(self.tx)+'.json',raw(self.tx))
        self.put('pr561-metadata-retirement-'+pin(self.w)+'.json',raw(self.metadata))
        self.put('pr561-metadata-intent-'+pin(self.w)+'.json',raw(self.intent))
        for p in ('runs','transactions'):(self.root/p).mkdir()
        (self.root/self.key).write_bytes(raw(self.tx));(self.root/self.other).write_bytes(self.other_bytes)
        self.broker=types.SimpleNamespace(exact_json=json.loads,terminal_receipt_inventory=lambda:copy.deepcopy(self.inventory),
             RUNS=self.root/'runs',TRANSACTIONS=self.root/'transactions',stable_member=lambda p,**kw:p.read_bytes(),
             policy=lambda:self.config,premerge_production_snapshot=lambda:self.base)
        self.cas=types.SimpleNamespace(**C)
        self.review=dict(schemaVersion=1,purpose='retain_historical_receipts_without_replay',receiptInventorySha256=pin(self.inventory),reviewer='fixture',reviewedAt=100,
             decisions={self.other:dict(receiptSha256=h(self.other_bytes),decision='retain_without_replay',rationale='Fixture independently reviewed exact historical receipt.',evidenceSha256=['9'*64])})
        self.desired=dict(schemaVersion=1,authorizedSha=self.candidate,sourcePath='/home/alex/smartresponse/mcp/.worktrees/new',enabledOperations=['prepare'])
        self.request=dict(schemaVersion=5,purpose='independently_admitted_failed_metadata_successor_acquire',
             policyGeneration=self.config.generation,owner=self.owner,failedTransactionId=self.txid,
             metadataRetirementSha256=pin(self.metadata),terminalHistory=self.review,desiredPolicy=self.desired,leaseSeconds=60,
             sourceTree='a'*40,originMaster=self.candidate,sealerSha256='a'*64,operators={'release-broker.py':'8'*64},
             brokerProcessIdentity=dict(bootId='00000000-0000-0000-0000-000000000000',pid='12',startTicks='10'),m7={})
    def put(self,n,b):p=self.root/n;p.write_bytes(b);p.chmod(0o600)
    def pinned(self,cas,fd,n,expected):
        b=(self.root/n).read_bytes()
        if h(b)!=expected:raise RuntimeError('FIXTURE_PIN_DRIFT')
        return b
    def admit(self,**kw):
        return O['retired_failed_metadata_proof'](self.cas,self.broker,None,kw.get('config',self.config),kw.get('obs',self.obs),
             kw.get('base',self.base),kw.get('transaction',self.txid),kw.get('review',self.review),kw.get('desired',self.desired),kw.get('metadata_pin',pin(self.metadata)))
    def test_exact_retirement_chain(self):
        got=self.admit();self.assertEqual(got['metadataRetirementSha256'],pin(self.metadata));self.assertEqual(got['receiptInventorySha256'],pin(self.inventory));self.assertFalse(got['automaticRetryAllowed'])
    def test_old_and_historical_sha_replay_denied(self):
        for sha in (self.sha,self.incumbent,'e'*40):
            with self.subTest(sha=sha),self.assertRaisesRegex(RuntimeError,'REPLAY_DENIED'):self.admit(desired=dict(self.desired,authorizedSha=sha))
    def test_wrong_completion_pin_denied(self):
        with self.assertRaisesRegex(RuntimeError,'RELEASE_SCOPE'):self.admit(metadata_pin='0'*64)
    def test_changed_live_receipt_denied(self):
        (self.root/self.key).write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_DRIFT'):self.admit()
    def test_changed_inventory_denied(self):
        self.inventory['pins'][self.other]='0'*64
        with self.assertRaisesRegex(RuntimeError,'INVENTORY_DRIFT'):self.admit()
    def test_history_not_automatically_approved(self):
        with self.assertRaisesRegex(RuntimeError,'HISTORY_SCOPE'):self.admit(review=dict(self.review,decisions={}))
    def test_live_observation_drift_denied(self):
        with self.assertRaisesRegex(RuntimeError,'OBSERVATION_DRIFT'):self.admit(obs=dict(self.obs,brokerSha256='0'*64))
    def test_archive_bytes_changed_denied(self):
        self.put('pr561-metadata-retirement-'+pin(self.w)+'.json',b'changed')
        with self.assertRaisesRegex(RuntimeError,'PIN_DRIFT'):self.admit()
    def test_schema5_request_exact_and_prepare_only(self):
        f=O['acquire_request'];args=(self.broker,self.config.generation,self.owner,self.txid,self.request['operators'])
        self.assertEqual(f(raw(self.request),*args),self.request)
        for k,v in [('metadataRetirementSha256','0'*64),('failedTransactionId','0'*32),('terminalTransactionId',self.txid)]:
            with self.subTest(k=k),self.assertRaises(RuntimeError):f(raw(dict(self.request,**{k:v})),*args)
        with self.assertRaisesRegex(RuntimeError,'SCOPE_INVALID'):f(raw(dict(self.request,desiredPolicy=dict(self.desired,enabledOperations=['activate']))),*args)
    def test_successor_requires_actual_independent_m7(self):
        observer=types.SimpleNamespace(seal_snapshot=lambda held:self.obs)
        gate=Mock(side_effect=RuntimeError('M7_REQUIRED'))
        with patch.dict(G,m7_retired_admission=gate):
            with self.assertRaisesRegex(RuntimeError,'LOCK_REQUIRED'):O['successor_witness'](self.cas,self.broker,observer,None,self.config.generation,self.owner,self.txid,self.request,pin(self.request))
            with self.assertRaisesRegex(RuntimeError,'M7_REQUIRED'):O['successor_witness'](self.cas,self.broker,observer,None,self.config.generation,self.owner,self.txid,self.request,pin(self.request),held=object())
            gate.assert_called_once()
    def test_successor_record_uses_existing_terminal_cas_kind(self):
        observer=types.SimpleNamespace(seal_snapshot=lambda held:self.obs)
        with patch.dict(G,m7_retired_admission=lambda *a:{'admitted':True},source_witness=lambda *a:{'source':True},broker_process_witness=lambda *a:{'broker':True}):
            got=O['successor_witness'](self.cas,self.broker,observer,None,self.config.generation,self.owner,self.txid,self.request,pin(self.request),held=object())
            self.assertEqual(got['kind'],'terminal-successor-prepare-only')
            self.assertEqual(got['retirement']['kind'],'failed-metadata-retirement')
            self.assertFalse(got['activationEligible']);self.assertFalse(got['automaticRetryAllowed'])
            self.assertEqual(got['desiredPolicy']['enabledOperations'],['prepare'])
    def test_abandonment_uses_original_metadata_chain(self):
        a=dict(schemaVersion=1,kind='terminal-successor-prepare-only',phase='released',owner=self.owner,policyGeneration=self.config.generation,
            desiredPolicy=self.desired,activationEligible=False,automaticRetryAllowed=False,baseline=self.base,
            retirement=self.admit(),releasedMarker=self.config['ownerLifecycle'])
        self.put('owner-acquisition-witness-'+pin(a)+'.json',raw(a))
        cfg=Policy(self.desired,ownerLifecycle=dict(owner=self.owner,attestationSha256=pin(a),previousGeneration=self.config.generation))
        self.assertEqual(O['abandonment_acquisition'](self.cas,self.broker,None,cfg,self.base,self.proof),pin(a))
if __name__=='__main__':unittest.main(verbosity=2)
