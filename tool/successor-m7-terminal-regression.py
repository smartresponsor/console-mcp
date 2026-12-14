"""M7 terminal continuity regression. Fixture only."""
import json,runpy,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
P=runpy.run_path(str(D/'premerge-provision.py'))
PG=P['terminal_continuity'].__globals__
def raw(v):return json.dumps(v,sort_keys=True).encode()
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
if __name__=='__main__':unittest.main(verbosity=2)
