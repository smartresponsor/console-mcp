#!/usr/bin/python3
import hashlib,json,os,runpy,tempfile,unittest
from pathlib import Path
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
V=runpy.run_path(str(D/'browsing-pair-admission.py'))
S=runpy.run_path(str(D/'browsing-pair-seal.py'))
H=lambda b:hashlib.sha256(b).hexdigest()
C='a'*40
B='b'*40
U=os.getuid()
class Test(unittest.TestCase):
    def test_provision_dependency_pins(self):
        import ast
        expected = H((D/'premerge-provision.py').read_bytes())
        self.assertEqual(S['PROVISION'], expected)
        tree = ast.parse((D/'browsing-offline-build.py').read_text())
        ops = next(ast.literal_eval(n.value) for n in tree.body
                   if isinstance(n, ast.Assign)
                   and any(isinstance(t, ast.Name) and t.id == 'OPS'
                           for t in n.targets))
        self.assertEqual(ops['premerge-provision.py'], expected)

    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory()
        self.root=Path(self.tmp.name)
        self.store=self.root/'store';self.store.mkdir(mode=0o700)
        self.run=self.root/'m7-12345678';self.run.mkdir(mode=0o700)
        self.tree=self.run/'artifact'/'dist';self.tree.mkdir(parents=True)
        for p in (self.run/'artifact',self.tree):p.chmod(0o700)
        for n in (*V['LOCKFILES'],V['WORKER'],'.source-inventory.json','playwright-worker/node_modules/fixture/index.js'):
            self.write(self.tree/n,n.encode())
        self.files=V['inventory'](self.tree,U)
        self.ip=self.write(self.run/'browsing-inventory.json',self.raw(self.files))
        self.clean=dict(status='BROWSING_BUILD_CLEANUP_PASS',before={'pid':123},after={'pid':123},failures=[],errorType=None,activationEligible=False,cleanedUnits=['fixture'])
        self.kp=self.write(self.run/'cleanup.json',self.raw(self.clean))
        self.receipt=dict(status='BROWSING_LINUX_INDEPENDENT_BUILD_PASS',sourceSHA=B,runId=self.run.name,artifactPath=str(self.tree),inventorySha256=self.ip,cleanupSha256=self.kp,buildMode='offline-bwrap',lifecycleScripts=False,activationEligible=False,productionChanged=False,fileCount=len(self.files),lockfiles={n:self.files[n] for n in V['LOCKFILES']})
        self.rp=self.write(self.run/'browsing-receipt.json',self.raw(self.receipt))
        self.console,self.cp=self.make_console(C)
    def tearDown(self):self.tmp.cleanup()
    def raw(self,v):return (json.dumps(v,sort_keys=True)+'\n').encode()
    def write(self,p,raw):
        p.parent.mkdir(parents=True,exist_ok=True)
        q=p.parent
        while q!=self.root:q.chmod(0o700);q=q.parent
        p.write_bytes(raw);p.chmod(0o600)
        return H(raw)
    def make_console(self,sha):
        c=self.root/sha;c.mkdir(mode=0o700)
        for n in (V['LOCK'],V['SESSION'],'package-lock.json'):self.write(c/n,(sha+n).encode())
        f=V['inventory'](c,U)
        return c,self.write(c/'release.json',self.raw(dict(sourceCommit=sha,files=f,lockfileSha256=f['package-lock.json'])))
    def seal(self,c=None,sha=C,pin=None):
        return S['seal'](c or self.console,sha,pin or self.cp,self.run,B,self.rp,self.ip,self.kp,self.store,U,V)
    def test_seal_and_reuse(self):
        a=self.seal();self.assertFalse(a['reused']);self.assertFalse(a['activationEligible'])
        self.assertEqual(Path(a['releasePath']),self.store/C/B)
        self.assertEqual(V['inventory'](Path(a['releasePath']),U),self.files)
        b=self.seal();self.assertTrue(b['reused']);self.assertEqual(a['browsingManifestSha256'],b['browsingManifestSha256'])
    def test_new_console_preserves_old(self):
        a=self.seal();old=Path(a['releasePath'])/'release.json';before=old.read_bytes()
        c,p=self.make_console('c'*40);b=self.seal(c,'c'*40,p)
        self.assertNotEqual(a['releasePath'],b['releasePath']);self.assertEqual(old.read_bytes(),before)
        self.assertEqual(V['inventory'](Path(b['releasePath']),U),self.files)
    def test_artifact_drift(self):
        self.write(self.tree/V['WORKER'],b'drift')
        with self.assertRaisesRegex(ValueError,'SEAL_EVIDENCE_DRIFT'):self.seal()
        self.assertFalse((self.store/C).exists())
    def test_receipt_pin(self):
        self.rp='0'*64
        with self.assertRaisesRegex(ValueError,'SEAL_EVIDENCE_PIN'):self.seal()
    def test_cleanup_drift(self):
        self.clean['after']={'pid':321}
        self.kp=self.write(self.run/'cleanup.json',self.raw(self.clean))
        self.receipt['cleanupSha256']=self.kp
        self.rp=self.write(self.run/'browsing-receipt.json',self.raw(self.receipt))
        with self.assertRaisesRegex(ValueError,'SEAL_CLEANUP_IDENTITY'):self.seal()
    def test_manifest_pin(self):
        with self.assertRaisesRegex(ValueError,'PAIR_MANIFEST_PIN'):self.seal(pin='0'*64)
    def test_existing_pair_drift_never_overwritten(self):
        a=self.seal();p=Path(a['releasePath'])/V['WORKER'];self.write(p,b'drift')
        with self.assertRaisesRegex(ValueError,'PAIR_INVENTORY_DRIFT'):self.seal()
        self.assertEqual(p.read_bytes(),b'drift')
    def test_symlink_evidence(self):
        p=self.tree/V['WORKER'];p.unlink();p.symlink_to(self.tree/V['LOCKFILES'][0])
        with self.assertRaisesRegex(ValueError,'PAIR_LINK_DENIED'):self.seal()
    def test_manifest_in_evidence(self):
        self.write(self.tree/'release.json',b'{}')
        with self.assertRaisesRegex(ValueError,'SEAL_EVIDENCE_DRIFT'):self.seal()
