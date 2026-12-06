"""Read-only root witnesses. No service jobs or socket connects."""
import ctypes,errno,hashlib,json,os,platform,re,stat,subprocess,sys,time
from pathlib import Path
PROC=Path('/proc'); PORTS={3333,3334,3335,8791,8793,8797,9222,9223,9224,9230,53446,53447}
PATHS={'/run/console-mcp-network/network.sock','/run/console-mcp-looping/looping.sock'}
UNITS=('console-mcp.service','browser-mcp-worker.service','console-mcp-browser.service','console-mcp-visible-worker.service','console-mcp-grants-browser.service','console-mcp-grants-web-worker.service','console-mcp-watchdog.service','console-mcp-watchdog.timer','console-mcp-release-broker.service','console-mcp-repository-write.service','openai-repo-tunnel.service','openai-looping-tunnel.service','cloudflared.service')
KEYS=('LoadState','ActiveState','SubState','MainPID','ControlGroup','Restart','KillMode','InvocationID','FreezerState','Triggers','TriggeredBy','FragmentPath','DropInPaths')
NET=re.compile(r'net:\[(\d+)\]')
SOCK=re.compile(r'socket:\[(\d+)\]')
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def run(args,fds=(),deadline=None):
    timeout=12 if deadline is None else min(12,deadline-time.monotonic())
    need(timeout>0,'NAMESPACE_INVENTORY_BUDGET')
    p=subprocess.run(args,pass_fds=fds,capture_output=True,timeout=timeout,check=False)
    need(p.returncode==0,'READ_COMMAND_FAILED:'+Path(args[0]).name+':'+str(p.returncode))
    need(len(p.stdout)<=8*1024*1024,'READ_OUTPUT_LIMIT')
    return p.stdout.decode()
def unit(u):
    out=run(['/usr/bin/systemctl','show',u,*['--property='+k for k in KEYS]])
    data=dict(x.split('=',1) for x in out.splitlines() if '=' in x)
    # Timer and unloaded units do not expose every service-only property.
    need(set(data)<=set(KEYS) and 'LoadState' in data and 'ActiveState' in data,'UNIT_SCHEMA:'+u)
    return {k:data.get(k,'') for k in KEYS}
def proc_identity(p):
    a=(p/'stat').read_text().rsplit(')',1)[1].split()
    return dict(pid=int(p.name),uid=p.stat().st_uid,startTicks=a[19],state=a[0],ppid=int(a[1]),cgroup=(p/'cgroup').read_text().strip(),netns=os.readlink(p/'ns/net'))
def identity_key(a):return tuple(a[k] for k in ('pid','uid','startTicks','cgroup','netns'))
# Linux x86_64 KCMP_FILES compares kernel descriptor-table identity.
# If unavailable, report incomplete coverage rather than infer thread sharing.
def same_files(pid,tid):
    if pid==tid:return True
    if platform.machine()!='x86_64':return None
    libc=ctypes.CDLL(None,use_errno=True)
    libc.syscall.restype=ctypes.c_long
    result=libc.syscall(ctypes.c_long(312),ctypes.c_int(pid),ctypes.c_int(tid),ctypes.c_int(2),ctypes.c_ulong(0),ctypes.c_ulong(0))
    return True if result==0 else False if result>0 else None
def progress(msg):
    return None
def stat_info(p):
    s=(p/'stat').read_text().rsplit(')',1)[1].split()
    if len(s)<=19 or not s[19].isdigit():raise ValueError('PROC_STAT')
    return (s[0],s[19])

