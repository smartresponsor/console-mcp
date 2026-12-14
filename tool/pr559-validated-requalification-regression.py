#!/usr/bin/python3
"""Historical validated receipt: no fresh managed authority, fixture only."""
import json,os,runpy,tempfile,unittest
from pathlib import Path
from unittest.mock import Mock
C=runpy.run_path(str(Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment/release-policy-cas.py'))
class Recovery(unittest.TestCase):
    def test_retired_requalification_and_activation_no_io(self):
        self.assertNotIn('_recover_owner_validated',C)
        self.assertNotIn('_advance_owner_activate',C)
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);policy=base/'broker-policy.json';lock=base/'broker.lock'
            old=dict(schemaVersion=1,authorizedSha='a'*40,sourcePath='/fixture',
                     enabledOperations=['validate'],authorizedTransactionId='b'*32,
                     authorizationLease=dict(owner='one',expiresAt=900),
                     ownerLifecycle=dict(schemaVersion=1,state='held',action='advance_validate',owner='one',
                        previousGeneration='c'*64,transitionId='d'*32,attestationSha256='e'*64))
            original=json.dumps(old).encode();policy.write_bytes(original);policy.chmod(0o600)
            receipt=base/'transaction-fixture.json';receipt.write_bytes(b'{"state":"validated"}')
            witness=Mock()
            for action in ('recover_validated','advance_activate'):
                for now in (800,1000):
                    with self.subTest(action=action,now=now):
                        with self.assertRaisesRegex(C['PolicyConflict'],'OWNER_PHASE_ISSUANCE_RETIRED'):
                            C['_replace_if_generation'](policy,lock,C['generation'](original),'one',60,old,
                                now,os.geteuid(),binding_check=witness,lifecycle=action)
                        with self.assertRaisesRegex(C['PolicyConflict'],'OWNER_PHASE_ISSUANCE_RETIRED'):
                            C['_check_owner_transition'](old,old,'one',action,now)
                        self.assertEqual(policy.read_bytes(),original)
                        self.assertEqual(receipt.read_bytes(),b'{"state":"validated"}')
                        self.assertFalse(lock.exists())
            witness.assert_not_called()
if __name__=='__main__':unittest.main(verbosity=2)
