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
