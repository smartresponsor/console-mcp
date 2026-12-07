"""Source-only terminal retirement fixtures. No production files or services."""
import copy,fcntl,hashlib,json,os,runpy,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
C=runpy.run_path(str(D/'release-policy-cas.py'))
B=runpy.run_path(str(D/'release-broker.py'))
O=runpy.run_path(str(D/'release-owner-provision.py'))
def raw(x):return json.dumps(x,sort_keys=True,separators=(',',':')).encode()
def h(x):return hashlib.sha256(x).hexdigest()
class Fixture(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.root=Path(t.name);self.root.chmod(0o700)
        self.pol=self.root/'broker-policy.json';self.lock=self.root/'broker.lock';self.controller=self.root/'lock'
        self.owner='fixture';self.sha='a'*40;self.tx='b'*32;self.ticket='c'*64
        self.old=dict(schemaVersion=1,authorizedSha=self.sha,sourcePath='/home/alex/smartresponse/mcp/.worktrees/fixture',
             enabledOperations=['activate'],authorizedTransactionId=self.tx,authorizationLease=dict(owner=self.owner,expiresAt=100),
             activationAdmissionSha256=self.ticket,activationAdmissionExpiresAt=100,
             ownerLifecycle=dict(schemaVersion=1,state='held',action='advance_activate',owner=self.owner,previousGeneration='d'*64,transitionId='e'*32,attestationSha256='f'*64))
        self.generation=h(raw(self.old));self.put(self.pol,raw(self.old))
        self.put(self.lock,b'');self.put(self.controller,b'')
        self.record=dict(schemaVersion=1,kind='terminal-rollback-owner-retirement',phase='rolled_back',
            owner=self.owner,policyGeneration=self.generation,transactionId=self.tx,sha=self.sha,
            activationAdmissionSha256=self.ticket,activationEligible=False,automaticRetryAllowed=False)
        self.receipt=self.root/'historical.json';self.put(self.receipt,b'preserve')
    def put(self,p,b):p.write_bytes(b);p.chmod(0o600)
    def witness(self,g,o,held):
        self.assertEqual((g,o),(self.generation,self.owner))
        self.assertEqual(os.fstat(held.fileno()).st_ino,self.controller.stat().st_ino)
        for p in (self.lock,self.controller):
            with p.open('rb') as f:
                with self.assertRaises(BlockingIOError):fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        return self.record
    def release(self,**kw):
        return C['_release_owner_with_witness'](self.pol,self.lock,self.controller,self.generation,
            self.owner,kw.get('pin',h(raw(self.record))),self.witness,trusted_uid=os.getuid(),
            now=kw.get('now',101),terminal_transaction_id=kw.get('tx',self.tx))
    def test_release_only(self):
        r=self.release();p=json.loads(self.pol.read_bytes())
        self.assertEqual(p['enabledOperations'],[]);self.assertNotIn('authorizationLease',p)
        self.assertEqual(p['ownerLifecycle']['state'],'released')
        self.assertEqual(p['ownerLifecycle']['attestationSha256'],h(raw(self.record)))
        self.assertEqual(p['authorizedTransactionId'],self.tx)
        self.assertEqual(self.receipt.read_bytes(),b'preserve')
        self.assertIsNone(r['expiresAt'])
    def test_unexpired_and_wrong_transaction_denied(self):
        for kw in ({'now':99},{'tx':'0'*32}):
            with self.assertRaisesRegex(C['PolicyConflict'],'TERMINAL_SCOPE'):self.release(**kw)
        self.assertEqual(self.pol.read_bytes(),raw(self.old))
    def test_bad_witness_and_pin_denied(self):
        with self.assertRaisesRegex(C['PolicyConflict'],'HANDOFF_WITNESS_DRIFT'):self.release(pin='0'*64)
        for key,value in [('automaticRetryAllowed',True),('activationEligible',True),('activationAdmissionSha256','0'*64),('transactionId','0'*32)]:
            old=copy.deepcopy(self.record);self.record[key]=value
            with self.assertRaisesRegex(RuntimeError,'TERMINAL_WITNESS_INVALID'):self.release()
            self.record=old
        self.assertEqual(self.pol.read_bytes(),raw(self.old))
    def test_lock_contention_denied(self):
        with self.controller.open('rb') as f:
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            with self.assertRaisesRegex(C['PolicyConflict'],'CONTROLLER_BUSY'):self.release()
        self.assertEqual(self.pol.read_bytes(),raw(self.old))
    def test_inventory_preserves_unresolved(self):
        runs=self.root/'runs';txs=self.root/'transactions';runs.mkdir();txs.mkdir()
        for p in (runs,txs):p.chmod(0o700)
        name=self.tx+'.json';rr=raw(dict(transactionId=self.tx,sha=self.sha,state='review_required'))
        self.put(txs/name,rr)
        fn=B['terminal_receipt_inventory']
        with patch.dict(fn.__globals__,RUNS=runs,TRANSACTIONS=txs,protected=lambda p:None,
                        stable_member=lambda p,limit:p.read_bytes()):
            i=fn()
            self.assertEqual(i,{'pins':{'transactions/'+name:h(rr)},'unresolved':['transactions/'+name]})
            self.assertEqual((txs/name).read_bytes(),rr)
            self.put(runs/name,raw(dict(runId=self.tx,sha=self.sha,state='running')))
            with self.assertRaisesRegex(RuntimeError,'BUSY_OR_UNKNOWN'):fn()
    def test_archive_is_exact_and_idempotent(self):
        import types
        module=types.SimpleNamespace(**C)
        fd=os.open(self.root,os.O_RDONLY|os.O_DIRECTORY)
        try:
            args=(module,fd,self.record,h(raw(self.record)),raw(self.old),None)
            names=O['archive_retirement'](*args,trusted_uid=os.getuid())
            self.assertEqual(O['archive_retirement'](*args,trusted_uid=os.getuid()),names)
            self.assertEqual(self.pol.read_bytes(),raw(self.old))
            self.assertEqual(self.receipt.read_bytes(),b'preserve')
        finally:os.close(fd)
if __name__=='__main__':unittest.main(verbosity=2)
