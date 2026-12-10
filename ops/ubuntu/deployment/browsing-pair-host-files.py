"""Filesystem side of the existing root deployment lifecycle.
No separate transaction, CLI, process or network controls. Requires existing lock.
The host must independently establish exclusion and recovery identity.
"""
from contextlib import contextmanager
import copy,fcntl,hashlib,json,os,re,runpy,stat,subprocess,pwd,grp
from pathlib import Path
BASE=Path('/opt/console-mcp-deploy')
SYSTEM=Path('/etc/systemd/system')
D=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW
LEASE_PARENT=Path('/run');LEASE_NAME='console-mcp-browser-leases';LEASE_UID=993;LEASE_GID=988
LEASE_CONFIG='ops/ubuntu/config/console-mcp-browser-leases.tmpfiles.conf'
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def dependencies():
    out={}
    for key,name in [('checkpoint','browsing-pair-checkpoint.py'),('ingress','browsing-pair-ingress-publication.py'),('replay','browsing-pair-replay-publication.py'),('publication','browsing-pair-publication.py'),('runtime','browsing-pair-runtime.py')]:
        p=Path(__file__).with_name(name);s=p.lstat()
        need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'HOST_FILES_OPERATOR')
        out[key]=runpy.run_path(str(p),run_name='host_files_'+key)
    return out
class _Directory:
    def __init__(self,fd):self.fd=fd
    def __enter__(self):return self.fd
    def __exit__(self,*args):os.close(self.fd)
