#!/usr/bin/env python3
"""Fresh independent M7 for signed #562 after exact metadata retirement. No merge or activation."""
import argparse,hashlib,json,os,re,stat,subprocess,tempfile
from pathlib import Path
HEAD=None
MASTER='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
TREE=None
PARENT='7c45e8267330b52d354c90426c370454b556d0be'
BRANCH='fix/555-prepared-lease-recovery'
RELEASED='a9b40f206956a583f560e531e8949d061f0447d94839a035edac00f1dd19eb20'
WITNESS='8fda59d43f09a9f36ba4ff9e29abf4c428dd56a1ff645c19e5f67f8f2ca85797'
METADATA='2700a3f2d65fa9f328af1c16c4910d2a08bef8f0266e4dcaeba94e8d9f06bc47'
REGISTRY='b675901cb17d48a4d5b54e14bc869194ea9f037ac6a045f7f31e9da5bbc288be'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
HOLD='31b2268aa5b70b9fb213cd410b850661730993a511d8c8b7bdf4fdc0dac9cd34'
SIGNER='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo'
NEW={'premerge-admission.py':'fde1e4b5e264ccd3a46dccbb79a323eb7b1d1494a559ecc9ce1c34b8261fa2f6',
     'premerge-provision.py':'82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc',
     'premerge-bwrap-launcher.py':'9467f3a39a9d746d0beaf5ce652c252791d8b7f8b268e6a2a6d2e214dab76794'}
def h(raw):return hashlib.sha256(raw).hexdigest()
def need(ok,reason):
    if not ok:raise RuntimeError(reason)
def write(path,raw,mode=0o600):
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode),'wb') as stream:
        os.fchmod(stream.fileno(),mode);stream.write(raw);stream.flush();os.fsync(stream.fileno())
