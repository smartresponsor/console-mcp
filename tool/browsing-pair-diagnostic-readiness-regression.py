#!/usr/bin/env python3
"""Local root-only regression: a slow pre-receive guard must not queue stale peers."""
import errno
import os
import pathlib
import runpy
import socket
import tempfile
import threading
import time
import unittest

SOURCE = pathlib.Path(__file__).resolve().parents[1] / "ops/ubuntu/deployment/browsing-pair-diagnostic-receiver.py"
M = runpy.run_path(str(SOURCE))

@unittest.skipUnless(os.getuid() == os.geteuid() == 0, "root required for isolated receiver fixture")
class Readiness(unittest.TestCase):
    def test_slow_authority_before_listen(self):
        g = "a" * 32
        gid = os.getgid()
        first_receive = True
        observed = []
        def authority(generation, role, action):
            nonlocal first_receive
            self.assertEqual((generation, role), (g, "console"))
            if action == "receive" and first_receive:
                first_receive = False
                time.sleep(2.0)
            return True
        with tempfile.TemporaryDirectory(prefix="diag-ready-") as td:
            d = pathlib.Path(td) / g
            d.mkdir()
            os.chown(d, 0, gid)
            os.chmod(d, 0o710)
            r = M["Receiver"](d, g, "console", authority, gid=gid, fixture=True)
            def publisher():
                end = time.monotonic() + 8
                try:
                    while time.monotonic() < end:
                        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
                            s.settimeout(1.5)
                            try:
                                s.connect(str(r.path))
                            except OSError as e:
                                if e.errno != errno.ECONNREFUSED:
                                    raise
                                time.sleep(0.025)
                                continue
                            # Like the real publisher, discard an expired connection.
                            raw = s.makefile("rb").readline(1025)
                            c = M["decode"](raw)
                            s.sendall(M["encode"](dict(c, state="quiescing", activeCount=0, drained=True)))
                            s.shutdown(socket.SHUT_WR)
                            observed.append("response")
                            return
                    raise TimeoutError("publisher could not connect")
                except BaseException as e:
                    observed.append(e)
            t = threading.Thread(target=publisher, daemon=True)
            try:
                t.start()
                time.sleep(0.1)
                pin = M["identity"](os.getpid())
                result = r.receive(os.getpid(), pin, uid=0, timeout=5)
                self.assertTrue(result["drained"])
                self.assertEqual(result["pid"], os.getpid())
            finally:
                r.close()
                t.join(9)
            self.assertEqual(observed, ["response"])

if __name__ == "__main__":
    unittest.main(verbosity=2)