def dead_group(p):
    # Only stable, already-zombified groups without live threads or
    # descriptor/namespace handles. A zombie leader with live threads
    # must never qualify. Any ambiguity is an ordinary scan failure.
    def sample():
        head=stat_info(p)
        if head[0]!='Z':return None
        tasks=sorted((p/'task').iterdir(),key=lambda x:x.name)
        if not tasks or len(tasks)>4096 or any(not x.name.isdecimal() for x in tasks):return None
        rows=[]
        for t in tasks:
            s=stat_info(t)
            if s[0]!='Z' or any((t/'fd').iterdir()):return None
            try:os.readlink(t/'ns/net')
            except FileNotFoundError:pass
            else:return None
            rows.append((t.name,s[1]))
        if p.name not in {t[0] for t in rows} or any((p/'fd').iterdir()):return None
        try:os.readlink(p/'ns/net')
        except FileNotFoundError:pass
        else:return None
        if stat_info(p)!=head:return None
        if sorted(x.name for x in (p/'task').iterdir())!=sorted(t[0] for t in rows):return None
        return {'pid':int(p.name),'startTicks':head[1],'threads':rows}
    first=sample()
    if first is None:return None
    return first if sample()==first else None

def dead_group_identity(p):
    # A dead descriptor group is still a process/cgroup member.
    # Capture full non-network identity around the existing two-sample proof.
    def sample():
        a=(p/'stat').read_text().rsplit(')',1)[1].split()
        if len(a)<=19 or not a[19].isdigit():
            raise ValueError('PROC_STAT')
        return dict(pid=int(p.name),uid=p.stat().st_uid,startTicks=a[19],
                    state=a[0],ppid=int(a[1]),
                    cgroup=(p/'cgroup').read_text().strip(),netns=None)
    before=sample()
    if before['state']!='Z':
        return None
    if not before['cgroup']:
        raise ValueError('PROC_CGROUP_EMPTY')
    proof=dead_group(p)
    if proof is None:
        return None
    after=sample()
    if (before!=after or proof['pid']!=before['pid']
            or proof['startTicks']!=before['startTicks']
            or [p.name,before['startTicks']] not in [list(r) for r in proof['threads']]):
        raise ProcessLookupError('DEAD_GROUP_IDENTITY_DRIFT')
    return before,proof

CDP_HOST_ALIAS=Path('/run/console-mcp-cdp-policy/host-netns')
def nsfs_mount_rows():
    rows=[]
    for line in (PROC/'1/mountinfo').read_text().splitlines():
        a,b=line.split(' - ',1)
        if b.split()[0]=='nsfs':
            fields=a.split()
            need(len(fields)>=6,'HOST_WITNESS_NSFS_ROW')
            rows.append((fields[4],line))
    return sorted(rows)
def namespace_stat(s):
    return (s.st_dev,s.st_ino)
def verified_cdp_host_alias(refs):
    # Same host mount namespace is required to interpret PID 1 mountinfo.
    need(namespace_stat(os.stat(PROC/'self/ns/mnt'))==namespace_stat(os.stat(PROC/'1/ns/mnt')),'HOST_WITNESS_ALIAS_MOUNT_NAMESPACE')
    for p in (CDP_HOST_ALIAS.parent.parent,CDP_HOST_ALIAS.parent):
        s=p.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022,'HOST_WITNESS_ALIAS_PARENT')
    host=PROC/'1/ns/net'
    key=os.readlink(host)
    need(NET.fullmatch(key) is not None and key in refs and bool(refs[key]),'HOST_WITNESS_ALIAS_NOT_INVENTORIED')
    before=namespace_stat(os.stat(host))
    fd=os.open(CDP_HOST_ALIAS,os.O_RDONLY|os.O_NOFOLLOW|os.O_CLOEXEC)
    try:
        s=os.fstat(fd);q=CDP_HOST_ALIAS.lstat()
        need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and not s.st_mode&0o022 and stat.S_ISREG(q.st_mode),'HOST_WITNESS_ALIAS_CUSTODY')
        need(namespace_stat(s)==namespace_stat(q)==before and namespace_stat(os.stat(host))==before and os.readlink(host)==key,'HOST_WITNESS_ALIAS_IDENTITY')
        return {'path':str(CDP_HOST_ALIAS),'namespace':key,'dev':before[0],'ino':before[1]}
    finally:os.close(fd)
