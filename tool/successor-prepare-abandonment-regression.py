#!/usr/bin/python3
"""Prepare-only owner lifecycle qualification in a private filesystem."""
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import runpy
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

DEPLOY = Path(__file__).resolve().parents[1] / 'ops/ubuntu/deployment'
O = runpy.run_path(str(DEPLOY / 'release-owner-provision.py'))
C = types.SimpleNamespace(**runpy.run_path(str(DEPLOY / 'release-policy-cas.py')))
B = types.SimpleNamespace(**runpy.run_path(str(DEPLOY / 'release-broker.py')))


def encode(value, policy=False):
    if policy:
        return (json.dumps(value, indent=2, sort_keys=True) + '\n').encode()
    return json.dumps(value, sort_keys=True, separators=(',', ':')).encode()


def pin(value):
    return hashlib.sha256(value if isinstance(value, bytes) else encode(value)).hexdigest()


class Abandonment(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.broker_lock, self.controller_lock = self.root / 'broker.lock', self.root / 'lock'
        self.policy_path = self.root / 'broker-policy.json'
        self.put('broker.lock', b'')
        self.put('lock', b'')
        runs, txs = self.root / 'runs', self.root / 'transactions'
        for directory in (runs, txs):
            directory.mkdir(mode=0o700)
        self.broker = types.SimpleNamespace(**vars(B))
        self.broker.TRANSACTIONS = txs
        self.patches(B.abandoned_prepare_inventory.__globals__, RUNS=runs, TRANSACTIONS=txs,
                     protected=lambda path: None)
        fd = os.open(self.root, os.O_RDONLY | os.O_DIRECTORY)
        self.addCleanup(os.close, fd)
        self.fd = fd
        self.patches(O['pinned_private'].__globals__, pinned_private=self.pinned)
        self.owner, self.old_sha, self.next_sha, bridge = 'owner', 'a'*40, 'b'*40, 'c'*40
        self.proof = dict(bridgeSHA=bridge, replayHoldSha256='d'*64, sealingOnly=True, activationEligible=False)
        identity = dict(bootId='boot', startTicks='23', pid='42')
        self.base = dict(runtime=dict(runtime=dict(activeState='active', loadedRelease=bridge, pid='42'),
                         transactionPhase='rolled_back'), processIdentity=identity,
                         protectedState={'registry.json':'1'*64, 'transaction.json':'2'*64})
        self.obs = dict(terminalGuardedRollback=self.proof, registrySha256='1'*64, transactionSha256='2'*64,
                        loadedRelease=bridge, runtime={'MainPID':'42'}, processIdentity=identity)
        self.desired = dict(schemaVersion=1, authorizedSha=self.old_sha, enabledOperations=['prepare'],
                            sourcePath='/home/alex/smartresponse/mcp/.worktrees/old')
        prior = dict(self.desired, authorizedSha='e'*40, enabledOperations=['activate'])
        prior_raw = encode(prior, policy=True)
        prior_pin = pin(prior_raw)
        retirement = dict(kind='terminal-rollback-owner-retirement', policyGeneration=prior_pin, owner='previous',
                          sha=prior['authorizedSha'], baseline=self.base, terminalGuardedRollback=self.proof,
                          automaticRetryAllowed=False, activationEligible=False)
        self.put('owner-retirement-policy-'+prior_pin+'.json', prior_raw)
        self.put('owner-retirement-witness-'+pin(retirement)+'.json', retirement)
        released = dict(schemaVersion=1,state='released',action='release',owner='previous',
                        previousGeneration=prior_pin,transitionId='3'*32,attestationSha256=pin(retirement))
        prior_release_pin = pin(encode(dict(prior, enabledOperations=[], ownerLifecycle=released), policy=True))
        acquisition = dict(schemaVersion=1,kind='terminal-successor-prepare-only',phase='released',owner=self.owner,
                           policyGeneration=prior_release_pin,desiredPolicy=self.desired,baseline=self.base,
                           releasedMarker=released,activationEligible=False,automaticRetryAllowed=False,
                           retirement=dict(retirementWitnessSha256=pin(retirement),terminalGuardedRollback=self.proof))
        self.acquisition_file = 'owner-acquisition-witness-'+pin(acquisition)+'.json'
        self.put(self.acquisition_file, acquisition)
        held = dict(schemaVersion=1,state='held',action='acquire',owner=self.owner,previousGeneration=prior_release_pin,
                    transitionId='4'*32,attestationSha256=pin(acquisition))
        self.policy_raw = encode(dict(self.desired,ownerLifecycle=held,
                                     authorizationLease=dict(owner=self.owner,expiresAt=20)), policy=True)
        self.cfg = B.PolicySnapshot(json.loads(self.policy_raw),pin(self.policy_raw))
        self.put('broker-policy.json', self.policy_raw)
        for id in ('5'*32, '6'*32):
            authority = dict(owner=self.owner,sha=self.old_sha,operation='prepare',policyGeneration=self.cfg.generation,
                             expiresAt=20,sourcePathSha256=pin(self.desired['sourcePath'].encode()))
            tx = dict(schemaVersion=1,transactionId=id,sha=self.old_sha,state='prepare_failed',operation='prepare',
                      releaseOwner={k:authority[k] for k in ('owner','sha','sourcePathSha256')},phaseAuthority=authority,
                      evidence=dict(prepare=dict(ok=False,status='RELEASE_CONTROLLER_FAILED',dispatchAttempted=True,
                      automaticRetryAllowed=False,authorizationReviewRequired=False,phaseAuthority=authority,
                      authorizationAfterDispatch=dict(status='unchanged',acceptedPolicyGeneration=self.cfg.generation,
                          observedPolicyGeneration=self.cfg.generation,automaticRetryAllowed=False))))
            self.put('transactions/'+id+'.json',tx)
        self.put('transactions/'+'7'*32+'.json',
                 dict(transactionId='7'*32,sha='f'*40,state='review_required'))
        inventory, attempts = self.broker.abandoned_prepare_inventory(self.cfg,self.owner)
        self.attempts = attempts
        self.review = dict(schemaVersion=1,purpose='abandon_prepare_without_replay',owner=self.owner,
                           policyGeneration=self.cfg.generation,attempts=attempts,receiptInventorySha256=pin(inventory),
                           reviewer='fixture-root',reviewedAt=10,decisions={k:dict(receiptSha256=inventory['pins'][k],
                           decision='retain_without_replay',rationale='Fixture has independent evidence against any replay.',
                           evidenceSha256=['8'*64]) for k in inventory['unresolved']})

    def patches(self, namespace, **values):
        modifier = patch.dict(namespace, values)
        modifier.start()
        self.addCleanup(modifier.stop)

    def put(self, name, value):
        path = self.root / name
        path.write_bytes(value if isinstance(value, bytes) else encode(value))
        path.chmod(0o600)

    def pinned(self, _cas, _fd, name, expected):
        raw = C._read_regular_at(self.fd,name,os.getuid())
        if pin(raw)!=expected:
            raise RuntimeError('FIXTURE_PIN_DRIFT')
        return raw

    def record(self, review=None, obs=None):
        review = self.review if review is None else review
        obs = dict(self.obs if obs is None else obs,brokerPolicySha256=self.cfg.generation)
        return O['prepare_abandonment_record'](C,self.broker,self.fd,self.cfg,self.base,obs,self.owner,review,pin(review))

    def abandon(self, record):
        def witness(generation, owner, held):
            self.assertEqual((generation,owner),(self.cfg.generation,self.owner))
            self.assertEqual(os.fstat(held.fileno()).st_ino,self.controller_lock.stat().st_ino)
            for path in (self.broker_lock,self.controller_lock):
                with path.open('rb') as other, self.assertRaises(BlockingIOError):
                    fcntl.flock(other,fcntl.LOCK_EX|fcntl.LOCK_NB)
            O['archive_retirement'](C,self.fd,record,pin(record),self.policy_raw,encode(self.review),trusted_uid=os.getuid())
            return self.record()
        return C._release_owner_with_witness(self.policy_path,self.broker_lock,self.controller_lock,
                  self.cfg.generation,self.owner,pin(record),witness,trusted_uid=os.getuid(),abandon_prepare=True)

    def released_proof(self, released, record, sha=None, obs=None):
        cfg = B.PolicySnapshot(json.loads(self.policy_path.read_bytes()),released['generation'])
        return O['retired_prepare_abandonment'](C,self.broker,self.fd,cfg,
                    dict(self.obs if obs is None else obs,brokerPolicySha256=cfg.generation),
                    self.base,pin(record),dict(self.desired,authorizedSha=sha or self.next_sha))

    def test_complete_release_and_fresh_prepare_only_acquire(self):
        before = {p:p.read_bytes() for p in self.broker.TRANSACTIONS.iterdir()}
        record = self.record()
        self.assertEqual(record['attempts'],self.attempts)
        released = self.abandon(record)
        released_policy = json.loads(self.policy_path.read_bytes())
        self.assertEqual(released_policy['enabledOperations'],[])
        self.assertNotIn('authorizationLease',released_policy)
        desired = dict(self.desired,authorizedSha=self.next_sha)
        witness = dict(schemaVersion=1,kind='abandoned-successor-prepare-only',phase='released',
                       owner=self.owner,policyGeneration=released['generation'],
                       releasedMarker=released_policy['ownerLifecycle'],desiredPolicy=desired,
                       leaseSeconds=60,activationEligible=False,automaticRetryAllowed=False)
        def attest(*_):
            self.released_proof(released,record)
            return witness
        C._acquire_owner_with_witness(self.policy_path,self.broker_lock,self.controller_lock,
              released['generation'],self.owner,60,desired,pin(witness),attest,trusted_uid=os.getuid(),
              terminal=True,after_abandonment=True)
        new = json.loads(self.policy_path.read_bytes())
        self.assertEqual(new['enabledOperations'],['prepare'])
        self.assertNotIn('activationAdmissionSha256',new)
        self.assertNotIn('authorizedTransactionId',new)
        self.assertEqual(before,{p:p.read_bytes() for p in self.broker.TRANSACTIONS.iterdir()})

    def test_release_denies_old_sha_and_older_transaction_sha(self):
        record = self.record()
        released = self.abandon(record)
        for sha, reason in ((self.old_sha,'SCOPE'),('f'*40,'REPLAY_DENIED')):
            with self.subTest(sha=sha), self.assertRaisesRegex(RuntimeError,reason):
                self.released_proof(released,record,sha=sha)

    def test_no_implicit_receipt_review(self):
        for key in self.attempts:
            review = copy.deepcopy(self.review)
            del review['decisions'][key]
            with self.assertRaisesRegex(RuntimeError,'HISTORY_SCOPE'):
                self.record(review=review)

    def test_approval_attempt_pin_must_match(self):
        review = copy.deepcopy(self.review)
        review['attempts'].pop(next(iter(self.attempts)))
        with self.assertRaisesRegex(RuntimeError,'REVIEW_SCOPE'):
            self.record(review=review)

    def test_missing_original_acquire_witness_not_synthesized(self):
        (self.root/self.acquisition_file).unlink()
        with self.assertRaises(FileNotFoundError):
            self.record()

    def test_prepared_running_or_unproven_attempts_deny(self):
        name = next(iter(self.attempts))
        tx = json.loads((self.root/name).read_bytes())
        for change, reason in (({'state':'prepared'},'ATTEMPT_UNPROVEN'),
              ({'state':'prepare_running'},'BUSY_OR_UNKNOWN'),
              ({'phaseAuthority':dict(tx['phaseAuthority'],policyGeneration='9'*64)},'ATTEMPT_UNPROVEN'),
              ({'deploymentBinding':{}},'ATTEMPT_UNPROVEN')):
            self.put(name,dict(tx,**change))
            with self.subTest(change=change), self.assertRaisesRegex(RuntimeError,reason):
                self.record()

    def test_predecessor_identity_and_replay_hold_must_match(self):
        for changed in (dict(self.obs,registrySha256='9'*64),
                        dict(self.obs,processIdentity=dict(self.obs['processIdentity'],startTicks='24')),
                        dict(self.obs,terminalGuardedRollback=dict(self.proof,replayHoldSha256='0'*64))):
            with self.assertRaisesRegex(RuntimeError,'PREDECESSOR_DRIFT|ACQUISITION_DRIFT'):
                self.record(obs=changed)

    def test_post_release_receipt_bytes_cannot_change(self):
        record = self.record()
        released = self.abandon(record)
        name = next(iter(self.attempts))
        tx = json.loads((self.root/name).read_bytes())
        self.put(name,dict(tx,updatedAt=123))
        with self.assertRaisesRegex(RuntimeError,'REVIEW_SCOPE'):
            self.released_proof(released,record)

    def test_live_prepare_lease_cannot_be_abandoned(self):
        live = dict(self.cfg,authorizationLease=dict(owner=self.owner,expiresAt=300))
        live_raw = encode(live,policy=True)
        self.put('broker-policy.json',live_raw)
        no_effects = Mock()
        with self.assertRaisesRegex(RuntimeError,'ABANDON_SCOPE'):
            C._release_owner_with_witness(self.policy_path,self.broker_lock,self.controller_lock,
                  pin(live_raw),self.owner,'0'*64,no_effects,trusted_uid=os.getuid(),now=200,abandon_prepare=True)
        no_effects.assert_not_called()
        self.assertEqual(self.policy_path.read_bytes(),live_raw)

    def test_failed_receipt_cannot_be_replayed_through_broker(self):
        tx = Path(next(iter(self.attempts))).stem
        self.patches(B.handle_transaction.__globals__,policy=lambda:self.cfg,
            read_transaction=lambda _:dict(ok=True,transaction=json.loads((self.root/'transactions'/f'{tx}.json').read_bytes())))
        for op in ('validate','activate','rollback'):
            self.assertEqual(B.handle_transaction(dict(operation=op,transactionId=tx,confirmed=True))['status'],
                             'RELEASE_TRANSACTION_PHASE_MISMATCH')
        self.assertEqual(B.handle_transaction(dict(operation='prepare',sha=self.old_sha,confirmed=True))['status'],
                         'RELEASE_POLICY_LEASE_EXPIRED')

    def test_inflight_admission_does_not_publish_receipt_while_cas_holds_lock(self):
        live = B.PolicySnapshot(dict(self.cfg,authorizationLease=dict(owner=self.owner,expiresAt=10**10)),
                                self.cfg.generation)
        write = Mock()
        self.patches(B.handle_transaction.__globals__,policy=lambda:live,LOCK=self.broker_lock,
                     write_transaction=write)
        with self.broker_lock.open('rb') as held:
            fcntl.flock(held,fcntl.LOCK_EX|fcntl.LOCK_NB)
            reply=B.handle_transaction(dict(operation='prepare',sha=self.old_sha,confirmed=True))
        self.assertEqual(reply['status'],'RELEASE_OPERATION_BUSY')
        write.assert_not_called()

    def test_orphan_archive_does_not_release_authority(self):
        record = self.record()
        def crash(*_):
            O['archive_retirement'](C,self.fd,record,pin(record),self.policy_raw,encode(self.review),trusted_uid=os.getuid())
            raise RuntimeError('FIXTURE_INTERRUPTION')
        with self.assertRaisesRegex(RuntimeError,'FIXTURE_INTERRUPTION'):
            C._release_owner_with_witness(self.policy_path,self.broker_lock,self.controller_lock,
                self.cfg.generation,self.owner,pin(record),crash,trusted_uid=os.getuid(),abandon_prepare=True)
        self.assertEqual(self.policy_path.read_bytes(),self.policy_raw)
        with self.assertRaisesRegex(RuntimeError,'EXPLICIT_RELEASE_REQUIRED'):
            C._acquire_owner_with_witness(self.policy_path,self.broker_lock,self.controller_lock,
                self.cfg.generation,self.owner,60,dict(self.desired,authorizedSha=self.next_sha),'0'*64,
                Mock(),trusted_uid=os.getuid(),terminal=True,after_abandonment=True)
        self.abandon(record)

    def test_fresh_independent_m7_gate_stays_mandatory(self):
        request = dict(schemaVersion=3,operators={'release-broker.py':'1'*64},
                       desiredPolicy=dict(self.desired,authorizedSha=self.next_sha),leaseSeconds=60)
        observer = types.SimpleNamespace(seal_snapshot=lambda _:dict(brokerSha256='1'*64))
        self.broker.policy = lambda: self.cfg
        self.broker.premerge_production_snapshot = lambda: self.base
        m7 = Mock(side_effect=RuntimeError('NO_NEW_M7'))
        self.patches(O['successor_witness'].__globals__,retired_prepare_abandonment=lambda *_:{},m7_retired_admission=m7)
        with self.assertRaisesRegex(RuntimeError,'NO_NEW_M7'):
            O['successor_witness'](C,self.broker,observer,self.fd,self.cfg.generation,self.owner,'9'*64,
                                    request,'0'*64,held=object())
        m7.assert_called_once()


if __name__ == '__main__':
    unittest.main(verbosity=2)
