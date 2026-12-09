"""Successor transaction integration with real checkpoint, journal, admission
and replay publication. Host/service boundaries are isolated fixtures, not a
claim of live production qualification. No root effects or policy writes.
"""
import ast,copy,hashlib,json,os,runpy,time,unittest,types
from pathlib import Path
from unittest.mock import patch
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
F=runpy.run_path(str(Path(__file__).with_name('browsing-pair-activation-admission-regression.py')))
A=F['A'];C=F['C'];S=F['S'];P=F['P'];R=F['R'];G=F['B']
K=runpy.run_path(str(D/'browsing-pair-checkpoint.py'))
L=runpy.run_path(str(D/'browsing-pair-replay-publication.py'))
PUB=runpy.run_path(str(D/'browsing-pair-publication.py'))
H=runpy.run_path(str(D/'browsing-pair-host-files.py'))
raw=F['raw'];h=F['h']
class Successor(F['Fixture']):
    # Only these new tests are loaded below. Inherited legacy tests keep
    # their separate original regression suite and fixture.
    def setUp(self):
        super().setUp()
        self.is_successor=False
        self.hold_dir=self.root/'hold';self.hold_dir.mkdir(mode=0o700);self.hold_dir.chmod(0o700)
        self.hold=self.hold_dir/L['NAME']
        self.ops=next(ast.literal_eval(n.value) for n in ast.parse((D/'prepare.py').read_text()).body
                      if isinstance(n,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='OPERATORS' for t in n.targets))
        self.members={n:(D/n).read_bytes() for n in self.ops}
        self.reg['operatorHashes']={n:h(v) for n,v in self.members.items()}
        self.ticket['controllerInventorySha256']=h(raw(self.reg['operatorHashes']))
        self.bind_console_worker()
        # Fail with exact field names if this fixture's ticket ever drifts.
        _,basis,_=A['read_basis'](self.session,self.b,sandbox=self.sandbox)
        self.assertEqual({k:self.ticket[k] for k in A['STATIC']},basis)
        # The first generation is actually driven through the state machine,
        # including a predecision failure and rollback with a real deny hold.
        self.failure=('forward','start_worker')
        with self.assertRaises(F['InjectedFailure']):self.begin()
        self.failure=None
        prior=self.recover()
        self.assertEqual(prior['phase'],'rolled_back')
        self.old_registry=(self.root/'registry.json').read_bytes()
        self.old_journal=(self.root/'transaction.json').read_bytes()
        self.old_hold=self.hold.read_bytes()
        self.old_state=copy.deepcopy(prior)
        self.assertEqual(prior['resumeProgress']['evidence']['replayHoldSha256'],h(self.old_hold))
        self.close()
        predecessor,bridge=G['predecessor_record'](self.old_registry,self.old_journal,C['validate'])
        self.g='1'*32;self.cp='20261206T230000Z-'+self.g
        self.is_successor=True
        # The candidate has its own canonical identity and independent ticket.
        candidate='2'*40;self.reg=copy.deepcopy(self.reg)
        self.reg.update(candidate=candidate,sourceSHA=candidate,rollback=bridge['sourceSHA'],checkpoint=self.cp)
        self.maintenance=raw({'fixture':'new-separate-owner-maintenance'})
        approval=h(self.maintenance)
        self.reg['maintenanceBootstrap'].update(incumbentSHA=bridge['sourceSHA'],activationApprovalSha256=approval)
        self.reg['guardedRollback'].update(schemaVersion=2,incumbentSHA=bridge['sourceSHA'],admissionSha256=approval,predecessor=predecessor)
        pair=self.reg['browsingPair'];pair.update(consoleSHA=candidate,consoleManifestSha256='8'*64)
        self.reg['browsingRuntimePlan']['pair']=pair
        self.archive=self.root/'checkpoints'/self.cp
        self.archive.mkdir(parents=True,mode=0o700)
        self.archive.parent.chmod(0o700);self.archive.chmod(0o700)
        for name in ('dropins','deployment-controller','sandbox-units'):
            p=self.archive/name;p.mkdir(mode=0o700);p.chmod(0o700)
        def put(p,v):
            p.write_bytes(v);p.chmod(0o600)
        for name in ('console-mcp.service','environment','process-environment','dropins/90-versioned-runtime.conf'):
            put(self.archive/name,b'fixture')
        old=self.archive/'deployment-controller'
        for n,v in self.members.items():put(old/n,v)
        put(old/'registry.json',self.old_registry);put(old/'transaction.json',self.old_journal)
        witness=dict(checkpoint=predecessor['checkpoint'],bridgeSHA=bridge['sourceSHA'],manifestSha256=bridge['manifestSha256'],
                     activationAdmissionSha256=predecessor['activationAdmissionSha256'],bindingSha256=predecessor['bindingSha256'],
                     runtimeIdentitySha256=predecessor['runtimeIdentitySha256'],replayHoldSha256=predecessor['replayHoldSha256'],
                     sealingOnly=True,activationEligible=False)
        put(self.archive/'successor-predecessor-witness.json',raw(witness))
        put(self.archive/'successor-predecessor-hold',self.old_hold)
        self.reg['checkpointManifestSha256']=K['seal'](self.archive,self.cp,os.getuid())
        self.registry=raw(self.reg);self.put('registry.json',self.registry)
        self.b=C['binding'](self.reg)
        self.proofname='canonical-derivation-'+self.g+'.json';self.ticketname='activation-admission-'+self.g+'.json'
        self.derivation=copy.deepcopy(self.derivation)
        self.derivation.update(schemaVersion=2,consoleBuildSource='canonical',originalConsoleManifestSha256=pair['consoleManifestSha256'],
                               consoleManifestSha256=pair['consoleManifestSha256'])
        self.derivation['console']['canonical']=candidate
        self.sandbox=dict(self.sandbox,sourceSHA=candidate,checkpoint=self.cp,browsingPair=pair)
        self.ticket.update(candidate=candidate,canonicalSHA=candidate,checkpoint=self.cp,registrySha256=h(self.registry),
                           bindingSha256=C['pin'](self.b),controllerInventorySha256=h(raw(self.reg['operatorHashes'])),
                           canonicalBindingSha256=h(raw(self.derivation)),maintenanceApprovalSha256=approval,
                           candidateSandboxSha256=h(raw(self.sandbox)),issuedAt=time.time()-10,expiresAt=time.time()+300)
        self.put(self.proofname,raw(self.derivation));self.put(self.ticketname,raw(self.ticket))
        self.put('maintenance-admission-'+self.g+'.json',self.maintenance)
        self.effects=[]
        self.ingress=dict(open_production_parent=lambda:os.open(self.hold_dir,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW))
        modules={'browsing-pair-checkpoint.py':K,'browsing-pair-guarded-rollback.py':G,
                 'browsing-pair-replay-publication.py':L,'browsing-pair-publication.py':PUB,
                 'browsing-pair-ingress-publication.py':self.ingress}
        def load(n,pins):
            # Test-only UID seam. The exact real operator bytes are still pinned;
            # only host ingress paths are redirected to the private fixture.
            self.assertEqual(h((D/n).read_bytes()),pins[n])
            return modules[n]
        self.loader=patch.dict(S['RootSession'].successor_checkpoint.__globals__,load_operator=load)
        self.loader.start();self.addCleanup(self.loader.stop)
        # The second ticket is separately constructed and independently
        # compared before any attempt to create a successor journal.
    def step(self,direction,step,b):
        state=self.session.read()
        if step=='quiesce':
            if self.is_successor:
                # Actual FileLifecycle dispatch, with external exclusion and
                # service effects simulated. No direct rollover() shortcut.
                f=H['FileLifecycle'].__new__(H['FileLifecycle'])
                f.b=copy.deepcopy(b);f.g=self.g;f.reg=self.reg;f.journal=self.session.read;f.validate=C['validate']
                replay=dict(L,rollover=lambda fd,g,uid,*args,**kw:L['rollover'](fd,g,os.getuid(),*args,**kw))
                f.m={'ingress':self.ingress,'replay':replay}
                f.host=types.SimpleNamespace(session=self.session,assert_external_excluded=lambda g,b:True,
                                             verify_recovery_identity=lambda b:True)
                f.marker_verify=lambda b,g:True
                self.assertTrue(f.publish_replay(self.g,b))
            else:
                fd=os.open(self.hold_dir,os.O_RDONLY|os.O_DIRECTORY)
                try:self.assertTrue(L['publish'](fd,self.g,os.getuid(),self.session.read,self.reg,C['validate'],lambda g,b:True))
                finally:os.close(fd)
        result=super().step(direction,step,b)
        if step=='resume_ingress':
            state=self.session.read()
            state['resumeProgress']['evidence']['replayHoldSha256']=h(self.hold.read_bytes())
            self.session.write(state)
        return result
    def test_successor_integrated_commit(self):
        self.bind(False)
        self.assertEqual(self.session.successor_checkpoint(),(self.old_journal,self.old_hold))
        _,basis,_=A['read_basis'](self.session,self.b,sandbox=self.sandbox)
        self.assertEqual({k:self.ticket[k] for k in A['STATIC']},basis)
        state=self.begin()
        self.assertEqual(state['phase'],'committed')
        self.assertEqual(state['activationAdmission']['admissionSha256'],h(raw(self.ticket)))
        self.assertEqual(self.hold.read_bytes(),L['expected'](self.g,state))
        self.assertNotEqual(self.hold.read_bytes(),self.old_hold)
        self.assertEqual((self.archive/'deployment-controller/transaction.json').read_bytes(),self.old_journal)
        self.assertEqual((self.archive/'successor-predecessor-hold').read_bytes(),self.old_hold)
        self.assertEqual(self.session.successor_checkpoint(),(self.old_journal,self.old_hold))
        self.assertFalse((self.hold_dir/L['RESUME_NAME']).exists())
    def test_successor_integrated_crash_after_rollover(self):
        self.bind(False)
        replace=os.replace
        def fail(src,dst,*args,**kw):
            if dst==L['NAME'] and 'dst_dir_fd' in kw:
                self.assertEqual(self.hold.read_bytes(),self.old_hold)
                replace(src,dst,*args,**kw)
                self.assertNotEqual(self.hold.read_bytes(),self.old_hold)
                raise F['InjectedFailure']('after atomic hold replacement')
            return replace(src,dst,*args,**kw)
        with patch.object(os,'replace',side_effect=fail):
            with self.assertRaises(F['InjectedFailure']):self.begin()
        pending=self.session.read()
        self.assertEqual(pending['phase'],'pending');self.assertEqual(pending['intent'],'quiesce')
        self.assertEqual(self.hold.read_bytes(),L['expected'](self.g,pending))
        with patch('time.time',return_value=self.ticket['expiresAt']+100):terminal=self.recover()
        self.assertEqual(terminal['phase'],'rolled_back')
        self.assertEqual(terminal['activationAdmission'],pending['activationAdmission'])
        self.assertEqual(self.hold.read_bytes(),L['expected'](self.g,terminal))
        self.assertEqual((self.archive/'successor-predecessor-hold').read_bytes(),self.old_hold)
    def test_successor_integrated_checkpoint_drift_denied(self):
        (self.archive/'successor-predecessor-witness.json').write_bytes(b'changed')
        with self.assertRaisesRegex(RuntimeError,'PAIR_CHECKPOINT_INVENTORY_DRIFT'):self.bind(False)
        self.assertEqual((self.root/'transaction.json').read_bytes(),self.old_journal)
        self.assertEqual(self.hold.read_bytes(),self.old_hold);self.assertEqual(self.effects,[])
    def test_successor_integrated_missing_hold_denied(self):
        self.hold.unlink()
        with self.assertRaisesRegex(RuntimeError,'ROOT_SESSION_SUCCESSOR_DENY_ONLY'):self.bind(False)
        self.assertEqual((self.root/'transaction.json').read_bytes(),self.old_journal);self.assertEqual(self.effects,[])
        self.assertFalse(self.hold.exists())
    def test_successor_integrated_expired_ticket_denied(self):
        self.bind(False)
        with self.assertRaisesRegex(ValueError,'ADMISSION_NOT_CURRENT'):self.begin(self.ticket['expiresAt']+100)
        self.assertEqual((self.root/'transaction.json').read_bytes(),self.old_journal)
        self.assertEqual(self.hold.read_bytes(),self.old_hold);self.assertEqual(self.effects,[])
if __name__=='__main__':
    suite=unittest.TestSuite(Successor(n) for n in sorted(vars(Successor)) if n.startswith('test_successor_integrated_'))
    result=unittest.TextTestRunner(verbosity=2).run(suite)
    raise SystemExit(0 if result.wasSuccessful() else 1)
