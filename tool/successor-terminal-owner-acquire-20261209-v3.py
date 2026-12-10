#!/usr/bin/env python3
"""Exact terminal successor prepare-only acquisition. No Console restart or deployment."""
import argparse,fcntl,hashlib,json,os,stat,subprocess,sys,time,socket
from pathlib import Path
B=Path('/opt/console-mcp-deploy')
C='fde1a65cd6ec66ed9327b7f9bc72ca951acaaabd'
Z='e31246b4b6c60c04d34d5a4b711fb830d800fb97'
CP='6032a1a8ba1bbc59983a2baa580200081ff485e46a566cd516482b1e5e373d0f'
DP='378a96c894855dff72711eba62500a78b35dd964a46b5be5a0826f1d28469aac'
G='5258ae61987927bd2dd4c8333fd3cb2bd40f606c9f704d4abd5e2e26e324f463'
OWNER='safed-owner-m8-d5b4cdad'
TX='1e1b31ec6d2f452ba120766d45197dbe'
PROVISION='82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc'
OLD_BROKER='e00089d96cc7f7c69260dba9f5ae3718c6baa71a0189f4b30868b6f2b49ad08e'
OLD={'release-broker.py':'59f25a55acf215819bfb3c2fdae5061f94ffaf75','release-policy-cas.py':'9f6ce6c5575f00654a4c2fb72e3d438eec5ed84b','release-owner-provision.py':'349e1027c097f095b49a6920d113dba8b921a3e0'}
NEW={'release-broker.py':'ce33dbb554c0bead1c733a3e3cdfbb19a6927ae7','release-policy-cas.py':'522f2a9852e5d32ec9ed8f00cf226c823e749784','release-owner-provision.py':'3ba73121090ac522028b028603f9f60b8b4f0ab4'}
def need(v,reason):
    if not v:raise RuntimeError(reason)
def h(raw):return hashlib.sha256(raw).hexdigest()
def blob(raw):return hashlib.sha1(b'blob '+str(len(raw)).encode()+b'\0'+raw).hexdigest()
def canon(value):return json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def protect(p,directory=False):
    for x in (*reversed(p.parents),p):
        s=x.lstat()
        need(s.st_uid==0 and not s.st_mode&0o022 and not stat.S_ISLNK(s.st_mode),'OWNER_ROOT_CUSTODY:'+str(x))
        need(stat.S_ISDIR(s.st_mode) if x!=p or directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1,'OWNER_ROOT_TYPE:'+str(x))
    return p
def read(p,limit=32*1024**2):
    protect(p)
    with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());data=f.read(limit+1);z=os.fstat(f.fileno())
        stamp=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
        need(len(data)==a.st_size<=limit and stamp(a)==stamp(z)==stamp(p.lstat()),'OWNER_MEMBER_DRIFT:'+str(p))
        return data
def sync(p):
    fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def write(p,raw,mode=0o600):
    with os.fdopen(os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode),'wb') as f:
        os.fchmod(f.fileno(),mode);f.write(raw);f.flush();os.fsync(f.fileno())
    sync(p.parent)
def load(n,raw):
    import types
    m=types.ModuleType('sealed_owner_'+n.replace('-','_').replace('.py',''))
    m.__file__=str(B/n);exec(compile(raw,m.__file__,'exec'),m.__dict__);return m