class FileLifecycle:
    def __init__(self,binding,reg,journal,validate,host,console,browsing):
        need(os.getuid()==os.geteuid()==0,'HOST_FILES_ROOT')
        self.b=copy.deepcopy(binding);self.reg=reg;self.journal=journal;self.validate=validate;self.host=host
        self.g=binding['checkpoint'].rsplit('-',1)[-1]
        need(re.fullmatch('[a-f0-9]{32}',self.g),'HOST_FILES_GENERATION')
        self.console=Path(console);self.browsing=Path(browsing);self.m=dependencies()
        self.checkpoint=BASE/'checkpoints'/binding['checkpoint']
        self.rendered=self.m['runtime']['render'](self.console,self.browsing,self.b['pair'])
        self.m['publication']['check_plan'](self.rendered,self.b['plan'],self.g)
        self.retained=self.b['plan'].get('schemaVersion')==2
    def originals(self,b):
        need(self.retained and self.checkpoint_verify(b) is True,'HOST_RETAINED_CHECKPOINT')
        p=self.checkpoint/'retained-pair-files.json'
        result=self.m['publication']['retained_original'](p.read_bytes(),b['plan'])
        need(self.checkpoint_verify(b) is True,'HOST_RETAINED_CHECKPOINT_DRIFT')
        return result
    def publication_preflight(self,fd,b,g):
        p=self.m['publication']
        if self.retained:return p['retained_preflight'](fd,self.rendered,self.originals(b),g,0)
        return p['preflight'](fd,self.rendered,g,0)
    def same(self,b,g):
        need(b==self.b and g==self.g,'HOST_FILES_BINDING')
    def state(self,b,g,intents):
        self.same(b,g)
        state=self.journal();self.validate(state,self.reg)
        need(state['binding']==b and state['phase']=='pending' and (state['direction'],state['intent']) in intents,'HOST_FILES_INTENT')
        need(self.host.verify_recovery_identity(b) is True and self.journal()==state,'HOST_FILES_AUTHORITY')
        return state
    def checkpoint_verify(self,b):
        self.same(b,self.g)
        return self.m['checkpoint']['verify'](self.checkpoint,b['checkpoint'],b['checkpointManifestSha256'])
    def checkpoint_config(self,b,original):
        self.same(b,self.g)
        return self.m['checkpoint']['verify_console_config'](self.checkpoint,b['checkpoint'],b['checkpointManifestSha256'],SYSTEM/'console-mcp.service',SYSTEM/'console-mcp.service.d',Path('/etc/console-mcp/console-mcp.env'),require_original_override=original,**({'retained_plan':b['plan']} if self.retained else {}))
    def marker_verify(self,b,g):
        self.same(b,g);m=self.m['ingress'];fd=m['open_production_parent']()
        try:return m['read'](fd,0)==g
        finally:os.close(fd)
    def close_ingress(self,g):
        state=self.state(self.b,g,{('forward','quiesce'),('rollback','quiesce')})
        need(state['decision'] is None and state['completed']==[],'HOST_FILES_CLOSE_INTENT')
        return self.m['ingress']['close_production'](g,self.journal,self.reg,self.validate)
    def replay_verify(self,g,b):
        self.same(b,g);state=self.journal();self.validate(state,self.reg)
        need(state['binding']==b,'HOST_FILES_REPLAY_BINDING')
        fd=self.m['ingress']['open_production_parent']()
        try:return self.m['replay']['verify'](fd,g,0,state)
        finally:os.close(fd)
    def publish_replay(self,g,b):
        state=self.state(b,g,{('forward','quiesce'),('rollback','quiesce')} if b.get('guardedRollback') is not None else {('forward','quiesce')})
        need(self.marker_verify(b,g) and self.host.assert_external_excluded(g,b) is True and self.journal()==state,'HOST_FILES_REPLAY_EXCLUSION')
        fd=self.m['ingress']['open_production_parent']()
        try:
            replay=self.m['replay']
            if b.get('guardedRollback',{}).get('schemaVersion')==2:
                prior,hold=self.host.session.successor_checkpoint()
                def verify_predecessor(s,r):
                    return s==state and r==hold and self.host.session.successor_checkpoint()==(prior,hold)
                return replay['rollover'](fd,g,0,self.journal,self.reg,self.validate,self.host.assert_external_excluded,
                    prior_hold=hold,verify_predecessor=verify_predecessor)
            return replay['publish'](fd,g,0,self.journal,self.reg,self.validate,self.host.assert_external_excluded)
        finally:os.close(fd)
    def publish_pair(self,b,g,install):
        need(type(install) is bool,'HOST_FILES_DIRECTION')
        state=self.state(b,g,{('forward','install_pair')} if install else {('rollback','restore_config')})
        need(state['decision'] is None and self.host.assert_excluded(g,b) is True and self.checkpoint_verify(b) is True and self.journal()==state,'HOST_FILES_PUBLICATION_EXCLUSION')
        fd=os.open('/',D)
        try:
            if self.retained:
                r=self.m['publication']['reconcile_retained'](fd,self.rendered,self.originals(b),b['plan'],g,0,install)
            else:r=self.m['publication']['reconcile'](fd,self.rendered,b['plan'],g,0,install)
            need(r['status']==('PAIR_PUBLICATION_INSTALLED' if install else 'PAIR_PUBLICATION_RESTORED'),'HOST_FILES_PUBLICATION_RESULT')
            need(self.verify_publication(b,g,install) is True,'HOST_FILES_PUBLICATION_DRIFT')
        finally:os.close(fd)
        need(self.host.assert_excluded(g,b) is True and self.journal()==state and self.checkpoint_verify(b) is True,'HOST_FILES_PUBLICATION_POST')
        return True
    def verify_publication(self,b,g,installed):
        self.same(b,g);need(type(installed) is bool,'HOST_FILES_DIRECTION')
        fd=os.open('/',D)
        try:
            p=self.m['publication']
            if self.retained and not installed:
                return p['verify_retained'](p['snapshot'](fd,0),b['plan']['baseline']['retainedFiles'])
            return p['verify_all'](fd,self.rendered,0,installed)
        finally:os.close(fd)
    def lease_member(self,fd,name):
        need(name==LEASE_NAME or name==LEASE_NAME+'.retired-'+self.g,'HOST_LEASE_SCOPE')
        try:child=os.open(name,D,dir_fd=fd)
        except FileNotFoundError:return None
        with _Directory(child) as q:
            st=os.fstat(q)
            need(stat.S_ISDIR(st.st_mode) and (st.st_uid,st.st_gid,stat.S_IMODE(st.st_mode))==(LEASE_UID,LEASE_GID,0o700),'HOST_LEASE_METADATA')
            need(not any(k in ('system.posix_acl_access','system.posix_acl_default') for k in os.listxattr(q)),'HOST_LEASE_ACL')
            at=os.stat(name,dir_fd=fd,follow_symlinks=False)
            need((st.st_dev,st.st_ino)==(at.st_dev,at.st_ino),'HOST_LEASE_INODE_DRIFT')
            return {'dev':st.st_dev,'ino':st.st_ino,'uid':st.st_uid,'gid':st.st_gid,'mode':stat.S_IMODE(st.st_mode)}
    def lease_parent(self):
        fd=os.open(LEASE_PARENT,D)
        try:
            s=os.fstat(fd);p=LEASE_PARENT.lstat()
            need(stat.S_ISDIR(p.st_mode) and s.st_uid==self.host.session.uid and not s.st_mode&0o022 and (s.st_dev,s.st_ino)==(p.st_dev,p.st_ino),'HOST_LEASE_PARENT')
            return fd
        except BaseException:os.close(fd);raise
    @contextmanager
    def retained_lease_exclusion(self,b,g):
        self.same(b,g)
        if not self.retained:
            yield
            return
        identity=b['plan']['baseline']['leaseRootIdentity']
        fd=self.lease_parent()
        try:
            need(self.lease_member(fd,LEASE_NAME)==identity and self.lease_member(fd,LEASE_NAME+'.retired-'+g) is None,'HOST_RETAINED_LEASE_ROOT')
            with _Directory(os.open(LEASE_NAME,D,dir_fd=fd)) as q:
                need(self.m['runtime']['lease_metadata'](os.fstat(q))==identity,'HOST_RETAINED_LEASE_INODE')
                with retained_lock_inventory(q):
                    yield
                    need(self.lease_member(fd,LEASE_NAME)==identity and self.lease_member(fd,LEASE_NAME+'.retired-'+g) is None,'HOST_RETAINED_LEASE_POST')
        finally:os.close(fd)
    def lease_record(self,b,g,s,identity):
        return (json.dumps({'schemaVersion':1,'generation':g,'bindingSha256':s['bindingSha256'],'bootId':b['maintenanceBootstrap']['bootId'],'identity':identity},sort_keys=True,separators=(',',':'))+'\n').encode()
    def lease_create(self):
        # Existing sealed tmpfiles definition, fixed scope, no --remove/clean.
        p=self.console/LEASE_CONFIG
        manifest=self.host.deploy['verify'](self.console)
        raw=p.read_bytes()
        need(manifest['files'].get(LEASE_CONFIG)==hashlib.sha256(raw).hexdigest(),'HOST_LEASE_CONFIG_PIN')
        lines=[l.strip() for l in raw.decode().splitlines() if l.strip() and not l.lstrip().startswith('#')]
        need(lines==['d /run/console-mcp-browser-leases 0700 console-mcp console-mcp -'],'HOST_LEASE_CONFIG_SCOPE')
        u=pwd.getpwnam('console-mcp');gr=grp.getgrnam('console-mcp')
        need((u.pw_uid,u.pw_gid,gr.gr_gid)==(LEASE_UID,LEASE_GID,LEASE_GID),'HOST_LEASE_ACCOUNT')
        subprocess.run(['/usr/bin/systemd-tmpfiles','--create',str(p)],check=True,timeout=15,stdout=subprocess.DEVNULL)
    def lease_custody(self,b,g,install):
        state=self.state(b,g,{('forward','install_pair')} if install else {('rollback','restore_config')})
        need(state['decision'] is None and self.host.assert_excluded(g,b) is True,'HOST_LEASE_AUTHORITY')
        # No holder of a previous runtime lease may survive the rename.
        need(self.host.ops.switch.absent('browser-mcp-worker.service') is True and self.host.ops.switch.verify_legacy_absent() is True,'HOST_LEASE_RUNTIME_NOT_ABSENT')
        session=self.host.session;name='maintenance-lease-root-'+g+'.json';retired=LEASE_NAME+'.retired-'+g
        fd=self.lease_parent()
        try:
            old=session.read_member(name,optional=True)
            live=self.lease_member(fd,LEASE_NAME);archive=self.lease_member(fd,retired)
            need(not (live is not None and archive is not None),'HOST_LEASE_DUPLICATE')
            if self.retained:
                identity=b['plan']['baseline']['leaseRootIdentity']
                need(live==identity and archive is None,'HOST_RETAINED_LEASE_ROOT')
                expected=self.lease_record(b,g,state,identity)
                if old is None:need(session.publish_lease_root(g,expected)==hashlib.sha256(expected).hexdigest(),'HOST_LEASE_PIN_PUBLICATION')
                need(session.read_member(name)==expected and self.journal()==state and self.lease_member(fd,LEASE_NAME)==identity,'HOST_RETAINED_LEASE_POST')
                return True
            if old is None:
                need(archive is None,'HOST_LEASE_UNRECORDED_ARCHIVE')
                if not install and live is None:return True
                if not install:
                    prior=state.get('forwardEvidence') or {}
                    need(prior.get('intent')=='install_pair','HOST_LEASE_UNRECORDED_ROOT')
                need(b['plan']['baseline']['leaseRootExisted'] is False,'HOST_LEASE_BASELINE')
                if live is None:
                    need(install and self.journal()==state,'HOST_LEASE_CREATE_INTENT')
                    self.lease_create();live=self.lease_member(fd,LEASE_NAME)
                need(live is not None,'HOST_LEASE_CREATE_POST')
                # Before the first custody pin neither runtime is allowed to
                # create lease files. Never adopt a foreign populated root.
                q=os.open(LEASE_NAME,D,dir_fd=fd)
                try:need(not os.listdir(q),'HOST_LEASE_UNRECORDED_CONTENT')
                finally:os.close(q)
                old=self.lease_record(b,g,state,live)
                need(session.publish_lease_root(g,old)==hashlib.sha256(old).hexdigest(),'HOST_LEASE_PIN_PUBLICATION')
            identity=json.loads(old)['identity']
            need(old==self.lease_record(b,g,state,identity) and session.read_member(name)==old,'HOST_LEASE_RECORD_DRIFT')
            if install:
                need(live==identity and archive is None,'HOST_LEASE_PIN_DRIFT')
            else:
                need(live==identity or archive==identity,'HOST_LEASE_PIN_DRIFT')
                if live is not None:
                    need(self.journal()==state and self.host.assert_excluded(g,b) is True,'HOST_LEASE_RETIRE_AUTHORITY')
                    self.m['publication']['rename_noreplace'](fd,LEASE_NAME,retired);os.fsync(fd)
                need(self.lease_member(fd,LEASE_NAME) is None and self.lease_member(fd,retired)==identity,'HOST_LEASE_RETIRE_POST')
            need(self.journal()==state and session.read_member(name)==old,'HOST_LEASE_JOURNAL_DRIFT')
            return True
        finally:os.close(fd)
    def verify_lease_root(self,b,g):
        self.same(b,g);s=self.journal();session=self.host.session
        raw=session.read_member('maintenance-lease-root-'+g+'.json')
        identity=json.loads(raw)['identity'];fd=self.lease_parent()
        try:
            need(raw==self.lease_record(b,g,s,identity) and self.lease_member(fd,LEASE_NAME)==identity and self.lease_member(fd,LEASE_NAME+'.retired-'+g) is None,'HOST_LEASE_LIVE_PIN')
        finally:os.close(fd)
        need(self.journal()==s,'HOST_LEASE_VERIFY_DRIFT')
        return True
    # Deliberately no reopen method: reopening is multi-boundary and needs
    # a crash-safe durable exposure contract in the existing lifecycle.


