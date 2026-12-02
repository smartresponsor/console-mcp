"""Boot guard fixture: no kernel or service mutation."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("boot", Path(__file__).resolve().parent.parent /
    "ops/ubuntu/deployment/cdp-local-boot.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Boot(unittest.TestCase):
    def test_exact_policy(self):
        self.assertEqual(m.pin(m.POLICY), m.POLICY_PIN)

    def test_bound_namespace_requires_mount_and_matches_identity(self):
        from contextlib import ExitStack
        from types import SimpleNamespace
        for mounted, observed, error in (
            (False, (5, 10), "BIND_REQUIRED"),
            (True, (5, 11), "HOST_NAMESPACE"),
            (True, (5, 10), None),
        ):
            with ExitStack() as stack:
                stack.enter_context(patch.object(m.os, "geteuid", return_value=0))
                stack.enter_context(patch.object(m, "protected"))
                stack.enter_context(patch.object(m.os.path, "ismount", return_value=mounted))
                stack.enter_context(patch.object(m.pwd, "getpwnam", side_effect=lambda n: SimpleNamespace(pw_uid=m.IDS[n])))
                ns=stack.enter_context(patch.object(m, "namespace_identity", side_effect=[(5, 10), observed]))
                if error:
                    with self.assertRaisesRegex(RuntimeError,error):
                        m.authority(True)
                    if not mounted:
                        ns.assert_not_called()
                else:
                    m.authority(True)
                    self.assertEqual(ns.call_args_list[1].args[0], m.RUNTIME/"host-netns")

    def test_namespace_preparer_rejects_foreign_mount_namespace(self):
        with patch.object(m.os,"geteuid",return_value=0), patch.object(m,"namespace_identity",side_effect=[(1,2),(1,3)]), patch.object(m,"run") as run:
            with self.assertRaisesRegex(RuntimeError,"HOST_MOUNT_REQUIRED"):
                m.prepare_namespace()
            run.assert_not_called()

    def test_namespace_preparer_reuses_exact_mount(self):
        import tempfile
        from pathlib import Path
        from contextlib import ExitStack
        with tempfile.TemporaryDirectory() as d:
            runtime=Path(d)
            runtime.chmod(0o755)
            with ExitStack() as stack:
                stack.enter_context(patch.object(m,"RUNTIME",runtime))
                stack.enter_context(patch.object(m.os,"geteuid",return_value=0))
                stack.enter_context(patch.object(m,"protected"))
                stack.enter_context(patch.object(m.os.path,"ismount",return_value=True))
                stack.enter_context(patch.object(m,"namespace_identity",return_value=(1,2)))
                run=stack.enter_context(patch.object(m,"run"))
                m.prepare_namespace()
                run.assert_not_called()

    def test_existing_exact_table_no_mutation(self):
        with patch.object(m,"authority"), patch.object(m,"current",return_value=m.KERNEL_PIN), patch.object(m,"run") as run:
            self.assertEqual(m.ensure(True),m.KERNEL_PIN)
            run.assert_not_called()

    def test_foreign_table_refused(self):
        with patch.object(m,"authority"), patch.object(m,"current",return_value="foreign"), patch.object(m,"run") as run:
            with self.assertRaisesRegex(RuntimeError,"KERNEL_DRIFT"):
                m.ensure(True)
            run.assert_not_called()

    def test_verify_absent_refused(self):
        with patch.object(m,"authority"), patch.object(m,"current",return_value=None), patch.object(m,"run") as run:
            with self.assertRaisesRegex(RuntimeError,"TABLE_ABSENT"):
                m.ensure(False)
            run.assert_not_called()

    def test_restore_before_listeners(self):
        with patch.object(m,"authority"), patch.object(m,"current",side_effect=[None,None,m.KERNEL_PIN]), patch.object(m,"run",return_value=b"") as run:
            self.assertEqual(m.ensure(True),m.KERNEL_PIN)
            self.assertEqual(run.call_count,5)
            self.assertEqual(run.call_args.args[0],[m.NFT,"-f","-"])
            self.assertTrue(run.call_args.args[1].startswith(b"create table inet "))

    def test_missing_policy_with_live_listener_refused(self):
        with patch.object(m,"authority"), patch.object(m,"current",return_value=None), patch.object(m,"run",return_value=b"LISTEN") as run:
            with self.assertRaisesRegex(RuntimeError,"ACTIVE_LISTENER"):
                m.ensure(True)
            self.assertEqual(run.call_count,1)

    def test_restore_race_refused(self):
        with patch.object(m,"authority"), patch.object(m,"current",side_effect=[None,"foreign"]), patch.object(m,"run",return_value=b"") as run:
            with self.assertRaisesRegex(RuntimeError,"TABLE_RACE"):
                m.ensure(True)
            self.assertEqual(run.call_count,4)


if __name__ == "__main__":
    unittest.main()