RELEASED='e4ac2c1fc6adffdbe7945cf53d796d4617468242e5a451ab8e71202d97d3a16b'
WITNESS='4fc7e72beb84ec3fc2d22c8e26adc6ad946a9a0c1359073ef5a4139a5ff7afe0'
INVENTORY='ffce0886f12cf2c076098f6acf6c511e3e87f13711fb6aae71c792997a945722'
NEW_OWNER='safed-owner-m8-fde1a65c'
S='b47dd1a3dd571972d4e488e82e67029d587abaab'
T='e2dbdf177486b526677fd72e7ecd42418d75e23f'
SOURCE=Path('/home/alex/smartresponse/mcp/.worktrees/console-canonical-'+C)
PREVIOUS_SOURCE=Path('/home/alex/.local/state/console-seal.Zo22NR')
M7=dict(signedSourceSHA=S,canonicalBrowsingSHA=Z,canonicalDerivationSha256=DP,
        retiredPolicySha256='a4e0916f99169f256a0fb420f202f1da5c1a5ae925c505f3a15421c453b23732',
        retiredIntentSha256='12360ea7d2bf596c2091aef63b2162d6910ee828a2a15e992df7faa97a6fb042',
        capsuleSha256='baf59f91bb90c090840136fabee6528e38a69b4245f358bd1b7dc96f3774928f',
        bundleSha256='3bd850d7a80f550068a89cc32f03d5241f01326ee8ea5db95d1af05305d06850',
        cacheManifestSha256='c313cbff7e47a59670385ba26f755dba06ed57e2e0dc6522fef0e2ee0acdaed9',
        journalSha256='af84f90a8d2001c018a71e93ea1b822a34cefcc695ee56432f676449a966cc7d',
        attemptSha256='ace1ba8deb8a7b1da0d6924b47ba44cc58a03e428e234491f4c3d9c893e2b008',
        receiptSha256='4b2ddb8a6f61d73485a5ac02a168e3f49a29a70458e96ab83ff5169c6002acb6',
        cleanupSha256='75053d7ea0674a6db589aa66db197f258758af19649d754b7cb68fd043fea574',
        runId='m7-7a257c53',signerFingerprint='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo')
def owner_source():
    import ctypes,grp
    need(os.getuid()==os.geteuid()==1000,'ACQUIRE_OWNER_UID')
    parent=SOURCE.parent
    group=grp.getgrnam('smartresponse').gr_gid
    def parent_identity():
        need(parent.resolve(strict=True)==parent,'ACQUIRE_SOURCE_PARENT_PATH')
        p=parent.lstat()
        need(stat.S_ISDIR(p.st_mode) and p.st_uid==1000 and p.st_gid==group and stat.S_IMODE(p.st_mode)==0o2770,'ACQUIRE_SOURCE_PARENT_CONTRACT')
        return (p.st_dev,p.st_ino,p.st_uid,p.st_gid,p.st_mode)
    def verify(path):
        need(path.resolve(strict=True)==path,'ACQUIRE_SOURCE_PATH')
        st=path.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid==1000 and stat.S_IMODE(st.st_mode)==0o700,'ACQUIRE_SOURCE_CUSTODY')
        def git(*a):
            return subprocess.check_output(('/usr/bin/git','--no-replace-objects','-C',str(path),'-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',*a),timeout=60)
        need(git('rev-parse','HEAD').decode().strip()==C and git('rev-parse','HEAD^{tree}').decode().strip()==T and git('rev-parse','origin/master').decode().strip()==C,'ACQUIRE_SOURCE_IDENTITY')
        need(not git('status','--porcelain=v1','--untracked-files=all','--ignore-submodules=none').strip(),'ACQUIRE_SOURCE_DIRTY')
        need((path/'.git').is_dir() and not (path/'.git').is_symlink(),'ACQUIRE_STANDALONE_SOURCE')
        end=path.lstat()
        stamp=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode)
        need(stamp(st)==stamp(end) and path.resolve(strict=True)==path,'ACQUIRE_SOURCE_IDENTITY_DRIFT')
        return stamp(st)
    expected_parent=parent_identity()
    if not os.path.lexists(SOURCE):
        expected=verify(PREVIOUS_SOURCE)
        flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC
        oldfd=os.open(PREVIOUS_SOURCE.parent,flags)
        try:
            newfd=os.open(parent,flags)
            try:
                st=os.fstat(newfd)
                need((st.st_dev,st.st_ino,st.st_uid,st.st_gid,st.st_mode)==expected_parent and parent_identity()==expected_parent,'ACQUIRE_SOURCE_PARENT_DRIFT')
                st=os.stat(PREVIOUS_SOURCE.name,dir_fd=oldfd,follow_symlinks=False)
                need((st.st_dev,st.st_ino,st.st_uid,st.st_gid,st.st_mode)==expected,'ACQUIRE_SOURCE_PREMOVE_DRIFT')
                # Linux no-replace rename. Never clobber another checkout.
                rename=ctypes.CDLL(None,use_errno=True).renameat2
                rename.argtypes=[ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint]
                rename.restype=ctypes.c_int
                if rename(oldfd,os.fsencode(PREVIOUS_SOURCE.name),newfd,os.fsencode(SOURCE.name),1)!=0:
                    err=ctypes.get_errno();raise OSError(err,os.strerror(err))
                os.fsync(oldfd);os.fsync(newfd)
                need(verify(SOURCE)==expected,'ACQUIRE_SOURCE_MOVE_IDENTITY')
            finally:os.close(newfd)
        finally:os.close(oldfd)
    verify(SOURCE)
    need(parent_identity()==expected_parent,'ACQUIRE_SOURCE_PARENT_DRIFT')
    print('ACQUIRE_SHARED_PARENT_CONTRACT_PASS 2770 alex:smartresponse',flush=True)
    print('ACQUIRE_SOURCE_REUSED',SOURCE,flush=True)
