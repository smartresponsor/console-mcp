import hashlib,json,runpy,unittest,copy,tempfile,os
from pathlib import Path
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
vpath=D/'browsing-pair-admission.py'
# Exact verifier from owner-signed Console worker migration c3b31afb.
assert hashlib.sha256(vpath.read_bytes()).hexdigest()=='8f984f65eea629745f37bd63c164f44a94675fe0cc9a110906d5d6f5394b2c12'
V=runpy.run_path(str(vpath));M=runpy.run_path(str(D/'browsing-pair-canonical-derive.py'))
def obj(tree,parents):
    raw=('tree '+tree+chr(10)+''.join('parent '+p+chr(10) for p in parents)+'author Fixture <fixture@invalid> 1 +0000'+chr(10)+'committer Fixture <fixture@invalid> 1 +0000'+chr(10)*2+'fixture'+chr(10)).encode()
    return hashlib.sha1(b'commit '+str(len(raw)).encode()+bytes([0])+raw).hexdigest(),raw
def pair_binding(tree,pr):
    s,sr=obj(tree,['1'*40]);c,cr=obj(tree,['2'*40,s])
    b=dict(signedSourceSHA=s,canonicalSHA=c,tree=tree,parents=['2'*40,s],prNumber=pr,canon069=True,canonicalObjectSha256=M['h'](cr))
    return b,sr,cr
