#!/usr/bin/python3
"""Staged Stage11 admission primitive. No provisioning, no implicit recovery.

Production CLI is fixed to the protected root and service identity. Fixture
configuration is available only via the Python API, not command-line arguments.
This module cannot certify that all producers participate in the protocol.
"""
import argparse,contextlib,fcntl,hashlib,json,os,pathlib,pwd,re,secrets,select,stat,sys,time
from dataclasses import dataclass

ROOT=pathlib.Path("/opt/console-mcp-deploy")
LOCK="admission.lock"
INFLIGHT="admission-inflight"
class AdmissionError(RuntimeError):pass
def require(ok,reason):
 if not ok:raise AdmissionError(reason)
def identity(s):return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink)
def inode(s):return (s.st_dev,s.st_ino)
@dataclass(frozen=True)
class Boundary:
 root:pathlib.Path
 owner_uid:int
 producer_uid:int
 producer_gid:int
 production:bool=False

def production_boundary():
 account=pwd.getpwnam("console-mcp")
 return Boundary(ROOT,0,account.pw_uid,account.pw_gid,True)

class Fence:
 def __init__(self,boundary,mode,timeout=15):
  require(mode in ("shared","exclusive"),"ADMISSION_MODE_INVALID")
  require(type(timeout) in (float,int) and 0<timeout<=60,"ADMISSION_WAIT_INVALID")
  self.b=boundary;self.mode=mode;self.timeout=timeout
  self.root=self.lock=self.markers=None
 def __enter__(self):
  try:
   b=self.b
   require(b.root.is_absolute() and b.root==b.root.resolve(),"ADMISSION_ROOT_PATH")
   if b.production:
    require(b.root==ROOT and b.owner_uid==0,"ADMISSION_PRODUCTION_BOUNDARY")
    require(os.geteuid()==(b.producer_uid if self.mode=="shared" else 0),"ADMISSION_CALLER_UID")
    for p in (pathlib.Path("/"),pathlib.Path("/opt")):
     s=p.lstat()
     require(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,"ADMISSION_ANCESTOR")
   before=b.root.lstat()
   require(stat.S_ISDIR(before.st_mode) and before.st_uid==b.owner_uid and not before.st_mode&0o022,"ADMISSION_ROOT_CUSTODY")
   self.root=os.open(b.root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC)
   require(identity(os.fstat(self.root))==identity(before),"ADMISSION_ROOT_DRIFT")
   self.lock=os.open(LOCK,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=self.root)
   self.markers=os.open(INFLIGHT,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC,dir_fd=self.root)
   self.check()
   until=time.monotonic()+self.timeout
   while True:
    try:
     fcntl.flock(self.lock,(fcntl.LOCK_SH if self.mode=="shared" else fcntl.LOCK_EX)|fcntl.LOCK_NB);break
    except BlockingIOError:
     if time.monotonic()>=until:raise AdmissionError("ADMISSION_BUSY")
     time.sleep(min(.02,max(0,until-time.monotonic())))
   self.check()
   if self.mode=="exclusive":self.assert_empty()
   return self
  except BaseException:
   self.close();raise
 def check(self):
  b=self.b
  rs=os.fstat(self.root);ls=os.fstat(self.lock);ms=os.fstat(self.markers)
  require(rs.st_uid==b.owner_uid and stat.S_ISDIR(rs.st_mode) and not rs.st_mode&0o022 and identity(rs)==identity(b.root.lstat()),"ADMISSION_ROOT_DRIFT")
  require(stat.S_ISREG(ls.st_mode) and ls.st_uid==b.owner_uid and ls.st_gid==b.producer_gid and stat.S_IMODE(ls.st_mode)==0o640 and ls.st_nlink==1,"ADMISSION_LOCK_CUSTODY")
  require(identity(ls)==identity(os.stat(LOCK,dir_fd=self.root,follow_symlinks=False)),"ADMISSION_LOCK_DRIFT")
  require(stat.S_ISDIR(ms.st_mode) and ms.st_uid==b.producer_uid and ms.st_gid==b.producer_gid and stat.S_IMODE(ms.st_mode)==0o700,"ADMISSION_MARKER_CUSTODY")
  require(identity(ms)==identity(os.stat(INFLIGHT,dir_fd=self.root,follow_symlinks=False)),"ADMISSION_MARKER_DIRECTORY_DRIFT")
 def assert_empty(self):
  require(self.mode=="exclusive","ADMISSION_EXCLUSIVE_REQUIRED")
  self.check()
  # A single entry, regardless of type or contents, blocks. No unbounded list.
  with os.scandir(self.markers) as scan:
   require(next(scan,None) is None,"ADMISSION_INFLIGHT_NOT_EMPTY")
  self.check()
 def publish(self):
  require(self.mode=="shared","ADMISSION_SHARED_REQUIRED")
  self.check()
  nonce=secrets.token_hex(24);name=nonce+".json"
  record=json.dumps({"schemaVersion":2,"nonce":nonce,"helperPid":os.getpid(),"helperUid":os.geteuid(),"lockDevice":os.fstat(self.lock).st_dev,"lockInode":os.fstat(self.lock).st_ino,"createdAtNs":time.time_ns()},sort_keys=True,separators=(",",":")).encode()+b"\n"
  fd=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=self.markers)
  try:
   with os.fdopen(fd,"wb",closefd=False) as stream:
    stream.write(record);stream.flush();os.fsync(fd)
   mark=identity(os.fstat(fd))
   require(stat.S_IMODE(os.fstat(fd).st_mode)==0o600 and os.fstat(fd).st_uid==self.b.producer_uid,"ADMISSION_MARKER_FILE_CUSTODY")
   os.fsync(self.markers);self.check()
   return nonce,mark,hashlib.sha256(record).digest()
  finally:os.close(fd)
 def release(self,marker):
  require(self.mode=="shared","ADMISSION_SHARED_REQUIRED")
  nonce,expected,digest=marker;name=nonce+".json"
  self.check()
  fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=self.markers)
  try:
   s=os.fstat(fd)
   require(identity(s)==expected and stat.S_ISREG(s.st_mode) and s.st_size<=4096,"ADMISSION_MARKER_IDENTITY_DRIFT")
   raw=os.read(fd,4097)
   require(len(raw)==s.st_size and hashlib.sha256(raw).digest()==digest,"ADMISSION_MARKER_CONTENT_DRIFT")
   require(identity(os.stat(name,dir_fd=self.markers,follow_symlinks=False))==expected,"ADMISSION_MARKER_NAME_DRIFT")
   self.check()
   os.unlink(name,dir_fd=self.markers);os.fsync(self.markers)
  finally:os.close(fd)
 def close(self):
  for name in ("markers","lock","root"):
   fd=getattr(self,name)
   if fd is not None:os.close(fd);setattr(self,name,None)
 def __exit__(self,*args):self.close()