def admin():
    need(os.getuid()==os.geteuid()==0 and sys.flags.isolated,'ACQUIRE_ROOT')
    release=B/'releases'/C
    raw=read(release/'release.json');need(h(raw)==CP,'ACQUIRE_MANIFEST')
    manifest=json.loads(raw)
    need(manifest['sourceCommit']==C and manifest['buildFingerprint']=='7c15074779270ad5','ACQUIRE_RELEASE_IDENTITY')
    deriv=read(B/('safed-canonical-derivation-native-'+C+'-'+Z)/'canonical-derivation.json',65536)
    need(h(deriv)==DP,'ACQUIRE_PAIR_PIN')
    installed={}
    for n,pin in NEW.items():
        v=read(B/n,1024**2);rel='ops/ubuntu/deployment/'+n
        need(blob(v)==pin and h(v)==manifest['files'][rel] and v==read(release/rel,1024**2),'ACQUIRE_INSTALLED_PIN:'+n)
        installed[n]=v
    observer=read(B/'premerge-provision.py',1024**2);need(h(observer)==PROVISION,'ACQUIRE_OBSERVER')
    installed['premerge-provision.py']=observer
    sealer=read(B/'release-preparer.py',1024**2)
    need(blob(sealer)=='782582bdde32fe8cc4a9e827c3cbf048ba10a6d7','ACQUIRE_SEALER_PIN')
    prov=load('release-owner-provision.py',installed['release-owner-provision.py'])
    broker=prov.load_verified('release-broker.py',installed['release-broker.py'])
    cas=prov.load_verified('release-policy-cas.py',installed['release-policy-cas.py'])
    obs=prov.load_verified('premerge-provision.py',observer)
    sealer_module=prov.load_verified('release-preparer.py',sealer)
    def source():
        e=sealer_module.source_attestation(SOURCE,C)
        need(e['sha']==C and e['tree']==T and e['originMaster']==C and e['owner']==1000,'ACQUIRE_SOURCE_ATTESTATION')
        return e
    def released():
        p=broker.policy()
        need(p.generation==RELEASED and p.get('enabledOperations')==[] and 'authorizationLease' not in p
             and p['ownerLifecycle']['state']=='released' and p['ownerLifecycle']['attestationSha256']==WITNESS,'ACQUIRE_RELEASED_POLICY')
        return p
    def inventory():
        v=broker.terminal_receipt_inventory()
        need(h(canon(v))==INVENTORY and len(v['unresolved'])==55,'ACQUIRE_INVENTORY_DRIFT')
        return v
    wraw=read(B/('owner-retirement-witness-'+WITNESS+'.json'),1024**2)
    praw=read(B/('owner-retirement-policy-'+G+'.json'),1024**2)
    need(h(wraw)==WITNESS and h(praw)==G,'ACQUIRE_RETIREMENT_ARCHIVE')
    w=json.loads(wraw);need(w['receiptInventorySha256']==INVENTORY and w['automaticRetryAllowed'] is False,'ACQUIRE_RETIREMENT_IDENTITY')
    released();inv=inventory();attestation=source()
    # Review actual exact-pinned records. Retention is not resolution; failed
    # controller effects are not inferred, and no old attempt may be replayed.
    decisions={}
    for key in inv['unresolved']:
        if key=='transactions/'+TX+'.json':continue
        family,name=key.split('/')
        path=(broker.RUNS if family=='runs' else broker.TRANSACTIONS)/name
        data=read(path,1024**2);need(h(data)==inv['pins'][key],'ACQUIRE_RECORD_DRIFT')
        item=json.loads(data);state=item.get('state');op=item.get('operation')
        if family=='runs':
            need(state=='failed' and type(item.get('result')) is dict and item['result'].get('ok') is False,'ACQUIRE_RUN_REVIEW_SCOPE:'+key)
            phase=item['result']
            rationale='Historical failed '+str(op)+' run; its recorded failure is retained verbatim. No effect success, recovery, or retry is inferred.'
        else:
            expected={'prepare_failed':('prepare',False),'validate_failed':('validate',False),'activate_failed':('activate',False),'prepared':('prepare',True),'validated':('validate',True)}
            need(state in expected,'ACQUIRE_TRANSACTION_REVIEW_SCOPE:'+key)
            step,ok=expected[state];phase=item.get('evidence',{}).get(step)
            need(op==step and type(phase) is dict and phase.get('ok') is ok,'ACQUIRE_TRANSACTION_EVIDENCE:'+key)
            if ok:rationale='Historical '+state+' receipt records '+step+' success only, not current deployment authority or a terminal activation. Retain without replay.'
            else:rationale='Historical '+state+' receipt records '+step+' failure. Retain its exact evidence without inferring absence of effects, resolution, or retry.'
        status=phase.get('status');need(isinstance(status,str) and status.startswith('RELEASE_'),'ACQUIRE_RECORD_STATUS')
        ep=h(canon(phase))
        rationale+=' Recorded status: '+status+'. The independently witnessed current predecessor is rolled back; new authority is restricted to a distinct SHA.'
        decisions[key]=dict(receiptSha256=inv['pins'][key],decision='retain_without_replay',rationale=rationale,evidenceSha256=[ep,WITNESS,G])
        print('REVIEW',key,state,op,status,item['sha'],flush=True)
    need(len(decisions)==54,'ACQUIRE_REVIEW_COUNT')
    print('HISTORY_PROPOSAL: 54 exact historical receipts retained, no replay and no success reclassification.',flush=True)
    print('BROKER_REFRESH: only console-mcp-release-broker.service; Console PID and registry remain unchanged.',flush=True)
    print('ACQUIRE: prepare-only for '+C+'; one-hour maximum lease; activation remains forbidden.',flush=True)
    with open('/dev/tty','w',encoding='utf-8') as out:
        out.write('Type RETAIN 54 AND ACQUIRE to explicitly approve this exact inventory: ');out.flush()
    with open('/dev/tty','r',encoding='utf-8') as tty:
        need(tty.readline().strip()=='RETAIN 54 AND ACQUIRE','ACQUIRE_REVIEW_NOT_APPROVED')
    review=dict(schemaVersion=1,purpose='retain_historical_receipts_without_replay',receiptInventorySha256=INVENTORY,reviewer='alex',reviewedAt=time.time(),decisions=decisions)
    need(prov.terminal_history_review(review,inv,w,TX)==h(canon(review)),'ACQUIRE_REVIEW_INVALID')
    unit='console-mcp-release-broker.service'
    def show():
        raw=subprocess.check_output(('/usr/bin/systemctl','show',unit,'-p','MainPID','-p','ActiveState','-p','FragmentPath','-p','DropInPaths','-p','ExecStart','-p','User','-p','Group','-p','NoNewPrivileges'),text=True,timeout=10)
        return dict(line.split('=',1) for line in raw.splitlines() if '=' in line)
    def unit_verified():
        s=show()
        need(s['User']=='root' and s['Group']=='console-mcp' and s['NoNewPrivileges']=='yes' and not s['DropInPaths'],'ACQUIRE_BROKER_UNIT_SCOPE')
        need('argv[]=/usr/bin/python3 -I /opt/console-mcp-deploy/release-broker.py ;' in s['ExecStart'],'ACQUIRE_BROKER_EXECSTART')
        need(read(Path(s['FragmentPath']),65536)==read(release/'ops/ubuntu/systemd'/unit,65536),'ACQUIRE_BROKER_UNIT_BYTES')
        return s
    fd=prov.open_base()
    try:
        with protect(B/'broker.lock').open('rb') as bl,protect(B/'lock').open('rb') as dl:
            for f,n in ((bl,'broker.lock'),(dl,'lock')):
                a=os.fstat(f.fileno());z=(B/n).lstat()
                need((a.st_dev,a.st_ino)==(z.st_dev,z.st_ino),'ACQUIRE_LOCK_IDENTITY')
                prov.no_acl(f.fileno());fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            before=obs.terminal_continuity(bl.fileno(),dl.fileno())
            need(before['loadedRelease']=='32e5c4c8e714c970a0d68f400171f4a37dc36aae','ACQUIRE_INCUMBENT')
            need(broker.premerge_production_snapshot()==w['baseline'] and inventory()==inv and source()==attestation,'ACQUIRE_PRE_REFRESH_DRIFT')
            released()
            # Validate historical transaction schema before service startup.
            for key in inv['pins']:
                if key.startswith('transactions/'):
                    need(broker.read_transaction(Path(key).stem).get('ok') is True,'ACQUIRE_RESTART_SCHEMA:'+key)
            old=unit_verified();need(old['ActiveState']=='active','ACQUIRE_BROKER_NOT_ACTIVE')
            oldid=broker.premerge_process_identity(old['MainPID'])
            subprocess.run(('/usr/bin/systemctl','restart',unit),check=True,timeout=60)
            peer_code="import socket,json; s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);s.settimeout(2);s.connect('/run/console-mcp-release/release-broker.sock');s.sendall(b'{\"version\":1,\"operation\":\"status\"}\\n');print(s.makefile('rb').readline(65536).decode())"
            end=time.monotonic()+15;status=None
            while time.monotonic()<end:
                try:
                    status=json.loads(subprocess.check_output(('/usr/sbin/runuser','-u','console-mcp','--','/usr/bin/python3','-I','-B','-c',peer_code),text=True,timeout=4,stderr=subprocess.DEVNULL))
                    break
                except (OSError,subprocess.SubprocessError,ValueError):time.sleep(.25)
            s=unit_verified();pid=s['MainPID']
            need(s['ActiveState']=='active' and pid!=oldid['pid'] and type(status) is dict and status.get('ok') is True and status['authorization']['brokerPid']==int(pid) and status['authorization']['policyGeneration']==RELEASED and status['authorization']['enabledOperations']==[],'ACQUIRE_BROKER_REFRESH_STATUS')
            identity=broker.premerge_process_identity(pid)
            cmd=(Path('/proc')/pid/'cmdline').read_bytes().split(b'\0')
            need(cmd==[b'/usr/bin/python3',b'-I',b'/opt/console-mcp-deploy/release-broker.py',b''],'ACQUIRE_LOADED_BROKER_COMMAND')
            need(all(read(B/n,1024**2)==raw for n,raw in installed.items()),'ACQUIRE_OPERATOR_DRIFT')
            need(obs.terminal_continuity(bl.fileno(),dl.fileno())==before and inventory()==inv and broker.premerge_production_snapshot()==w['baseline'],'ACQUIRE_REFRESH_PRODUCTION_DRIFT')
            print('BROKER_CODE_REFRESH_PASS',json.dumps(identity,sort_keys=True),flush=True)
            req=dict(schemaVersion=2,purpose='independently_admitted_terminal_successor_acquire',policyGeneration=RELEASED,owner=NEW_OWNER,terminalTransactionId=TX,
                     desiredPolicy=dict(schemaVersion=1,authorizedSha=C,sourcePath=str(SOURCE),enabledOperations=['prepare']),leaseSeconds=3600,sourceTree=T,originMaster=C,
                     sealerSha256=h(sealer),operators={n:h(raw) for n,raw in installed.items()},brokerProcessIdentity=identity,m7=M7,terminalHistory=review)
            rr=canon(req);rp=h(rr)
            prov.acquire_request(rr,broker,RELEASED,NEW_OWNER,TX,req['operators'])
            # Check canonical M7 chain and exact released predecessor before
            # creating the root approval. This performs no CAS or dispatch.
            prov.m7_retired_admission(obs,broker,req,before)
            prov.retired_terminal_proof(cas,broker,fd,released(),before,broker.premerge_production_snapshot(),TX,review,req['desiredPolicy'])
            approval='successor-acquire-approval.json'
            try:existing=cas._read_regular_at(fd,approval,0)
            except FileNotFoundError:existing=None
            if existing is not None and existing!=rr:
                name='successor-acquire-approval-archive-'+h(existing)+'.json'
                try:arch=cas._read_regular_at(fd,name,0)
                except FileNotFoundError:
                    cas._write_atomic_at(fd,name,existing);arch=cas._read_regular_at(fd,name,0)
                need(arch==existing,'ACQUIRE_PREVIOUS_APPROVAL_ARCHIVE')
            if existing!=rr:cas._write_atomic_at(fd,approval,rr)
            need(cas._read_regular_at(fd,approval,0)==rr,'ACQUIRE_APPROVAL_PIN')
            print('TERMINAL_HISTORY_REVIEW_PASS',h(canon(review)),flush=True)
            print('SUCCESSOR_ACQUIRE_REQUEST_PASS',rp,flush=True)
        common=('--generation',RELEASED,'--owner',NEW_OWNER,'--transaction',TX,'--broker-sha256',h(installed['release-broker.py']),'--cas-sha256',h(installed['release-policy-cas.py']),'--observer-sha256',PROVISION,'--acquire-sha256',rp)
        command=('/usr/bin/python3','-I','-B',str(B/'release-owner-provision.py'))
        inspected=json.loads(subprocess.check_output((*command,'inspect-acquire',*common),text=True,timeout=180))
        need(inspected['mutationPerformed'] is False and inspected['witness']['activationEligible'] is False,'ACQUIRE_INSPECT_RESULT')
        print('SUCCESSOR_ACQUIRE_WITNESS_PASS',inspected['witnessSha256'],flush=True)
        result=json.loads(subprocess.check_output((*command,'apply-acquire',*common,'--witness-sha256',inspected['witnessSha256']),text=True,timeout=180))
        cfg=broker.policy()
        need(result['mutationPerformed'] is True and result['activationAuthorized'] is False and cfg['enabledOperations']==['prepare'] and cfg['authorizedSha']==C and cfg['authorizationLease']['owner']==NEW_OWNER,'ACQUIRE_FINAL_SCOPE')
        need(broker.premerge_production_snapshot()==w['baseline'] and inventory()==inv,'ACQUIRE_FINAL_DRIFT')
        print(json.dumps(dict(status='TERMINAL_SUCCESSOR_ACQUIRE_PASS',sourceSHA=C,sourcePath=str(SOURCE),generation=cfg.generation,owner=NEW_OWNER,receipt=result,activationAuthorized=False,productionRestarted=False),sort_keys=True),flush=True)
    finally:os.close(fd)
def main():
    p=argparse.ArgumentParser();p.add_argument('--acquire',action='store_true');p.add_argument('--admin',action='store_true');a=p.parse_args()
    need(a.acquire!=a.admin,'ACQUIRE_EXPLICIT_MODE')
    if a.admin:admin();return
    owner_source()
    subprocess.run(('/usr/bin/sudo','/usr/bin/python3','-I','-B','-','--admin'),input=Path(__file__).read_bytes(),check=True)
if __name__=='__main__':main()