@contextmanager
def retained_lock_inventory(q,uid=LEASE_UID):
    """Never unlink or clear a lock/barrier; preserve the shared namespace."""
    names=sorted(os.listdir(q));held={}
    need(len(names)<=4096,'HOST_RETAINED_LEASE_MEMBER_LIMIT')
    def verify():
        need(sorted(os.listdir(q))==names,'HOST_RETAINED_LEASE_MEMBER_DRIFT')
        for name,fd in held.items():
            a=os.fstat(fd);b=os.stat(name,dir_fd=q,follow_symlinks=False)
            need(stat.S_ISREG(a.st_mode) and a.st_uid==uid and a.st_nlink==1
                 and stat.S_IMODE(a.st_mode)==0o600 and a.st_size==0
                 and (a.st_dev,a.st_ino)==(b.st_dev,b.st_ino)
                 and not any(x.startswith('system.posix_acl_') for x in os.listxattr(fd)),
                 'HOST_RETAINED_LEASE_MEMBER')
    try:
        for name in names:
            need(re.fullmatch(r'[a-f0-9]{64}\.(instance|target)\.lock',name),'HOST_RETAINED_LEASE_MEMBER_NAME')
            fd=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=q)
            held[name]=fd
            need(stat.S_ISREG(os.fstat(fd).st_mode),'HOST_RETAINED_LEASE_MEMBER')
            try:fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as e:raise RuntimeError('HOST_RETAINED_LEASE_BUSY') from e
        verify()
        yield
        verify()
    finally:
        for fd in held.values():os.close(fd)
