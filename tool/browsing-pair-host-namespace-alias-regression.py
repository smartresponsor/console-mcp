"""Regression tests for verified host namespace aliases; no host mount or deployment mutations."""
import os,runpy,stat,unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
ROOT=Path(__file__).resolve().parent.parent
SRC=ROOT/'ops/ubuntu/deployment/browsing-pair-independent-witness.py'
M=runpy.run_path(str(SRC),run_name='namespace_fixture')
G=M['classify_nsfs_mounts'].__globals__
ALIAS=str(G['CDP_HOST_ALIAS']);HOST='net:[42]';REFS={HOST:[('/proc/1/ns/net','thread')]}
ROW=(ALIAS,'fixture mount ID')
E={'path':ALIAS,'namespace':HOST,'dev':4,'ino':42}
class Test(unittest.TestCase):
    def classify(self,rows,proof=None,second=None):
        with patch.dict(G,nsfs_mount_rows=lambda:rows,verified_cdp_host_alias=lambda refs:proof):
            return M['classify_nsfs_mounts'](REFS)
    def test_no_mount(self):self.assertEqual(self.classify([]),([],[]))
    def test_other_mount_denied(self):self.assertEqual(self.classify([('/run/foreign','x')]),(['/run/foreign'],[]))
    def test_duplicate_denied(self):self.assertEqual(self.classify([ROW,ROW]),([ALIAS,ALIAS],[]))
    def test_additional_mount_denied(self):self.assertEqual(self.classify([ROW,('/run/foreign','x')]),([ALIAS,'/run/foreign'],[]))
    def test_proven_alias(self):self.assertEqual(self.classify([ROW],E),([],[E]))
    def test_failed_identity_denied(self):
        with patch.dict(G,nsfs_mount_rows=lambda:[ROW],verified_cdp_host_alias=lambda refs:(_ for _ in ()).throw(RuntimeError('identity'))):
            self.assertEqual(M['classify_nsfs_mounts'](REFS),([ALIAS],[]))
    def test_mount_drift_denied(self):
        rows=iter([[ROW],[('changed','x')]])
        with patch.dict(G,nsfs_mount_rows=lambda:next(rows),verified_cdp_host_alias=lambda refs:E):
            self.assertEqual(M['classify_nsfs_mounts'](REFS),([ALIAS],[]))
    def test_second_identity_drift_denied(self):
        obs=iter([E,dict(E,ino=99)])
        with patch.dict(G,nsfs_mount_rows=lambda:[ROW],verified_cdp_host_alias=lambda refs:next(obs)):
            self.assertEqual(M['classify_nsfs_mounts'](REFS),([ALIAS],[]))
    def test_missing_host_reference_denied(self):
        # Concrete verifier must fail before opening mount when host not inventoried.
        fake=SimpleNamespace(st_dev=4,st_ino=42,st_mode=stat.S_IFDIR|0o755,st_uid=0)
        with patch('os.stat',return_value=fake),patch('pathlib.Path.lstat',return_value=fake),patch('os.readlink',return_value=HOST),patch('os.open') as op:
            with self.assertRaisesRegex(RuntimeError,'NOT_INVENTORIED'):M['verified_cdp_host_alias']({})
            op.assert_not_called()
    def test_foreign_namespace_denied(self):
        ns=SimpleNamespace(st_dev=4,st_ino=42,st_mode=stat.S_IFREG|0o444,st_uid=0)
        foreign=SimpleNamespace(st_dev=4,st_ino=99,st_mode=stat.S_IFREG|0o444,st_uid=0)
        directory=SimpleNamespace(st_dev=1,st_ino=2,st_mode=stat.S_IFDIR|0o755,st_uid=0)
        def lstat(p):return foreign if str(p)==ALIAS else directory
        with patch('os.stat',return_value=ns),patch('pathlib.Path.lstat',lstat),patch('os.readlink',return_value=HOST),patch('os.open',return_value=9),patch('os.fstat',return_value=foreign),patch('os.close'):
            with self.assertRaisesRegex(RuntimeError,'ALIAS_IDENTITY'):M['verified_cdp_host_alias'](REFS)
if __name__=='__main__':unittest.main(verbosity=2)
