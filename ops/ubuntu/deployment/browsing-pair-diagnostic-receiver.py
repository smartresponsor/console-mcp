"""Status-only AF_UNIX receiver for the existing root lifecycle.
No service, TCP, firewall, browser or transaction effects.
Host must supply independently verified generation/role authority and MainPID.
"""
import array, hashlib, json, os, re, secrets, socket, stat, struct, time
from pathlib import Path
GEN=re.compile(r'[a-f0-9]{32}')
ROLES=('console','worker')
MAX=1024
CRED=struct.Struct('3i')
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def unique(pairs):
    out={}
    for k,v in pairs:
        need(k not in out,'DIAG_DUPLICATE_KEY');out[k]=v
    return out
def decode(raw):
    need(len(raw)<=MAX and raw.endswith(b'\n') and raw.count(b'\n')==1,'DIAG_FRAME')
    try:return json.loads(raw,object_pairs_hook=unique)
    except (ValueError,UnicodeError) as e:raise RuntimeError('DIAG_JSON') from e
def encode(obj):
    return (json.dumps(obj,sort_keys=True,separators=(',',':'))+'\n').encode()
def identity(pid):
    need(type(pid) is int and pid>0,'DIAG_PID')
    p=Path('/proc')/str(pid)
    def sample():
        fields=(p/'stat').read_text().rsplit(')',1)[1].split()
        s=dict(x.split(':',1) for x in (p/'status').read_text().splitlines() if ':' in x)
        need(fields[0] not in ('Z','X','x'),'DIAG_PROCESS_DEAD')
        return (fields[19],tuple(map(int,s['Uid'].split())),tuple(map(int,s['Gid'].split())),
                (p/'cgroup').read_text(),os.readlink(p/'ns/mnt'),os.readlink(p/'ns/pid'),
                Path('/proc/sys/kernel/random/boot_id').read_text().strip())
    a=sample();need(a==sample(),'DIAG_PROCESS_DRIFT');return a
def stamp(s):
    return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,stat.S_IMODE(s.st_mode),s.st_nlink,stat.S_IFMT(s.st_mode))
def no_acl(path):
    need(not any(x in ('system.posix_acl_access','system.posix_acl_default') for x in os.listxattr(path,follow_symlinks=False)),'DIAG_ACL')
def dir_pin(path,mode,gid):
    s=path.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and s.st_gid==gid and stat.S_IMODE(s.st_mode)==mode,'DIAG_DIRECTORY')
    no_acl(path);return stamp(s)
def remaining(deadline):
    n=deadline-time.monotonic();need(n>0,'DIAG_TIMEOUT');return n
