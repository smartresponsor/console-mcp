#!/usr/bin/env python3
"""Exact terminal successor prepare-only acquisition. No Console restart or deployment."""
import argparse,fcntl,hashlib,json,os,stat,subprocess,sys,time,socket
from pathlib import Path
B=Path('/opt/console-mcp-deploy')
C='0d5f07fe6dafededa62af1907abd0986f1193b73'
Z='e31246b4b6c60c04d34d5a4b711fb830d800fb97'
CP='f32362e72de758192800c69b1b0fe42e8570d251e6e7589a921c2a30e3ff5cdd'
DP='2582d9bbbbf45bf9c193cc8d64e6e2ff2a3ec36df275c2543c3beb225a92caf7'
G='6cc30230fde53d48bb33e67368a3c54b68ad7e8d39391c6db791a9b0f794b430'
OWNER='safed-owner-m8-fde1a65c'
TX='1e1b31ec6d2f452ba120766d45197dbe'
PROVISION='82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc'
NEW={'release-broker.py':'f879a53303279dfec1087e1d2cac97fd0a1c06d6','release-policy-cas.py':'068422588f39974d696a4a4e2f321ffad25871b3','release-owner-provision.py':'7bb7f4e8212b4d83f18af223f0fc373d207f67eb'}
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

RELEASED='ccacaa4bcf97063c8e4165c1d2bb5e0c58182c00d1fd3f3ee72bbf82e27db647'
WITNESS='26f3e64230b2a09c0137463778959523c98c0d2178f848d1d2db8c8812a3526b'
INVENTORY='895aff8e22cd540adceb392a22b0c63cde3a04d0a4857ec9f117177bb3364967'
NEW_OWNER='safed-owner-m8-0d5f07fe'
S='5f09e3c06f505eff5e5c61c3320ca23160ea406b'
T='8e569af6e3d391cde91d51a9529caa9bfdea15d4'
SOURCE=Path('/home/alex/smartresponse/mcp/.worktrees/console-canonical-'+C)
PREVIOUS_SOURCE=Path('/home/alex/.local/state/console-seal.XAZq3z')
M7=dict(signedSourceSHA=S,canonicalBrowsingSHA=Z,canonicalDerivationSha256=DP,
        retiredPolicySha256='f4ca79744e92fbeb00c2c13d4b8dd7df2acb86cb67ad1e9da098aae4b645057d',
        retiredIntentSha256='d71d8c27189426258c1bf3efe9764f2bfdac352d47ba870e247d1cebc921dfaf',
        capsuleSha256='bf3b5406dcd56216f0ca54a12394cb3caa0b87248fec4548e7c531916be2edaf',
        bundleSha256='b6911d98bdd2d564c4e58b533d1b5fbd06358ac49ec33e5110b6baedb70bfb62',
        cacheManifestSha256='c313cbff7e47a59670385ba26f755dba06ed57e2e0dc6522fef0e2ee0acdaed9',
        journalSha256='d786f6073e1d550270fc8fdd3935a9a30a07048209811610454dffbd34615d6d',
        attemptSha256='bbafd1a8195696d4de42491691a8bfb32c29ccfa29a7c4c210852d7d43ec115e',
        receiptSha256='818526b518652b706987c3caaa4f274523ee40e2e8524cff16063e68035fc95b',
        cleanupSha256='1c622628895dd60747f5f99ff7723936ca584ef558a0677837d98a696a5a160d',
        runId='m7-38bdc2d8',signerFingerprint='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo')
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
BROKER_ID={'bootId':'9260d1b5-4499-482b-83a5-a40f6c84663f','pid':'3504578','startTicks':'279419623'}
APPROVAL='legacy-migrated-successor-acquire-approval.json'
def admin():
    need(os.getuid()==os.geteuid()==0 and sys.flags.isolated and sys.dont_write_bytecode,'ACQUIRE_ROOT')
    release=B/'releases'/C
    raw=read(release/'release.json');need(h(raw)==CP,'ACQUIRE_MANIFEST')
    manifest=json.loads(raw);need(manifest['sourceCommit']==C and manifest['buildFingerprint']=='7c15074779270ad5','ACQUIRE_RELEASE_IDENTITY')
    deriv=read(B/('safed-canonical-derivation-native-'+C+'-'+Z)/'canonical-derivation.json',65536)
    need(h(deriv)==DP,'ACQUIRE_PAIR_PIN')
    installed={}
    for n,pin in NEW.items():
        v=read(B/n,1024**2);rel='ops/ubuntu/deployment/'+n
        need(blob(v)==pin and h(v)==manifest['files'][rel] and v==read(release/rel,1024**2),'ACQUIRE_INSTALLED_PIN:'+n)
        installed[n]=v
    observer=read(B/'premerge-provision.py',1024**2);need(h(observer)==PROVISION,'ACQUIRE_OBSERVER')
    installed['premerge-provision.py']=observer
    sealer=read(B/'release-preparer.py',1024**2);need(blob(sealer)=='782582bdde32fe8cc4a9e827c3cbf048ba10a6d7','ACQUIRE_SEALER_PIN')
    prov=load('release-owner-provision.py',installed['release-owner-provision.py'])
    broker=prov.load_verified('release-broker.py',installed['release-broker.py'])
    cas=prov.load_verified('release-policy-cas.py',installed['release-policy-cas.py'])
    obs=prov.load_verified('premerge-provision.py',observer)
    sm=prov.load_verified('release-preparer.py',sealer)
    def released():
        p=broker.policy()
        need(p.generation==RELEASED and p.get('enabledOperations')==[] and 'authorizationLease' not in p and p['ownerLifecycle']['state']=='released' and p['ownerLifecycle']['attestationSha256']==WITNESS,'ACQUIRE_RELEASED_POLICY')
        return p
    wraw=read(B/('owner-retirement-witness-'+WITNESS+'.json'),1024**2);need(h(wraw)==WITNESS,'ACQUIRE_MIGRATION_ARCHIVE')
    w=json.loads(wraw);need(w['kind']=='legacy-prepare-only-owner-migration' and w['receiptInventorySha256']==INVENTORY and w['automaticRetryAllowed'] is False,'ACQUIRE_MIGRATION_IDENTITY')
    inv=broker.terminal_receipt_inventory();need(h(canon(inv))==INVENTORY and len(inv['unresolved'])==57,'ACQUIRE_INVENTORY_DRIFT')
    req=dict(schemaVersion=4,purpose='independently_admitted_migrated_legacy_successor_acquire',policyGeneration=RELEASED,owner=NEW_OWNER,abandonmentWitnessSha256=WITNESS,desiredPolicy=dict(schemaVersion=1,authorizedSha=C,sourcePath=str(SOURCE),enabledOperations=['prepare']),leaseSeconds=3600,sourceTree=T,originMaster=C,sealerSha256=h(sealer),operators={n:h(raw) for n,raw in installed.items()},brokerProcessIdentity=BROKER_ID,m7=M7)
    rr=canon(req);rp=h(rr)
    prov.acquire_request(rr,broker,RELEASED,NEW_OWNER,WITNESS,req['operators'])
    fd=prov.open_base()
    try:
        def prove(g,o,t,held):
            released()
            return prov.successor_witness(cas,broker,obs,fd,g,o,t,req,rp,held=held)
        inspected=prov.inspect_witness(cas,prove,RELEASED,NEW_OWNER,WITNESS,terminal=True)
        record=inspected['witness'];wp=inspected['witnessSha256']
        need(record['kind']=='migrated-legacy-successor-prepare-only' and record['activationEligible'] is False and record['automaticRetryAllowed'] is False,'ACQUIRE_WITNESS')
        print('FRESH_MIGRATED_ACQUIRE_PREFLIGHT_PASS',wp,flush=True)
        print('Grant prepare only for '+C+' (3600 seconds); all 57 historical receipts retained; no dispatch, no service restart.',flush=True)
        with os.fdopen(os.open('/dev/tty',os.O_RDWR|os.O_NOCTTY),'r+b',buffering=0) as tty:
            tty.write(b'Type YES to approve exact prepare-only acquisition: ')
            need(tty.readline().strip()==b'YES','ACQUIRE_NOT_APPROVED')
        with protect(B/'broker.lock').open('rb') as bl,protect(B/'lock').open('rb') as dl:
            for f,n in ((bl,'broker.lock'),(dl,'lock')):
                st=os.fstat(f.fileno());actual=(B/n).lstat()
                need((st.st_dev,st.st_ino)==(actual.st_dev,actual.st_ino),'ACQUIRE_LOCK_IDENTITY')
                prov.no_acl(f.fileno());fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            need(prove(RELEASED,NEW_OWNER,WITNESS,dl)==record,'ACQUIRE_REVIEW_DRIFT')
            if os.path.lexists(B/APPROVAL):need(read(B/APPROVAL)==rr,'ACQUIRE_APPROVAL_CONFLICT')
            else:write(B/APPROVAL,rr)
            need(read(B/APPROVAL)==rr,'ACQUIRE_APPROVAL_PIN')
            print('FRESH_MIGRATED_ACQUIRE_APPROVAL_PASS',rp,flush=True)
        common=('--generation',RELEASED,'--owner',NEW_OWNER,'--legacy-migrated-acquire','--abandonment-sha256',WITNESS,'--broker-sha256',req['operators']['release-broker.py'],'--cas-sha256',req['operators']['release-policy-cas.py'],'--observer-sha256',PROVISION,'--acquire-sha256',rp)
        command=('/usr/bin/python3','-I','-B',str(B/'release-owner-provision.py'))
        result=json.loads(subprocess.check_output((*command,'inspect-acquire',*common),text=True,timeout=180))
        need(result['witness']==record and result['witnessSha256']==wp and result['mutationPerformed'] is False,'ACQUIRE_INSPECT_DRIFT')
        result=json.loads(subprocess.check_output((*command,'apply-acquire',*common,'--witness-sha256',wp),text=True,timeout=180))
        cfg=broker.policy()
        need(result['mutationPerformed'] is True and result['activationAuthorized'] is False and cfg['enabledOperations']==['prepare'] and cfg['authorizedSha']==C and cfg['authorizationLease']['owner']==NEW_OWNER,'ACQUIRE_FINAL_SCOPE')
        raw=read(B/('owner-acquisition-witness-'+wp+'.json'),1024**2)
        need(h(raw)==wp and json.loads(raw)==record,'ACQUIRE_DURABLE_WITNESS')
        need(broker.premerge_production_snapshot()==w['baseline'] and broker.terminal_receipt_inventory()==inv,'ACQUIRE_FINAL_CONTINUITY')
        print(json.dumps(dict(status='LEGACY_MIGRATED_SUCCESSOR_ACQUIRE_PASS',sourceSHA=C,sourcePath=str(SOURCE),generation=cfg.generation,owner=NEW_OWNER,witnessSha256=wp,receipt=result,activationAuthorized=False,productionRestarted=False),sort_keys=True),flush=True)
    finally:os.close(fd)
def main():
    p=argparse.ArgumentParser();p.add_argument('--acquire',action='store_true');p.add_argument('--admin',action='store_true');a=p.parse_args()
    need(a.acquire!=a.admin,'ACQUIRE_EXPLICIT_MODE')
    if a.admin:admin();return
    owner_source()
    subprocess.run(('/usr/bin/sudo','/usr/bin/python3','-I','-B','-','--admin'),input=Path(__file__).read_bytes(),check=True)
if __name__=='__main__':main()
