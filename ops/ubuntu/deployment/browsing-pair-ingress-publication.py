"""Durable root-owned ingress marker for the existing paired lifecycle.

The existing deployment lock MUST be held by the caller. Never an entrypoint,
never a legacy ingress witness. An absent marker is open, not authorization.
"""
import ctypes,os,re,stat
from pathlib import Path
MARKER=Path('/var/lib/console-mcp-deployment-quiesce')
NAME=MARKER.name
GEN=re.compile(r'[a-f0-9]{32}')
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def stamp(s):
    return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def parent(fd,uid):
    s=os.fstat(fd)
    need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and not s.st_mode&0o022,'PAIR_INGRESS_PARENT')
def read(fd,uid):
    parent(fd,uid)
    try:f=os.open(NAME,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd)
    except FileNotFoundError:return None
    with os.fdopen(f,'rb') as stream:
        s=os.fstat(stream.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1 and stat.S_IMODE(s.st_mode)==0o644 and s.st_size==33,'PAIR_INGRESS_MEMBER')
        b=stream.read(34)
        need(len(b)==33 and stamp(s)==stamp(os.fstat(stream.fileno()))==stamp(os.stat(NAME,dir_fd=fd,follow_symlinks=False)),'PAIR_INGRESS_MEMBER_DRIFT')
        need(re.fullmatch(rb'[a-f0-9]{32}\n',b) is not None,'PAIR_INGRESS_CONTENT')
        return b[:-1].decode('ascii')
def generation(g):
    need(isinstance(g,str) and GEN.fullmatch(g) is not None,'PAIR_INGRESS_GENERATION')
def noreplace(fd,src,dst):
    fn=ctypes.CDLL(None,use_errno=True).renameat2
    fn.argtypes=(ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint)
    fn.restype=ctypes.c_int
    if fn(fd,os.fsencode(src),fd,os.fsencode(dst),1):
        err=ctypes.get_errno();raise OSError(err,os.strerror(err))
def close(fd,g,uid):
    generation(g);existing=read(fd,uid)
    need(existing is None or existing==g,'PAIR_INGRESS_FOREIGN_GENERATION')
    if existing==g:return True
    temp='.'+NAME+'.'+g+'.tmp'
    # Only this generation's reserved temporary name may be recovered.
    try:s=os.stat(temp,dir_fd=fd,follow_symlinks=False)
    except FileNotFoundError:s=None
    if s is not None:
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1 and stat.S_IMODE(s.st_mode) in (0o600,0o644),'PAIR_INGRESS_TEMP_UNTRUSTED')
        os.unlink(temp,dir_fd=fd);os.fsync(fd)
    f=os.open(temp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=fd)
    with os.fdopen(f,'wb') as stream:
        os.fchmod(stream.fileno(),0o644)
        stream.write((g+'\n').encode('ascii'));stream.flush();os.fsync(stream.fileno())
    noreplace(fd,temp,NAME);os.fsync(fd)
    need(read(fd,uid)==g,'PAIR_INGRESS_CLOSE_UNVERIFIED')
    return True
def reopen(fd,g,uid,journal,reg,validate,verify_selected):
    # Read the durable journal via the existing controller; its validated
    # binding includes candidate, rollback and exact checkpoint digest.
    generation(g)
    state=journal()
    validate(state,reg)
    need(state['binding']['checkpoint'].endswith('-'+g),'PAIR_INGRESS_JOURNAL_GENERATION')
    direction=state['direction']
    selected='committed' if direction=='forward' else 'rolled_back'
    need(state['phase']=='pending' and state['decision']==selected and state['intent']=='resume_ingress','PAIR_INGRESS_NO_DURABLE_RESUME_DECISION')
    need(verify_selected(state['binding'],g,direction) is True,'PAIR_INGRESS_SELECTED_RUNTIME_UNVERIFIED')
    need(journal()==state,'PAIR_INGRESS_JOURNAL_DRIFT')
    current=read(fd,uid)
    need(current is None or current==g,'PAIR_INGRESS_FOREIGN_GENERATION')
    if current is not None:
        os.unlink(NAME,dir_fd=fd);os.fsync(fd)
    need(read(fd,uid) is None,'PAIR_INGRESS_REOPEN_UNVERIFIED')
    return True
def open_production_parent():
    need(os.getuid()==os.geteuid()==0,'PAIR_INGRESS_ROOT_REQUIRED')
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        parent(fd,0)
        for name in MARKER.parent.parts[1:]:
            child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            try:parent(child,0)
            except BaseException:os.close(child);raise
            os.close(fd);fd=child
        return fd
    except BaseException:os.close(fd);raise
def close_for_journal(fd,g,uid,journal,reg,validate):
    generation(g)
    state=journal()
    validate(state,reg)
    need(state['binding']['checkpoint'].endswith('-'+g),'PAIR_INGRESS_JOURNAL_GENERATION')
    need(state['phase']=='pending' and state['intent']=='quiesce' and state['completed']==[] and state['decision'] is None,'PAIR_INGRESS_NO_DURABLE_CLOSE_INTENT')
    need(journal()==state,'PAIR_INGRESS_JOURNAL_DRIFT')
    return close(fd,g,uid)
def close_production(g,journal,reg,validate):
    fd=open_production_parent()
    try:return close_for_journal(fd,g,0,journal,reg,validate)
    finally:os.close(fd)
def reopen_production(g,journal,reg,validate,verify_selected):
    fd=open_production_parent()
    try:return reopen(fd,g,0,journal,reg,validate,verify_selected)
    finally:os.close(fd)
