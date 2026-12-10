"""Root-private, exact rollback checkpoint inventory. No service or browser effects."""
import hashlib,json,os,re,stat
from pathlib import Path
MANIFEST='checkpoint-manifest.json'
MAX_BYTES=64*1024**2
MAX_MEMBERS=4096
PIN=re.compile(r'[0-9a-f]{64}')
GEN=re.compile(r'[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}')
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def stamp(s):
    return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def directory(fd,uid):
    s=os.fstat(fd)
    need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and stat.S_IMODE(s.st_mode)==0o700,'PAIR_CHECKPOINT_DIRECTORY')
    return s
def file_bytes(fd,name,uid,limit):
    with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd),'rb') as f:
        s=os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1 and stat.S_IMODE(s.st_mode)==0o600 and s.st_size<=limit,'PAIR_CHECKPOINT_FILE')
        b=f.read(limit+1)
        need(len(b)==s.st_size and stamp(s)==stamp(os.fstat(f.fileno()))==stamp(os.stat(name,dir_fd=fd,follow_symlinks=False)),'PAIR_CHECKPOINT_FILE_DRIFT')
        return b
def inventory(fd,uid):
    items={};total=0
    def walk(parent,prefix='',depth=0):
        nonlocal total
        need(depth<=16,'PAIR_CHECKPOINT_DEPTH')
        s=directory(parent,uid)
        for name in sorted(os.listdir(parent)):
            if not prefix and name==MANIFEST:continue
            need(len(items)<MAX_MEMBERS and '/' not in name and name not in ('.','..'),'PAIR_CHECKPOINT_MEMBER')
            rel=prefix+name
            t=os.stat(name,dir_fd=parent,follow_symlinks=False)
            if stat.S_ISDIR(t.st_mode):
                child=os.open(name,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=parent)
                try:
                    need(stamp(os.fstat(child))==stamp(t),'PAIR_CHECKPOINT_DIRECTORY_DRIFT')
                    items[rel]={'kind':'directory'}
                    walk(child,rel+'/',depth+1)
                    need(stamp(os.stat(name,dir_fd=parent,follow_symlinks=False))==stamp(t),'PAIR_CHECKPOINT_DIRECTORY_DRIFT')
                finally:os.close(child)
            else:
                total+=t.st_size;need(total<=MAX_BYTES,'PAIR_CHECKPOINT_SIZE')
                raw=file_bytes(parent,name,uid,MAX_BYTES)
                items[rel]={'kind':'file','size':len(raw),'sha256':hashlib.sha256(raw).hexdigest()}
        need(stamp(directory(parent,uid))==stamp(s),'PAIR_CHECKPOINT_DIRECTORY_DRIFT')
    walk(fd)
    return items
def required(items):
    for name in ('console-mcp.service','environment','process-environment','dropins/90-versioned-runtime.conf'):
        need(items.get(name,{}).get('kind')=='file','PAIR_CHECKPOINT_REQUIRED_MEMBER')
    for name in ('dropins','deployment-controller','sandbox-units'):
        need(items.get(name,{}).get('kind')=='directory','PAIR_CHECKPOINT_REQUIRED_DIRECTORY')
def trusted_root(root,uid):
    need(root.is_absolute() and root.resolve(strict=True)==root,'PAIR_CHECKPOINT_ROOT_PATH')
    if uid==0:
        for parent in reversed(root.parents):
            s=parent.lstat()
            need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'PAIR_CHECKPOINT_PARENT')
def sync_tree(fd,uid):
    directory(fd,uid)
    for name in os.listdir(fd):
        s=os.stat(name,dir_fd=fd,follow_symlinks=False)
        flags=os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK
        if stat.S_ISDIR(s.st_mode):flags|=os.O_DIRECTORY
        child=os.open(name,flags,dir_fd=fd)
        try:
            need(stamp(os.fstat(child))==stamp(s),'PAIR_CHECKPOINT_SYNC_DRIFT')
            if stat.S_ISDIR(s.st_mode):sync_tree(child,uid)
            else:
                need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and stat.S_IMODE(s.st_mode)==0o600 and s.st_nlink==1,'PAIR_CHECKPOINT_SYNC_FILE')
                os.fsync(child)
        finally:os.close(child)
    os.fsync(fd)
