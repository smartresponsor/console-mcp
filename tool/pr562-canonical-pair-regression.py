"""Fixture tests: exact merge subject and sealed-input replay boundaries."""
import ast,hashlib,json,os,runpy,tempfile,types,unittest
from pathlib import Path
P=Path(__file__).with_name('pr562-canonical-pair-admin.py')
A=runpy.run_path(str(P))
D=types.SimpleNamespace(**runpy.run_path(str(P.parents[1]/'ops/ubuntu/deployment/browsing-pair-canonical-derive.py')))
def obj(tree,parents):
    raw=('tree '+tree+'\n'+''.join('parent '+p+'\n' for p in parents)+'author Fixture <fixture@example.com> 1000 +0000\ncommitter Fixture <fixture@example.com> 1000 +0000\n\nFixture\n').encode()
    return hashlib.sha1(b'commit '+str(len(raw)).encode()+b'\0'+raw).hexdigest(),raw
class Scope(unittest.TestCase):
    def setUp(self):
        self.tree='a'*40;self.parent='b'*40
        self.s,self.sr=obj(self.tree,[self.parent]);self.c,self.cr=obj(self.tree,[self.parent,self.s])
        self.pp='c'*64;self.ip='d'*64
        self.members={n:hashlib.sha256(n.encode()).hexdigest() for n in ('journal','attempt','run-receipt','cleanup','capsule','cache-manifest')}
        self.intent=dict(archiveMembers=self.members,runId=A['RUN'],policySha256=self.pp,cacheManifestSha256=self.members['cache-manifest'],sourceBundleSha256='e'*64)
    def test_operator_pins_match_qualified_source_bytes(self):
        root=P.parents[1]/'ops/ubuntu'
        for n,h in A['OPS'].items():
            with self.subTest(operator=n):
                self.assertEqual(hashlib.sha256((root/'deployment'/n).read_bytes()).hexdigest(),h)
        for n,key in [('release-policy-cas.py','CAS'),('release-broker.py','BROKER')]:
            self.assertEqual(hashlib.sha256((root/'deployment'/n).read_bytes()).hexdigest(),A[key])
        self.assertEqual(hashlib.sha256((root/'script/prepare-console-release.py').read_bytes()).hexdigest(),A['SEALER'])
    def test_exact_merge_tree_and_parents(self):
        v=A['canonical_binding'](D,self.s,self.c,self.sr,self.cr,562,self.parent)
        self.assertEqual(D.verify_binding(v,self.sr,self.cr)['canonical'],self.c)
    def test_tree_drift(self):
        c,cr=obj('f'*40,[self.parent,self.s])
        with self.assertRaisesRegex(RuntimeError,'GIT_BINDING'):A['canonical_binding'](D,self.s,c,self.sr,cr,562,self.parent)
    def test_merge_parent_drift(self):
        c,cr=obj(self.tree,[self.s,self.parent])
        with self.assertRaisesRegex(RuntimeError,'GIT_BINDING'):A['canonical_binding'](D,self.s,c,self.sr,cr,562,self.parent)
    def test_commit_byte_drift(self):
        with self.assertRaisesRegex(ValueError,'GIT_OBJECT_HASH'):A['canonical_binding'](D,self.s,self.c,self.sr+b' ',self.cr,562,self.parent)
    def test_m7_pins_exact(self):
        got=A['m7_pins'](self.intent,self.pp,self.ip)
        self.assertEqual(got['receiptSha256'],self.members['run-receipt'])
        self.assertEqual(got['cleanupSha256'],self.members['cleanup'])
        self.assertEqual(got['runId'],A['RUN'])
    def test_m7_wrong_run_policy_or_member_denied(self):
        for k,v in [('runId','m7-00000000'),('policySha256','0'*64),('archiveMembers',{}),('sourceBundleSha256','bad')]:
            with self.subTest(k=k),self.assertRaisesRegex(RuntimeError,'M7_ARCHIVE_SCOPE'):A['m7_pins'](dict(self.intent,**{k:v}),self.pp,self.ip)
    def test_input_conflict_not_overwritten(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);p=Path(t.name)/'input'
        def write(path,data,mode):
            with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL,mode),'wb') as f:f.write(data)
        seal=types.SimpleNamespace(write=write,sync=lambda p:None,read=lambda p,*a:p.read_bytes())
        A['put'](seal,p,b'one');A['put'](seal,p,b'one')
        with self.assertRaisesRegex(RuntimeError,'INPUT_CONFLICT'):A['put'](seal,p,b'two')
        self.assertEqual(p.read_bytes(),b'one')
    def test_no_authority_or_deployment_dispatch(self):
        tree=ast.parse(P.read_text())
        calls=[n.func.attr for n in ast.walk(tree) if isinstance(n,ast.Call) and isinstance(n.func,ast.Attribute)]
        for n in ('_acquire_owner_with_witness','_replace_if_generation','_advance_owner_activate','execute_operation','write_transaction','administer'):
            self.assertNotIn(n,calls)
        self.assertIn('native_publication',calls)
        self.assertEqual(P.read_text().count("SEAL CANONICAL PAIR ONLY"),2)
if __name__=='__main__':unittest.main(verbosity=2)
