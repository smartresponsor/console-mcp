#!/usr/bin/env python3
"""Fresh independent M7 for exact signed PR #552 and canonical pair. No merge, no production activation."""
import argparse,hashlib,json,os,pathlib,stat,subprocess,tempfile
from pathlib import Path
HEAD='5f09e3c06f505eff5e5c61c3320ca23160ea406b'
MASTER='0d5f07fe6dafededa62af1907abd0986f1193b73'
TREE='8e569af6e3d391cde91d51a9529caa9bfdea15d4'
PARENT='658dbe916cef7aa6bbd735509a016e20b65ca27f'
BRANCH='fix/392-legacy-prepare-migration-20261210'
RELEASED='ccacaa4bcf97063c8e4165c1d2bb5e0c58182c00d1fd3f3ee72bbf82e27db647'
WITNESS='26f3e64230b2a09c0137463778959523c98c0d2178f848d1d2db8c8812a3526b'
DERIVATION='2582d9bbbbf45bf9c193cc8d64e6e2ff2a3ec36df275c2543c3beb225a92caf7'
BROWSING='e31246b4b6c60c04d34d5a4b711fb830d800fb97'
SIGNER='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo'
NEW={'premerge-admission.py':'fde1e4b5e264ccd3a46dccbb79a323eb7b1d1494a559ecc9ce1c34b8261fa2f6',
     'premerge-provision.py':'82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc',
     'premerge-bwrap-launcher.py':'9467f3a39a9d746d0beaf5ce652c252791d8b7f8b268e6a2a6d2e214dab76794'}
OLD=dict(NEW,**{'premerge-admission.py':'d2f6735c161242bead7e53c9debd39974cd6aa0a526ac181d513878a85675256',
               'premerge-provision.py':'97e81a2f84a65cf5a75d7d44550b641cee1804a0824ef7009c8d1512ff14ea9a'})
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
def owner():
    need(os.getuid()==os.geteuid()==1000,'M7_OWNER_UID')
    root=Path('/home/alex/smartresponse/mcp/console-mcp')
    env={'HOME':str(Path.home()),'PATH':'/usr/bin:/bin','LC_ALL':'C','GIT_NO_REPLACE_OBJECTS':'1','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0'}
    def git(*args):return subprocess.check_output(('/usr/bin/git','-C',str(root),'-c','core.hooksPath=/dev/null','-c','core.fsmonitor=false',*args),env=env,timeout=180)
    pub=Path.home()/'.ssh/id_ed25519_git_signing.pub'
    need(subprocess.check_output(('/usr/bin/ssh-keygen','-lf',str(pub)),text=True).split()[1]==SIGNER,'M7_SIGNER')
    fields=pub.read_text().split();need(len(fields)>=2 and fields[0]=='ssh-ed25519','M7_SIGNER_FORMAT')
    local_head=git('rev-parse','HEAD');index=git('ls-files','--stage','-z')
    git('fetch','--no-tags','origin','master',BRANCH)
    need(git('rev-parse','origin/master').decode().strip()==MASTER,'M7_MASTER_DRIFT')
    need(git('rev-parse','refs/remotes/origin/'+BRANCH).decode().strip()==HEAD,'M7_SIGNED_REF_DRIFT')
    need(git('rev-parse',HEAD+'^{tree}').decode().strip()==git('rev-parse',MASTER+'^{tree}').decode().strip()==TREE,'M7_TREE_DRIFT')
    need(git('show','-s','--format=%P',MASTER).decode().strip().split()==[PARENT,HEAD],'M7_MERGE_PARENTS')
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

def admin(stage,bundle_pin,lock):
    import fcntl,runpy,types,re
    B=Path('/opt/console-mcp-deploy')
    need(os.getuid()==os.geteuid()==0,'M7_ADMIN_ROOT')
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
        need(h(root_read(B/('safed-canonical-derivation-native-'+MASTER+'-'+BROWSING)/'canonical-derivation.json'))==DERIVATION,'M7_PAIR_DERIVATION_PIN')
        original={n:root_read(B/n) for n in NEW}
        need(all(h(v)==NEW[n] for n,v in original.items()),'M7_CURRENT_OPERATOR_PIN_DRIFT')
        for n in OLD:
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
        need(journal.get('phase')==journal.get('decision')=='rolled_back' and registry.get('candidate')=='d5b4cdad486021299ea4e94276bb49fd7c431751','M7_TERMINAL_PREDECESSOR')
        need(not (set(NEW)&set(registry['operatorHashes'])),'M7_PREDECESSOR_OPERATOR_PINNED')
        need(not any(os.path.lexists(p) for p in (B/'premerge-policy.json',B/'premerge-journals'/(HEAD+'.json'),B/'premerge-inputs'/HEAD,B/'premerge-incoming'/HEAD)),'M7_EXISTING_ADMISSION_STATE_REVIEW')
        baseline=old['seal_snapshot'](deployment)
        proof=baseline.get('terminalGuardedRollback',{})
        need(baseline.get('loadedRelease')=='32e5c4c8e714c970a0d68f400171f4a37dc36aae' and proof.get('sealingOnly') is True and proof.get('activationEligible') is False,'M7_TERMINAL_BASELINE')
        print('M7_PROTECTED_BASELINE_PASS',flush=True)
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
        print(json.dumps(dict(status='SUCCESSOR_M7_NATIVE_ADMISSION_PASS',sourceSHA=HEAD,capsuleSha256=cp,retiredPolicySha256=args.retire_policy_sha,retiredIntentSha256=h(intent_raw),runId=intent['runId'],archiveMembers=intent['archiveMembers'],bundleSha256=bundle_pin,cacheManifestSha256=h(cm),signerFingerprint=SIGNER,productionChanged=False,activationEligible=False),sort_keys=True),flush=True)

def main():
    global HEAD
    import re
    p=argparse.ArgumentParser();p.add_argument('--admit',action='store_true');p.add_argument('--admin',nargs=4);a=p.parse_args()
    if a.admin:
        need(not a.admit,'M7_MODE')
        need(a.admin[3]==HEAD,'M7_EXACT_SIGNED_SHA_REQUIRED')
        admin(Path(a.admin[0]),a.admin[1],a.admin[2]);return
    need(a.admit,'M7_EXPLICIT_ADMISSION_REQUIRED')
    stage,bundle_pin,lock=owner()
    print('M7_RESUME_ADMIN_ARGS',str(stage),bundle_pin,lock,HEAD,flush=True)
    # One explicitly authenticated administrative command. Root executes
    # the reviewed wrapper from stdin, not code in the mutable Git checkout.
    data=Path(__file__).read_bytes()
    subprocess.run(('/usr/bin/sudo','/usr/bin/python3','-I','-B','-','--admin',str(stage),bundle_pin,lock,HEAD),input=data,check=True)
    print('M7_CANONICAL_ALREADY_MERGED',HEAD,MASTER,flush=True)
if __name__=='__main__':main()