def frame(value):
 sys.stdout.write(json.dumps(value,separators=(",",":"))+"\n");sys.stdout.flush()

def read_release(nonce,seconds):
 deadline=time.monotonic()+seconds;buf=b""
 while True:
  left=deadline-time.monotonic()
  require(left>0,"ADMISSION_SESSION_TIMEOUT_FENCE_RETAINED")
  if not select.select([sys.stdin.fileno()],[],[],left)[0]:continue
  chunk=os.read(sys.stdin.fileno(),129)
  require(bool(chunk),"ADMISSION_SESSION_LOST_FENCE_RETAINED")
  buf+=chunk;require(len(buf)<=128,"ADMISSION_FRAME_LIMIT")
  if b"\n" in buf:
   require(buf==("RELEASE "+nonce+"\n").encode(),"ADMISSION_RELEASE_INVALID")
   return

def hold_session(boundary,mode,max_seconds,timeout=15):
 require(type(max_seconds) is int and 1<=max_seconds<=(2700 if mode=="shared" else 1200),"ADMISSION_DURATION_INVALID")
 with Fence(boundary,mode,timeout) as fence:
  marker=fence.publish() if mode=="shared" else None
  nonce=marker[0] if marker else secrets.token_hex(24)
  frame({"ok":True,"status":"ADMISSION_LOCKED","mode":mode,"nonce":nonce})
  # Exclusive stays held for the entire session, unlike a one-shot empty scan.
  # Abnormal shared exit never calls release. Exclusive death does not grant
  # admission to a new release: independent release journal recovery is required.
  read_release(nonce,max_seconds)
  if marker:fence.release(marker)
  else:fence.assert_empty()
  frame({"ok":True,"status":"ADMISSION_RELEASED","mode":mode,"nonce":nonce})

def main():
 parser=argparse.ArgumentParser(description=__doc__)
 parser.add_argument("mode",choices=("shared","exclusive"))
 parser.add_argument("--max-seconds",type=int,required=True)
 args=parser.parse_args()
 try:hold_session(production_boundary(),args.mode,args.max_seconds)
 except (AdmissionError,OSError,KeyError) as error:
  print(json.dumps({"ok":False,"status":str(error) if isinstance(error,AdmissionError) else "ADMISSION_BOUNDARY_UNAVAILABLE"}),file=sys.stderr)
  raise SystemExit(2)
if __name__=="__main__":main()
