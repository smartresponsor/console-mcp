#!/usr/bin/python3
"""Fixture-only expiry recovery regression. Never touches installed operators."""
import copy
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import time
import types
import unittest
from unittest.mock import patch

ROOT=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
def load(name):
    p=ROOT/name
    m=types.ModuleType(name)
    m.__file__=str(p)
    exec(compile(p.read_bytes(),str(p),'exec'),m.__dict__)
    return m
cas=load('release-policy-cas.py')
prov=load('release-owner-provision.py')
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def pin(v):return hashlib.sha256(raw(v)).hexdigest()
OWNER='fixture-owner';SHA='a'*40;TX='b'*32;APP='c'*64
SOURCE='/home/alex/smartresponse/mcp/.worktrees/fixture'
NOW=1000;EXPIRED=900

def policy(expiry=EXPIRED):
    return dict(schemaVersion=1,authorizedSha=SHA,sourcePath=SOURCE,enabledOperations=['prepare'],
                authorizationLease=dict(owner=OWNER,expiresAt=expiry),
                ownerLifecycle=dict(schemaVersion=1,state='held',action='acquire',owner=OWNER,
                    previousGeneration='d'*64,transitionId='e'*32,attestationSha256='f'*64))

class RecoveryCas(unittest.TestCase):
    def test_historical_prepared_cannot_issue_new_authority(self):
        self.assertFalse(hasattr(cas,'_advance_owner_validate'))
        self.assertFalse(hasattr(cas,'_recover_owner_validate'))
        self.assertFalse(hasattr(prov,'recovery_approval'))
        self.assertFalse(hasattr(prov,'archive_prepared_recovery'))
        with tempfile.TemporaryDirectory() as tmp:
            base=Path(tmp);p=base/'broker-policy.json';lock=base/'broker.lock'
            receipt=base/'transaction-fixture.json'
            receipt.write_bytes(b'{"state":"prepared"}')
            def witness():self.fail('retired issuance must not collect a witness')
            for expiry in (EXPIRED,NOW+1):
                old=policy(expiry);before=raw(old);p.write_bytes(before);p.chmod(0o600)
                for action in ('advance_validate','recover_validate'):
                    with self.subTest(action=action,expiry=expiry):
                        with self.assertRaisesRegex(cas.PolicyConflict,'OWNER_PHASE_ISSUANCE_RETIRED'):
                            cas._replace_if_generation(p,lock,cas.generation(before),OWNER,60,old,
                                NOW,os.geteuid(),binding_check=witness,lifecycle=action)
                        self.assertEqual(p.read_bytes(),before)
                        self.assertEqual(receipt.read_bytes(),b'{"state":"prepared"}')
                        self.assertFalse(lock.exists())

