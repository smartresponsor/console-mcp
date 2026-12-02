"""Fixture checks for live CDP transition without touching the firewall."""
import importlib.util
from pathlib import Path
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("live", Path(__file__).resolve().parent.parent /
    "ops/ubuntu/deployment/cdp-local-transition.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class Transition(unittest.TestCase):
    def test_kernel_normalization(self):
        a=b'{"nftables":[{"metainfo":{"version":"x"}},{"rule":{"handle":1,"expr":[{"return":null}]}}]}'
        b=b'{"nftables":[{"rule":{"handle":99,"expr":[{"return":null}]}}]}'
        c=b'{"nftables":[{"rule":{"handle":99,"expr":[{"drop":null}]}}]}'
        self.assertEqual(m.kernel_digest(a), m.kernel_digest(b))
        self.assertNotEqual(m.kernel_digest(a), m.kernel_digest(c))

    def test_connection_allow_and_deny(self):
        row="ESTAB 0 0 127.0.0.1:52710 127.0.0.1:9224 users:((node,pid=731610,fd=24)) uid:992 ino:96117460"
        self.assertEqual(m.connections([row]), [("127.0.0.1:52710","127.0.0.1:9224","96117460")])
        for bad in (row.replace("uid:992","uid:65534"), row.replace("uid:992",""),
                    row.replace(":9224",":9230"), row.replace("ino:96117460","")):
            with self.assertRaises(RuntimeError):
                m.connections([bad])

    def test_failed_apply_does_not_delete_foreign_table(self):
        from contextlib import ExitStack
        import json
        policy = b"fixture"
        plan = dict(uids=m.IDS,policy=policy.decode(),policySha256=m.pin(policy))
        for acknowledged in (True,False):
            with ExitStack() as stack:
                def mock(name, **kwargs):
                    return stack.enter_context(patch.object(m,name,**kwargs))
                stack.enter_context(patch.object(m.os,"readlink",return_value="host"))
                stack.enter_context(patch.object(m.os.path,"lexists",return_value=False))
                stack.enter_context(patch.object(m,"POLICY_PIN",m.pin(policy)))
                stack.enter_context(patch.object(m,"PLANNER_PIN",m.pin(policy)))
                stack.enter_context(patch.object(Path,"read_bytes",return_value=policy))
                mock("protected",side_effect=lambda p:p)
                mock("table_exists",side_effect=[False,False,True,False])
                mock("production",return_value={"pid":1})
                mock("processes",return_value={"pid":2})
                mock("live_connections",return_value=[])
                mock("health",side_effect=[{"id":"before"},RuntimeError("HEALTH_FAILED")])
                mock("expected_kernel",return_value="kernel")
                mock("kernel_digest",return_value="kernel")
                receipt=mock("write_receipt")
                calls=[]
                def run(args,data=None):
                    calls.append(args)
                    if args[0]=="/usr/bin/python3":
                        return json.dumps(plan).encode()
                    if args==[m.NFT,"-f","-"] and not acknowledged:
                        raise RuntimeError("CREATE_FAILED")
                    return b""
                mock("run",side_effect=run)
                with self.assertRaisesRegex(RuntimeError,"HEALTH_FAILED" if acknowledged else "OUTCOME_UNKNOWN"):
                    m.transition(Path("/fixture"),m.POLICY_PIN)
                self.assertEqual([m.NFT,"delete","table","inet",m.TABLE] in calls,acknowledged)
                self.assertEqual(receipt.call_count,2 if acknowledged else 1)

    def test_wrong_pin(self):
        with patch.object(m, "run") as run:
            with self.assertRaisesRegex(RuntimeError,"EXACT_POLICY"):
                m.transition(Path("/irrelevant"),"0"*64)
            run.assert_not_called()

    def test_existing_table(self):
        with patch.object(m.os,"readlink",return_value="host"), \
             patch.object(m,"table_exists",return_value=True), patch.object(m,"run") as run:
            with self.assertRaisesRegex(RuntimeError,"EXISTING_TABLE"):
                m.transition(Path("/irrelevant"),m.POLICY_PIN)
            run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