class TerminalRollbackSealTest(unittest.TestCase):
    def setUp(self):
        self.p=runpy.run_path(str(D/'premerge-provision.py'))
        self.a=runpy.run_path(str(D/'browsing-pair-activation-admission.py'))
        self.bridge='b'*40
        self.selected={'guardedRollback':{'sourceSHA':self.bridge}}
    def test_terminal_route_requires_explicit_seal_lock_and_bridge(self):
        route=self.p['terminal_rollback_seal_route'];lock=object()
        self.assertTrue(route(self.selected,self.bridge,lock))
        self.assertFalse(route(self.selected,self.bridge,None))
        self.assertFalse(route(self.selected,'a'*40,lock))
        self.assertFalse(route({},self.bridge,lock))
    def test_general_snapshot_not_replaced(self):
        from unittest.mock import patch
        lock=object();scope=self.p['seal_snapshot'].__globals__
        with patch.dict(scope,{'_snapshot':__import__('unittest.mock',fromlist=['Mock']).Mock(return_value='fixture')}):
            self.assertEqual(self.p['snapshot'](),'fixture')
            scope['_snapshot'].assert_called_once_with(require_admissible=True)
            scope['_snapshot'].reset_mock()
            self.assertEqual(self.p['seal_snapshot'](lock),'fixture')
            scope['_snapshot'].assert_called_once_with(require_admissible=True,seal_lock=lock)
    def ticket(self):
        a=self.a
        doc={k:'a'*64 for k in a['PINS']}
        doc.update({k:'b'*40 for k in ('candidate','signedConsoleSHA','canonicalSHA','browsingSHA','signedBrowsingSHA','browsingCanonicalSHA')})
        doc.update(schemaVersion=1,kind='owner-paired-activation-admission',checkpoint='20261205T180532Z-'+'a'*32,issuedAt=10,expiresAt=20)
        raw=json.dumps(doc,sort_keys=True,separators=(',',':')).encode()
        basis={k:doc[k] for k in a['STATIC']}
        return raw,basis,a['durable_record'](raw,doc,15)
    def test_historical_lease_is_not_new_activation(self):
        raw,basis,record=self.ticket()
        self.assertEqual(self.p['historical_seal_admission'](self.a,raw,basis,record),H(raw))
        with self.assertRaisesRegex(ValueError,'ADMISSION_NOT_CURRENT'):
            self.a['forward'](raw,basis,None,21)
    def test_historical_record_pin_and_time_fail_closed(self):
        raw,basis,record=self.ticket();check=self.p['historical_seal_admission']
        for field,value in (('admissionSha256','0'*64),('registrySha256','0'*64),('admittedAt',20),('candidate','c'*40)):
            with self.subTest(field=field),self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_ADMISSION_DRIFT'):
                check(self.a,raw,basis,dict(record,**{field:value}))
        with self.assertRaisesRegex(ValueError,'ADMISSION_BASIS_DRIFT'):
            check(self.a,raw,dict(basis,registrySha256='0'*64),record)
    def test_runtime_pin_binds_pid_namespace_start_and_cgroup(self):
        pin=self.p['terminal_seal_runtime_pin'];identity=('123','mnt:[42]','0::/system.slice/console-mcp.service\n')
        expected=H(json.dumps(dict(direction='rollback',consolePid=830149,consoleIdentity=list(identity)),sort_keys=True,separators=(',',':')).encode())
        self.assertEqual(pin(830149,identity),expected)
        self.assertNotEqual(pin(830150,identity),expected)
        self.assertNotEqual(pin(830149,('124',*identity[1:])),expected)
        self.assertNotEqual(pin(830149,(identity[0],'mnt:[43]',identity[2])),expected)
    def test_pending_journal_rejected_before_operator_execution(self):
        from unittest.mock import Mock,patch
        fn=self.p['guarded_terminal_rollback_seal'];scope=fn.__globals__
        reader=Mock(side_effect=AssertionError('must not read operators'))
        with patch.dict(scope,{'raw':reader}),patch.object(scope['os'],'getuid',return_value=0),patch.object(scope['os'],'geteuid',return_value=0):
            for journal in ({'phase':'pending','direction':'rollback','decision':None,'intent':'resume_ingress'}, {'phase':'rolled_back','direction':'rollback','decision':'rolled_back','intent':'resume_ingress'}, {'phase':'committed','direction':'forward','decision':'committed','intent':None}):
                with self.subTest(journal=journal),self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_JOURNAL'):
                    fn({'schemaVersion':2},b'{}',self.bridge,'7',journal,{},object())
        reader.assert_not_called()
    def test_terminal_route_cannot_fall_back_to_old_pid(self):
        from unittest.mock import Mock,patch
        scope=self.p['_snapshot'].__globals__
        selected={'candidate':'a'*40,'guardedRollback':{'sourceSHA':self.bridge}}
        controller={'phase':'pending'}
        values={'registry.json':json.dumps(selected).encode(),'transaction.json':json.dumps(controller).encode()}
        runtime='MainPID=7\nActiveState=active\nBindReadOnlyPaths=/opt/console-mcp-deploy/releases/'+self.bridge+'/dist:/home/alex/smartresponse/mcp/console-mcp/dist:rbind\n'
        strict=Mock(side_effect=RuntimeError('STRICT_PATH'))
        terminal=Mock(side_effect=RuntimeError('TERMINAL_PATH'))
        with patch.dict(scope,{'raw':lambda p,*a:values[p.name],'process_identity':lambda p:{'pid':p},'guarded_validated_incumbent':strict,'guarded_terminal_rollback_seal':terminal}),patch.object(scope['subprocess'],'check_output',return_value=runtime):
            with self.assertRaisesRegex(RuntimeError,'TERMINAL_PATH'):
                self.p['seal_snapshot'](object())
            strict.assert_not_called();terminal.assert_called_once()
            with self.assertRaisesRegex(RuntimeError,'STRICT_PATH'):
                self.p['snapshot']()
            strict.assert_called_once()

if __name__=='__main__':unittest.main(verbosity=2)
