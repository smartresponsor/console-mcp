#!/usr/bin/python3
"""Actual private filesystem verification; never open the production store."""
import hashlib,json,os,runpy,tempfile,unittest
from pathlib import Path
from unittest.mock import patch
M=runpy.run_path(str(Path(__file__).resolve().parents[1]/'ops/ubuntu/deployment/browsing-pair-admission.py'))
H=lambda b:hashlib.sha256(b).hexdigest()
class DescriptorTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix='release-descriptor-')
        self.addCleanup(self.tmp.cleanup)
        self.root=Path(self.tmp.name)/('a'*40);self.root.mkdir(mode=0o700)
        self.uid=os.getuid()
        self.f=self.root/'payload';self.f.write_bytes(b'payload');self.f.chmod(0o600)
        self.manifest=self.root/'release.json'
        self.write({'payload':H(b'payload')})
    def write(self,files):
        self.raw=json.dumps(dict(sourceCommit=self.root.name,buildFingerprint='legacy',files=files)).encode()
        self.manifest.write_bytes(self.raw);self.manifest.chmod(0o600)
    def verify(self):
        return M['verify_release'](self.root,self.uid)
    def deny(self):
        with self.assertRaises((ValueError,OSError)):self.verify()
    def test_legacy_and_exact_pair(self):
        self.assertEqual(self.verify()['buildFingerprint'],'legacy')
        self.assertEqual(M['verify_tree'](self.root,self.root.name,H(self.raw),self.uid)['sourceCommit'],self.root.name)
        with self.assertRaisesRegex(ValueError,'MANIFEST_PIN'):M['verify_tree'](self.root,self.root.name,'b'*64,self.uid)
    def test_member_hardlink(self):
        os.link(self.f,self.root/'alias');self.write({'payload':H(b'payload'),'alias':H(b'payload')});self.deny()
    def test_manifest_hardlink(self):
        os.link(self.manifest,Path(self.tmp.name)/'alias');self.deny()
    def test_fifo_denied_without_open(self):
        os.mkfifo(self.root/'fifo',0o600);self.deny()
    def test_manifest_duplicate(self):
        self.manifest.write_text('{"files":{},"files":{"payload":"x"}}');self.deny()
    def test_manifest_nonfinite(self):
        self.manifest.write_text('{"files":{"payload":"x"},"other":NaN}');self.deny()
    def test_manifest_limit(self):
        with self.manifest.open('wb') as f:f.truncate(M['MANIFEST_LIMIT']+1)
        self.deny()
    def test_member_writable(self):
        self.f.chmod(0o660);self.deny()
    def test_root_symlink(self):
        moved=self.root.with_name('moved');self.root.rename(moved);self.root.symlink_to(moved,target_is_directory=True);self.deny()
    def test_relative_link(self):
        d=self.root/'node_modules';d.mkdir(mode=0o700);(d/'link').symlink_to('../payload')
        self.write({'payload':H(b'payload'),'node_modules/link':'link:../payload'})
        self.verify();M['verify_tree'](self.root,self.root.name,H(self.raw),self.uid)
    def test_link_escape(self):
        outside=Path(self.tmp.name)/'outside';outside.write_bytes(b'x')
        (self.root/'link').symlink_to('../outside')
        self.write({'payload':H(b'payload'),'link':'link:../outside'});self.deny()
    def test_link_chain_denied(self):
        (self.root/'alias').symlink_to('payload');(self.root/'link').symlink_to('alias')
        self.write({'payload':H(b'payload'),'alias':'link:payload','link':'link:alias'});self.deny()
    def test_link_intermediate_symlink_denied(self):
        d=self.root/'dir';d.mkdir(mode=0o700);(self.root/'alias').symlink_to('dir')
        (self.root/'link').symlink_to('alias/../payload')
        self.write({'payload':H(b'payload'),'alias':'link:dir','link':'link:alias/../payload'});self.deny()
    def test_open_race(self):
        actual=os.open;done=False
        def swap(name,flags,*args,**kwargs):
            nonlocal done
            if name=='payload' and kwargs.get('dir_fd') is not None and not done:
                done=True;self.f.rename(self.root/'old');self.f.write_bytes(b'payload');self.f.chmod(0o600)
            return actual(name,flags,*args,**kwargs)
        with patch.object(os,'open',side_effect=swap):self.deny()
        self.assertTrue(done)
    def test_root_path_replacement(self):
        original=M['_recheck_root'];gl=original.__globals__
        def swap(root,uid,fd,before):
            root.rename(root.with_name('moved'));root.mkdir(mode=0o700);return original(root,uid,fd,before)
        with patch.dict(gl,_recheck_root=swap):self.deny()
    def test_manifest_drift_after_inventory(self):
        original=M['_inventory'];gl=original.__globals__
        def change(*a,**kw):
            files=original(*a,**kw);self.manifest.write_bytes(self.raw+b' ');return files
        with patch.dict(gl,_inventory=change):self.deny()
    def test_entry_bound(self):
        with patch.dict(M['_inventory'].__globals__,MAX_FILES=1):self.deny()
    def test_production_uid_not_fixture_uid(self):
        if self.uid==0:self.fail('This fixture must run unprivileged')
        with self.assertRaises((ValueError,OSError)):M['verify_release'](self.root,0)
if __name__=='__main__':unittest.main()
