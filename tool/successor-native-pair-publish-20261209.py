#!/usr/bin/env python3
"""Bind a sealed canonical Console to the independently admitted Browsing payload.
No build, policy transition, registry update, or runtime restart."""
import argparse,fcntl,hashlib,json,os,re,stat,subprocess,tempfile
from pathlib import Path
C='fde1a65cd6ec66ed9327b7f9bc72ca951acaaabd'
S='b47dd1a3dd571972d4e488e82e67029d587abaab'
M='dccba880ea44b2a32b8d11aace4bdc25d69815e6'
T='e2dbdf177486b526677fd72e7ecd42418d75e23f'
B='9e04c9eded740f5ba69acce248532be27d2109a5'
Z='e31246b4b6c60c04d34d5a4b711fb830d800fb97'
BT='2265bf67d7d58e0e22ddd67ba25d7828a309a909'
BP='4e414cb79bb1f5c0d612ca37460e708e2cbb851a'
CP='6032a1a8ba1bbc59983a2baa580200081ff485e46a566cd516482b1e5e373d0f'
OLD_C='b5e465e17a066c23f6fcccb528a4212f0fc4b099'
OLD_CP='d4c0ad66bf98fd77fbfb791f64e51de356ae1f7e6626d86937e61e01b2043c24'
OLD_BP='47f82e0e2fac7ce743178c31d67765876c11a6a768c67be4a50cf33d3363d80f'
M7_RUN='m7-3d0379dd'
M7_RECEIPT='566cc54c3c12341a7d42573bda30ab5d3eef76b3c4ce74f4285025b1a33ea3a4'
PROVISION='82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc'
SIGNER='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo'
ROOT=Path('/opt/console-mcp-deploy')
OPS={'browsing-pair-seal.py':'c8236272aa79cb2efa64d2d295149753ce2e8397','browsing-pair-canonical-derive.py':'4e461105450cf50a6bd2e964c0d39dab59a1be8d','browsing-pair-admission.py':'18151073c8be21d26b92016480c843936efbadd9','release-store-selector.py':'7c288f74ad2d50e56f5afda1000a737d7d3de868','premerge-provision.py':'500c2b3262742f0a1273a695fadb7bd1d0deecc1'}
PREVIOUS={'browsing-pair-seal.py':'5d924788f426afb9ce40b49fd4106616acd41681','browsing-pair-canonical-derive.py':'4c4143b2a32eab2eddfacf9cdced451d03e723d8'}
OBJECTS={'console-signed.commit':S,'console-canonical.commit':C,'browsing-signed.commit':B,'browsing-canonical.commit':Z}
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def h(raw):return hashlib.sha256(raw).hexdigest()
def oid(kind,raw):return hashlib.sha1(kind.encode()+b' '+str(len(raw)).encode()+b'\0'+raw).hexdigest()
def canonical(value):return (json.dumps(value,sort_keys=True,separators=(',',':'))+'\n').encode()
def sync(p):
    fd=os.open(p,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def write(p,data,mode=0o600):
    with os.fdopen(os.open(p,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode),'wb') as f:
        os.fchmod(f.fileno(),mode);f.write(data);f.flush();os.fsync(f.fileno())
    sync(p.parent)
def owner():
    need(os.getuid()==os.geteuid()==1000,'PAIR_OWNER_UID')
    source=Path('/home/alex/smartresponse/mcp/console-mcp')
    env={'HOME':str(Path.home()),'PATH':'/usr/bin:/bin','LC_ALL':'C','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0','GIT_NO_REPLACE_OBJECTS':'1'}
    def git(path,*args):return subprocess.check_output(('/usr/bin/git','-C',str(path),'-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',*args),env=env,timeout=180)
    git(source,'fetch','--no-tags','origin','master')
    need(git(source,'rev-parse','origin/master').decode().strip()==C,'PAIR_CONSOLE_MASTER_DRIFT')
    stage=Path(tempfile.mkdtemp(prefix='native-pair-',dir=Path.home()));stage.chmod(0o700)
    pub=Path.home()/'.ssh/id_ed25519_git_signing.pub'
    need(subprocess.check_output(('/usr/bin/ssh-keygen','-lf',str(pub)),text=True).split()[1]==SIGNER,'PAIR_OWNER_SIGNER')
    key=pub.read_text().split();need(key[0]=='ssh-ed25519','PAIR_OWNER_KEY')
    signers=stage/'allowed-signers';write(signers,('dev@smartresponsor.com '+key[0]+' '+key[1]+'\n').encode())
    opts=('-c','gpg.format=ssh','-c','gpg.ssh.allowedSignersFile='+str(signers))
    browsing=stage/'browsing.git'
    subprocess.run(('/usr/bin/git','init','--bare','--template=',str(browsing)),env=env,check=True,stdout=subprocess.DEVNULL)
    git(browsing,'fetch','--no-tags','git@github.com:smartresponsor/browsing.git','refs/heads/master:refs/heads/master')
    need(git(browsing,'rev-parse','refs/heads/master').decode().strip()==Z,'PAIR_BROWSING_MASTER_DRIFT')
    for label,path,s,c,t,p in (('console',source,S,C,T,M),('browsing',browsing,B,Z,BT,BP)):
        git(path,*opts,'verify-commit',s)
        need(git(path,*opts,'show','-s','--format=%G?%n%GF',s).decode().strip().splitlines()==['G',SIGNER],'PAIR_SIGNATURE:'+label)
        need(git(path,'rev-parse',s+'^{tree}').decode().strip()==git(path,'rev-parse',c+'^{tree}').decode().strip()==t,'PAIR_TREE:'+label)
        need(git(path,'show','-s','--format=%P',c).decode().strip().split()==[p,s],'PAIR_MERGE_PARENTS:'+label)
        for kind,sha in (('signed',s),('canonical',c)):
            raw=git(path,'cat-file','commit',sha);need(oid('commit',raw)==sha,'PAIR_OBJECT_ID')
            write(stage/(label+'-'+kind+'.commit'),raw)
    print('NATIVE_PAIR_SIGNED_GIT_OBJECTS_PASS',stage,flush=True)
    return stage

def admin(stage):
    need(os.getuid()==os.geteuid()==0,'PAIR_ROOT_REQUIRED')
    need(stage.parent==Path('/home/alex') and stage.name.startswith('native-pair-'),'PAIR_OWNER_STAGE')
    s=stage.lstat();need(stat.S_ISDIR(s.st_mode) and s.st_uid==1000 and stat.S_IMODE(s.st_mode)==0o700,'PAIR_OWNER_STAGE_CUSTODY')
    fd=os.open(stage,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    objects={}
    try:
        for n,sha in OBJECTS.items():
            with os.fdopen(os.open(n,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd),'rb') as f:
                st=os.fstat(f.fileno());need(stat.S_ISREG(st.st_mode) and st.st_uid==1000 and st.st_nlink==1 and stat.S_IMODE(st.st_mode)==0o600 and 0<st.st_size<=1024**2,'PAIR_OWNER_OBJECT_CUSTODY')
                raw=f.read(1024**2+1);need(len(raw)==st.st_size and oid('commit',raw)==sha,'PAIR_OWNER_OBJECT_PIN');objects[n]=raw
    finally:os.close(fd)
    def protected(p,dir=False):
        for x in (*reversed(p.parents),p):
            st=x.lstat();need(st.st_uid==0 and not st.st_mode&0o022 and not stat.S_ISLNK(st.st_mode),'PAIR_ROOT_CUSTODY:'+str(x))
            need(stat.S_ISDIR(st.st_mode) if dir or x!=p else stat.S_ISREG(st.st_mode) and st.st_nlink==1,'PAIR_ROOT_TYPE:'+str(x))
        return p
    def read(p,limit=32*1024**2):
        protected(p)
        with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
            st=os.fstat(f.fileno());data=f.read(limit+1)
            stamp=lambda a:(a.st_dev,a.st_ino,a.st_uid,a.st_gid,a.st_mode,a.st_nlink,a.st_size,a.st_mtime_ns,a.st_ctime_ns)
            need(len(data)==st.st_size<=limit and stamp(st)==stamp(os.fstat(f.fileno()))==stamp(p.lstat()),'PAIR_ROOT_READ_DRIFT:'+str(p));return data
    def load(name,data,path):
        ns={'__name__':'native_pair_'+name,'__file__':str(path)};exec(compile(data,str(path),'exec'),ns);return ns
    def exact(p,data,mode=0o600):
        if os.path.lexists(p):
            need(read(p)==data and stat.S_IMODE(p.stat().st_mode)==mode,'PAIR_EXISTING_MEMBER_DRIFT:'+str(p))
        else:write(p,data,mode)
    protected(ROOT,True)
    with protected(ROOT/'broker.lock').open('rb') as broker,protected(ROOT/'lock').open('rb') as deployment:
        for f,n in ((broker,'broker.lock'),(deployment,'lock')):
            try:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as e:raise RuntimeError('PAIR_LOCK_BUSY:'+n) from e
        provision=read(ROOT/'premerge-provision.py',1024**2);need(h(provision)==PROVISION,'PAIR_PROVISION_PIN')
        helper=load('provision',provision,ROOT/'premerge-provision.py')
        baseline=helper['terminal_continuity'](broker.fileno(),deployment.fileno())
        need(baseline['loadedRelease']=='32e5c4c8e714c970a0d68f400171f4a37dc36aae','PAIR_BASELINE')
        selector=read(ROOT/'release-store-selector.py',1024**2);need(oid('blob',selector)==OPS['release-store-selector.py'],'PAIR_SELECTOR_PIN')
        store=load('selector',selector,ROOT/'release-store-selector.py')['store'](ROOT)
        console=store/C
        manifest=read(console/'release.json')
        need(h(manifest)==CP and json.loads(manifest)['buildFingerprint']=='7c15074779270ad5','PAIR_CONSOLE_MANIFEST_PIN')
        cm=json.loads(manifest)
        incoming={}
        for n,pin in OPS.items():
            rel='ops/ubuntu/deployment/'+n
            raw=read(console/rel,1024**2)
            need(oid('blob',raw)==pin and h(raw)==cm['files'][rel],'PAIR_SEALED_OPERATOR:'+n)
            incoming[n]=raw
        installed={}
        registry=json.loads(read(ROOT/'registry.json'))
        for n in OPS:
            p=ROOT/n
            if os.path.lexists(p):
                raw=read(p,1024**2)
                if raw!=incoming[n]:
                    need(n in PREVIOUS and oid('blob',raw)==PREVIOUS[n],'PAIR_INSTALLED_OPERATOR_DRIFT:'+n+':'+h(raw))
                    need(n not in registry['operatorHashes'],'PAIR_PREDECESSOR_OPERATOR_PINNED:'+n)
                installed[n]=raw
            else:
                need(n in PREVIOUS and n not in registry['operatorHashes'],'PAIR_MISSING_REQUIRED_OPERATOR:'+n)
        v=load('verifier',incoming['browsing-pair-admission.py'],ROOT/'browsing-pair-admission.py')
        sealer=load('sealer',incoming['browsing-pair-seal.py'],ROOT/'browsing-pair-seal.py')
        derive=load('derive',incoming['browsing-pair-canonical-derive.py'],ROOT/'browsing-pair-canonical-derive.py')
        v['verify_tree'](console,C,CP,0)
        old=ROOT/'browsing-releases'/OLD_C/B
        oldraw=read(old/'release.json')
        need(h(oldraw)==OLD_BP,'PAIR_PRIOR_BROWSING_MANIFEST')
        v['verify_pair'](store/OLD_C,old,OLD_C,B,OLD_CP,OLD_BP,0,worker_source='console')
        evidence=json.loads(oldraw)['buildEvidence']
        need(evidence['runId']==M7_RUN and evidence['receiptSha256']==M7_RECEIPT,'PAIR_PRIOR_BUILD_IDENTITY')
        run=ROOT/'premerge-evidence'/evidence['runId']
        sealer['evidence'](run,B,evidence['receiptSha256'],evidence['inventorySha256'],evidence['cleanupSha256'],0,v)
        print('NATIVE_PAIR_PRIOR_BROWSING_BUILD_PASS',M7_RUN,flush=True)
        binding={}
        for label,s,c,t,p,pr in (('console',S,C,T,M,393),('browsing',B,Z,BT,BP,43)):
            binding[label]=dict(canon069=True,signedSourceSHA=s,canonicalSHA=c,tree=t,parents=[p,s],canonicalObjectSha256=h(objects[label+'-canonical.commit']),prNumber=pr)
            derive['verify_binding'](binding[label],objects[label+'-signed.commit'],objects[label+'-canonical.commit'])
        # Install only the two publication operators not pinned by the
        # predecessor, preserving original bytes in root-owned custody.
        archive=ROOT/('native-pair-operator-backup-'+C)
        if not os.path.lexists(archive):archive.mkdir(mode=0o700);sync(ROOT)
        protected(archive,True);need(stat.S_IMODE(archive.stat().st_mode)==0o700,'PAIR_BACKUP_MODE')
        need(helper['terminal_continuity'](broker.fileno(),deployment.fileno())==baseline,'PAIR_PREINSTALL_DRIFT')
        for n in PREVIOUS:
            p=ROOT/n;raw=installed.get(n)
            if raw==incoming[n]:continue
            if raw is not None:
                exact(archive/n,raw)
                need(read(p)==raw,'PAIR_REPLACE_DRIFT:'+n)
            else:need(not os.path.lexists(p),'PAIR_INSTALL_COLLISION:'+n)
            tmp=ROOT/('.native-pair-'+C+'-'+n)
            write(tmp,incoming[n],0o644)
            os.replace(tmp,p);sync(ROOT)
        need(all(read(ROOT/n,1024**2)==raw for n,raw in incoming.items()),'PAIR_INSTALLED_PINS')
        print('NATIVE_PAIR_PUBLICATION_OPERATORS_PASS',flush=True)
        # Rebind the existing independently qualified Browsing bytes to the
        # new Console manifest, not a second Browsing build.
        result=sealer['seal'](console,C,CP,run,B,evidence['receiptSha256'],evidence['inventorySha256'],evidence['cleanupSha256'],ROOT/'browsing-releases',0,v)
        bp=result['browsingManifestSha256']
        browsing=ROOT/'browsing-releases'/C/B
        proof=v['verify_pair'](console,browsing,C,B,CP,bp,0,worker_source='console')
        sealraw=canonical(dict(schemaVersion=1,kind='native-console-signed-browsing-seal',pair=proof,consolePath=str(console),browsingPath=str(browsing),productionChanged=False,activationEligible=False))
        bindraw=canonical(dict(schemaVersion=2,kind='native-canonical-pair-binding',consoleBuildSource='canonical',canonicalBinding=binding,pairedSealReceiptSha256=h(sealraw),productionChanged=False,activationEligible=False))
        inputs=ROOT/('native-canonical-inputs-'+C)
        if not os.path.lexists(inputs):inputs.mkdir(mode=0o700);sync(ROOT)
        protected(inputs,True);need(stat.S_IMODE(inputs.stat().st_mode)==0o700,'PAIR_INPUT_MODE')
        for n,raw in dict(objects,**{'canonical-binding.json':bindraw,'paired-seal.json':sealraw}).items():exact(inputs/n,raw)
        request=canonical(dict(schemaVersion=1,kind='owner-native-canonical-publication',consoleSHA=C,signedBrowsingSHA=B,canonicalBrowsingSHA=Z,consoleManifestSha256=CP,browsingManifestSha256=bp,bindingSha256=h(bindraw),sealSha256=h(sealraw),objects={n:h(raw) for n,raw in objects.items()},operators={n:h(raw) for n,raw in incoming.items()},activationEligible=False))
        request_path=ROOT/('native-canonical-publication-'+C+'.json')
        exact(request_path,request)
        need(helper['terminal_continuity'](broker.fileno(),deployment.fileno())==baseline,'PAIR_INPUT_PRODUCTION_DRIFT')
        print('NATIVE_PAIR_REQUEST_PASS',h(request),flush=True)
    # Use the installed native CLI with its own independent lock and
    # protected-input verification. If busy, exact request is reusable.
    subprocess.run(('/usr/bin/python3','-I','-B',str(ROOT/'browsing-pair-seal.py'),'publish-native-canonical','--console-sha',C,'--request-sha',h(request)),check=True)
def main():
    p=argparse.ArgumentParser();p.add_argument('--publish',action='store_true');p.add_argument('--admin');a=p.parse_args()
    if a.admin:need(not a.publish,'PAIR_MODE');admin(Path(a.admin));return
    need(a.publish,'PAIR_EXPLICIT_PUBLICATION_REQUIRED')
    stage=owner()
    print('NATIVE_PAIR_RESUME_ADMIN',stage,flush=True)
    subprocess.run(('/usr/bin/sudo','/usr/bin/python3','-I','-B','-','--admin',str(stage)),input=Path(__file__).read_bytes(),check=True)
if __name__=='__main__':main()
