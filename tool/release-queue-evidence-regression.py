#!/usr/bin/env python3
"""Exact queue scanner regression in private temporary directories, no live gates."""
import ast,calendar,json,os,pathlib,stat,tempfile,time,unittest
from unittest.mock import patch
SOURCE=pathlib.Path(__file__).resolve().parents[1]/"ops/ubuntu/deployment/gates.py"
def load_queue():
 tree=ast.parse(SOURCE.read_text(),filename=str(SOURCE))
 functions=[n for n in tree.body if isinstance(n,ast.FunctionDef) and (n.name.startswith("queue_") or n.name=="queue")]
 ns=dict(os=os,pathlib=pathlib,json=json,time=time,calendar=calendar,stat=stat)
 exec(compile(ast.Module(body=functions,type_ignores=[]),str(SOURCE),"exec"),ns)
 return ns
class QueueEvidenceTests(unittest.TestCase):
 def setUp(self):
  self.tmp=tempfile.TemporaryDirectory(prefix="queue-evidence-");self.addCleanup(self.tmp.cleanup)
  self.root=pathlib.Path(self.tmp.name);self.engine=self.root/"engine";self.source=self.root/"source"
  self.engine.mkdir();self.source.mkdir();self.ns=load_queue();self.ns["B"]=self.root
 def put(self,path,value):
  path.parent.mkdir(parents=True,exist_ok=True);path.write_text(json.dumps(value));return path
 def scan(self,**kw):return self.ns["queue_snapshot"](self.engine,self.source,**kw)
 def gate(self):
  snap=self.scan()
  with patch.dict(self.ns,queue_snapshot=lambda *a:snap):return self.ns["queue"]()
 def test_empty(self):
  self.assertEqual(self.scan()["checked"],0);self.assertFalse(self.scan()["producerExclusionVerified"]);self.gate()
 def test_live_running(self):
  self.put(self.engine/"a.json",dict(status="running",pid=os.getpid()))
  self.assertEqual(len(self.scan()["active"]),1);self.assertRaisesRegex(RuntimeError,"task queue not empty",self.gate)
 def test_dead_running_blocks(self):
  self.put(self.engine/"a.json",dict(status="running",pid=2147483647))
  x=self.scan();self.assertEqual(len(x["active"]),1);self.assertEqual(len(x["staleDeadProcessRecords"]),1)
  self.assertRaises(RuntimeError,self.gate)
 def test_missing_pid_and_unknown_status(self):
  self.put(self.engine/"a.json",dict(status="future_status"))
  self.assertEqual(self.scan()["activeDetails"][0]["pidSnapshotError"],"INVALID_PID")
  self.assertRaises(RuntimeError,self.gate)
 def test_waiting_user_held(self):
  self.put(self.engine/"a.json",dict(status="waiting_user"));self.assertRaises(RuntimeError,self.gate)
 def test_terminal_engine(self):
  self.put(self.engine/"a.json",dict(status="completed"));self.gate()
 def test_terminal_async_witness(self):
  f=self.source/".console-mcp/command-run/a/state.json"
  self.put(f,dict(status="succeeded",pid=1));self.assertEqual(len(self.scan()["unverifiedTerminalRecords"]),1)
  self.assertRaises(RuntimeError,self.gate)
  self.put(f,dict(status="succeeded",pid=1,processExitObserved=True,outputPersistenceVerified=True,dispatchPhase="spawned"));self.gate()
  self.put(f,dict(status="succeeded",pid=1,processExitObserved=True,outputPersistenceVerified=True,dispatchPhase="recovery_required"));self.assertRaises(RuntimeError,self.gate)
 def test_powershell_run_discovered(self):
  self.put(self.source/".console-mcp/powershell-script-run/a/state.json",dict(status="running"))
  self.assertEqual(self.scan()["checked"],1);self.assertRaises(RuntimeError,self.gate)
 def test_malformed(self):
  (self.engine/"a.json").write_text("{");self.assertRaises(ValueError,self.scan)
 def test_duplicate(self):
  (self.engine/"a.json").write_text('{"status":"running","status":"completed"}');self.assertRaises(ValueError,self.scan)
 def test_nonfinite(self):
  (self.engine/"a.json").write_text('{"status":"completed","n":NaN}');self.assertRaises(ValueError,self.scan)
 def test_schema(self):
  self.put(self.engine/"a.json",[]);self.assertRaises(RuntimeError,self.scan)
 def test_oversized(self):
  (self.engine/"a.json").write_bytes(b"x"*1048577);self.assertRaises(RuntimeError,self.scan)
 def test_symlink_and_hardlink(self):
  f=self.put(self.root/"outside.json",dict(status="completed"));p=self.engine/"a.json";p.symlink_to(f)
  self.assertRaises(RuntimeError,self.scan);p.unlink();os.link(f,p);self.assertRaises(RuntimeError,self.scan)
 def test_metadata_symlink(self):
  (self.source/".console-mcp").symlink_to(self.root/"missing");self.assertRaises(RuntimeError,self.scan)
 def test_missing_state(self):
  (self.source/".console-mcp/command-run/a").mkdir(parents=True);self.assertRaises(FileNotFoundError,self.scan)
 def test_missing_root(self):
  self.engine.rmdir();self.assertRaises(FileNotFoundError,self.scan)
 def test_managed_markers(self):
  for f in [".console-mcp/local-php-server-8000.json",".console-mcp/mobile-edge-server.json","var/.visual-gallery/server.json"]:
   self.put(self.source/f,dict(status="MANAGED_START_PENDING"))
  self.assertEqual(len(self.scan()["managedServerRecords"]),3);self.assertRaises(RuntimeError,self.gate)
 def test_budget(self):
  self.put(self.engine/"a.json",dict(status="completed"));self.assertRaisesRegex(RuntimeError,"BUDGET",lambda:self.scan(max_entries=0))
 def test_pid_reuse_observation(self):
  self.put(self.engine/"a.json",dict(status="running",pid=os.getpid(),startedAt="2000-01-01T00:00:00Z"))
  snapshot=dict(pidPresentAtScan=True,pidStartTicks="100000",pidState="S",pidSnapshotError=None)
  original=pathlib.Path.read_text
  def proc_read(path,*args,**kw):
   if str(path)=="/proc/uptime":return "2000.0 2000.0"
   return original(path,*args,**kw)
  with patch.dict(self.ns,queue_pid_snapshot=lambda pid:dict(snapshot)),patch.object(pathlib.Path,"read_text",proc_read),patch.object(os,"sysconf",return_value=100):
   self.assertEqual(self.scan()["activeDetails"][0]["pidIdentity"],"MISMATCH_OR_AMBIGUOUS")
   self.assertRaises(RuntimeError,self.gate)
 def test_unavailable_proc_identity(self):
  self.put(self.engine/"a.json",dict(status="running",pid=os.getpid()))
  snapshot=dict(pidPresentAtScan=False,pidStartTicks=None,pidState=None,pidSnapshotError="PermissionError")
  with patch.dict(self.ns,queue_pid_snapshot=lambda pid:dict(snapshot)):
   self.assertEqual(self.scan()["activeDetails"][0]["pidIdentity"],"UNVERIFIABLE")
   self.assertRaises(RuntimeError,self.gate)
 def test_drift(self):
  f=self.put(self.engine/"a.json",dict(status="completed"))
  original=self.ns["queue_read_record"]
  def mutate(fd,name):
   value=original(fd,name);self.put(self.engine/"new.json",dict(status="running"));return value
  with patch.dict(self.ns,queue_read_record=mutate):self.assertRaisesRegex(RuntimeError,"DRIFT",self.scan)
if __name__=="__main__":unittest.main(verbosity=2)