def recv_frame(conn,peer,deadline):
    buf=bytearray()
    while True:
        conn.settimeout(remaining(deadline))
        try:raw,anc,flags,_=conn.recvmsg(MAX+1-len(buf),socket.CMSG_SPACE(CRED.size),socket.MSG_CMSG_CLOEXEC)
        except TimeoutError as e:raise RuntimeError('DIAG_TIMEOUT') from e
        # Never accept passed descriptors; close any delivered by the kernel.
        for lev,typ,data in anc:
            if lev==socket.SOL_SOCKET and typ==socket.SCM_RIGHTS:
                fds=array.array('i');fds.frombytes(data[:len(data)//fds.itemsize*fds.itemsize])
                for fd in fds:os.close(fd)
        need(not flags&(socket.MSG_CTRUNC|socket.MSG_TRUNC),'DIAG_ANCILLARY_TRUNCATED')
        if not raw:
            need(not any(t==socket.SCM_RIGHTS for _,t,_ in anc),'DIAG_ANCILLARY')
            break
        need(len(anc)==1 and anc[0][:2]==(socket.SOL_SOCKET,socket.SCM_CREDENTIALS) and len(anc[0][2])==CRED.size,'DIAG_SENDER_CREDENTIALS')
        need(CRED.unpack(anc[0][2])==peer,'DIAG_SENDER_MISMATCH')
        buf.extend(raw);need(len(buf)<=MAX,'DIAG_OVERSIZE')
    return decode(bytes(buf))
class Receiver:
    def __init__(self,directory,generation,role,authority,gid=1001,*,fixture=False):
        need(os.getuid()==os.geteuid()==0,'DIAG_ROOT_REQUIRED')
        need(type(generation) is str and GEN.fullmatch(generation) and role in ROLES,'DIAG_SCOPE')
        self.directory=Path(directory);self.g=generation;self.role=role;self.authority=authority;self.gid=gid
        need(self.directory.is_absolute() and self.directory.resolve(strict=True)==self.directory and self.directory.name==generation,'DIAG_PATH')
        need(type(fixture) is bool,'DIAG_FIXTURE_MODE')
        self.fixture=fixture
        need(fixture or self.directory==Path('/run/console-mcp-diagnostic')/generation,'DIAG_PRODUCTION_PATH')
        self.parents=self.parent_pins()
        self.dp=dir_pin(self.directory,0o710,gid)
        self.path=self.directory/(role+'.sock')
        need(len(os.fsencode(self.path))<108,'DIAG_PATH_LENGTH')
        self.guard('bind',socket_pin=False)
        self.sock=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
        self.sp=None
        try:
            self.sock.setsockopt(socket.SOL_SOCKET,socket.SO_PASSCRED,1)
            self.sock.bind(str(self.path))
            os.chown(self.path,0,gid);os.chmod(self.path,0o620)
            self.sp=self.socket_pin();self.guard('bind')
            # Do not accept connections while expensive authority checks run.
            # Publishers retry until a listening socket is available.
        except BaseException:
            self.sock.close()
            # Do not unlink an unpinned or substituted pathname.
            raise
    def parent_pins(self):
        result=[]
        for p in reversed(self.directory.parents):
            s=p.lstat()
            sticky_tmp=self.fixture and p==Path('/tmp') and bool(s.st_mode&stat.S_ISVTX)
            need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and (not s.st_mode&0o022 or sticky_tmp),'DIAG_PARENT')
            if not sticky_tmp:no_acl(p)
            # Unrelated directory entries may change parent link counts.
            result.append(stamp(s)[:5]+stamp(s)[6:])
        return tuple(result)
    def socket_pin(self):
        s=self.path.lstat()
        need(stat.S_ISSOCK(s.st_mode) and s.st_uid==0 and s.st_gid==self.gid and stat.S_IMODE(s.st_mode)==0o620 and s.st_nlink==1,'DIAG_SOCKET')
        no_acl(self.path);return stamp(s)
    def guard(self,action,socket_pin=True):
        need(self.authority(self.g,self.role,action) is True,'DIAG_AUTHORITY')
        need(self.parent_pins()==self.parents,'DIAG_PARENT_DRIFT')
        need(dir_pin(self.directory,0o710,self.gid)==self.dp,'DIAG_DIRECTORY_DRIFT')
        if socket_pin:need(self.socket_pin()==self.sp,'DIAG_SOCKET_DRIFT')
    def receive(self,pid,pin,uid=993,timeout=3):
        need(0<timeout<=10,'DIAG_TIMEOUT_SCOPE')
        self.guard('receive');need(identity(pid)==pin,'DIAG_PROCESS_PIN')
        expected=(pid,uid,self.gid)
        need(pin[1]==(uid,)*4 and pin[2]==(self.gid,)*4,'DIAG_PROCESS_CREDENTIALS')
        deadline=time.monotonic()+timeout
        # Only now, after authority and process checks, allow connections.
        # This avoids a stale queued client whose 1.5s deadline expired.
        self.sock.listen(4)
        self.sock.settimeout(remaining(deadline))
        try:conn,_=self.sock.accept()
        except TimeoutError as e:raise RuntimeError('DIAG_TIMEOUT') from e
        with conn:
            conn.setsockopt(socket.SOL_SOCKET,socket.SO_PASSCRED,1)
            peer=CRED.unpack(conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,CRED.size))
            need(peer==expected,'DIAG_PEER_MISMATCH')
            need(identity(pid)==pin,'DIAG_PROCESS_PIN')
            nonce=secrets.token_hex(32)
            challenge={'protocol':1,'generation':self.g,'role':self.role,'nonce':nonce}
            conn.settimeout(remaining(deadline));conn.sendall(encode(challenge))
            response=recv_frame(conn,peer,deadline)
            need(type(response) is dict and set(response)==set(challenge)|{'state','activeCount','drained'},'DIAG_SCHEMA')
            need(type(response['protocol']) is int and response['protocol']==1 and response['role']==self.role and response['generation']==self.g and response['nonce']==nonce,'DIAG_CHALLENGE')
            need(response['state']=='quiescing' and type(response['activeCount']) is int and response['activeCount']==0 and response['drained'] is True,'DIAG_NOT_DRAINED')
            remaining(deadline);self.guard('receive');need(identity(pid)==pin,'DIAG_PROCESS_PIN')
            return dict(protocol=1,role=self.role,generation=self.g,state='quiescing',activeCount=0,drained=True,pid=pid)
    def close(self):
        self.guard('close');self.sock.close()
        self.guard('close');self.path.unlink()
        need(not os.path.lexists(self.path),'DIAG_CLOSE_POSTCONDITION')