class Tests(unittest.TestCase):
    def setUp(self):
        self.cb,self.cs,self.cc=pair_binding('a'*40,346);self.bb,self.bs,self.bc=pair_binding('b'*40,43)
        self.c=M['verify_binding'](self.cb,self.cs,self.cc);self.b=M['verify_binding'](self.bb,self.bs,self.bc)
        self.temp=tempfile.TemporaryDirectory(prefix='canonical-derivation-fixture-',dir='/tmp');self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);os.chown(self.root,-1,os.getgid());self.root.chmod(0o700)
        self.cp=self.root/self.c['signed'];self.bp=self.root/self.b['signed']
        for root in (self.cp,self.bp):root.mkdir(mode=0o700);root.chmod(0o700)
        for root,names in [(self.cp,['package-lock.json',V['LOCK'],V['SESSION']]),(self.bp,[V['WORKER'],*V['LOCKFILES']])]:
            for name in names:
                path=root/name;path.parent.mkdir(parents=True,exist_ok=True);path.write_bytes(name.encode());path.chmod(0o644)
            # Intermediate directories may inherit group-write via default ACL.
            for member in root.rglob('*'):
                if member.is_dir():member.chmod(0o700)
        cf=V['inventory'](self.cp,os.getuid());bf=V['inventory'](self.bp,os.getuid())
        self.cm=dict(sourceCommit=self.c['signed'],files=cf,buildFingerprint='a'*16,lockfileSha256=cf['package-lock.json'])
        self.cr=M['canonical'](self.cm)
        self.bm=dict(schemaVersion=2,sourceCommit=self.b['signed'],files=bf,lockfiles={n:bf[n] for n in V['LOCKFILES']},console=dict(sourceCommit=self.c['signed'],manifestSha256=M['h'](self.cr),leaseModuleSha256=cf[V['LOCK']],sessionModuleSha256=cf[V['SESSION']]),buildEvidence={'fixture':True})
        self.br=M['canonical'](self.bm)
        for path,raw in [(self.cp,self.cr),(self.bp,self.br)]:
            (path/'release.json').write_bytes(raw);(path/'release.json').chmod(0o644)
        self.proof=V['verify_pair'](self.cp,self.bp,self.c['signed'],self.b['signed'],M['h'](self.cr),M['h'](self.br),os.getuid())
    def derive(self,cr=None,br=None,proof=None):
        return M['derive'](self.cr if cr is None else cr,self.br if br is None else br,self.proof if proof is None else proof,self.c,self.b,lease=V['LOCK'],session=V['SESSION'],worker=V['WORKER'],lockfiles=V['LOCKFILES'])
    def test_real_verifier_derived_pair(self):
        import shutil
        cr,br,r=self.derive()
        c=self.root/self.c['canonical'];b=self.root/self.b['canonical']
        for src,dest,raw in [(self.cp,c,cr),(self.bp,b,br)]:
            shutil.copytree(src,dest,symlinks=True)
            (dest/'release.json').write_bytes(raw)
        got=V['verify_pair'](c,b,self.c['canonical'],self.b['canonical'],r['consoleManifestSha256'],r['browsingManifestSha256'],os.getuid())
        self.assertEqual(got['status'],'BROWSING_PAIR_INVENTORY_PASS')
        self.assertEqual((self.cp/'release.json').read_bytes(),self.cr)
        self.assertEqual((self.bp/'release.json').read_bytes(),self.br)
        self.assertEqual(V['inventory'](c,os.getuid()),self.cm['files'])
        self.assertEqual(V['inventory'](b,os.getuid()),self.bm['files'])
    def stage_inputs(self):
        binding=dict(canonicalPublished=True,productionContinuityVerified=True,activationEligible=False,rootAdmission=False,checks={'canonical_exact_tree_and_ancestry':'PASS','sealed_pair_and_bridge':'PASS'},console=self.c['signed'],browsing=self.b['signed'],pair=self.proof,canonicalBinding={'console':self.cb,'browsing':self.bb})
        seal=dict(productionContinuityVerified=True,activationEligible=False,rootAdmission=False,console=self.c['signed'],browsing=self.b['signed'],pairEvidence=dict(status='M3_P0_PAIRED_EVIDENCE_SEAL_PASS',pair=self.proof,consoleEvidencePath=str(self.cp),browsingEvidencePath=str(self.bp)))
        br,sr=M['canonical'](binding),M['canonical'](seal)
        return dict(binding_raw=br,binding_pin=M['h'](br),seal_raw=sr,seal_pin=M['h'](sr),objects={'console':{'signed':self.cs,'canonical':self.cc},'browsing':{'signed':self.bs,'canonical':self.bc}},verify=V,uid=os.getuid())
    def test_stage_actual_pair_and_durable_receipt(self):
        out=self.root/'stage';out.mkdir(mode=0o700);out.chmod(0o700)
        args=self.stage_inputs();r=M['_stage'](self.cp,self.bp,out,**args)
        self.assertEqual(r['status'],'CANONICAL_PAIR_PRIVATE_STAGE_PASS')
        q=Path(r['receiptPath']).read_bytes();self.assertEqual(M['h'](q),r['receiptSha256'])
        v=M['decode'](q);self.assertEqual(v['rootCanonicalBindingSha256'],args['binding_pin']);self.assertEqual(v['pairedSealReceiptSha256'],args['seal_pin'])
        self.assertEqual((self.cp/'release.json').read_bytes(),self.cr);self.assertEqual((self.bp/'release.json').read_bytes(),self.br)
        self.assertFalse(r['activationEligible'])
        with self.assertRaisesRegex(ValueError,'DERIVE_STAGE_NOT_PRIVATE'):M['_stage'](self.cp,self.bp,out,**args)
    def console_worker(self):
        for name in (V['WORKER'],'playwright-worker/package.json','playwright-worker/package-lock.json',
                     'playwright-worker/node_modules/express/package.json','playwright-worker/node_modules/@playwright/test/package.json'):
            file=self.cp/name;file.parent.mkdir(parents=True,exist_ok=True);file.write_bytes(('console:'+name).encode());file.chmod(0o644)
        worker=self.cp/'playwright-worker'
        for member in (worker,*worker.rglob('*')):
            if member.is_dir():member.chmod(0o700)
        self.cm['files']=V['inventory'](self.cp,os.getuid())
        self.cr=M['canonical'](self.cm)
        self.bm['console']['manifestSha256']=M['h'](self.cr)
        self.br=M['canonical'](self.bm)
        (self.cp/'release.json').write_bytes(self.cr);(self.bp/'release.json').write_bytes(self.br)
        self.proof=V['verify_pair'](self.cp,self.bp,self.c['signed'],self.b['signed'],M['h'](self.cr),M['h'](self.br),os.getuid(),worker_source='console')
    def test_console_worker_derivation_and_stage(self):
        self.console_worker()
        self.assertNotEqual(self.proof['workerSha256'],self.bm['files'][V['WORKER']])
        cr,br,r=self.derive()
        self.assertEqual(r['workerSource'],'console')
        self.assertEqual(r['workerSha256'],self.cm['files'][V['WORKER']])
        out=self.root/'stage';out.mkdir(mode=0o700);out.chmod(0o700)
        result=M['_stage'](self.cp,self.bp,out,**self.stage_inputs())
        self.assertEqual(result['pair']['workerSource'],'console')
        self.assertEqual(result['pair']['workerSha256'],self.proof['workerSha256'])
        self.assertFalse(result['activationEligible'])
        self.assertEqual((self.cp/'release.json').read_bytes(),self.cr)
        self.assertEqual((self.bp/'release.json').read_bytes(),self.br)
    def test_console_worker_never_falls_back(self):
        self.console_worker()
        with self.assertRaisesRegex(ValueError,'SEALED_PAYLOAD_PIN'):
            self.derive(proof={**self.proof,'workerSha256':self.bm['files'][V['WORKER']]})
        with self.assertRaisesRegex(ValueError,'DERIVE_WORKER_SOURCE'):
            self.derive(proof={**self.proof,'workerSource':'browsing'})
        missing=copy.deepcopy(self.cm);del missing['files']['playwright-worker/package-lock.json']
        cr=M['canonical'](missing);bm=copy.deepcopy(self.bm);bm['console']['manifestSha256']=M['h'](cr)
        br=M['canonical'](bm)
        with self.assertRaisesRegex(ValueError,'DERIVE_CONSOLE_WORKER_INCOMPLETE'):
            self.derive(cr,br,{**self.proof,'consoleManifestSha256':M['h'](cr),'browsingManifestSha256':M['h'](br)})
    def test_stage_wrong_receipt(self):
        out=self.root/'stage';out.mkdir(mode=0o700);out.chmod(0o700)
        args=self.stage_inputs();args['seal_pin']='0'*64
        with self.assertRaisesRegex(ValueError,'DERIVE_RECEIPT_PIN'):M['_stage'](self.cp,self.bp,out,**args)
        self.assertEqual(list(out.iterdir()),[])
    def test_original_manifest_pin(self):
        with self.assertRaisesRegex(ValueError,'ORIGINAL_MANIFEST_PIN'):self.derive(cr=self.cr+bytes([32]))
    def test_identity_drift(self):
        with self.assertRaisesRegex(ValueError,'SIGNED_SOURCE_IDENTITY'):self.derive(proof={**self.proof,'consoleSHA':'9'*40})
    def test_bad_pair_binding(self):
        b=copy.deepcopy(self.bm);b['console']['manifestSha256']='0'*64;r=M['canonical'](b)
        with self.assertRaisesRegex(ValueError,'ORIGINAL_PAIR_BINDING'):self.derive(br=r,proof={**self.proof,'browsingManifestSha256':M['h'](r)})
    def test_proof_denied(self):
        with self.assertRaisesRegex(ValueError,'SEALED_PROOF'):self.derive(proof={**self.proof,'activationEligible':True})
    def test_canonical_tree_mismatch(self):
        c,raw=obj('9'*40,self.cb['parents'])
        with self.assertRaisesRegex(ValueError,'CANONICAL_TREE_MISMATCH'):M['verify_binding']({**self.cb,'canonicalSHA':c,'canonicalObjectSha256':M['h'](raw)},self.cs,raw)
    def test_canonical_wrong_parent(self):
        c,raw=obj(self.cb['tree'],['1'*40,'2'*40])
        with self.assertRaisesRegex(ValueError,'CANONICAL_PARENT_MISMATCH'):M['verify_binding']({**self.cb,'canonicalSHA':c,'canonicalObjectSha256':M['h'](raw)},self.cs,raw)
    def test_canonical_corrupt_object(self):
        with self.assertRaisesRegex(ValueError,'GIT_OBJECT_HASH'):M['verify_binding'](self.cb,self.cs,self.cc+bytes([32]))
    def test_canonical_no_gate(self):
        with self.assertRaisesRegex(ValueError,'CANONICAL_GATE'):M['verify_binding']({**self.cb,'canon069':False},self.cs,self.cc)
    def test_payload_drift(self):
        c=copy.deepcopy(self.cm);c['files'][V['LOCK']]='0'*64;cr=M['canonical'](c)
        with self.assertRaisesRegex(ValueError,'ORIGINAL_PAIR_BINDING'):self.derive(cr=cr,proof={**self.proof,'consoleManifestSha256':M['h'](cr)})
    def test_duplicate_manifest(self):
        with self.assertRaisesRegex(ValueError,'DUPLICATE_KEY'):M['decode'](b'{"sourceCommit":1,"sourceCommit":2}')
if __name__=='__main__':unittest.main(verbosity=2)