class RecoveryWitness(unittest.TestCase):
    def setUp(self):
        self.cfg=policy()
        self.gen=pin(self.cfg)
        class Snapshot(dict):pass
        self.cfg=Snapshot(self.cfg);self.cfg.generation=self.gen
        authority=dict(owner=OWNER,sourcePathSha256=hashlib.sha256(SOURCE.encode()).hexdigest(),sha=SHA,
                       operation='prepare',policyGeneration=self.gen,expiresAt=EXPIRED)
        identity={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
        self.tx=dict(transactionId=TX,sha=SHA,state='prepared',operation='prepare',updatedAt=EXPIRED-1,
                    phaseAuthority=authority,releaseOwner=identity,
                    evidence=dict(prepare=dict(ok=True,exitCode=0,status='RELEASE_CONTROLLER_COMPLETED',
                    dispatchAttempted=True,automaticRetryAllowed=False,authorizationReviewRequired=False,
                    phaseAuthority=authority,authorizationAfterDispatch=dict(status='unchanged',
                    acceptedPolicyGeneration=self.gen,observedPolicyGeneration=self.gen,automaticRetryAllowed=False))))
        self.baseline=dict(processIdentity=dict(pid='42',bootId='fixture',startTicks='1'),
                      protectedState={'registry.json':'r','transaction.json':'j'},
                      runtime=dict(runtime=dict(pid='42',loadedRelease='old',activeState='active'),transactionPhase='rolled_back'))
        self.completion=dict(schemaVersion=1,baseline=self.baseline)
        self.tx['prepareCompletion']=copy.deepcopy(self.completion)
        self.key='transactions/'+TX+'.json';self.prior=dict(pins={'runs/'+'1'*32+'.json':'x'},unresolved=[])
        self.inventory=dict(pins=dict(self.prior['pins'],**{self.key:'y'}),unresolved=[self.key])
        self.desired={k:self.cfg[k] for k in ('schemaVersion','authorizedSha','sourcePath','enabledOperations')}
        self.source=dict(sha=SHA);self.broker_identity=dict(pid='2')
        self.request=dict(desiredPolicy=self.desired)
        self.acq=dict(schemaVersion=1,kind='abandoned-successor-prepare-only',phase='released',
            owner=OWNER,policyGeneration=self.cfg['ownerLifecycle']['previousGeneration'],desiredPolicy=self.desired,
            activationEligible=False,automaticRetryAllowed=False,acquireRequestSha256='1'*64,
            source=self.source,brokerProcessIdentity=self.broker_identity,baseline=copy.deepcopy(self.baseline),
            retirement=dict(receiptInventorySha256=pin(self.prior)))
        self.members={'browsing-pair-root-session.py':b"def declared_operator_scope(raw,h):return tuple(h)\n",
                      'prepare.py':b"def verify_prepared_successor(reg,source,deploy,held):return None\n",
                      'deploy.py':b"PASS=True\n"}
        hashes={k:hashlib.sha256(v).hexdigest() for k,v in self.members.items()}
        reg=raw(dict(operatorHashes=hashes))
        self.members['registry.json']=reg
        self.tx['deploymentBinding']=dict(registrySha256=hashlib.sha256(reg).hexdigest(),operatorHashes=hashes,pairedJournalBinding={})
        self.broker=types.SimpleNamespace(policy=lambda:self.cfg,SHA=re.compile('[a-f0-9]{40}'),
            authorization_lease_failure=lambda _:'RELEASE_POLICY_LEASE_EXPIRED',
            read_transaction=lambda _:{'ok':True,'transaction':copy.deepcopy(self.tx)},
            prepare_evidence_matches=lambda *_:True,exact_json=json.loads,
            sealed_candidate=lambda _:None,_prepare_completion_observation=lambda _:copy.deepcopy(self.completion),
            terminal_receipt_inventory=lambda:copy.deepcopy(self.inventory),stable_member=lambda p:self.members[p.name])
        for key,value in dict(pinned_private=lambda c,f,n,p:raw(self.acq if n.startswith('owner-acquisition') else self.request),
                              source_witness=lambda *_:self.source,broker_process_witness=lambda *_:self.broker_identity,
                              read_pinned=lambda *_:b'fixture').items():
            original=getattr(prov,key);setattr(prov,key,value)
            self.addCleanup(setattr,prov,key,original)
    def witness(self):return prov.expired_prepared_witness(cas,self.broker,0,self.gen,OWNER,TX,None,{})
    def test_exact_receipt(self):
        w=self.witness()
        self.assertEqual(w['phase'],'prepared');self.assertEqual(w['transactionId'],TX)
        self.assertFalse(w['continuousAuthorizationVerified'])
        self.assertFalse(w['activationAuthorized'])
    def test_failed_receipt(self):
        self.tx['state']='prepare_failed'
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_SCOPE'):self.witness()
    def test_foreign_phase_authority(self):
        self.tx['phaseAuthority']['owner']='other'
        with self.assertRaisesRegex(RuntimeError,'RECEIPT_SCOPE'):self.witness()
    def test_review_required(self):
        self.tx['evidence']['prepare']['authorizationReviewRequired']=True
        with self.assertRaisesRegex(RuntimeError,'AUTHORITY_UNPROVEN'):self.witness()
    def test_completed_after_expiry(self):
        self.tx['updatedAt']=EXPIRED+1
        with self.assertRaisesRegex(RuntimeError,'AUTHORITY_UNPROVEN'):self.witness()
    def test_completion_drift(self):
        self.completion['baseline']['processIdentity']['pid']='43'
        with self.assertRaisesRegex(RuntimeError,'COMPLETION_DRIFT'):self.witness()
    def test_historical_inventory_drift(self):
        self.inventory['pins']['runs/'+'1'*32+'.json']='changed'
        with self.assertRaisesRegex(RuntimeError,'HISTORY_DRIFT'):self.witness()
    def test_operator_drift(self):
        self.members['deploy.py']=b'changed'
        with self.assertRaisesRegex(RuntimeError,'OPERATOR_DRIFT'):self.witness()
    def test_source_drift(self):
        self.source=dict(sha='0'*40)
        with self.assertRaisesRegex(RuntimeError,'SOURCE_OR_BROKER_DRIFT'):self.witness()

if __name__=="__main__":unittest.main(verbosity=2)