def canonical(value):return (json.dumps(value,sort_keys=True)+'\n').encode()
def sync(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def signed_scope(git,HEAD):
    need(re.fullmatch('[a-f0-9]{40}',HEAD) and HEAD not in (MASTER,PARENT),'M7_EXACT_SIGNED_SHA_REQUIRED')
    need(git('rev-parse','origin/master').decode().strip()==MASTER,'M7_MASTER_DRIFT')
    need(git('rev-parse','refs/remotes/origin/'+BRANCH).decode().strip()==HEAD,'M7_SIGNED_REF_DRIFT')
    need(git('rev-parse','refs/heads/'+BRANCH).decode().strip()==HEAD,'M7_LOCAL_SIGNED_REF_DRIFT')
    need(git('show','-s','--format=%P',HEAD).decode().strip().split()==[PARENT],'M7_SIGNED_PARENT')
    git('merge-base','--is-ancestor',MASTER,HEAD)
    tree=git('rev-parse',HEAD+'^{tree}').decode().strip()
    need(re.fullmatch('[a-f0-9]{40}',tree) and tree!=git('rev-parse',MASTER+'^{tree}').decode().strip(),'M7_NEW_TREE_REQUIRED')
    changed=set(git('diff','--name-only','-z',PARENT,HEAD).decode().strip('\0').split('\0'))
    need(changed=={'ops/ubuntu/deployment/release-owner-provision.py',
        'tool/pr561-successor-admission-regression.py','tool/pr561-successor-admission-regression.ps1',
        'tool/pr561-successor-m7-admission.py','tool/pr561-successor-m7-regression.py','tool/pr561-successor-m7-regression.ps1'},
        'M7_SIGNED_CHANGE_SCOPE')
    return tree
def owner():
    global TREE
    need(os.getuid()==os.geteuid()==1000,'M7_OWNER_UID')
    root=Path('/home/alex/smartresponse/mcp/console-mcp')
    env={'HOME':str(Path.home()),'PATH':'/usr/bin:/bin','LC_ALL':'C','GIT_NO_REPLACE_OBJECTS':'1','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0'}
    def git(*args):return subprocess.check_output(('/usr/bin/git','-C',str(root),'-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',*args),env=env,timeout=180)
    pub=Path.home()/'.ssh/id_ed25519_git_signing.pub'
    need(subprocess.check_output(('/usr/bin/ssh-keygen','-lf',str(pub)),text=True).split()[1]==SIGNER,'M7_SIGNER')
    fields=pub.read_text().split();need(len(fields)>=2 and fields[0]=='ssh-ed25519','M7_SIGNER_FORMAT')
    local_head=git('rev-parse','HEAD');index=git('ls-files','--stage','-z')
    git('fetch','--no-tags','origin','master',BRANCH)
    TREE=signed_scope(git,HEAD)
    stage=Path(tempfile.mkdtemp(prefix='m7-successor-',dir=Path.home()));stage.chmod(0o700)
    signers=stage/'allowed-signers';write(signers,('dev@smartresponsor.com '+fields[0]+' '+fields[1]+'\n').encode())
    opts=('-c','gpg.format=ssh','-c','gpg.ssh.allowedSignersFile='+str(signers))
    git(*opts,'verify-commit',HEAD)
    need(git(*opts,'show','-s','--format=%G?%n%GF',HEAD).decode().strip().splitlines()==['G',SIGNER],'M7_SIGNATURE')
    bare=stage/'source.git'
    subprocess.run(('/usr/bin/git','init','--bare','--template=',str(bare)),env=env,check=True,stdout=subprocess.DEVNULL)
    def b(*args):return subprocess.check_output(('/usr/bin/git','-c','core.hooksPath=/dev/null','-c','gpg.format=ssh','-c','gpg.ssh.allowedSignersFile='+str(signers),'--git-dir='+str(bare),*args),env=env,timeout=180)
    b('fetch','--no-tags','--no-write-fetch-head',str(root),'refs/remotes/origin/'+BRANCH+':refs/heads/premerge')
    need(b('rev-parse','refs/heads/premerge').decode().strip()==HEAD,'M7_BUNDLE_HEAD')
    b('verify-commit',HEAD)
    need(b('show','-s','--format=%G?%n%GF',HEAD).decode().strip().splitlines()==['G',SIGNER],'M7_BUNDLE_SIGNATURE')
    bundle=stage/'source.bundle'
    b('bundle','create',str(bundle),'refs/heads/premerge');b('bundle','verify',str(bundle));bundle.chmod(0o600)
    need(bundle.stat().st_size<=512*1024*1024,'M7_BUNDLE_LIMIT')
    for n,pin in NEW.items():
        data=git('show',HEAD+':ops/ubuntu/deployment/'+n);need(h(data)==pin,'M7_SOURCE_OPERATOR:'+n);write(stage/n,data)
    lock=h(git('show',HEAD+':package-lock.json'));need(lock=='225095e4bebfc1f34d38e6e95cd34ca634eba60f7b46ca9c0e93f6c7b49421ab','M7_LOCKFILE_DRIFT');bundle_pin=h(bundle.read_bytes())
    need(git('rev-parse','HEAD')==local_head and git('ls-files','--stage','-z')==index,'M7_LOCAL_HEAD_OR_INDEX_DRIFT')
    # Bare repo is not used by root. Preserve owner evidence, do not delete unrelated data.
    print(json.dumps(dict(status='M7_OWNER_SIGNED_BUNDLE_PASS',sourceSHA=HEAD,tree=TREE,bundleSha256=bundle_pin,lockfileSha256=lock,directory=str(stage))),flush=True)
    return stage,bundle_pin,lock

def metadata_scope(metadata_raw):
    need(h(metadata_raw)==METADATA,'M7_METADATA_RETIREMENT_PIN')
    metadata=json.loads(metadata_raw)
    need(metadata.get('kind')=='prepared-generation-metadata-retirement'
         and metadata.get('policyGeneration')==RELEASED and metadata.get('retirementWitnessSha256')==WITNESS
         and metadata.get('predecessorRegistrySha256')==REGISTRY and metadata.get('terminalJournalSha256')==JOURNAL
         and metadata.get('activationAuthorized') is False and metadata.get('successorAcquireAuthorized') is False
         and metadata.get('productionRestarted') is False,'M7_METADATA_RETIREMENT_SCOPE')
    return metadata
def admin(stage,bundle_pin,lock):
    import fcntl,runpy,types,re
    B=Path('/opt/console-mcp-deploy')
    need(os.getuid()==os.geteuid()==0,'M7_ADMIN_ROOT')
    script=Path(__file__).lstat()
    need(stat.S_ISREG(script.st_mode) and script.st_uid==0 and script.st_nlink==1 and not script.st_mode&0o077,
         'M7_ADMIN_SCRIPT_CUSTODY')
    need(re.fullmatch('[a-f0-9]{40}',HEAD) and HEAD not in (MASTER,PARENT),'M7_NEW_SIGNED_SOURCE_REQUIRED')
    need(all(re.fullmatch('[a-f0-9]{64}',v) for v in (bundle_pin,lock)),'M7_EXACT_INPUT_PINS')
    need(stage.is_absolute() and stage.parent==Path('/home/alex') and stage.name.startswith('m7-successor-'),'M7_OWNER_STAGE_PATH')
    st=stage.lstat()
    need(stat.S_ISDIR(st.st_mode) and st.st_uid==1000 and stat.S_IMODE(st.st_mode)==0o700,'M7_OWNER_STAGE_CUSTODY')
    dfd=os.open(stage,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    def owner_read(name,pin,limit):
        with os.fdopen(os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=dfd),'rb') as f:
            a=os.fstat(f.fileno());need(stat.S_ISREG(a.st_mode) and a.st_uid==1000 and a.st_nlink==1 and stat.S_IMODE(a.st_mode)==0o600 and 0<a.st_size<=limit,'M7_OWNER_MEMBER_CUSTODY:'+name)
            data=f.read(limit+1);z=os.fstat(f.fileno());n=os.stat(name,dir_fd=dfd,follow_symlinks=False)
            stamp=lambda x:(x.st_dev,x.st_ino,x.st_uid,x.st_gid,x.st_mode,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
            need(len(data)==a.st_size and stamp(a)==stamp(z)==stamp(n) and h(data)==pin,'M7_OWNER_MEMBER_DRIFT:'+name)
            return data
    try:
        operator_bytes={n:owner_read(n,pin,1024*1024) for n,pin in NEW.items()}
        bundle=owner_read('source.bundle',bundle_pin,512*1024*1024)
    finally:os.close(dfd)
    # All installed bootstrap bytes must be historical pins before loading them.
    def protected(path,directory=False):
        for p in (*reversed(path.parents),path):
            s=p.lstat()
            need(s.st_uid==0 and not s.st_mode&0o022 and not stat.S_ISLNK(s.st_mode),'M7_ROOT_CUSTODY:'+str(p))
            need(stat.S_ISDIR(s.st_mode) if p!=path or directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1,'M7_ROOT_TYPE:'+str(p))
        return path
    def root_read(p,limit=1024*1024):
        protected(p)
        with os.fdopen(os.open(p,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
            a=os.fstat(f.fileno());data=f.read(limit+1);z=os.fstat(f.fileno());n=p.lstat()
            stamp=lambda x:(x.st_dev,x.st_ino,x.st_uid,x.st_gid,x.st_mode,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
            need(len(data)==a.st_size<=limit and stamp(a)==stamp(z)==stamp(n),'M7_ROOT_MEMBER_DRIFT:'+str(p))
            return data
    protected(B,True)
    with protected(B/'broker.lock').open('rb') as broker,protected(B/'lock').open('rb') as deployment:
        for f,name in ((broker,'broker.lock'),(deployment,'lock')):
            s=os.fstat(f.fileno());n=(B/name).lstat()
            need((s.st_dev,s.st_ino)==(n.st_dev,n.st_ino) and stat.S_IMODE(s.st_mode) in ((0o600,) if name=='broker.lock' else (0o600,0o644)),'M7_LOCK_IDENTITY')
            try:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            except BlockingIOError as error:raise RuntimeError('M7_LOCK_BUSY:'+name) from error
        released=root_read(B/'broker-policy.json')
        need(h(released)==RELEASED,'M7_RELEASED_GENERATION_DRIFT')
        policy=json.loads(released)
        need(policy.get('enabledOperations')==[] and 'authorizationLease' not in policy and policy['ownerLifecycle']['attestationSha256']==WITNESS,'M7_RELEASED_SCOPE')
        metadata=metadata_scope(root_read(B/('pr561-metadata-retirement-'+WITNESS+'.json')))
        original={n:root_read(B/n) for n in NEW}
        need(all(h(v)==NEW[n] for n,v in original.items()),'M7_CURRENT_OPERATOR_PIN_DRIFT')
        for n in NEW:
            need(not any(k.startswith('system.posix_acl_') for k in os.listxattr(B/n,follow_symlinks=False)),'M7_OPERATOR_ACL:'+n)
        old=runpy.run_path(str(B/'premerge-provision.py'),run_name='historical_m7_observer')
        need(h(root_read(B/'premerge-provision.py'))==NEW['premerge-provision.py'],'M7_OBSERVER_DRIFT')
        # Authenticate the exact previously retired, owner-admitted source
        # rather than accepting a newly observed installed digest by itself.
        history_sha='fd7b96d0471de0dc8e431082d5b998b013a6a960'
        history_pin='697451d47587c801637f546abb358e5fd3c50dae6b1f17ab491a47c6d075cf79'
        history=old['protect'](B/'premerge-retired',True)
        stem=history_sha+'-'+history_pin
        policy_raw=old['raw'](history/(stem+'.policy.json'),1024*1024)
        need(h(policy_raw)==history_pin,'M7_HISTORY_POLICY_PIN')
        policy=json.loads(policy_raw,object_pairs_hook=old['unique'])
        intent_raw=old['raw'](history/(stem+'.intent.json'),16*1024*1024)
        need(h(intent_raw)=='85434d8008471b186f9cda936bd06947c847e7193d2efa6b2867531b27d16373','M7_PRIOR_INTENT_PIN')
        intent=json.loads(intent_raw,object_pairs_hook=old['unique'])
        need(intent.get('policySha256')==history_pin and policy.get('sha')==history_sha,'M7_HISTORY_POLICY_IDENTITY')
        pins=intent.get('archiveMembers')
        names={'journal','attempt','run-receipt','cleanup','capsule','cache-manifest'}
        need(type(pins) is dict and set(pins)==names,'M7_HISTORY_ARCHIVE_SCOPE')
        evidence={}
        for n in sorted(names):
            data=old['raw'](history/(stem+'.'+n+'.json'),16*1024*1024)
            need(h(data)==pins[n],'M7_HISTORY_ARCHIVE_PIN:'+n)
            evidence[n]=json.loads(data,object_pairs_hook=old['unique'])
        cap=evidence['capsule'];j=evidence['journal'];a=evidence['attempt'];receipt=evidence['run-receipt'];clean=evidence['cleanup']
        identity=j.get('identity',{})
        need(cap.get('sourceSHA')==history_sha and cap.get('operators')==NEW
             and policy.get('operators')==cap.get('operators') and identity.get('operators')==cap.get('operators')
             and identity.get('sourceSHA')==history_sha and identity.get('capsuleSha256')==pins['capsule']
             and identity.get('signerFingerprint')==SIGNER and cap.get('signerFingerprint')==SIGNER
             and j.get('phase')=='accepted' and a.get('status')=='M7_ADMIN_ATTEMPT_PASS'
             and receipt.get('status')=='RELEASE_PREMERGE_ACCEPTANCE_PASS' and clean.get('status')=='M7_ADMISSION_CLEANUP_PASS'
             and all(x.get('sourceSHA')==history_sha for x in (a,receipt,clean))
             and all(x.get('activationEligible') is False for x in (a,receipt,clean))
             and receipt.get('proof',{}).get('expectedBaselineVerified') is True
             and receipt.get('cleanupSha256')==pins['cleanup'],'M7_HISTORY_ACCEPTANCE_IDENTITY')
        print('M7_PRIOR_ADMISSION_CHAIN_PASS',history_sha,flush=True)
        registry=old['read_json'](B/'registry.json');journal=old['read_json'](B/'transaction.json')
        need(journal.get('phase')==journal.get('decision')=='rolled_back' and registry.get('candidate')=='0d5f07fe6dafededa62af1907abd0986f1193b73','M7_TERMINAL_PREDECESSOR')
        need(not (set(NEW)&set(registry['operatorHashes'])),'M7_PREDECESSOR_OPERATOR_PINNED')
        need(not any(os.path.lexists(p) for p in (B/'premerge-policy.json',B/'premerge-journals'/(HEAD+'.json'),B/'premerge-inputs'/HEAD,B/'premerge-incoming'/HEAD)),'M7_EXISTING_ADMISSION_STATE_REVIEW')
        baseline=old['seal_snapshot'](deployment)
        proof=baseline.get('terminalGuardedRollback',{})
        need(baseline.get('loadedRelease')=='32e5c4c8e714c970a0d68f400171f4a37dc36aae' and proof.get('sealingOnly') is True and proof.get('activationEligible') is False,'M7_TERMINAL_BASELINE')
        need(baseline==metadata.get('observation') and baseline['registrySha256']==REGISTRY
             and baseline['transactionSha256']==JOURNAL and baseline['brokerPolicySha256']==RELEASED
             and proof.get('replayHoldSha256')==HOLD,'M7_METADATA_BASELINE_DRIFT')
        print('M7_PROTECTED_BASELINE_PASS',flush=True)
        print(json.dumps(dict(status='M7_SIGNED_CONSOLE_REVIEW',sourceSHA=HEAD,sourceBundleSha256=bundle_pin,
            lockfileSha256=lock,policyGeneration=RELEASED,metadataRetirementSha256=METADATA,
            productionChanged=False,activationEligible=False),sort_keys=True),flush=True)
        print('Type QUALIFY SIGNED CONSOLE ONLY:',flush=True)
        with open('/dev/tty') as tty:need(tty.readline().strip()=='QUALIFY SIGNED CONSOLE ONLY','M7_CANCELLED')
        need(old['terminal_continuity'](broker.fileno(),deployment.fileno())==baseline
             and root_read(B/'broker-policy.json')==released,'M7_APPROVAL_BASELINE_DRIFT')
        # Reuse only verified cache content from an exact, already-retired M7
        # capsule with the same lockfile. No historical authority is reused.
        archive=old['protect'](B/'premerge-retired',True)
        matches=[]
        for cap in sorted(archive.glob('*.capsule.json')):
            data=old['raw'](cap,65536);m=json.loads(data)
            if m.get('lockfileSha256')!=lock:continue
            stem=cap.name.removesuffix('.capsule.json')
            src=m.get('sourceSHA')
            if not isinstance(src,str) or not re.fullmatch('[a-f0-9]{40}',src) or not stem.startswith(src+'-'):continue
            intent=old['read_json'](archive/(stem+'.intent.json'))
            members=intent.get('archiveMembers',{})
            if members.get('capsule')!=h(data):continue
            cm=old['raw'](archive/(stem+'.cache-manifest.json'),16*1024*1024)
            if h(cm)!=m.get('cacheManifestSha256') or h(cm)!=members.get('cache-manifest'):continue
            inputs=B/'premerge-inputs'/src
            if not inputs.is_dir() or old['raw'](inputs/'npm-cache.json',16*1024*1024)!=cm:continue
            matches.append((cap.stat().st_mtime_ns,src,inputs,cm))
        need(bool(matches),'M7_MATCHING_RETIRED_CACHE_NOT_FOUND')
        _,cached_sha,inputs,cm=max(matches,key=lambda v:(v[0],v[1]))
        inventory=json.loads(cm,object_pairs_hook=old['unique'])
        old['cache_inventory'](inputs/'npm-cache',inventory)
        print('M7_RETIRED_CACHE_REUSE_PASS',cached_sha,h(cm),flush=True)
        incoming=B/'premerge-incoming';old['ensure_dir'](incoming)
        tmp=Path(tempfile.mkdtemp(prefix='.successor-m7-',dir=incoming));tmp.chmod(0o700)
        (tmp/'npm-cache').mkdir(mode=0o700)
        old['cache_inventory'](inputs/'npm-cache',inventory,tmp/'npm-cache')
        write(tmp/'npm-cache.json',cm);write(tmp/'source.bundle',bundle)
        for n,data in operator_bytes.items():write(tmp/n,data)
        capsule=dict(schemaVersion=1,sourceSHA=HEAD,signerFingerprint=SIGNER,lockfileSha256=lock,sourceBundleSha256=bundle_pin,cacheManifestSha256=h(cm),operators=NEW)
        capsule_raw=canonical(capsule);write(tmp/'capsule.json',capsule_raw);cp=h(capsule_raw)
        old['validate_capsule'](tmp,HEAD,cp,SIGNER,NEW)
        old['cache_inventory'](tmp/'npm-cache',inventory)
        for d in sorted((p for p in tmp.rglob('*') if p.is_dir()),key=lambda p:len(p.parts),reverse=True):sync(d)
        sync(tmp);need(not os.path.lexists(incoming/HEAD),'M7_INCOMING_COLLISION');tmp.rename(incoming/HEAD);sync(incoming)
        need(all(root_read(B/n)==original[n] for n in NEW),'M7_INSTALLED_OPERATOR_DRIFT')
        new=old
        need(new['terminal_continuity'](broker.fileno(),deployment.fileno())==baseline,'M7_BASELINE_DRIFT')
        print('M7_ADMIN_OPERATORS_REUSE_PASS',flush=True)
        print(json.dumps(dict(status='M7_PROTECTED_CAPSULE_PASS',sourceSHA=HEAD,capsuleSha256=cp,cacheManifestSha256=h(cm),operators=NEW)),flush=True)
        args=types.SimpleNamespace(sha=HEAD,capsule_sha=cp,signer=SIGNER,admission_sha=NEW['premerge-admission.py'],launcher_sha=NEW['premerge-bwrap-launcher.py'],provision_sha=NEW['premerge-provision.py'],accept=True,resume=False,lease_seconds=3600,retire_policy_sha=None,inspect_stale_retirement=False,retire_stale_review_sha=None)
        try:
            # Invoke the existing fixed installed provisioner, with the same
            # two lock descriptions. Its own isolated child inherits them.
            new['administer'](args,broker.fileno(),deployment_fd=deployment.fileno())
            j=new['read_json'](B/'premerge-journals'/(HEAD+'.json'))
            need(j.get('phase')=='accepted' and j.get('before')==baseline,'M7_ACCEPTED_JOURNAL_REQUIRED')
            policy_raw=new['raw'](B/'premerge-policy.json',1024*1024)
            policy=json.loads(policy_raw,object_pairs_hook=new['unique'])
            need(policy.get('sha')==HEAD and policy.get('operators')==NEW,'M7_RETIRE_POLICY_IDENTITY')
            args.retire_policy_sha=h(policy_raw);args.accept=False
            result=new['retire_accepted_policy'](args,observe=lambda:new['terminal_continuity'](broker.fileno(),deployment.fileno()))
            need(result.get('status')=='M7_ADMIN_POLICY_RETIRED' and result.get('activationEligible') is False,'M7_RETIRE_FAILED')
            print(json.dumps(result,sort_keys=True),flush=True)
        finally:
            need(new['terminal_continuity'](broker.fileno(),deployment.fileno())==baseline and root_read(B/'broker-policy.json')==released,'M7_FINAL_PRODUCTION_DRIFT')
        stem=HEAD+'-'+args.retire_policy_sha
        intent_raw=new['raw'](archive/(stem+'.intent.json'),16*1024*1024)
        intent=json.loads(intent_raw,object_pairs_hook=new['unique'])
        print(json.dumps(dict(status='PR561_SUCCESSOR_M7_ADMISSION_PASS',sourceSHA=HEAD,capsuleSha256=cp,retiredPolicySha256=args.retire_policy_sha,retiredIntentSha256=h(intent_raw),runId=intent['runId'],archiveMembers=intent['archiveMembers'],bundleSha256=bundle_pin,cacheManifestSha256=h(cm),signerFingerprint=SIGNER,productionChanged=False,activationEligible=False),sort_keys=True),flush=True)

def main():
    global HEAD
    p=argparse.ArgumentParser()
    mode=p.add_mutually_exclusive_group(required=True)
    mode.add_argument('--stage',action='store_true')
    mode.add_argument('--admin',nargs=3,metavar=('DIRECTORY','BUNDLE_SHA256','LOCKFILE_SHA256'))
    p.add_argument('--sha',required=True)
    a=p.parse_args()
    need(re.fullmatch('[a-f0-9]{40}',a.sha) and a.sha not in (MASTER,PARENT),'M7_EXACT_SIGNED_SHA_REQUIRED')
    HEAD=a.sha
    if a.stage:owner()
    else:admin(Path(a.admin[0]),a.admin[1],a.admin[2])
if __name__=='__main__':main()