def classify_nsfs_mounts(refs):
    rows=nsfs_mount_rows();paths=[x[0] for x in rows]
    if not rows:return [],[]
    # No generic allowlist: one exact mount only, proven to alias the host.
    # Duplicate/stacked mounts and any other nsfs path remain unresolved.
    if paths!=[str(CDP_HOST_ALIAS)]:return paths,[]
    try:
        evidence=verified_cdp_host_alias(refs)
        need(nsfs_mount_rows()==rows,'HOST_WITNESS_ALIAS_MOUNT_DRIFT')
        need(verified_cdp_host_alias(refs)==evidence,'HOST_WITNESS_ALIAS_IDENTITY_DRIFT')
        need(nsfs_mount_rows()==rows,'HOST_WITNESS_ALIAS_MOUNT_DRIFT')
    except (OSError,RuntimeError,ValueError,IndexError):return paths,[]
    return [],[evidence]

def scan(label):
    procs={};owners={};refs={};races=0;errors=[]
    metrics=dict(processes=0,threads=0,descriptorTables=0,descriptors=0,unverifiedThreadTables=0,deadlineReached=False,threadRaces=0,processRaces=0,identityRaces=0)
    metrics['verifiedDeadGroups']=[]
    deadline=time.monotonic()+40
    def expired():
        if time.monotonic()<deadline:return False
        metrics['deadlineReached']=True
        return True
    def scan_table(path,found):
        metrics['descriptorTables']+=1
        with os.scandir(path) as entries:
            for entry in entries:
                if expired():return
                if not entry.name.isdecimal():continue
                metrics['descriptors']+=1
                try:v=ref(entry.path,'fd')
                except (FileNotFoundError,ProcessLookupError):continue
                m=SOCK.fullmatch(v)
                if m:found.add(int(m[1]))
    progress(label+': scanning process descriptor tables')
    def ref(path,kind):
        v=os.readlink(path);m=NET.fullmatch(v)
        if m:refs.setdefault(v,[]).append((str(path),kind))
        return v
    for p in PROC.iterdir():
        if expired():break
        if not p.name.isdecimal():continue
        try:
            if stat_info(p)[0]=='Z':
                dead=dead_group_identity(p)
                if dead is not None:
                    if expired():break
                    a,proof=dead
                    procs[a['pid']]=a
                    metrics['processes']+=1
                    metrics['threads']+=len(proof['threads'])
                    metrics['verifiedDeadGroups'].append(proof)
                    continue
            a=proc_identity(p);pid=a['pid'];found=set()
            metrics['processes']+=1
            scan_table(p/'fd',found)
            representatives=[pid]
            with os.scandir(p/'task') as threads:
                for t in threads:
                    if expired():break
                    if not t.name.isdecimal():continue
                    tid=int(t.name);metrics['threads']+=1
                    try:
                        ref(t.path+'/ns/net','thread')
                        if tid==pid:continue
                        comparisons=[same_files(r,tid) for r in representatives]
                        if True in comparisons:continue
                        if None in comparisons or len(representatives)>=16:
                            metrics['unverifiedThreadTables']+=1
                            continue
                        # Only a demonstrably distinct table is scanned.
                        scan_table(t.path+'/fd',found);representatives.append(tid)
                    except (FileNotFoundError,ProcessLookupError):races+=1;metrics['threadRaces']+=1
            b=proc_identity(p)
            if identity_key(a)!=identity_key(b):races+=1;metrics['identityRaces']+=1;continue
            procs[pid]=a
            for i in found:owners.setdefault(i,set()).add(pid)
        except (FileNotFoundError,ProcessLookupError):races+=1;metrics['processRaces']+=1
        except (OSError,ValueError,IndexError) as e:errors.append({'pid':int(p.name),'kind':type(e).__name__})
    # A named namespace can survive without a process. Reject all unresolved
    # mounts, including a known path unless its identity is independently
    # proven to be an alias of the already inventoried host network namespace.
    nsfs,aliases=classify_nsfs_mounts(refs)
    metrics['verifiedHostNamespaceAliases']=aliases
    progress(label+': '+json.dumps(metrics,sort_keys=True))
    return procs,owners,refs,races,errors,nsfs,metrics
