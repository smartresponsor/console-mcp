"""M7 terminal continuity and canonical subject regression. Fixture only."""
import contextlib,copy,fcntl,hashlib,json,os,runpy,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
P=runpy.run_path(str(D/'premerge-provision.py'))
O=runpy.run_path(str(D/'release-owner-provision.py'))
PG=P['terminal_continuity'].__globals__
OG=O['m7_canonical_subject'].__globals__
def h(v):return hashlib.sha256(v).hexdigest()
def raw(v):return json.dumps(v,sort_keys=True).encode()
def commit(v):return hashlib.sha1(b'commit '+str(len(v)).encode()+b'\0'+v).hexdigest()
class Regression(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.root=Path(t.name)
    def test_dual_lock_baseline(self):
        for n in ('broker.lock','lock'):
            (self.root/n).touch(mode=0o600)
        proof={'terminalGuardedRollback':{'sealingOnly':True,'activationEligible':False}}
        with (self.root/'broker.lock').open('rb') as b,(self.root/'lock').open('rb') as d:
            with patch.dict(PG,BASE=self.root,protect=lambda p,*a:p,seal_snapshot=lambda held:proof),patch('os.getuid',return_value=0),patch('os.geteuid',return_value=0):
                self.assertEqual(P['terminal_continuity'](b.fileno(),d.fileno()),proof)
                with self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_LOCK_REQUIRED'):
                    P['terminal_continuity'](b.fileno(),b.fileno())
                with self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_LOCK_IDENTITY'):
                    P['terminal_continuity'](d.fileno(),b.fileno())
                with patch.dict(PG,seal_snapshot=lambda held:{}):
                    with self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_BASELINE_REQUIRED'):
                        P['terminal_continuity'](b.fileno(),d.fileno())
    def test_child_exact_journal(self):
        sha='a'*40;run='m7-12345678';q=self.root/'premerge-journals';q.mkdir()
        path=q/(sha+'.json');proof={'terminalGuardedRollback':{'sealingOnly':True,'activationEligible':False}}
        j=dict(phase='accepting',runId=run,identity={'sourceSHA':sha},before=proof)
        path.write_bytes(raw(j))
        with patch.dict(PG,BASE=self.root,raw=lambda p,*a:p.read_bytes(),terminal_continuity=lambda *a:proof):
            self.assertEqual(P['admission_continuity'](sha,run,1,2),proof)
            with self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_CHILD_JOURNAL'):
                P['admission_continuity'](sha,'m7-87654321',1,2)
            j['before']={};path.write_bytes(raw(j))
            with self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_CHILD_BASELINE_DRIFT'):
                P['admission_continuity'](sha,run,1,2)
    def canonical(self):
        import types
        tree='a'*40;z='b'*40;first='c'*40
        signed_raw=('tree '+tree+'\nparent '+first+'\n\nSigned source\n').encode()
        s=commit(signed_raw)
        canonical_raw=('tree '+tree+'\nparent '+first+'\nparent '+s+'\n\nMerge\n').encode()
        c=commit(canonical_raw);parents=[first,s]
        inputs=self.root/('native-canonical-inputs-'+c);stage=self.root/('safed-canonical-derivation-native-'+c+'-'+z)
        for d in (inputs,stage):d.mkdir(mode=0o700);d.chmod(0o700)
        def put(p,v):p.write_bytes(v);p.chmod(0o600);return h(v)
        binding={'schemaVersion':2,'kind':'native-canonical-pair-binding','consoleBuildSource':'canonical','activationEligible':False,'productionChanged':False,'canonicalBinding':{'console':{'canon069':True,'signedSourceSHA':s,'canonicalSHA':c,'tree':tree,'parents':parents,'prNumber':1,'canonicalObjectSha256':h(canonical_raw)}}}
        bp=put(inputs/'canonical-binding.json',raw(binding))
        sp=put(inputs/'console-signed.commit',signed_raw);cp=put(inputs/'console-canonical.commit',canonical_raw)
        proof={'schemaVersion':2,'kind':'canonical-pair-derivation','consoleBuildSource':'canonical','recompiled':False,'productionChanged':False,'activationEligible':False,'originalConsoleManifestSha256':'d'*64,'consoleManifestSha256':'d'*64,'rootCanonicalBindingSha256':bp,'console':{'signed':s,'canonical':c,'tree':tree,'parents':parents,'pr':1,'signedObjectSha256':sp,'canonicalObjectSha256':cp},'browsing':{'canonical':z}}
        dp=put(stage/'canonical-derivation.json',raw(proof))
        request={'schemaVersion':2,'desiredPolicy':{'authorizedSha':c},'sourceTree':tree,'originMaster':c,'m7':{'signedSourceSHA':s,'canonicalBrowsingSHA':z,'canonicalDerivationSha256':dp}}
        observer=types.SimpleNamespace(protect=lambda p,*a:p,raw=lambda p,*a:p.read_bytes())
        broker=types.SimpleNamespace(exact_json=json.loads)
        return request,observer,broker,inputs,s
    def test_canonical_subject_exact(self):
        q,o,b,inputs,s=self.canonical()
        with patch.dict(OG,BASE=self.root):
            self.assertEqual(O['m7_canonical_subject'](o,b,q),s)
            for field,value in [('sourceTree','e'*40),('originMaster','f'*40)]:
                wrong=copy.deepcopy(q);wrong[field]=value
                with self.assertRaises(RuntimeError):O['m7_canonical_subject'](o,b,wrong)
            (inputs/'console-signed.commit').write_bytes(b'changed')
            with self.assertRaisesRegex(RuntimeError,'OWNER_ACQUIRE_M7_CANONICAL_PIN'):
                O['m7_canonical_subject'](o,b,q)
    def test_legacy_subject_unchanged(self):
        q={'schemaVersion':1,'desiredPolicy':{'authorizedSha':'a'*40},'m7':{}}
        self.assertEqual(O['m7_canonical_subject'](None,None,q),'a'*40)
if __name__=='__main__':unittest.main(verbosity=2)