def live_bytes(path,uid):
    need(path.resolve(strict=True)==path,'PAIR_CHECKPOINT_LIVE_PATH')
    if uid==0:
        for parent in reversed(path.parents):
            s=parent.lstat()
            need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'PAIR_CHECKPOINT_LIVE_PARENT')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        s=os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and not s.st_mode&0o022 and s.st_nlink==1 and s.st_size<=MAX_BYTES,'PAIR_CHECKPOINT_LIVE_FILE')
        raw=f.read(MAX_BYTES+1)
        need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(f.fileno()))==stamp(path.lstat()),'PAIR_CHECKPOINT_LIVE_DRIFT')
        return raw
def seal(root,generation,uid=0):
    trusted_root(root,uid)
    need(GEN.fullmatch(generation) and root.name==generation,'PAIR_CHECKPOINT_GENERATION')
    fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        directory(fd,uid);items=inventory(fd,uid);required(items)
        sync_tree(fd,uid)
        need(inventory(fd,uid)==items,'PAIR_CHECKPOINT_SYNC_INVENTORY_DRIFT')
        raw=(json.dumps({'schemaVersion':1,'generation':generation,'members':items},sort_keys=True,separators=(',',':'))+'\n').encode()
        with os.fdopen(os.open(MANIFEST,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600,dir_fd=fd),'wb') as f:
            f.write(raw);f.flush();os.fsync(f.fileno())
        os.fsync(fd)
        parent=os.open(root.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(parent)
        finally:os.close(parent)
        pin=hashlib.sha256(raw).hexdigest()
        verify(root,generation,pin,uid)
        return pin
    finally:os.close(fd)
def verify(root,generation,pin,uid=0):
    trusted_root(root,uid)
    need(GEN.fullmatch(generation) and root.name==generation and PIN.fullmatch(pin),'PAIR_CHECKPOINT_PIN')
    fd=os.open(root,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        directory(fd,uid)
        raw=file_bytes(fd,MANIFEST,uid,MAX_BYTES)
        need(hashlib.sha256(raw).hexdigest()==pin,'PAIR_CHECKPOINT_MANIFEST_PIN')
        data=json.loads(raw);actual=inventory(fd,uid);required(actual)
        need(data=={'schemaVersion':1,'generation':generation,'members':actual},'PAIR_CHECKPOINT_INVENTORY_DRIFT')
        need(file_bytes(fd,MANIFEST,uid,MAX_BYTES)==raw,'PAIR_CHECKPOINT_MANIFEST_DRIFT')
        return True
    finally:os.close(fd)
def verify_console_config(root,generation,pin,unit,dropins,environment,uid=0,require_original_override=True,retained_plan=None):
    # Only the existing versioned drop-in may differ after a forward switch.
    # Do not restore arbitrary system configuration or overwrite external changes.
    verify(root,generation,pin,uid)
    expected={p.name for p in (root/'dropins').glob('*.conf')}
    current={p.name for p in dropins.glob('*.conf')}
    # The paired runtime publication has its own exact six-file contract.
    if retained_plan is not None:
        import runpy
        publication=runpy.run_path(str(Path(__file__).with_name('browsing-pair-publication.py')))
        publication['retained_original']((root/'retained-pair-files.json').read_bytes(),retained_plan)
        if require_original_override:
            anchor=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:publication['verify_retained'](publication['snapshot'](anchor,uid),retained_plan['baseline']['retainedFiles'])
            finally:os.close(anchor)
    else:need(not require_original_override or '91-paired-runtime.conf' not in current,'PAIR_CHECKPOINT_PAIRED_DROPIN_REMAINS')
    current.discard('91-paired-runtime.conf')
    need(current==expected,'PAIR_CHECKPOINT_DROPIN_SET_DRIFT')
    need(live_bytes(unit,uid)==(root/'console-mcp.service').read_bytes() and live_bytes(environment,uid)==(root/'environment').read_bytes(),'PAIR_CHECKPOINT_CONFIG_DRIFT')
    for name in expected:
        if name=='90-versioned-runtime.conf' and not require_original_override:continue
        need(live_bytes(dropins/name,uid)==(root/'dropins'/name).read_bytes(),'PAIR_CHECKPOINT_DROPIN_DRIFT')
    verify(root,generation,pin,uid)
    return True