def tcp_rows(raw,family):
    out=[]
    for l in raw.splitlines()[1:]:
        a=l.split();need(len(a)>=10,'TCP_FORMAT')
        lp=int(a[1].rsplit(':',1)[1],16);rp=int(a[2].rsplit(':',1)[1],16)
        if lp in PORTS or rp in PORTS:out.append(dict(family=family,localPort=lp,peerPort=rp,localAddressHex=a[1].rsplit(':',1)[0],peerAddressHex=a[2].rsplit(':',1)[0],state=a[3],inode=int(a[9]),uid=int(a[7])))
    return out
def unix_rows(raw):
    rows=[]
    for l in raw.splitlines():
        a=l.split(None,8);need(len(a)>=8 and a[5].isdigit() and a[7].isdigit(),'UNIX_FORMAT')
        rows.append(dict(state=a[1],local=a[4],inode=int(a[5]),peer=a[6],peerInode=int(a[7])))
    selected={r['inode'] for r in rows if r['local'] in PATHS or r['peer'] in PATHS}
    while True:
        nxt=selected|{i for r in rows if r['inode'] in selected or r['peerInode'] in selected for i in (r['inode'],r['peerInode']) if i}
        if nxt==selected:break
        selected=nxt
    return [dict(state=r['state'],localPath=r['local'] if r['local'] in PATHS else None,peerPath=r['peer'] if r['peer'] in PATHS else None,inode=r['inode'],peerInode=r['peerInode']) for r in rows if r['inode'] in selected]
def inspect_namespace(key,refs,owners,deadline):
    fd=None
    for path,kind in refs:
        try:
            n=os.open(path,os.O_RDONLY|os.O_CLOEXEC)
            if os.readlink('/proc/self/fd/'+str(n))==key:fd=n;break
            os.close(n)
        except (FileNotFoundError,ProcessLookupError,PermissionError):continue
    need(fd is not None,'NAMESPACE_REFERENCE_LOST')
    try:
        def nrun(*args):return run(['/usr/bin/nsenter','--net=/proc/self/fd/'+str(fd),'--',*args],(fd,),deadline=deadline)
        need(nrun('/usr/bin/readlink','/proc/self/ns/net').strip()==key,'NAMESPACE_IDENTITY_DRIFT')
        # No active reachability probes, socket connects or DNS.
        interfaces=json.loads(nrun('/usr/sbin/ip','-j','address','show'))
        routes4=json.loads(nrun('/usr/sbin/ip','-j','route','show','table','all'))
        routes6=json.loads(nrun('/usr/sbin/ip','-j','-6','route','show','table','all'))
        rules4=json.loads(nrun('/usr/sbin/ip','-j','rule','show'))
        rules6=json.loads(nrun('/usr/sbin/ip','-j','-6','rule','show'))
        tcp=tcp_rows(nrun('/usr/bin/cat','/proc/self/net/tcp'),'ipv4')+tcp_rows(nrun('/usr/bin/cat','/proc/self/net/tcp6'),'ipv6')
        unix=unix_rows(nrun('/usr/bin/ss','-H','-xan'))
        for row in tcp+unix:
            row['owners']=sorted(owners.get(row['inode'],set()))
            if 'peerInode' in row:row['peerOwners']=sorted(owners.get(row['peerInode'],set()))
        need(nrun('/usr/bin/readlink','/proc/self/ns/net').strip()==key,'NAMESPACE_IDENTITY_DRIFT')
        return dict(namespace=key,interfaces=interfaces,routes4=routes4,routes6=routes6,rules4=rules4,rules6=rules6,tcp=tcp,unix=unix,
                    nonLoopbackInterfaces=[x['ifname'] for x in interfaces if x.get('ifname')!='lo'],
                    unattributed=sum(r['inode']!=0 and not r['owners'] for r in tcp+unix),classification='INVENTORY_ONLY')
    finally:os.close(fd)

PROTECTED=('console-mcp-browser.service','console-mcp-grants-browser.service','repo-mcp.service','cloudflared.service','console-mcp-release-broker.service')
CDP=(9223,9224)
TASK=Path('/var/lib/console-mcp/run/engine/task')
WORKSPACE=Path('/home/alex/smartresponse')
def digest(obj):
    return hashlib.sha256(json.dumps(obj,sort_keys=True,separators=(',',':')).encode()).hexdigest()
