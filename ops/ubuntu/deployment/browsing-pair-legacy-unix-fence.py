"""Reversible legacy Unix directory admission fence.

No standalone entrypoint; caller holds existing root deployment lock and
persists the exact directory identity before quiesce. No listener unlink,
no signals, no claim about handler drain. Root/DAC bypass and accepted
descriptors require independent producer/exclusion evidence.
"""
import os,re,stat
from pathlib import Path
PATHS=('/run/console-mcp-network','/run/console-mcp-looping')
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def identity(fd):
    s=os.fstat(fd)
    need(stat.S_ISDIR(s.st_mode),'UNIX_FENCE_NOT_DIRECTORY')
    return dict(dev=s.st_dev,ino=s.st_ino,uid=s.st_uid,gid=s.st_gid,mode=stat.S_IMODE(s.st_mode))
def open_member(parent,name):
    need(name in {Path(x).name for x in PATHS},'UNIX_FENCE_SCOPE')
    return os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parent)
def same_inode(a,b):return all(a[k]==b[k] for k in ('dev','ino'))
def no_acl(fd):
    # Never destroy a pre-existing extended ACL as a side effect of chmod.
    need(not any(x in ('system.posix_acl_access','system.posix_acl_default') for x in os.listxattr(fd)),'UNIX_FENCE_EXTENDED_ACL')
def capture(parent,uid=993,gid=1001):
    out={}
    for path in PATHS:
        name=Path(path).name
        fd=open_member(parent,name)
        try:
            s=identity(fd);no_acl(fd)
            need((s['uid'],s['gid'],s['mode'])==(uid,gid,0o710),'UNIX_FENCE_BASELINE_MODE')
            out[path]=s
        finally:os.close(fd)
    return out
class DirectoryFence:
    def __init__(self,parent,baseline,generation,authority,admin_uid=0,admin_gid=0):
        need(type(baseline) is dict and set(baseline)==set(PATHS),'UNIX_FENCE_MEMBER_SET')
        need(type(generation) is str and re.fullmatch('[a-f0-9]{32}',generation),'UNIX_FENCE_GENERATION')
        self.parent=parent;self.base=baseline;self.g=generation
        self.authority=authority;self.admin_uid=admin_uid;self.admin_gid=admin_gid
    def guard(self,action):
        need(self.authority(self.g,action,self.base) is True,'UNIX_FENCE_AUTHORITY')
        s=identity(self.parent)
        need(s['uid']==self.admin_uid and not s['mode']&0o022,'UNIX_FENCE_PARENT')
    def inspect(self,path,fd):
        a=identity(fd);b=self.base[path]
        # Verify that the name still resolves to the originally pinned inode.
        q=open_member(self.parent,Path(path).name)
        try:need(same_inode(identity(q),a) and same_inode(a,b),'UNIX_FENCE_INODE_DRIFT')
        finally:os.close(q)
        no_acl(fd)
        return a
    def state(self,path,a):
        b=self.base[path]
        original=(b['uid'],b['gid'],b['mode'])
        actual=(a['uid'],a['gid'],a['mode'])
        # Accept only exact baseline, exact closure, or the intermediate
        # crash states of the fixed close/restore sequence.
        allowed={original,(b['uid'],b['gid'],0),(self.admin_uid,self.admin_gid,0),(self.admin_uid,self.admin_gid,0o700)}
        need(actual in allowed,'UNIX_FENCE_METADATA_DRIFT')
        return actual
    def observation(self):
        # Read-only classification of the *actual* pinned directory state.
        # Mixed crash states are not sufficient for runtime start.
        self.guard('verify')
        states=[]
        for path in PATHS:
            fd=open_member(self.parent,Path(path).name)
            try:
                a=self.inspect(path,fd);self.state(path,a)
                if a==self.base[path]:states.append('original')
                elif (a['uid'],a['gid'],a['mode'])==(self.admin_uid,self.admin_gid,0o700):states.append('closed')
                else:states.append('partial')
            finally:os.close(fd)
        if all(x=='original' for x in states):return 'original'
        if all(x=='closed' for x in states):return 'closed'
        return 'partial'
    def verify(self):
        self.guard('verify')
        for path in PATHS:
            fd=open_member(self.parent,Path(path).name)
            try:
                a=self.inspect(path,fd)
                need(self.state(path,a)==(self.admin_uid,self.admin_gid,0o700),'UNIX_FENCE_NOT_CLOSED')
            finally:os.close(fd)
        return True
    def close(self):
        self.guard('close')
        # Preflight every member before any mutation.
        for path in PATHS:
            fd=open_member(self.parent,Path(path).name)
            try:self.state(path,self.inspect(path,fd))
            finally:os.close(fd)
        for path in PATHS:
            fd=open_member(self.parent,Path(path).name)
            try:
                a=self.inspect(path,fd)
                if self.state(path,a)==(self.admin_uid,self.admin_gid,0o700):continue
                self.guard('close')
                os.fchmod(fd,0)
                os.fchown(fd,self.admin_uid,self.admin_gid)
                os.fchmod(fd,0o700)
                self.inspect(path,fd)
            finally:os.close(fd)
        return self.verify()
    def restore(self,release_authority):
        self.guard('restore')
        need(release_authority(self.g,self.base) is True,'UNIX_FENCE_RELEASE_DENIED')
        for path in PATHS:
            fd=open_member(self.parent,Path(path).name)
            try:self.state(path,self.inspect(path,fd))
            finally:os.close(fd)
        for path in PATHS:
            fd=open_member(self.parent,Path(path).name)
            try:
                a=self.inspect(path,fd);b=self.base[path]
                if a==b:continue
                self.guard('restore')
                need(release_authority(self.g,self.base) is True,'UNIX_FENCE_RELEASE_DENIED')
                os.fchmod(fd,0)
                os.fchown(fd,b['uid'],b['gid'])
                os.fchmod(fd,b['mode'])
                need(self.inspect(path,fd)==b,'UNIX_FENCE_RESTORE_DRIFT')
            finally:os.close(fd)
        return True
    def external_excluded(self,descriptor_witness,root_producer_witness):
        # DAC never revokes an open descriptor and does not exclude root.
        # These two separate witnesses MUST reflect the current generation.
        return self.verify() is True and descriptor_witness(self.g,self.base) is True and root_producer_witness(self.g,self.base) is True
