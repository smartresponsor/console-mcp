"""Fixture-only metadata publication and crash/recovery boundary tests."""
import ast,os,runpy,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
P=Path(__file__).with_name('pr561-retire-prepared-metadata-admin.py')
A=runpy.run_path(str(P));G=A['member'].__globals__
class Metadata(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory(dir='/tmp');self.addCleanup(t.cleanup);self.root=Path(t.name)
        self.names=tuple(A['EXPECTED']);self.before={n:('prepared:'+n).encode() for n in self.names};self.after={n:('predecessor:'+n).encode() for n in self.names}
        self.pins={n:(A['digest'](self.before[n]),A['digest'](self.after[n])) for n in self.names}
        self.patcher=patch.dict(G,EXPECTED=self.pins);self.patcher.start();self.addCleanup(self.patcher.stop)
        for n in self.names:
            (self.root/n).write_bytes(self.before[n]);(self.root/n).chmod(0o644)
        self.fd=os.open(self.root,os.O_RDONLY|os.O_DIRECTORY);self.addCleanup(os.close,self.fd)
        self.uid=os.getuid();self.metadata={n:v[1] for n,v in A['snapshot_members'](self.fd,self.uid).items()}
        for n in ('broker-policy.json','transaction.json','sandbox-result.json','rollback-sandbox-result.json'):
            (self.root/n).write_bytes(b'preserve')
    def side(self):return A['disposition'](A['snapshot_members'](self.fd,self.uid))
    def publish(self,v,guard=lambda:None):A['publish_set'](self.fd,v,self.metadata,guard,uid=self.uid)
    def test_exact_publication_and_reversal(self):
        self.assertEqual(self.side(),'prepared');self.publish(self.after);self.assertEqual(self.side(),'predecessor')
        self.publish(self.before);self.assertEqual(self.side(),'prepared')
        for n in ('broker-policy.json','transaction.json','sandbox-result.json','rollback-sandbox-result.json'):
            self.assertEqual((self.root/n).read_bytes(),b'preserve')
    def test_partial_publication_can_recover(self):
        count=[0]
        def guard():
            count[0]+=1
            if count[0]==3:raise RuntimeError('interrupted')
        with self.assertRaisesRegex(RuntimeError,'interrupted'):self.publish(self.after,guard)
        self.assertEqual(self.side(),'mixed');self.assertEqual((self.root/'registry.json').read_bytes(),self.before['registry.json'])
        self.publish(self.before);self.assertEqual(self.side(),'prepared')
    def test_unknown_bytes_refused(self):
        n=self.names[0];(self.root/n).write_bytes(b'unknown')
        with self.assertRaisesRegex(RuntimeError,'UNKNOWN_BYTES'):self.publish(self.after)
        self.assertEqual((self.root/n).read_bytes(),b'unknown')
    def test_wrong_desired_bytes_refused(self):
        n=self.names[0]
        with self.assertRaisesRegex(RuntimeError,'PUBLICATION_SCOPE'):A['publish_member'](self.fd,n,b'wrong',self.metadata[n],self.uid)
    def test_metadata_drift_refused(self):
        n=self.names[0];(self.root/n).chmod(0o600)
        with self.assertRaisesRegex(RuntimeError,'PUBLICATION_SCOPE'):self.publish(self.after)
    def test_symlink_and_hardlink_refused(self):
        n=self.names[0];q=self.root/n;q.unlink();q.symlink_to(self.root/'registry.json')
        with self.assertRaises(OSError):A['member'](self.fd,n,self.uid)
        q.unlink();os.link(self.root/'registry.json',q)
        with self.assertRaisesRegex(RuntimeError,'CUSTODY'):A['member'](self.fd,n,self.uid)
    def test_out_of_scope_denied(self):
        with self.assertRaisesRegex(RuntimeError,'MEMBER_SCOPE'):A['member'](self.fd,'broker-policy.json',self.uid)
    def test_intent_pins(self):
        result=A['intent_record'](self.before,self.after,self.metadata,'a'*64)
        self.assertEqual(result['receiptInventorySha256'],A['INVENTORY'])
        self.assertFalse(result['activationAuthorized']);self.assertFalse(result['successorAcquireAuthorized'])
        altered=dict(self.after);altered[self.names[0]]=b'bad'
        with self.assertRaisesRegex(RuntimeError,'INTENT_PIN'):A['intent_record'](self.before,altered,self.metadata,'a'*64)
    def test_completion_denies_new_authority(self):
        r=A['completion_record']({'fixture':True},{'terminalGuardedRollback':{'sealingOnly':True}})
        for k in ('automaticRetryAllowed','activationAuthorized','successorAcquireAuthorized','productionRestarted'):self.assertFalse(r[k])
    def test_scope_and_registry_last(self):
        self.assertEqual(len(self.names),6);self.assertEqual(self.names[-1],'registry.json')
        self.assertNotIn('transaction.json',self.names);self.assertNotIn('broker-policy.json',self.names)
        t=ast.parse(P.read_text());calls=[n.func.attr for n in ast.walk(t) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        for n in ('write_transaction','_replace_if_generation','_acquire_owner_with_witness','_release_owner_with_witness','execute_operation','Popen'):
            self.assertNotIn(n,calls)
if __name__=='__main__':unittest.main(verbosity=2)
