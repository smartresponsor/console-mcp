"""M4 validation retirement fixture. No live systemd calls or root mutation."""
import hashlib,json,pathlib,runpy,subprocess,tempfile,unittest
from unittest.mock import Mock,patch
D=pathlib.Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
P=runpy.run_path(str(D/'prepare.py'))
F=runpy.run_path(str(D/'browsing-pair-release-fence.py'))
B=runpy.run_path(str(D/'release-broker.py'))
CANDIDATE='console-mcp-candidate-check.service'

class Retirement(unittest.TestCase):
    def props(self,unit):
        return dict(LoadState='loaded',ActiveState='inactive',SubState='dead',MainPID='0',
                    ControlGroup='',Job='',InvocationID='',KillMode='control-group',
                    Restart='no',NeedDaemonReload='no')
    def test_stable_empty_units(self):
        self.assertTrue(F['require_retired'](lambda u:True,self.props))
        for change in ({'MainPID':'123'},{'Job':'1'},{'ActiveState':'activating'},
                       {'Restart':'always'},{'ControlGroup':'/wrong'}):
            with self.assertRaisesRegex(RuntimeError,'RELEASE_CHECK_NOT_RETIRED'):
                F['require_retired'](lambda u:True,lambda u:dict(self.props(u),**change))
        with self.assertRaisesRegex(RuntimeError,'RELEASE_CHECK_CGROUP_NOT_EMPTY'):
            F['require_retired'](lambda u:False,self.props)
        observations=iter([self.props(CANDIDATE),dict(self.props(CANDIDATE),Job='1')])
        with self.assertRaisesRegex(RuntimeError,'RELEASE_CHECK_RETIREMENT_DRIFT'):
            F['require_retired'](lambda u:True,lambda u:next(observations))
    def test_stop_failure_still_witnessed(self):
        ctl=Mock(side_effect=subprocess.TimeoutExpired('stop',45))
        proof=Mock(return_value=True)
        with self.assertRaises(subprocess.TimeoutExpired):
            P['retire_validation_check'](CANDIDATE,{'ctl':ctl},{'require_retired':proof},{'empty':lambda u:True})
        ctl.assert_called_once_with('stop',CANDIDATE)
        proof.assert_called_once()
        proof.reset_mock();proof.side_effect=RuntimeError('populated')
        with self.assertRaisesRegex(RuntimeError,'SANDBOX_RETIREMENT_REVIEW_REQUIRED'):
            P['retire_validation_check'](CANDIDATE,{'ctl':ctl},{'require_retired':proof},{'empty':lambda u:False})
        proof.assert_called_once()
    def test_no_production_stop(self):
        ctl=Mock();proof=Mock()
        with self.assertRaisesRegex(RuntimeError,'SANDBOX_RETIREMENT_SCOPE'):
            P['retire_validation_check']('console-mcp.service',{'ctl':ctl},{'require_retired':proof},{'empty':lambda u:True})
        ctl.assert_not_called();proof.assert_not_called()
    def test_broker_exact_operator_pin_and_registry_drift(self):
        # Exercise the broker byte verification and execution of two inert
        # observer doubles, not the actual root-owned production paths.
        witness=B['validation_retirement_witness'];g=witness.__globals__
        names=('browsing-pair-release-fence.py','browsing-pair-host-service.py')
        with tempfile.TemporaryDirectory() as temp:
            root=pathlib.Path(temp)
            def install(observer):
                members={names[0]:observer,names[1]:b'def empty(unit): return True\n'}
                pins={name:hashlib.sha256(raw).hexdigest() for name,raw in members.items()}
                members['registry.json']=json.dumps({'operatorHashes':pins}).encode()
                for name,raw in members.items():(root/name).write_bytes(raw)
                return members
            members=install(b'def require_retired(empty): return empty("fixture")\n')
            with patch.dict(g,BASE=root,stable_member=lambda p:p.read_bytes()):
                self.assertEqual(witness(),{'registrySha256':hashlib.sha256(members['registry.json']).hexdigest(),'unitsRetired':True})
                (root/names[0]).write_bytes(b'raise AssertionError("must not execute drifted bytes")')
                with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_OPERATOR_DRIFT'):witness()
                install(b'def require_retired(empty): return False\n')
                with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_UNVERIFIED'):witness()
                install(b'import subprocess\ndef require_retired(empty): raise subprocess.TimeoutExpired("fixture",10)\n')
                with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_UNVERIFIED'):witness()
                members=install(b'def require_retired(empty): return True\n')
                def drift(path):
                    raw=path.read_bytes()
                    if path.name==names[1]:(root/'registry.json').write_bytes(b'{}')
                    return raw
                with patch.dict(g,stable_member=drift):
                    with self.assertRaisesRegex(RuntimeError,'RELEASE_VALIDATION_RETIREMENT_REGISTRY_DRIFT'):witness()

if __name__=='__main__':unittest.main(verbosity=2)
