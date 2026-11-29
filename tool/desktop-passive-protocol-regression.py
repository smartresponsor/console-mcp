import importlib.util,json,os,pathlib,socket,sys,threading,time,unittest
P=pathlib.Path(__file__).resolve().parents[1]/'ops/ubuntu/script/desktop-passive-protocol.py'
spec=importlib.util.spec_from_file_location('passive',P);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
T='A'*32
def req(ms=500):return dict(version=2,operation='observe-passive',requestId='fixture',targetId=T,deadlineNs=time.monotonic_ns()+ms*1000000)
class Protocol(unittest.TestCase):
 def run_probe(self,code,ms=500,disconnect=False):
  a,b=socket.socketpair()
  try:
   if disconnect:threading.Timer(.05,b.close).start()
   start=time.monotonic()
   result=m.run_passive(req(ms),a,[sys.executable,'-I','-c',code],os.environ.copy())
   self.assertLess(time.monotonic()-start,2)
   self.assertFalse(result['visibility_verified']);self.assertFalse(result['execution_authorized'])
   return result
  finally:a.close();b.close()
 def test_good(self):
  result=self.run_probe("print("+repr(json.dumps(dict(ok=True,status='PASSIVE_NATIVE_WINDOW_OBSERVED',target_id=T,visibility_verified=True)))+")")
  self.assertTrue(result['ok']);self.assertTrue(result['native_window_observed'])
 def test_nonzero_success_shaped_reply(self):
  result=self.run_probe("print("+repr(json.dumps(dict(ok=True,status='PASSIVE_NATIVE_WINDOW_OBSERVED',target_id=T)))+");raise SystemExit(1)")
  self.assertFalse(result['ok'])
 def test_group_cleanup(self):
  import tempfile
  with tempfile.TemporaryDirectory() as td:
   marker=pathlib.Path(td)/'pid'
   # Both processes are disposable; descendant deliberately keeps stdout open.
   code="import subprocess,sys,time,pathlib; p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(30)']);pathlib.Path("+repr(str(marker))+").write_text(str(p.pid));time.sleep(30)"
   result=self.run_probe(code,350)
   self.assertEqual(result['reason'],'DEADLINE_EXHAUSTED')
   self.assertTrue(marker.exists())
   pid=int(marker.read_text())
   for _ in range(50):
    try:
     raw=pathlib.Path('/proc',str(pid),'stat').read_text()
     if raw[raw.rfind(')')+2:].split()[0] in ('Z','X','x'):break
    except FileNotFoundError:break
    time.sleep(.02)
   else:self.fail('Fixture descendant still running')
 def test_deadline(self):self.assertEqual(self.run_probe('import time;time.sleep(10)',100)['reason'],'DEADLINE_EXHAUSTED')
 def test_disconnect(self):self.assertEqual(self.run_probe('import time;time.sleep(10)',1000,True)['reason'],'PEER_DISCONNECTED')
 def test_oversize(self):self.assertEqual(self.run_probe("print('x'*70000)")['reason'],'RESPONSE_LIMIT')
 def test_wrong_target(self):self.assertFalse(self.run_probe("print("+repr(json.dumps(dict(ok=True,status='PASSIVE_NATIVE_WINDOW_OBSERVED',target_id='B'*32)))+")")['ok'])
 def test_expired(self):
  a,b=socket.socketpair()
  try:self.assertEqual(m.run_passive(req(-1),a,['/nonexistent'],{})['reason'],'DEADLINE_EXHAUSTED')
  finally:a.close();b.close()
 def test_envelope(self):
  for patch in ({'version':True},{'operation':'focus'},{'deadlineNs':True},{'extra':1},{'targetId':'bad'}):
   with self.assertRaises(ValueError):m.parse_envelope(dict(req(),**patch))
if __name__=='__main__':unittest.main()
