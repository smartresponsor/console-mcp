"""Fixture-only successor bridge and replay rollover contracts.
Existing activation, preparation and broker routes are deliberately untouched.
"""
import copy,hashlib,json,os,runpy,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
G=runpy.run_path(str(D/'browsing-pair-guarded-rollback.py'))
R=runpy.run_path(str(D/'browsing-pair-replay-publication.py'))
C=runpy.run_path(str(D/'browsing-pair-cutover.py'))
F=runpy.run_path(str(Path(__file__).with_name('browsing-pair-activation-admission-regression.py')))
def raw(x):return json.dumps(x,sort_keys=True,separators=(',',':')).encode()
def h(x):return hashlib.sha256(x).hexdigest()
class Successor(unittest.TestCase):
    def setUp(self):
        f=F['Fixture']('test_predecision_guarded_recovery')
        self.addCleanup(f.doCleanups);f.setUp()
        f.failure=('forward','start_worker')
        with self.assertRaises(F['InjectedFailure']):f.begin()
        f.failure=None
        s=f.recover();self.assertEqual(s['phase'],'rolled_back')
        self.oldhold=R['expected'](f.g,s)
        s['resumeProgress']['evidence']['replayHoldSha256']=h(self.oldhold)
        self.priorreg=copy.deepcopy(f.reg);self.prior=copy.deepcopy(s)
        self.regraw=f.registry;self.jraw=raw(s)
        self.p,self.oldbridge=G['predecessor_record'](self.regraw,self.jraw,C['validate'])
        self.reg=copy.deepcopy(f.reg);self.g='1'*32
        self.reg.update(candidate='2'*40,sourceSHA='2'*40,rollback=self.oldbridge['sourceSHA'],
                        checkpoint='20261206T230000Z-'+self.g)
        self.reg['maintenanceBootstrap'].update(incumbentSHA=self.reg['rollback'],activationApprovalSha256='5'*64)
        self.reg['guardedRollback'].update(schemaVersion=2,incumbentSHA=self.reg['rollback'],
                                           admissionSha256='5'*64,predecessor=self.p)
        self.witness=dict(checkpoint=self.p['checkpoint'],bridgeSHA=self.oldbridge['sourceSHA'],
                          manifestSha256=self.oldbridge['manifestSha256'],
                          activationAdmissionSha256=self.p['activationAdmissionSha256'],
                          bindingSha256=self.p['bindingSha256'],runtimeIdentitySha256=self.p['runtimeIdentitySha256'],
                          replayHoldSha256=self.p['replayHoldSha256'],sealingOnly=True,activationEligible=False)
        b=copy.deepcopy(s['binding']);b.update(checkpoint=self.reg['checkpoint'],candidate=self.reg['candidate'],
            sourceSHA=self.reg['candidate'],rollback=self.reg['rollback'],
            guardedRollback=copy.deepcopy(self.reg['guardedRollback']),maintenanceBootstrap=copy.deepcopy(self.reg['maintenanceBootstrap']))
        self.s=dict(phase='pending',direction='forward',intent='quiesce',completed=[],decision=None,binding=b,bindingSha256=h(raw(b)))
        self.newhold=R['expected'](self.g,self.s)
        t=tempfile.TemporaryDirectory();self.addCleanup(t.cleanup);self.root=Path(t.name)
        self.fd=os.open(self.root,os.O_RDONLY|os.O_DIRECTORY);self.addCleanup(os.close,self.fd)
        self.put(R['NAME'],self.oldhold)
    def put(self,n,r):
        p=self.root/n;p.write_bytes(r);p.chmod(0o644)
    def bridge(self,reg=None,prior=None,witness=None):
        return G['successor_binding'](self.reg if reg is None else reg,self.regraw,self.jraw if prior is None else raw(prior),
                                      C['validate'],self.witness if witness is None else witness)
    def roll(self,**kw):
        # A fixture callback, not the protected production verifier.
        def validate(s,reg):
            self.assertEqual(s['bindingSha256'],h(raw(s['binding'])))
            self.assertEqual(s['binding']['guardedRollback'],reg['guardedRollback'])
        def predecessor(s,r):
            return self.bridge()==s['binding']['guardedRollback'] and r==self.oldhold
        args=dict(prior_hold=self.oldhold,verify_predecessor=predecessor)
        args.update(kw);external=args.pop('verify_external',lambda g,b:True)
        return R['rollover'](self.fd,self.g,os.getuid(),lambda:copy.deepcopy(self.s),
                             self.reg,validate,external,**args)
    def hold(self):return (self.root/R['NAME']).read_bytes()
    def test_legacy_not_relaxed(self):
        self.assertEqual(self.bridge(),self.reg['guardedRollback'])
        self.assertEqual(G['binding'](self.reg),self.reg['guardedRollback'])
        reg=copy.deepcopy(self.reg);reg['guardedRollback']['predecessor'].pop('journalSha256')
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_PREDECESSOR_SCHEMA'):G['binding'](reg)
        reg=copy.deepcopy(self.reg);reg['guardedRollback'].pop('predecessor');reg['guardedRollback']['schemaVersion']=1
        with self.assertRaisesRegex(RuntimeError,'GUARDED_ROLLBACK_IDENTITY'):G['binding'](reg)
    def test_prior_pending_rejected(self):
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_PREDECESSOR_TERMINAL'):
            self.bridge(prior={**self.prior,'phase':'pending'})
    def test_predecessor_pin_and_live_witness_drift(self):
        reg=copy.deepcopy(self.reg);reg['guardedRollback']['predecessor']['journalSha256']='0'*64
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_PREDECESSOR_DRIFT'):self.bridge(reg=reg)
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_LIVE_WITNESS_DRIFT'):
            self.bridge(witness={**self.witness,'runtimeIdentitySha256':'0'*64})
    def test_old_approval_and_generation_rejected(self):
        reg=copy.deepcopy(self.reg);old=self.oldbridge['admissionSha256']
        reg['guardedRollback']['admissionSha256']=old;reg['maintenanceBootstrap']['activationApprovalSha256']=old
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_NEW_APPROVAL'):self.bridge(reg=reg)
        reg=copy.deepcopy(self.reg);reg['checkpoint']='20261206T230000Z-'+self.p['checkpoint'].rsplit('-',1)[-1]
        with self.assertRaisesRegex(RuntimeError,'SUCCESSOR_GENERATION_REUSE'):self.bridge(reg=reg)
    def test_atomic_rollover_and_recovery(self):
        self.assertTrue(self.roll());self.assertEqual(self.hold(),self.newhold)
        self.assertTrue(self.roll());self.assertEqual(self.hold(),self.newhold)
        self.assertFalse((self.root/R['RESUME_NAME']).exists())
    def test_no_authority_or_bad_archive_no_effect(self):
        for args,reason in [({'verify_predecessor':lambda s,r:False},'REPLAY_SUCCESSOR_AUTHORITY'),
                            ({'verify_external':lambda g,b:False},'REPLAY_SUCCESSOR_AUTHORITY'),
                            ({'prior_hold':b'wrong'},'REPLAY_SUCCESSOR_PRIOR_HOLD')]:
            with self.subTest(reason=reason),self.assertRaisesRegex(RuntimeError,reason):self.roll(**args)
            self.assertEqual(self.hold(),self.oldhold)
    def test_foreign_and_absent_marker_denied(self):
        self.put(R['NAME'],b'foreign')
        with self.assertRaisesRegex(RuntimeError,'REPLAY_SUCCESSOR_FOREIGN_HOLD'):self.roll()
        self.assertEqual(self.hold(),b'foreign')
        (self.root/R['NAME']).unlink()
        with self.assertRaisesRegex(RuntimeError,'REPLAY_SUCCESSOR_FOREIGN_HOLD'):self.roll()
        self.assertFalse((self.root/R['NAME']).exists())
    def test_any_resume_denied(self):
        self.put(R['RESUME_NAME'],b'stale')
        with self.assertRaisesRegex(RuntimeError,'REPLAY_SUCCESSOR_RESUME_PRESENT'):self.roll()
        self.assertEqual(self.hold(),self.oldhold)
        self.assertEqual((self.root/R['RESUME_NAME']).read_bytes(),b'stale')
    def test_failure_before_atomic_replace(self):
        with patch.object(R['rollover'].__globals__['os'],'replace',side_effect=OSError('injected')):
            with self.assertRaisesRegex(OSError,'injected'):self.roll()
        self.assertEqual(self.hold(),self.oldhold);self.assertTrue(self.roll())
    def test_failure_after_atomic_replace(self):
        replace=os.replace
        def fail(*a,**kw):
            self.assertEqual(self.hold(),self.oldhold);replace(*a,**kw)
            self.assertEqual(self.hold(),self.newhold);raise OSError('injected')
        with patch.object(R['rollover'].__globals__['os'],'replace',side_effect=fail):
            with self.assertRaisesRegex(OSError,'injected'):self.roll()
        self.assertEqual(self.hold(),self.newhold);self.assertTrue(self.roll())
    def test_successor_initial_write_requires_checkpoint(self):
        # RootSession cannot create or bind a successor journal with an
        # otherwise structurally valid registry but missing archive.
        S=runpy.run_path(str(D/'browsing-pair-root-session.py'))
        import fcntl
        self.put('registry.json',raw(self.reg))
        self.put('transaction.json',self.jraw)
        lock=(self.root/'lock').open('a');os.fchmod(lock.fileno(),0o600);self.addCleanup(lock.close)
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        session=S['RootSession'](lock,self.reg,{},base=self.root,uid=os.getuid())
        self.addCleanup(session.close)
        with patch.object(session,'successor_checkpoint',side_effect=RuntimeError('FIXTURE_MISSING_CHECKPOINT')):
            with self.assertRaisesRegex(RuntimeError,'FIXTURE_MISSING_CHECKPOINT'):
                session.bind_transaction(lambda s,r:None,recover=False)
        self.assertEqual((self.root/'transaction.json').read_bytes(),self.jraw)
        self.assertFalse(getattr(session,'bound',False))
if __name__=='__main__':unittest.main(verbosity=2)