def read_json(p):
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno())
        need(stat.S_ISREG(a.st_mode) and a.st_nlink==1 and a.st_size<=4*1024*1024,'HOST_WITNESS_RECORD')
        raw=f.read(a.st_size+1);z=os.fstat(f.fileno());q=p.lstat()
        sig=lambda x:(x.st_dev,x.st_ino,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
        need(len(raw)==a.st_size and sig(a)==sig(z)==sig(q),'HOST_WITNESS_RECORD_DRIFT')
    def unique(pairs):
        d={}
        for k,v in pairs:
            need(k not in d,'HOST_WITNESS_DUPLICATE_JSON');d[k]=v
        return d
    d=json.loads(raw,object_pairs_hook=unique);need(type(d) is dict,'HOST_WITNESS_JSON');return d
def classify(status):
    need(type(status) is str,'HOST_WITNESS_STATUS')
    if status in ('completed','succeeded'):return 'preserve_completed'
    if status in ('waiting_user','blocked'):return 'preserve_waiting'
    # Failed/timed_out does not prove external effects did not happen.
    return 'preserve_unknown'
def command_identity(workspace,record):
    # A command UUID belongs to a workspace copy, not to the host.
    # Backups and rehearsal clones retain historical UUIDs; preserve each
    # record independently without disclosing workspace paths in the journal.
    rel=record.relative_to(workspace)
    need(len(rel.parts)>=3 and rel.parts[-3:-1]==('.console-mcp','command-run'),'HOST_WITNESS_COMMAND_PATH')
    ident=rel.name
    need(re.fullmatch('[A-Za-z0-9_.:-]{1,120}',ident) is not None,'HOST_WITNESS_COMMAND_ID')
    scope=hashlib.sha256(os.fsencode(str(rel.parent.parent.parent))).hexdigest()
    return 'cmd:'+scope+':'+ident
def outstanding(task=TASK,workspace=WORKSPACE):
    need(task.is_dir() and not task.is_symlink() and workspace.is_dir() and not workspace.is_symlink(),'HOST_WITNESS_QUEUE_ROOT')
    rows={}
    def add(p,ident,engine=False):
        need(re.fullmatch('[A-Za-z0-9_.:-]{1,200}',ident) is not None and ident not in rows,'HOST_WITNESS_TASK_ID')
        d=read_json(p)
        if engine:need(d.get('task_id')==ident,'HOST_WITNESS_ENGINE_TASK_ID')
        rows[ident]={'id':ident,'disposition':classify(d.get('status'))}
        need(len(rows)<=1000,'HOST_WITNESS_QUEUE_LIMIT')
    for p in sorted(task.glob('*.json')):add(p,p.stem,True)
    deadline=time.monotonic()+25
    def error(e):raise RuntimeError('HOST_WITNESS_QUEUE_COVERAGE:'+type(e).__name__)
    for base,dirs,files in os.walk(workspace,onerror=error,followlinks=False):
        need(time.monotonic()<deadline,'HOST_WITNESS_QUEUE_BUDGET')
        if '.console-mcp' in dirs:
            parent=Path(base)/'.console-mcp';need(not parent.is_symlink(),'HOST_WITNESS_QUEUE_SYMLINK')
            p=parent/'command-run'
            if p.exists():
                need(p.is_dir() and not p.is_symlink(),'HOST_WITNESS_QUEUE_SYMLINK')
                for q in sorted(p.iterdir()):
                    if not q.is_dir():continue
                    need(not q.is_symlink(),'HOST_WITNESS_QUEUE_SYMLINK')
                    f=q/'state.json'
                    if f.exists():add(f,command_identity(workspace,q))
                    else:raise RuntimeError('HOST_WITNESS_COMMAND_STATE_MISSING')
        dirs[:]=[d for d in dirs if d not in ('.git','node_modules','tmp','var','browser','profiles','.cache','.config','.console-mcp','vendor')]
    return [rows[k] for k in sorted(rows)]
def executable(pid):
    p=PROC/str(pid);a=proc_identity(p)
    need(a['state'] not in ('Z','X','x'),'HOST_WITNESS_PROCESS_DEAD')
    with (p/'exe').open('rb') as f:
        s=os.fstat(f.fileno());need(stat.S_ISREG(s.st_mode) and s.st_size<=512*1024*1024,'HOST_WITNESS_EXE')
        h=hashlib.file_digest(f,'sha256').hexdigest();z=os.fstat(f.fileno())
        need((s.st_dev,s.st_ino,s.st_size,s.st_ctime_ns)==(z.st_dev,z.st_ino,z.st_size,z.st_ctime_ns),'HOST_WITNESS_EXE_DRIFT')
    need(identity_key(a)==identity_key(proc_identity(p)),'HOST_WITNESS_PROCESS_DRIFT')
    return dict(pid=pid,uid=a['uid'],startTicks=a['startTicks'],cgroup=a['cgroup'],netns=a['netns'],executableSha256=h)
def protected():
    out={}
    for u in PROTECTED:
        a=unit(u);need(a['ActiveState']=='active' and int(a['MainPID'])>0 and a['ControlGroup']=='/system.slice/'+u,'HOST_WITNESS_PROTECTED_UNIT')
        p=executable(int(a['MainPID']));z=unit(u)
        need(a['InvocationID']==z['InvocationID'] and a['MainPID']==z['MainPID'] and z['ActiveState']=='active','HOST_WITNESS_PROTECTED_DRIFT')
        out[u]={'invocation':a['InvocationID'],'process':p}
    listeners={}
    for port in CDP:
        raw=run(['/usr/bin/ss','-H','-ltnp','sport = :'+str(port)])
        pids=set(re.findall(r'pid=(\d+)',raw))
        need(len(pids)==1,'HOST_WITNESS_CDP_OWNER')
        listeners[str(port)]=executable(int(next(iter(pids))))
    return {'units':out,'cdp':listeners}
def checked_scan(label):
    # A full, independent, race-free pass is still mandatory. Retry only
    # transient process churn; never merge partial inventories or accept
    # incomplete namespace/descriptor coverage. Bound new attempts by time.
    deadline=time.monotonic()+120
    for attempt in range(12):
        if attempt and time.monotonic()>=deadline:break
        a,owners,refs,races,errors,mounts,metrics=scan(label+':'+str(attempt+1))
        need(not (errors or mounts or metrics['deadlineReached'] or metrics['unverifiedThreadTables']),'HOST_WITNESS_SCAN_INCOMPLETE')
        need(len(refs)<=64,'HOST_WITNESS_NAMESPACE_LIMIT')
        if not races:return a,owners,refs
        progress(label+': transient process churn; retry '+str(attempt+1))
    raise RuntimeError('HOST_WITNESS_SCAN_CHURN_EXHAUSTED')
def host_namespace():return os.readlink('/proc/1/ns/net')
def no_old_unix(old,selected_pid=None):
    need(type(old) is list and len(old)<=4096 and old==sorted(set(old)) and all(type(i) is int and i>0 for i in old),'HOST_WITNESS_OLD_INODE_PIN')
    a,owners,refs=checked_scan('old-unix-before')
    deadline=time.monotonic()+45
    for key,paths in sorted(refs.items()):
        n=inspect_namespace(key,paths,owners,deadline)
        # All nonhost namespaces must be loopback-only, and no named socket
        # or peer may belong to an unrelated process.
        if key!=host_namespace():
            need(not n['nonLoopbackInterfaces'],'HOST_WITNESS_NAMESPACE_ROUTE')
        for row in n['unix']:
            ids={row['inode'],row['peerInode']}-{0}
            need(not ids.intersection(old),'HOST_WITNESS_OLD_UNIX_SOCKET')
            for i in ids:
                own=owners.get(i,set())
                need(selected_pid is not None and own=={selected_pid},'HOST_WITNESS_UNIX_OWNER')
    b,owners2,refs2=checked_scan('old-unix-after')
    need(set(refs)==set(refs2),'HOST_WITNESS_NAMESPACE_DRIFT')
    need(all(not owners.get(i) and not owners2.get(i) for i in old),'HOST_WITNESS_OLD_UNIX_DESCRIPTOR')
    deadline=time.monotonic()+45
    for key,paths in sorted(refs2.items()):
        n=inspect_namespace(key,paths,owners2,deadline)
        if key!=host_namespace():need(not n['nonLoopbackInterfaces'],'HOST_WITNESS_NAMESPACE_ROUTE')
        for row in n['unix']:
            ids={row['inode'],row['peerInode']}-{0}
            need(not ids.intersection(old),'HOST_WITNESS_OLD_UNIX_SOCKET')
            need(all(selected_pid is not None and owners2.get(i,set())=={selected_pid} for i in ids),'HOST_WITNESS_UNIX_OWNER')
    return True
def restored(u,props,pin,approved):
    need(type(approved) is dict and set(approved)=={'uid','executableSha256'},'HOST_WITNESS_RESTORE_APPROVAL')
    need(type(approved['uid']) is int and re.fullmatch('[a-f0-9]{64}',approved['executableSha256']) is not None,'HOST_WITNESS_RESTORE_PIN')
    a=unit(u);need(a['ActiveState']=='active' and a['InvocationID']!=pin['invocation'] and a['InvocationID']==props['InvocationID'],'HOST_WITNESS_RESTORE_INVOCATION')
    if u.endswith('.timer'):
        # Timer has no process; executable approval is not a service proof.
        need(a['MainPID'] in ('','0') and approved['uid']==0 and approved['executableSha256']=='0'*64,'HOST_WITNESS_TIMER')
    else:
        need(a['MainPID']==props['MainPID'] and int(a['MainPID'])>0,'HOST_WITNESS_RESTORE_PID')
        p=executable(int(a['MainPID']))
        need(p['uid']==approved['uid'] and p['executableSha256']==approved['executableSha256'] and p['cgroup']=='0::/system.slice/'+u,'HOST_WITNESS_RESTORE_PROCESS')
    z=unit(u);need(z['MainPID']==a['MainPID'] and z['InvocationID']==a['InvocationID'] and z['ActiveState']=='active','HOST_WITNESS_RESTORE_DRIFT')
    return True

def bounded_exclusion(selected_pid,excluded_units,phase):
    # A complete native observation of relevant endpoints and processes.
    # Not a proof against a hostile administrator or future process launch.
    need(phase in ('predecision','resume-held'),'HOST_WITNESS_EXCLUSION_PHASE')
    need(selected_pid is None or type(selected_pid) is int and selected_pid>0,'HOST_WITNESS_EXCLUSION_PID')
    need(type(excluded_units) in (list,tuple) and all(type(u) is str and re.fullmatch('[a-z0-9.-]+[.](service|timer)',u) for u in excluded_units),'HOST_WITNESS_EXCLUSION_UNITS')
    def observe(label):
        procs,owners,refs=checked_scan(label)
        for v in procs.values():
            c=v['cgroup'].splitlines()
            need(not any(x=='0::/system.slice/'+u or x.startswith('0::/system.slice/'+u+'/') for x in c for u in excluded_units),'HOST_WITNESS_EXCLUDED_CGROUP_MEMBER')
        deadline=time.monotonic()+45
        for key,paths in sorted(refs.items()):
            n=inspect_namespace(key,paths,owners,deadline)
            if key!=host_namespace():need(not n['nonLoopbackInterfaces'],'HOST_WITNESS_NAMESPACE_ROUTE')
            if phase=='predecision':
                # Unix DAC does not revoke existing descriptors. Before
                # ingress release, every selected endpoint/peer must be
                # exclusively owned by the selected Console (or absent).
                for row in n['unix']:
                    for inode in {row['inode'],row['peerInode']}-{0}:
                        need(selected_pid is not None and owners.get(inode,set())=={selected_pid},'HOST_WITNESS_EXTERNAL_UNIX_PEER')
        return set(refs)
    x=observe('bounded-exclusion-before');y=observe('bounded-exclusion-after')
    need(x==y,'HOST_WITNESS_NAMESPACE_DRIFT')
    return True
