#!/usr/bin/python3
"""The observed Ubuntu shape, exercised in a private filesystem fixture."""
import fcntl
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import Mock, patch

D=Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment'
P=runpy.run_path(str(D/'browsing-pair-publication.py'))
R=runpy.run_path(str(D/'browsing-pair-runtime.py'))
H=runpy.run_path(str(D/'browsing-pair-host-files.py'))
F=runpy.run_path(str(D/'browsing-pair-fixed-host.py'))
G='a'*32
C='b'*40
B='c'*40
U=os.getuid()
PAIR=dict(status='BROWSING_PAIR_INVENTORY_PASS',consoleSHA=C,browsingSHA=B,
          activationEligible=False,**{k:'1'*64 for k in (
          'consoleManifestSha256','browsingManifestSha256','leaseModuleSha256','workerSha256','policySha256')})
BRIDGE=dict(schemaVersion=2,predecessor={'journalSha256':'2'*64})
IDENTITY=dict(dev=26,ino=690148,uid=993,gid=988,mode=0o700)

class Retained(unittest.TestCase):
    def setUp(self):
        t=tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.root=Path(t.name)
        # The shared temp parent can carry default ACLs on native Ubuntu.
        # Normalize this fixture only; the production guard remains exact.
        for name in os.listxattr(self.root):
            if name.startswith('system.posix_acl_'):os.removexattr(self.root,name)
        self.root.chmod(0o700)
        for name in ('opt','opt/console-mcp-deploy','etc','etc/systemd','etc/systemd/system'):
            q=self.root/name;q.mkdir(mode=0o700);q.chmod(0o700)
        self.fd=os.open(self.root,os.O_RDONLY|os.O_DIRECTORY)
        self.addCleanup(os.close,self.fd)
        self.console=R['BASE']/'releases'/C
        self.browsing=R['BASE']/'browsing-releases'/C/B
        self.rendered=R['render'](self.console,self.browsing,PAIR)
        self.original={p:('original:'+p.name).encode() for p in P['FILES']}
        self.prior=dict(phase='rolled_back',decision='rolled_back',direction='rollback',intent=None,
                        binding={'plan':{'schemaVersion':1,'files':P['inventory'](self.original)}})
        self.original[P['FILES'][-1]]=None
        for p,raw in self.original.items():
            if raw is not None:
                q=self.path(p);q.parent.mkdir(exist_ok=True,mode=0o700);q.parent.chmod(0o700);q.write_bytes(raw);q.chmod(0o644)
        self.plan=self.build()
    def path(self,p):return self.root/str(p).lstrip('/')
    def show(self,u,key):
        return {(R['CONSOLE'],'ActiveState'):'active',(R['CONSOLE'],'MainPID'):'12',
                (R['WORKER'],'LoadState'):'loaded',(R['WORKER'],'ActiveState'):'inactive',
                (R['WORKER'],'MainPID'):'0',(R['WATCHDOG'],'ActiveState'):'inactive'}.get((u,key),'')
    def build(self,**kwargs):
        x=dict(bridge=BRIDGE,prior_state=self.prior,observed=P['inventory'](P['snapshot'](self.fd,U)),lease_identity=IDENTITY)
        return R['retained_plan'](self.console,self.browsing,PAIR,self.show,**(x|kwargs))
    def go(self,install):
        return P['reconcile_retained'](self.fd,self.rendered,self.original,self.plan,G,U,install)
    def test_host_publication_requires_absence_and_lease_exclusion(self):
        b=dict(plan=self.plan)
        host=Mock()
        host.assert_excluded=Mock(return_value=True)
        host.ops.switch.absent.return_value=True
        host.ops.switch.verify_legacy_absent.return_value=False
        with self.assertRaisesRegex(RuntimeError,'RUNTIME_ABSENCE'):
            F['FixedHost'].publish_pair(host,b,G,True)
        host.files.publish_pair.assert_not_called()
        host.ops.switch.verify_legacy_absent.return_value=True
        def guard(*a):
            return H['retained_lock_inventory'](directory,U)
        q=self.root/'leases';q.mkdir()
        path=q/('1'*64+'.instance.lock');path.touch(mode=0o600)
        directory=os.open(q,os.O_RDONLY|os.O_DIRECTORY)
        self.addCleanup(os.close,directory)
        host.files.retained_lease_exclusion.side_effect=guard
        with path.open('rb') as holder:
            fcntl.flock(holder,fcntl.LOCK_SH|fcntl.LOCK_NB)
            with self.assertRaisesRegex(RuntimeError,'LEASE_BUSY'):
                F['FixedHost'].publish_pair(host,b,G,True)
        host.files.publish_pair.assert_not_called()
        host.files.publish_pair.side_effect=lambda *a:self.go(a[-1])['activationEligible'] is False
        host.files.lease_custody.return_value=True
        self.assertTrue(F['FixedHost'].publish_pair(host,b,G,True))
        self.assertEqual(P['snapshot'](self.fd,U),self.rendered)
        self.assertTrue(F['FixedHost'].publish_pair(host,b,G,False))
        self.assertEqual(P['snapshot'](self.fd,U),self.original)
        self.assertTrue(path.exists())
    def test_five_exact_pins_and_one_absence(self):
        self.assertEqual(self.build(),self.plan)
        self.assertEqual(sum(v is None for v in self.plan['baseline']['retainedFiles'].values()),1)
        self.assertFalse(self.plan['activationEligible'])
        raw=P['retained_record'](self.original,self.plan)
        self.assertEqual(P['retained_original'](raw,self.plan),self.original)
        with self.assertRaisesRegex(RuntimeError,'ARCHIVE_BYTES'):
            P['retained_original'](raw+b' ',self.plan)
        with self.assertRaisesRegex(ValueError,'RETAINED_SCHEMA'):
            R['validate_retained'](self.plan,dict(schemaVersion=1),self.original)
    def test_successive_retained_rollbacks_use_restored_baseline(self):
        self.go(True)
        self.go(False)
        # A second successor observes the first successor's restored
        # original bytes, not the candidate bytes in its publication plan.
        prior=dict(self.prior,binding={'plan':self.plan})
        self.assertEqual(self.build(prior_state=prior),self.plan)
        self.assertTrue(R['verify_predecessor_inventory'](prior,self.plan['baseline']['retainedFiles']))
        self.assertNotEqual(self.plan['files'],self.plan['baseline']['retainedFiles'])
        # Drive another install/rollback using the accepted retained baseline.
        second=self.build(prior_state=prior)
        for install in (True,False):
            P['reconcile_retained'](self.fd,self.rendered,self.original,second,G,U,install)
        third=dict(prior,binding={'plan':second})
        self.assertEqual(self.build(prior_state=third),second)
        self.assertEqual(P['snapshot'](self.fd,U),self.original)
        self.assertFalse(second['activationEligible'])
    def test_successor_rejects_candidate_bytes_missing_and_foreign_members(self):
        prior=dict(self.prior,binding={'plan':self.plan})
        observed=self.plan['baseline']['retainedFiles']
        cases=[self.plan['files'],dict(observed,**{str(P['FILES'][0]):None}),
               dict(observed,**{str(P['FILES'][0]):'f'*64}),
               {k:v for k,v in observed.items() if k!=str(P['FILES'][0])}]
        for actual in cases:
            with self.subTest(actual=actual),self.assertRaisesRegex(ValueError,'PREDECESSOR_BYTES'):
                R['verify_predecessor_inventory'](prior,actual)
        for phase in ('pending','committed'):
            with self.subTest(phase=phase),self.assertRaisesRegex(ValueError,'PREDECESSOR_TERMINAL'):
                R['verify_predecessor_inventory'](dict(prior,phase=phase,decision=phase),observed)
        for schema in (None,True,3):
            bad=dict(prior,binding={'plan':dict(self.plan,schemaVersion=schema)})
            with self.subTest(schema=schema),self.assertRaisesRegex(ValueError,'PREDECESSOR_SCHEMA'):
                R['verify_predecessor_inventory'](bad,observed)
    def test_foreign_bytes_stop_before_any_effect(self):
        first=self.path(P['FILES'][0]);last=self.path(P['FILES'][-2])
        last.write_bytes(b'foreign')
        with self.assertRaisesRegex(ValueError,'PREDECESSOR_BYTES'):self.build()
        with self.assertRaisesRegex(RuntimeError,'PUBLICATION_DRIFT'):self.go(True)
        self.assertEqual(first.read_bytes(),self.original[P['FILES'][0]])
        self.assertEqual(last.read_bytes(),b'foreign')
    def test_interrupted_install_and_restore_at_every_member(self):
        real=P['retained_write']
        for install in (True,False):
            for index in range(1,7):
                self.go(not install);calls=0
                def fault(*args):
                    nonlocal calls
                    result=real(*args);calls+=1
                    if calls==index:raise OSError('injected interruption after effect')
                    return result
                with patch.dict(P['reconcile_retained'].__globals__,retained_write=fault):
                    with self.assertRaisesRegex(OSError,'injected'):self.go(install)
                self.go(install)
                self.assertEqual(P['snapshot'](self.fd,U),self.rendered if install else self.original)
                self.assertEqual(self.go(install)['changed'],[])
                self.go(not install)
                self.assertEqual(P['snapshot'](self.fd,U),self.original if install else self.rendered)
    def test_stage_recovery_and_archive_mismatch(self):
        p=P['FILES'][0];dest=self.path(p)
        stage=dest.with_name(P['temporary_name'](dest.name,G));stage.write_bytes(b'partial');stage.chmod(0o600)
        self.go(True)
        self.assertFalse(stage.exists())
        self.assertFalse(self.go(False)['activationEligible'])
        self.original[p]=b'changed checkpoint bytes'
        with self.assertRaisesRegex(RuntimeError,'BASELINE_DRIFT'):self.go(True)
    def test_lease_flock_and_barrier_are_preserved(self):
        q=self.root/'leases';q.mkdir()
        path=q/('1'*64+'.instance.lock');path.touch(mode=0o600)
        directory=os.open(q,os.O_RDONLY|os.O_DIRECTORY)
        self.addCleanup(os.close,directory)
        original=path.stat()
        with path.open('rb') as held:
            fcntl.flock(held,fcntl.LOCK_SH|fcntl.LOCK_NB)
            with self.assertRaisesRegex(RuntimeError,'LEASE_BUSY'):
                with H['retained_lock_inventory'](directory,U):self.fail()
        with H['retained_lock_inventory'](directory,U):self.assertTrue(path.exists())
        self.assertEqual(path.stat().st_ino,original.st_ino)
        path.write_bytes(b'1')
        with self.assertRaisesRegex(RuntimeError,'LEASE_MEMBER'):
            with H['retained_lock_inventory'](directory,U):self.fail()
        self.assertEqual(path.read_bytes(),b'1')
    def test_lease_inode_replacement_cannot_be_adopted(self):
        q=self.root/'leases';q.mkdir()
        path=q/('1'*64+'.instance.lock');path.touch(mode=0o600)
        directory=os.open(q,os.O_RDONLY|os.O_DIRECTORY)
        self.addCleanup(os.close,directory)
        with self.assertRaisesRegex(RuntimeError,'LEASE_MEMBER'):
            with H['retained_lock_inventory'](directory,U):
                path.unlink();path.touch(mode=0o600)
        with self.assertRaisesRegex(ValueError,'LEASE_IDENTITY'):
            self.build(lease_identity=dict(IDENTITY,uid=1000))

if __name__=='__main__':unittest.main(verbosity=2)
