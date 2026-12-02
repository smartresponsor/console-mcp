"""Read-only pair verification for the existing Ubuntu release controller.

Not a sealer or an activation authority. The caller must supply independently
authorized exact manifest pins. No caller-selected production paths.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat

BASE = Path('/opt/console-mcp-deploy')
SHA = re.compile(r'[0-9a-f]{40}')
DIGEST = re.compile(r'[0-9a-f]{64}')
LOCK = 'dist/service/visible-browser-process-lock.js'
SESSION = 'dist/service/visible-browser-session.js'
WORKER = 'playwright-worker/src/worker.js'
LOCKFILES = ('mcp-server/package-lock.json','playwright-worker/package-lock.json')
MAX_FILES = 50000
MAX_BYTES = 2 * 1024**3

def require(ok, reason):
    if not ok:
        raise ValueError(reason)

def unique(pairs):
    out = {}
    for k,v in pairs:
        require(k not in out, 'PAIR_DUPLICATE_JSON_KEY')
        out[k] = v
    return out

def digest(raw):
    return hashlib.sha256(raw).hexdigest()

def hex_value(v, pattern):
    return isinstance(v,str) and pattern.fullmatch(v) is not None

def protected(path, uid, directory=False):
    s = path.lstat()
    require(s.st_uid == uid and not s.st_mode & 0o022, 'PAIR_UNPROTECTED:'+str(path))
    require(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink == 1,
            'PAIR_MEMBER_TYPE:'+str(path))
    return s

def stamp(s):
    return (s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)

def read(path, uid, limit):
    before = protected(path,uid)
    require(before.st_size <= limit, 'PAIR_FILE_LIMIT')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        require(stamp(os.fstat(f.fileno())) == stamp(before),'PAIR_FILE_RACE')
        raw = f.read(limit+1)
        require(len(raw)==before.st_size and stamp(os.fstat(f.fileno()))==stamp(before)==stamp(path.lstat()),
                'PAIR_FILE_CHANGED')
    return raw

# Shared inventory for legacy Console and exact paired admission. Keep the
# existing manifest format; all member reads are relative to pinned descriptors.
DIR_FLAGS = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW | os.O_CLOEXEC
FILE_FLAGS = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK | os.O_CLOEXEC
MANIFEST_LIMIT = 32 * 1024**2

def _directory(s, uid):
    require(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and not s.st_mode&0o022,
            'PAIR_UNPROTECTED_DIRECTORY')

def _regular(s, uid):
    require(s.st_uid==uid and not s.st_mode&0o022,'PAIR_UNPROTECTED')
    require(stat.S_ISREG(s.st_mode) and s.st_nlink==1,'PAIR_MEMBER_TYPE')

def _identity(s):
    return (s.st_dev,s.st_ino,s.st_uid,s.st_mode)

def _open_chain(root, uid):
    root=Path(root)
    require(root.is_absolute() and '..' not in root.parts,'PAIR_ROOT_PATH')
    fd=os.open('/',DIR_FLAGS)
    try:
        _directory(os.fstat(fd),0)
        for index,part in enumerate(root.parts[1:]):
            entry=os.stat(part,dir_fd=fd,follow_symlinks=False)
            child=os.open(part,DIR_FLAGS,dir_fd=fd)
            try:
                opened=os.fstat(child)
                require(_identity(entry)==_identity(opened),'PAIR_DIRECTORY_RACE')
                # Non-root private fixtures may live below the root-owned
                # sticky /tmp. Production uid=0 never has this exception.
                if uid!=0 and index==0 and part=='tmp':
                    require(opened.st_uid==0 and stat.S_ISDIR(opened.st_mode) and opened.st_mode&0o1000,'PAIR_UNPROTECTED_DIRECTORY')
                else:
                    require(opened.st_uid in (0,uid),'PAIR_UNPROTECTED_DIRECTORY')
                    _directory(opened,opened.st_uid)
            except BaseException:
                os.close(child);raise
            os.close(fd);fd=child
        _directory(os.fstat(fd),uid)
        return fd
    except BaseException:
        os.close(fd);raise

def _same_entry(fd,name,before):
    require(stamp(os.stat(name,dir_fd=fd,follow_symlinks=False))==stamp(before),'PAIR_FILE_CHANGED')

def _read_member(fd,name,uid,limit,*,raw=False,expected=None):
    before=os.stat(name,dir_fd=fd,follow_symlinks=False)
    _regular(before,uid)
    if expected is not None:require(stamp(before)==stamp(expected),'PAIR_FILE_RACE')
    require(before.st_size<=limit,'PAIR_FILE_LIMIT')
    member=os.open(name,FILE_FLAGS,dir_fd=fd)
    try:
        opened=os.fstat(member);_regular(opened,uid)
        require(stamp(opened)==stamp(before),'PAIR_FILE_RACE')
        count=0;digestor=hashlib.sha256();parts=[] if raw else None
        while True:
            chunk=os.read(member,min(1048576,limit-count+1))
            if not chunk:break
            count+=len(chunk);require(count<=limit,'PAIR_FILE_LIMIT')
            if raw:parts.append(chunk)
            else:digestor.update(chunk)
        require(count==before.st_size and stamp(os.fstat(member))==stamp(before),'PAIR_FILE_CHANGED')
        _same_entry(fd,name,before)
        return b''.join(parts) if raw else digestor.hexdigest()
    finally:os.close(member)

def _check_link(rootfd, parents, target, uid):
    require(target and not target.startswith('/') and len(target)<=4096,'PAIR_LINK_ESCAPE')
    # Follow each real directory component with O_NOFOLLOW; a lexical '..'
    # cannot hide an untrusted intermediate symlink or nonexistent directory.
    stack=[os.dup(rootfd)]
    try:
        for part in parents:
            child=os.open(part,DIR_FLAGS,dir_fd=stack[-1]);stack.append(child);_directory(os.fstat(child),uid)
        parts=target.split('/')
        require(len(parts)<=128 and parts[-1] not in ('','.','..'),'PAIR_LINK_ESCAPE')
        for part in parts[:-1]:
            if part in ('','.'):continue
            if part=='..':
                require(len(stack)>1,'PAIR_LINK_ESCAPE');os.close(stack.pop());continue
            child=os.open(part,DIR_FLAGS,dir_fd=stack[-1]);stack.append(child);_directory(os.fstat(child),uid)
        name=parts[-1]
        before=os.stat(name,dir_fd=stack[-1],follow_symlinks=False)
        require(stat.S_ISREG(before.st_mode),'PAIR_LINK_ESCAPE')
        _regular(before,uid)
        fd=os.open(name,FILE_FLAGS,dir_fd=stack[-1])
        try:
            require(stamp(os.fstat(fd))==stamp(before),'PAIR_LINK_ESCAPE')
            _same_entry(stack[-1],name,before)
        finally:os.close(fd)
    finally:
        for fd in reversed(stack):os.close(fd)

def _inventory(rootfd,uid,dependency_links_only=True):
    files={};entries=total=0
    def walk(fd,parents):
        nonlocal entries,total
        require(len(parents)<=48,'PAIR_DEPTH_LIMIT')
        before=os.fstat(fd);_directory(before,uid)
        with os.scandir(fd) as scan:
            names=[]
            for e in scan:
                entries+=1;require(entries<=MAX_FILES,'PAIR_ENTRY_LIMIT');names.append(e.name)
        for name in sorted(names):
            require(name not in ('','.','..') and '/' not in name,'PAIR_MEMBER_TYPE')
            rel='/'.join((*parents,name))
            if rel=='release.json':continue
            s=os.stat(name,dir_fd=fd,follow_symlinks=False)
            if stat.S_ISDIR(s.st_mode):
                child=os.open(name,DIR_FLAGS,dir_fd=fd)
                try:
                    require(stamp(os.fstat(child))==stamp(s),'PAIR_DIRECTORY_RACE')
                    walk(child,(*parents,name))
                    require(stamp(os.fstat(child))==stamp(s),'PAIR_DIRECTORY_CHANGED')
                    _same_entry(fd,name,s)
                finally:os.close(child)
            elif stat.S_ISLNK(s.st_mode):
                require(s.st_uid==uid and (not dependency_links_only or 'node_modules' in parents),'PAIR_LINK_DENIED:'+rel)
                target=os.readlink(name,dir_fd=fd)
                try:_check_link(rootfd,parents,target,uid)
                except OSError as exc:raise ValueError('PAIR_LINK_ESCAPE:'+rel) from exc
                _same_entry(fd,name,s)
                require(os.readlink(name,dir_fd=fd)==target,'PAIR_FILE_CHANGED')
                files[rel]='link:'+target
            else:
                _regular(s,uid)
                total+=s.st_size;require(total<=MAX_BYTES,'PAIR_INVENTORY_LIMIT')
                files[rel]=_read_member(fd,name,uid,min(MAX_BYTES,128*1024**2) if dependency_links_only else MAX_BYTES,expected=s)
        require(stamp(os.fstat(fd))==stamp(before),'PAIR_DIRECTORY_CHANGED')
    walk(rootfd,())
    return files

def _recheck_root(root,uid,fd,before):
    require(stamp(os.fstat(fd))==stamp(before),'PAIR_DIRECTORY_CHANGED')
    again=_open_chain(root,uid)
    try:require(stamp(os.fstat(again))==stamp(before),'PAIR_ROOT_DRIFT')
    finally:os.close(again)

def inventory(root,uid):
    fd=_open_chain(root,uid)
    try:
        before=os.fstat(fd);files=_inventory(fd,uid)
        _recheck_root(root,uid,fd,before)
        return files
    finally:os.close(fd)

def verify_release(root,uid,*,commit=None,manifest_pin=None,dependency_links_only=False):
    fd=_open_chain(root,uid)
    try:
        before=os.fstat(fd)
        raw=_read_member(fd,'release.json',uid,MANIFEST_LIMIT,raw=True)
        if manifest_pin is not None:require(digest(raw)==manifest_pin,'PAIR_MANIFEST_PIN')
        def reject_constant(value):raise ValueError('PAIR_NONFINITE_JSON')
        m=json.loads(raw,object_pairs_hook=unique,parse_constant=reject_constant)
        require(type(m) is dict and type(m.get('files')) is dict,'PAIR_MANIFEST_SCHEMA')
        if commit is not None:require(m.get('sourceCommit')==commit,'PAIR_SOURCE_IDENTITY')
        require(0<len(m['files'])<=MAX_FILES,'PAIR_MANIFEST_SCHEMA')
        require(m['files']==_inventory(fd,uid,dependency_links_only),'PAIR_INVENTORY_DRIFT')
        require(_read_member(fd,'release.json',uid,MANIFEST_LIMIT,raw=True)==raw,'PAIR_MANIFEST_CHANGED')
        _recheck_root(root,uid,fd,before)
        return m
    finally:os.close(fd)

def verify_tree(root, commit, manifest_pin, uid):
    require(hex_value(commit,SHA) and hex_value(manifest_pin,DIGEST),'PAIR_INVALID_PIN')
    require(root.name==commit,'PAIR_ROOT_IDENTITY')
    return verify_release(root,uid,commit=commit,manifest_pin=manifest_pin,dependency_links_only=True)

def verify_pair(console,browsing,console_sha,browsing_sha,console_pin,browsing_pin,uid,*,worker_source='browsing'):
    require(worker_source in ('browsing','console'),'PAIR_WORKER_SOURCE')
    c=verify_tree(console,console_sha,console_pin,uid)
    b=verify_tree(browsing,browsing_sha,browsing_pin,uid)
    cf,bf=c['files'],b['files']
    for files,names in ((cf,(LOCK,SESSION,'package-lock.json')),(bf,(WORKER,*LOCKFILES))):
        require(all(hex_value(files.get(n),DIGEST) for n in names),'PAIR_REQUIRED_MEMBER')
    require(c.get('lockfileSha256')==cf['package-lock.json'],'PAIR_CONSOLE_LOCKFILE')
    expected={'sourceCommit':console_sha,'manifestSha256':console_pin,
              'leaseModuleSha256':cf[LOCK],'sessionModuleSha256':cf[SESSION]}
    require(b.get('schemaVersion')==2 and b.get('console')==expected,'PAIR_CONSOLE_BINDING')
    require(b.get('lockfiles')=={n:bf[n] for n in LOCKFILES},'PAIR_BROWSING_LOCKFILES')
    result={'status':'BROWSING_PAIR_INVENTORY_PASS','consoleSHA':console_sha,
            'browsingSHA':browsing_sha,'consoleManifestSha256':console_pin,
            'browsingManifestSha256':browsing_pin,'leaseModuleSha256':cf[LOCK],
            'workerSha256':bf[WORKER],'activationEligible':False}
    if worker_source=='console':
        required=(WORKER,'playwright-worker/package.json','playwright-worker/package-lock.json',
                  'playwright-worker/node_modules/express/package.json',
                  'playwright-worker/node_modules/@playwright/test/package.json')
        require(all(hex_value(cf.get(n),DIGEST) for n in required),'PAIR_CONSOLE_WORKER_INCOMPLETE')
        result.update(workerSource='console',workerSha256=cf[WORKER])
    return result

def admission(console_sha,browsing_sha,console_pin,browsing_pin,*,worker_source='browsing'):
    """Production entrypoint for a separately reviewed root-owned caller."""
    require(os.getuid()==os.geteuid()==0,'PAIR_ROOT_REQUIRED')
    require(hex_value(console_sha,SHA) and hex_value(browsing_sha,SHA),'PAIR_INVALID_SHA')
    selector = Path(__file__).with_name('release-store-selector.py')
    protected(selector,0)
    store = runpy.run_path(str(selector),run_name='pair_store_selector')['store'](BASE)
    console=store/console_sha
    browsing=BASE/'browsing-releases'/console_sha/browsing_sha
    for root in (console,browsing):
        for p in reversed(root.parents):
            protected(p,0,True)
        protected(root,0,True)
    return verify_pair(console,browsing,console_sha,browsing_sha,console_pin,browsing_pin,0,worker_source=worker_source)


def parse_policy(raw, console_sha):
    p=json.loads(raw,object_pairs_hook=unique)
    names={'schemaVersion','consoleSHA','browsingSHA','consoleManifestSha256','browsingManifestSha256'}
    require(type(p) is dict and type(p.get('schemaVersion')) is int,'PAIR_POLICY_SCHEMA')
    require((p['schemaVersion']==1 and set(p)==names) or
            (p['schemaVersion']==2 and set(p)==names|{'workerSource'} and p['workerSource']=='console'),'PAIR_POLICY_SCHEMA')
    require(p['consoleSHA']==console_sha and hex_value(p['consoleSHA'],SHA) and hex_value(p['browsingSHA'],SHA),'PAIR_POLICY_SHA')
    require(all(hex_value(p[n],DIGEST) for n in ('consoleManifestSha256','browsingManifestSha256')),'PAIR_POLICY_PIN')
    return p


def authorized_binding(console_sha):
    """Read only the separate root-authorized exact pair policy; no default grants."""
    require(os.getuid()==os.geteuid()==0,'PAIR_ROOT_REQUIRED')
    path=BASE/'browsing-pair-policy.json'
    for parent in reversed(path.parents):protected(parent,0,True)
    require(stat.S_IMODE(protected(path,0).st_mode)==0o600,'PAIR_POLICY_MODE')
    raw=read(path,0,65536)
    p=parse_policy(raw,console_sha)
    result=admission(p['consoleSHA'],p['browsingSHA'],p['consoleManifestSha256'],p['browsingManifestSha256'],worker_source=p.get('workerSource','browsing'))
    require(read(path,0,65536)==raw,'PAIR_POLICY_CHANGED')
    return dict(result,policySha256=digest(raw))


def check_generation(binding, expected):
    require(type(binding) is dict and binding==expected,'PAIR_GENERATION_DRIFT')
    return binding
