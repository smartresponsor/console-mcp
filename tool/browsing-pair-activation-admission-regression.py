"""Exact generation admission with actual RootSession and state machine.
All effects are fake; no production paths, privileged operations or policy writes.
"""
import copy,fcntl,hashlib,json,os,runpy,tempfile,time,unittest
from pathlib import Path
from unittest.mock import patch
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
A=runpy.run_path(str(D/'browsing-pair-activation-admission.py'))
C=runpy.run_path(str(D/'browsing-pair-cutover.py'))
S=runpy.run_path(str(D/'browsing-pair-root-session.py'))
P=runpy.run_path(str(D/'browsing-pair-producer-transition.py'))
R=runpy.run_path(str(D/'browsing-pair-resume.py'))
B=runpy.run_path(str(D/'browsing-pair-guarded-rollback.py'))
DEPLOY=runpy.run_path(str(D/'deploy.py'))
def raw(x):return A['canonical'](x)
def h(x):return A['digest'](x)
class InjectedFailure(Exception):pass
class Fixture(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory(prefix='pair-activation-admission-fixture-',dir='/tmp')
        self.addCleanup(self.temp.cleanup)
        self.root=Path(self.temp.name);self.root.chmod(0o700)
        self.g='f'*32;self.cp='20261129T220000Z-'+self.g
        self.now=time.time()
        self.maintenance=raw({'fixture':'separate-owner-maintenance'})
        approval=h(self.maintenance)
        pair=dict(status='BROWSING_PAIR_INVENTORY_PASS',consoleSHA='a'*40,browsingSHA='b'*40,consoleManifestSha256='1'*64,browsingManifestSha256='2'*64,leaseModuleSha256='3'*64,workerSha256='4'*64,policySha256='5'*64,activationEligible=False)
        self.reg=dict(candidate='a'*40,sourceSHA='a'*40,rollback='c'*40,oldPid=7,checkpoint=self.cp,checkpointManifestSha256='6'*64,browsingPair=pair,browsingRuntimePlan=dict(pair=pair,activationEligible=False,baseline=dict(consolePid=7)),operatorHashes={'browsing-pair-activation-admission.py':hashlib.sha256((D/'browsing-pair-activation-admission.py').read_bytes()).hexdigest()},maintenanceBootstrap=dict(schemaVersion=1,incumbentSHA='c'*40,incumbentPid=7,incumbentStartTicks='77',bootId='12345678-1234-1234-1234-123456789abc',browserIdentitySha256='7'*64,externalFencePlanSha256='8'*64,outstandingInventorySha256='9'*64,activationApprovalSha256=approval,unknownOutcomePolicy='preserve_no_automatic_replay'),guardedRollback=dict(schemaVersion=1,sourceSHA='d'*40,incumbentSHA='c'*40,manifestSha256='0'*64,guardHashes={k:'f'*64 for k in B['GUARDS']},admissionSha256=approval))
        self.b=C['binding'](self.reg)
        self.registry=raw(self.reg)
        self.put('registry.json',self.registry)
        self.put('maintenance-admission-'+self.g+'.json',self.maintenance)
        def gitbind(s,c):return dict(signed=s,canonical=c,tree='7'*40,parents=['8'*40,s],pr=1,signedObjectSha256='9'*64,canonicalObjectSha256='a'*64)
        self.derivation=dict(schemaVersion=1,kind='canonical-pair-derivation',console=gitbind('e'*40,'a'*40),browsing=gitbind('f'*40,'b'*40),originalConsoleManifestSha256='b'*64,originalBrowsingManifestSha256='c'*64,consoleManifestSha256=pair['consoleManifestSha256'],browsingManifestSha256=pair['browsingManifestSha256'],consolePayloadSha256='d'*64,browsingPayloadSha256='e'*64,buildFingerprint='f'*16,recompiled=False,activationEligible=False,productionChanged=False,rootCanonicalBindingSha256='1'*64,pairedSealReceiptSha256='2'*64)
        self.proofname='canonical-derivation-'+self.g+'.json'
        self.ticketname='activation-admission-'+self.g+'.json'
        self.put(self.proofname,raw(self.derivation))
        self.sandbox=dict(passed=True,sourceSHA='a'*40,checkpoint=self.cp,browsingPair=pair,buildFingerprint='f'*16,rollbackProofSha256='3'*64)
        self.ticket=dict(schemaVersion=1,kind='owner-paired-activation-admission',candidate='a'*40,signedConsoleSHA='e'*40,canonicalSHA='a'*40,browsingSHA='b'*40,signedBrowsingSHA='f'*40,browsingCanonicalSHA='b'*40,checkpoint=self.cp,registrySha256=h(self.registry),bindingSha256=C['pin'](self.b),controllerInventorySha256=h(raw(self.reg['operatorHashes'])),canonicalBindingSha256=h(raw(self.derivation)),maintenanceApprovalSha256=approval,candidateSandboxSha256=h(raw(self.sandbox)),rollbackSandboxSha256=self.sandbox['rollbackProofSha256'],issuedAt=self.now-60,expiresAt=self.now+120)
        self.put(self.ticketname,raw(self.ticket))
        self.lock=(self.root/'lock').open('a');(self.root/'lock').chmod(0o600)
        fcntl.flock(self.lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        self.addCleanup(self.lock.close)
        self.session=None;self.addCleanup(self.close)
        self.bind(False);self.effects=[];self.failure=None;self.preflight_ok=True
    def put(self,n,v):
        p=self.root/n;p.write_bytes(v);p.chmod(0o600)
    def close(self):
        if self.session is not None:self.session.close();self.session=None
    def bind(self,recover):
        self.close()
        self.session=S['RootSession'](self.lock,self.reg,DEPLOY,base=self.root,uid=os.getuid())
        return self.session.bind_transaction(C['validate'],recover=recover)
    def preflight(self,b):
        self.assertEqual(b,self.b);return self.preflight_ok
    def resume_journal(self):return self.session.read()
    def step(self,direction,step,b):
        s=self.session.read();self.assertEqual(b,self.b)
        self.assertEqual(s['intent'],step);self.assertEqual(s['activationAdmission'],self.session.activation_record)
        self.effects.append((direction,step))
        if (direction,step)==self.failure:raise InjectedFailure(step)
        if step=='quiesce':
            pins={u:dict(unit=u,active=u!=P['WATCHDOG'],invocation='0'*32,mainPid='0' if u in (P['WATCHDOG'],P['TIMER']) else '7',config={'/etc/systemd/system/'+u:'a'*64},conditions=[]) for u in P['UNITS']}
            s['producerProgress']=dict(schemaVersion=1,bindingSha256=s['bindingSha256'],generation=self.g,pins=pins,outcomeSha256='b'*64,closed=list(P['CLOSE']),closeIntent=None,opened=[],openIntent=None)
            self.session.write(s)
        if step=='resume_ingress':
            self.assertEqual(s['decision'],'committed' if direction=='forward' else 'rolled_back')
            s['resumeProgress']=dict(schemaVersion=1,bindingSha256=s['bindingSha256'],generation=self.g,evidence={k:'c'*64 for k in R['PINS']},completed=list(R['STEPS']),intent=None)
            s['producerProgress']['opened']=list(P['OPEN'])
            self.session.write(s)
        return True
    def begin(self,now=None):
        return C['apply'](self.reg,self.session.write,self,activation_admission=lambda b:A['admit_forward'](self.session,b,self.sandbox,time.time() if now is None else now))
    def recover(self):
        state=self.bind(True);A['admit_recovery'](self.session,self.b,state)
        return C['recover'](state,self.reg,self.session.write,self)
    def no_journal(self):
        self.assertFalse((self.root/'transaction.json').exists());self.assertEqual(self.effects,[])
    def denied(self,fn,reason):
        with self.assertRaisesRegex((ValueError,RuntimeError),reason):fn()
    def test_exact_guarded_forward(self):
        s=self.begin();self.assertEqual(s['phase'],'committed')
        self.assertEqual([x[1] for x in self.effects],list(C['FORWARD']))
        self.assertEqual(s['activationAdmission'],self.session.activation_record)
    def test_predecision_guarded_recovery(self):
        self.failure=('forward','start_worker')
        with self.assertRaises(InjectedFailure):self.begin()
        old=self.session.read();self.assertIsNone(old['decision']);self.failure=None
        with patch('time.time',return_value=self.now+1000):s=self.recover()
        self.assertEqual(s['phase'],'rolled_back');self.assertEqual(s['activationAdmission'],old['activationAdmission'])
    def test_postdecision_guarded_recovery(self):
        self.failure=('forward','resume_ingress')
        with self.assertRaises(InjectedFailure):self.begin()
        old=self.session.read();self.assertEqual(old['decision'],'committed');self.failure=None
        with patch('time.time',return_value=self.now+1000):s=self.recover()
        self.assertEqual(s['phase'],'committed');self.assertEqual(s['activationAdmission'],old['activationAdmission'])
        self.assertFalse(any(d=='rollback' for d,_ in self.effects))
    def test_missing_ticket_no_write(self):
        (self.root/self.ticketname).unlink()
        with self.assertRaises(FileNotFoundError):self.begin()
        self.no_journal()
    def test_expired_no_write(self):
        self.denied(lambda:self.begin(self.now+1000),'ADMISSION_NOT_CURRENT');self.no_journal()
    def test_preflight_no_write(self):
        self.preflight_ok=False;self.denied(self.begin,'PAIR_TX_PREFLIGHT_DENIED');self.no_journal()
    def test_wrong_ticket_mode(self):
        (self.root/self.ticketname).chmod(0o640)
        self.denied(self.begin,'ROOT_SESSION_PRIVATE_EVIDENCE');self.no_journal()
    def test_wrong_ticket_pin(self):
        self.put(self.ticketname,raw({**self.ticket,'registrySha256':'0'*64}))
        self.denied(self.begin,'ADMISSION_BASIS_DRIFT');self.no_journal()
    def test_derivation_drift(self):
        self.put(self.proofname,raw({**self.derivation,'buildFingerprint':'0'*16}))
        self.denied(self.begin,'ROOT_SESSION_EVIDENCE_PIN');self.no_journal()
    def test_wrong_canonical_pair(self):
        p=copy.deepcopy(self.derivation);p['console']['canonical']='9'*40;r=raw(p)
        self.put(self.proofname,r);self.put(self.ticketname,raw({**self.ticket,'canonicalBindingSha256':h(r)}))
        self.denied(self.begin,'ADMISSION_CANONICAL_PAIR');self.no_journal()
    def bind_console_worker(self,*,worker_pin=None,include_receipt=True):
        pair=self.reg['browsingPair'];pair['workerSource']='console'
        self.reg['browsingRuntimePlan']['pair']=pair;self.sandbox['browsingPair']=pair
        if include_receipt:
            self.derivation.update(workerSource='console',workerSha256=worker_pin or pair['workerSha256'])
        self.b=C['binding'](self.reg);self.registry=raw(self.reg)
        self.put('registry.json',self.registry);self.put(self.proofname,raw(self.derivation))
        self.ticket.update(registrySha256=h(self.registry),bindingSha256=C['pin'](self.b),
            canonicalBindingSha256=h(raw(self.derivation)),candidateSandboxSha256=h(raw(self.sandbox)))
        self.put(self.ticketname,raw(self.ticket));self.bind(False)
    def test_console_worker_exact_canonical_binding(self):
        self.bind_console_worker()
        self.assertEqual(self.begin()['phase'],'committed')
    def test_console_worker_missing_receipt_fields_denied(self):
        self.bind_console_worker(include_receipt=False)
        self.denied(self.begin,'ADMISSION_CANONICAL_WORKER');self.no_journal()
    def test_console_worker_wrong_pin_denied(self):
        self.bind_console_worker(worker_pin='0'*64)
        self.denied(self.begin,'ADMISSION_CANONICAL_WORKER');self.no_journal()
    def test_broker_ticket_pin_exact(self):
        ticket=h(raw(self.ticket))
        s=C['apply'](self.reg,self.session.write,self,
            activation_admission=lambda b:A['admit_forward'](self.session,b,self.sandbox,time.time(),expected_admission_sha256=ticket))
        self.assertEqual(s['activationAdmission']['admissionSha256'],ticket)
    def test_broker_ticket_pin_mismatch_no_effect(self):
        self.denied(lambda:C['apply'](self.reg,self.session.write,self,
            activation_admission=lambda b:A['admit_forward'](self.session,b,self.sandbox,time.time(),expected_admission_sha256='0'*64)),'ADMISSION_BROKER_TICKET_PIN')
        self.no_journal()
    def test_sandbox_drift(self):
        self.sandbox['rollbackProofSha256']='0'*64
        self.denied(self.begin,'ADMISSION_BASIS_DRIFT');self.no_journal()
    def test_writer_missing_record(self):
        self.denied(lambda:self.session.write(C['initial'](self.reg)),'PAIR_TX_ADMISSION_SCHEMA');self.no_journal()
    def test_writer_expiry_between_callback_and_write(self):
        def admit(b):
            r=A['admit_forward'](self.session,b,self.sandbox,self.now)
            return r
        with patch('time.time',return_value=self.now+1000):
            self.denied(lambda:C['apply'](self.reg,self.session.write,self,activation_admission=admit),'ROOT_SESSION_ADMISSION_EXPIRED_BEFORE_WRITE')
        self.no_journal()
    def test_writer_pin_drift_before_write(self):
        def admit(b):
            r=A['admit_forward'](self.session,b,self.sandbox,self.now)
            self.put(self.ticketname,raw({**self.ticket,'expiresAt':self.now+121}))
            return r
        self.denied(lambda:C['apply'](self.reg,self.session.write,self,activation_admission=admit),'ROOT_SESSION_EVIDENCE_PIN');self.no_journal()
    def test_writer_record_substitution(self):
        self.failure=('forward','quiesce')
        with self.assertRaises(InjectedFailure):self.begin()
        s=self.session.read();s['activationAdmission']['admissionSha256']='0'*64
        self.denied(lambda:self.session.write(s),'ROOT_SESSION_ADMISSION_IMMUTABLE')
    def test_recovery_replaced_ticket(self):
        self.failure=('forward','quiesce')
        with self.assertRaises(InjectedFailure):self.begin()
        self.put(self.ticketname,raw({**self.ticket,'expiresAt':self.now+121}))
        self.denied(self.recover,'ADMISSION_RECOVERY_ORIGINAL_TICKET')
    def test_replay_terminal_generation(self):
        self.begin();self.bind(False)
        self.denied(self.begin,'ADMISSION_GENERATION_CONSUMED')
if __name__=='__main__':unittest.main(verbosity=2)
