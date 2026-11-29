#!/usr/bin/python3
import importlib.util,json,os,pathlib,select,subprocess,sys,tempfile,time,unittest
HELPER=pathlib.Path(__file__).resolve().parents[1]/"ops/ubuntu/deployment/admission-lock.py"
def load():
 spec=importlib.util.spec_from_file_location("fence_fixture",HELPER)
 mod=importlib.util.module_from_spec(spec);sys.modules[spec.name]=mod;spec.loader.exec_module(mod);return mod
m=load()
CHILD="""import importlib.util,sys,os,pathlib
s=importlib.util.spec_from_file_location('fence_fixture',sys.argv[1]);m=importlib.util.module_from_spec(s);sys.modules[s.name]=m;s.loader.exec_module(m)
try:m.hold_session(m.Boundary(pathlib.Path(sys.argv[2]),os.getuid(),os.getuid(),os.getgid()),sys.argv[3],int(sys.argv[4]),float(sys.argv[5]))
except (m.AdmissionError,OSError) as e: print(str(e),file=sys.stderr);sys.exit(2)
"""
class Tests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(prefix="admission-fixture-");self.addCleanup(self.tmp.cleanup)
  self.root=pathlib.Path(self.tmp.name);self.root.chmod(0o700)
  self.lock=self.root/"admission.lock";self.lock.write_bytes(b"fixture");self.lock.chmod(0o640)
  self.markers=self.root/"admission-inflight";self.markers.mkdir(mode=0o700)
  self.b=m.Boundary(self.root,os.getuid(),os.getuid(),os.getgid())
  self.children=[];self.addCleanup(self.reap)
 def reap(self):
  for p in self.children:
   if p.poll() is None:p.kill()
   p.wait(timeout=5)
   for f in (p.stdin,p.stdout,p.stderr):
    if f and not f.closed:f.close()
 def launch(self,mode="shared",seconds=15,wait=.2):
  p=subprocess.Popen([sys.executable,"-I","-B","-c",CHILD,str(HELPER),str(self.root),mode,str(seconds),str(wait)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE)
  self.children.append(p);return p
 def line(self,p):
  self.assertTrue(select.select([p.stdout],[],[],5)[0],"fixture handshake timeout")
  return json.loads(p.stdout.readline())
 def acquire(self,mode="shared",seconds=15):
  p=self.launch(mode,seconds);hello=self.line(p);self.assertEqual(hello["status"],"ADMISSION_LOCKED");return p,hello["nonce"]
 def release(self,p,nonce):
  p.stdin.write(("RELEASE "+nonce+"\n").encode());p.stdin.flush()
  self.assertEqual(self.line(p)["status"],"ADMISSION_RELEASED");self.assertEqual(p.wait(timeout=5),0)
 def deny(self,mode,reason):
  p=self.launch(mode);self.assertEqual(p.wait(timeout=5),2);self.assertIn(reason,p.stderr.read().decode())
 def test_shared_concurrency_and_exclusive(self):
  a,an=self.acquire();b,bn=self.acquire()
  self.assertEqual(len(list(self.markers.iterdir())),2);self.deny("exclusive","ADMISSION_BUSY")
  self.release(a,an);self.release(b,bn)
  ex,n=self.acquire("exclusive");self.deny("shared","ADMISSION_BUSY");self.release(ex,n)
  s,n=self.acquire();self.release(s,n)
 def test_exclusive_retains_lock(self):
  ex,n=self.acquire("exclusive");time.sleep(.1)
  self.assertIsNone(ex.poll());self.deny("shared","ADMISSION_BUSY");self.release(ex,n)
 def test_sigkill_retains_marker(self):
  p,n=self.acquire();p.kill();p.wait(timeout=5)
  self.assertTrue((self.markers/(n+".json")).is_file());self.deny("exclusive","ADMISSION_INFLIGHT_NOT_EMPTY")
 def test_eof_retains_marker(self):
  p,n=self.acquire();p.stdin.close();self.assertEqual(p.wait(timeout=5),2)
  self.assertTrue((self.markers/(n+".json")).exists());self.deny("exclusive","ADMISSION_INFLIGHT_NOT_EMPTY")
 def test_bad_nonce_retains_marker(self):
  p,n=self.acquire();p.stdin.write(b"RELEASE "+b"f"*48+b"\n");p.stdin.flush()
  self.assertEqual(p.wait(timeout=5),2);self.assertTrue((self.markers/(n+".json")).exists())
 def test_timeout_retains_marker(self):
  p,n=self.acquire(seconds=1);self.assertEqual(p.wait(timeout=5),2);self.deny("exclusive","ADMISSION_INFLIGHT_NOT_EMPTY")
 def test_oversize_retains_marker(self):
  p,n=self.acquire();p.stdin.write(b"x"*129);p.stdin.flush()
  self.assertEqual(p.wait(timeout=5),2);self.assertTrue((self.markers/(n+".json")).exists())
 def test_marker_content_drift(self):
  p,n=self.acquire();f=self.markers/(n+".json");f.write_bytes(b"replacement")
  p.stdin.write(("RELEASE "+n+"\n").encode());p.stdin.flush();self.assertEqual(p.wait(timeout=5),2)
  self.assertEqual(f.read_bytes(),b"replacement")
 def test_marker_replacement(self):
  p,n=self.acquire();f=self.markers/(n+".json");f.rename(self.markers/"retained");f.write_bytes(b"new")
  p.stdin.write(("RELEASE "+n+"\n").encode());p.stdin.flush();self.assertEqual(p.wait(timeout=5),2)
  self.assertTrue(f.exists());self.assertTrue((self.markers/"retained").exists())
 def test_lock_replacement(self):
  p,n=self.acquire();self.lock.rename(self.root/"retained.lock");self.lock.write_bytes(b"new");self.lock.chmod(0o640)
  p.stdin.write(("RELEASE "+n+"\n").encode());p.stdin.flush();self.assertEqual(p.wait(timeout=5),2)
  self.deny("exclusive","ADMISSION_INFLIGHT_NOT_EMPTY")
 def test_missing_lock(self):
  self.lock.unlink();self.deny("shared","No such file");self.assertFalse(self.lock.exists())
 def test_hardlink(self):
  os.link(self.lock,self.root/"alias");self.deny("shared","ADMISSION_LOCK_CUSTODY")
 def test_symlink(self):
  self.lock.rename(self.root/"real");self.lock.symlink_to(self.root/"real");self.assertEqual(self.launch().wait(timeout=5),2)
 def test_writable_lock(self):
  self.lock.chmod(0o660);self.deny("shared","ADMISSION_LOCK_CUSTODY")
 def test_untrusted_marker_dir(self):
  self.markers.chmod(0o770);self.deny("shared","ADMISSION_MARKER_CUSTODY")
 def test_malformed_marker(self):
  (self.markers/"unknown").write_bytes(b"bad");self.deny("exclusive","ADMISSION_INFLIGHT_NOT_EMPTY")
 def test_symlink_marker_blocks(self):
  (self.markers/"unknown").symlink_to(self.root/"missing");self.deny("exclusive","ADMISSION_INFLIGHT_NOT_EMPTY")
 def test_callback_failure_simulated_as_eof(self):
  p,n=self.acquire()
  # A caller with uncertain side effects MUST close without RELEASE.
  p.stdin.close();self.assertEqual(p.wait(timeout=5),2)
  self.deny("exclusive","ADMISSION_INFLIGHT_NOT_EMPTY")
if __name__=="__main__":unittest.main(verbosity=2)
