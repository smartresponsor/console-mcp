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
    def native_console(self):
        import shutil
        self.console_worker()
        c=self.root/self.c['canonical']
        shutil.copytree(self.cp,c,symlinks=True)
        cm=copy.deepcopy(self.cm);cm['sourceCommit']=self.c['canonical']
        # Preserve the exact native manifest encoding, not a reserialized copy.
        cr=(json.dumps(cm,indent=2)+'\n').encode()
        (c/'release.json').write_bytes(cr)
        bm=copy.deepcopy(self.bm)
        bm['console'].update(sourceCommit=self.c['canonical'],manifestSha256=M['h'](cr))
        br=M['canonical'](bm);(self.bp/'release.json').write_bytes(br)
        proof=V['verify_pair'](c,self.bp,self.c['canonical'],self.b['signed'],M['h'](cr),M['h'](br),os.getuid(),worker_source='console')
        return c,cr,br,proof
    def native_derive(self,cr,br,proof,source='canonical'):
        return M['derive'](cr,br,proof,self.c,self.b,lease=V['LOCK'],session=V['SESSION'],worker=V['WORKER'],lockfiles=V['LOCKFILES'],console_build_source=source)
    def test_native_canonical_console_unchanged(self):
        import shutil
        c,cr,br,proof=self.native_console()
        c2,b2,r=self.native_derive(cr,br,proof)
        self.assertEqual(c2,cr)
        self.assertEqual(r['schemaVersion'],2)
        self.assertEqual(r['consoleBuildSource'],'canonical')
        self.assertEqual(r['originalConsoleManifestSha256'],r['consoleManifestSha256'])
        self.assertFalse(r['recompiled']);self.assertFalse(r['activationEligible'])
        b=self.root/self.b['canonical'];shutil.copytree(self.bp,b)
        (b/'release.json').write_bytes(b2)
        self.assertEqual(V['verify_pair'](c,b,self.c['canonical'],self.b['canonical'],r['consoleManifestSha256'],r['browsingManifestSha256'],os.getuid(),worker_source='console')['status'],'BROWSING_PAIR_INVENTORY_PASS')
        self.assertEqual((c/'release.json').read_bytes(),cr)
        self.assertEqual((self.bp/'release.json').read_bytes(),br)
        self.assertEqual(M['decode'](b2)['files'],M['decode'](br)['files'])
        a=runpy.run_path(str(D/'browsing-pair-activation-admission.py'))
        r.update(rootCanonicalBindingSha256='1'*64,pairedSealReceiptSha256='2'*64)
        self.assertEqual(a['decode_derivation'](M['canonical'](r)),r)
        for bad in ({**r,'originalConsoleManifestSha256':'0'*64},{**r,'consoleBuildSource':'signed'}):
            with self.assertRaisesRegex(ValueError,'ADMISSION_NATIVE_CONSOLE_BINDING'):
                a['decode_derivation'](M['canonical'](bad))
        with self.assertRaisesRegex(ValueError,'ADMISSION_DERIVATION_SCHEMA'):
            a['decode_derivation'](M['canonical']({**r,'schemaVersion':1}))
    def test_native_console_wrong_source_denied(self):
        c,cr,br,proof=self.native_console()
        with self.assertRaisesRegex(ValueError,'SIGNED_SOURCE_IDENTITY'):
            self.native_derive(cr,br,proof,'signed')
        with self.assertRaisesRegex(ValueError,'DERIVE_CONSOLE_BUILD_SOURCE'):
            self.native_derive(cr,br,proof,'unknown')
    def test_native_console_no_manifest_pin_relaxation(self):
        c,cr,br,proof=self.native_console()
        with self.assertRaisesRegex(ValueError,'ORIGINAL_MANIFEST_PIN'):
            self.native_derive(cr+b' ',br,proof)
    def native_publication_fixture(self):
        import shutil
        c,cr,br,proof=self.native_console()
        store=self.root/'browsing-releases';store.mkdir(mode=0o700)
        parent=store/self.c['canonical'];parent.mkdir(mode=0o700)
        b=parent/self.b['signed'];shutil.copytree(self.bp,b,symlinks=True)
        stage=self.root/'native-stage';stage.mkdir(mode=0o700)
        for directory in (store,parent,stage):directory.chmod(0o700)
        seal=dict(schemaVersion=1,kind='native-console-signed-browsing-seal',pair=proof,consolePath=str(c),browsingPath=str(b),productionChanged=False,activationEligible=False)
        sr=M['canonical'](seal)
        binding=dict(schemaVersion=2,kind='native-canonical-pair-binding',consoleBuildSource='canonical',
             canonicalBinding={'console':self.cb,'browsing':self.bb},pairedSealReceiptSha256=M['h'](sr),productionChanged=False,activationEligible=False)
        rr=M['canonical'](binding)
        args=dict(binding_raw=rr,binding_pin=M['h'](rr),seal_raw=sr,seal_pin=M['h'](sr),
             objects={'console':{'signed':self.cs,'canonical':self.cc},'browsing':{'signed':self.bs,'canonical':self.bc}},verify=V,uid=os.getuid())
        return c,b,stage,store,cr,br,args
    def test_native_stage_publication_idempotent(self):
        c,b,s,store,cr,br,args=self.native_publication_fixture()
        result=M['_native_stage'](c,b,s,**args)
        self.assertEqual(result['status'],'NATIVE_CANONICAL_PAIR_STAGE_PASS')
        self.assertEqual((c/'release.json').read_bytes(),cr)
        self.assertEqual((b/'release.json').read_bytes(),br)
        inode=(c/'release.json').stat().st_ino
        kw=dict(receipt_pin=result['receiptSha256'],binding_pin=args['binding_pin'],seal_pin=args['seal_pin'],verify=V,uid=os.getuid(),continuity=lambda:{'fixture':'unchanged'})
        first=M['_publish_native'](c,b,s,store,**kw)
        self.assertFalse(first['reused']);self.assertFalse(first['activationEligible'])
        self.assertFalse((s/self.b['canonical']).exists())
        self.assertTrue((store/self.c['canonical']/self.b['canonical']).is_dir())
        self.assertTrue(M['_publish_native'](c,b,s,store,**kw)['reused'])
        self.assertEqual((c/'release.json').stat().st_ino,inode)
        self.assertEqual((b/'release.json').read_bytes(),br)
    def test_native_stage_bad_pin_no_effect(self):
        c,b,s,store,cr,br,args=self.native_publication_fixture()
        args['binding_pin']='0'*64
        with self.assertRaisesRegex(ValueError,'NATIVE_EVIDENCE_PIN'):M['_native_stage'](c,b,s,**args)
        self.assertEqual(list(s.iterdir()),[])
    def test_native_publication_drift_no_overwrite(self):
        c,b,s,store,cr,br,args=self.native_publication_fixture()
        result=M['_native_stage'](c,b,s,**args)
        dst=store/self.c['canonical']/self.b['canonical'];dst.mkdir(mode=0o700)
        sentinel=dst/'foreign';sentinel.write_text('retain')
        kw=dict(receipt_pin=result['receiptSha256'],binding_pin=args['binding_pin'],seal_pin=args['seal_pin'],verify=V,uid=os.getuid(),continuity=lambda:{'fixture':'unchanged'})
        with self.assertRaises((OSError,ValueError,RuntimeError)):M['_publish_native'](c,b,s,store,**kw)
        self.assertEqual(sentinel.read_text(),'retain')
        self.assertTrue((s/self.b['canonical']).exists())
    def test_native_publication_precommit_drift(self):
        c,b,s,store,cr,br,args=self.native_publication_fixture()
        result=M['_native_stage'](c,b,s,**args)
        samples=iter([{'fixture':'one'},{'fixture':'two'}])
        kw=dict(receipt_pin=result['receiptSha256'],binding_pin=args['binding_pin'],seal_pin=args['seal_pin'],verify=V,uid=os.getuid(),continuity=lambda:next(samples))
        with self.assertRaisesRegex(ValueError,'NATIVE_PUBLISH_PRECOMMIT'):M['_publish_native'](c,b,s,store,**kw)
        self.assertFalse((store/self.c['canonical']/self.b['canonical']).exists())
        self.assertTrue((s/self.b['canonical']).exists())
    def invocation_fixture(self):
        import shutil
        S=runpy.run_path(str(D/'browsing-pair-seal.py'))
        c,b,_,store,cr,_,args=self.native_publication_fixture()
        # The actual independent-build fixture is copied from the signed
        # payload. No mocked evidence verifier in the publication invocation.
        extra=b/'.source-inventory.json';extra.write_bytes(b'fixture source inventory');extra.chmod(0o644)
        inventory=V['inventory'](b,os.getuid())
        run=self.root/'premerge-evidence'/'m7-12345678'
        tree=run/'artifact'/'dist';tree.mkdir(parents=True)
        for directory in (run.parent,run,run/'artifact',tree):directory.chmod(0o700)
        for n in inventory:
            dest=tree/n;dest.parent.mkdir(parents=True,exist_ok=True);shutil.copy2(b/n,dest)
        for d in tree.rglob('*'):
            if d.is_dir():d.chmod(0o700)
        def write(p,raw):
            p.write_bytes(raw);p.chmod(0o600);return M['h'](raw)
        ip=write(run/'browsing-inventory.json',M['canonical'](inventory))
        cleanup=dict(status='BROWSING_BUILD_CLEANUP_PASS',before={'fixture':1},after={'fixture':1},failures=[],
            errorType=None,activationEligible=False,cleanedUnits=['fixture'])
        kp=write(run/'cleanup.json',M['canonical'](cleanup))
        locks={n:inventory[n] for n in V['LOCKFILES']}
        evidence=dict(status='BROWSING_LINUX_INDEPENDENT_BUILD_PASS',sourceSHA=self.b['signed'],runId=run.name,
            artifactPath=str(tree),inventorySha256=ip,cleanupSha256=kp,buildMode='offline-bwrap',lifecycleScripts=False,
            activationEligible=False,productionChanged=False,fileCount=len(inventory),lockfiles=locks)
        rp=write(run/'browsing-receipt.json',M['canonical'](evidence))
        bm=M['decode']((b/'release.json').read_bytes());bm.update(files=inventory,lockfiles=locks,
            buildEvidence=dict(runId=run.name,receiptSha256=rp,inventorySha256=ip,cleanupSha256=kp))
        br=M['canonical'](bm);(b/'release.json').write_bytes(br)
        proof=V['verify_pair'](c,b,self.c['canonical'],self.b['signed'],M['h'](cr),M['h'](br),os.getuid(),worker_source='console')
        sr=M['canonical'](dict(schemaVersion=1,kind='native-console-signed-browsing-seal',pair=proof,
            consolePath=str(c),browsingPath=str(b),productionChanged=False,activationEligible=False))
        binding=dict(schemaVersion=2,kind='native-canonical-pair-binding',consoleBuildSource='canonical',
            canonicalBinding={'console':self.cb,'browsing':self.bb},pairedSealReceiptSha256=M['h'](sr),productionChanged=False,activationEligible=False)
        inputs=self.root/('native-canonical-inputs-'+self.c['canonical']);inputs.mkdir(mode=0o700);inputs.chmod(0o700)
        bp=write(inputs/'canonical-binding.json',M['canonical'](binding));sp=write(inputs/'paired-seal.json',sr)
        objects={n:write(inputs/n,v) for n,v in zip(S['NATIVE_OBJECTS'],(self.cs,self.cc,self.bs,self.bc))}
        req=dict(schemaVersion=1,kind='owner-native-canonical-publication',consoleSHA=self.c['canonical'],
            signedBrowsingSHA=self.b['signed'],canonicalBrowsingSHA=self.b['canonical'],consoleManifestSha256=M['h'](cr),
            browsingManifestSha256=M['h'](br),bindingSha256=bp,sealSha256=sp,objects=objects,
            operators={n:'a'*64 for n in S['NATIVE_OPERATORS']},activationEligible=False)
        def invoke(request=None,pin=None,continuity=lambda:{'fixture':1}):
            raw=M['canonical'](req if request is None else request)
            return S['native_publication'](self.root,self.root,raw,M['h'](raw) if pin is None else pin,
                self.c['canonical'],os.getuid(),V,M,continuity)
        return invoke,req,inputs,run,c,b,store
    def test_protected_invocation_actual_evidence_and_retry(self):
        invoke,req,inputs,run,c,b,store=self.invocation_fixture()
        before=(c/'release.json').read_bytes(),(b/'release.json').read_bytes()
        first=invoke();self.assertFalse(first['reused']);self.assertFalse(first['activationEligible'])
        second=invoke();self.assertTrue(second['reused'])
        self.assertEqual(first['receiptSha256'],second['receiptSha256'])
        self.assertEqual(before,((c/'release.json').read_bytes(),(b/'release.json').read_bytes()))
    def test_protected_invocation_denies_pins_and_build_drift(self):
        invoke,req,inputs,run,c,b,store=self.invocation_fixture()
        with self.assertRaisesRegex(ValueError,'NATIVE_REQUEST_PIN'):invoke(pin='0'*64)
        with self.assertRaisesRegex(ValueError,'NATIVE_REQUEST_SCHEMA'):invoke(request=dict(req,activationEligible=True))
        p=inputs/'console-signed.commit';raw=p.read_bytes();p.write_bytes(b'changed')
        with self.assertRaisesRegex(ValueError,'NATIVE_INPUT_PIN'):invoke()
        p.write_bytes(raw);(run/'artifact/dist'/V['WORKER']).write_bytes(b'drift')
        with self.assertRaisesRegex(ValueError,'SEAL_EVIDENCE_DRIFT'):invoke()
        self.assertFalse((store/self.c['canonical']/self.b['canonical']).exists())
    def test_protected_invocation_incomplete_stage_not_adopted(self):
        invoke,req,inputs,run,c,b,store=self.invocation_fixture()
        stage=self.root/('safed-canonical-derivation-native-'+self.c['canonical']+'-'+self.b['canonical'])
        stage.mkdir(mode=0o700);stage.chmod(0o700);(stage/'partial').write_bytes(b'preserve')
        with self.assertRaisesRegex(ValueError,'NATIVE_INCOMPLETE_STAGE_REVIEW'):invoke()
        self.assertEqual((stage/'partial').read_bytes(),b'preserve')
        self.assertFalse((store/self.c['canonical']/self.b['canonical']).exists())
if __name__=='__main__':unittest.main(verbosity=2)
