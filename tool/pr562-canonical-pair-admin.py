#!/usr/bin/python3
"""Seal only the exact M7-qualified canonical Console and reuse authenticated Browsing evidence.
No acquisition, policy publication, Prepare, Validate, Activate, service transition or replay.
"""
import fcntl,hashlib,json,os,re,runpy,stat,subprocess,time,types
from pathlib import Path
B=Path('/opt/console-mcp-deploy')
C='acaefe142c53d5eec478b808a6f14b8c7b09a6fe'
S='2431ea6b5e73a7aaba036abf5d32efab7e374de7'
PARENT='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
Z='e31246b4b6c60c04d34d5a4b711fb830d800fb97'
RUN='m7-7c3aab5d'
SIGNER='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo'
SOURCE=Path('/home/alex/smartresponse/mcp/.worktrees/console-pr562-owner-canonical')
RELEASED='a9b40f206956a583f560e531e8949d061f0447d94839a035edac00f1dd19eb20'
WITNESS='8fda59d43f09a9f36ba4ff9e29abf4c428dd56a1ff645c19e5f67f8f2ca85797'
METADATA='2700a3f2d65fa9f328af1c16c4910d2a08bef8f0266e4dcaeba94e8d9f06bc47'
PRIOR_REG='b675901cb17d48a4d5b54e14bc869194ea9f037ac6a045f7f31e9da5bbc288be'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
HOLD='31b2268aa5b70b9fb213cd410b850661730993a511d8c8b7bdf4fdc0dac9cd34'
INVENTORY='19232293873bc505bd28b4f7058e83f084962b13444edef45085d87626b86329'
OLD_DERIVE='96ff70811efa7d7da6d25839824e330f81e4167ff29e9b164672b376542dcf5f'
OLD_CONSOLE_MANIFEST='62c8a8249926cdea4313f1f1958074b0ad4643719193a7348ea9a58878b8eb87'
OLD_BROWSING_MANIFEST='ea3c32167cecaf6765e35dea75237f546e35d1477a509cd618384552d873a057'
CAS='c3dfab4264a6f9481cb2c64911732ddc35127c4fc7c6315fb20837635d24fd03'
BROKER='fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed'
PROV='d442f7bee9b64ff9f6051da4212bdab9fef9549f4a929e2ac619c0cce3f09c65'
SEALER='9e94a996350be4a149b3c4ba7d606e85bbd7f87da3df2a36b3ccf80aa719b683'
OPS={'browsing-pair-seal.py':'62c31824f184e7cea9a39e0f75b29ca1eeb3e7da5a508a54de8bd8fc78f43a9c',
     'browsing-pair-canonical-derive.py':'05bcdb7b22691be8c78e3c1b6f6357a3af17ceb1ea0024b83b638063e36f0749',
     'release-store-selector.py':'024fc816af344d535e2f4b0831a62b789bdd091d61449a85b74bef0335677b34',
     'premerge-provision.py':'82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc'}
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def raw(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def digest(v):return hashlib.sha256(v).hexdigest()
def pin(v):return digest(raw(v))
def report(status,**kw):print(json.dumps(dict(status=status,**kw),sort_keys=True),flush=True)
def load(path,expected):
    s=path.lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'PR561_CUSTODY')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno());content=f.read(1024*1024+1);z=os.fstat(f.fileno())
    stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
    allowed=(expected,) if isinstance(expected,str) else expected
    need(stamp(s)==stamp(a)==stamp(z)==stamp(path.lstat()) and len(content)==s.st_size,'PR562_MEMBER_DRIFT:'+path.name)
    need(digest(content) in allowed,'PR562_MEMBER_PIN:'+path.name+':expected='+','.join(allowed)+':observed='+digest(content))
    m=types.ModuleType('pr561_'+path.name.replace('-','_').replace('.py',''))
    m.__file__=str(path);exec(compile(content,str(path),'exec'),m.__dict__)
    return m,content,s

def wait_prepared_successor(check,*,deadline,clock=time.monotonic,sleep=time.sleep):
    # Only this specific read-only watchdog transient may be resampled.
    # Each attempt executes the original full pinned controller witness.
    # No unit start/stop/disable, no synthetic inactive state or bypass.
    while True:
        if clock()>=deadline:raise RuntimeError('PR561_WATCHDOG_OBSERVATION_TIMEOUT')
        try:
            result=check()
            if clock()>=deadline:raise RuntimeError('PR561_WATCHDOG_OBSERVATION_TIMEOUT')
            return result
        except ValueError as e:
            if str(e)!='PAIR_WATCHDOG_IN_FLIGHT':raise
            remaining=deadline-clock()
            if remaining<=0:raise RuntimeError('PR561_WATCHDOG_OBSERVATION_TIMEOUT') from e
            sleep(min(0.5,remaining))




def canonical_binding(derive,signed,canonical,signed_raw,canonical_raw,pr,parent):
    st,_=derive.commit(signed_raw,signed)
    ct,parents=derive.commit(canonical_raw,canonical)
    need(st==ct and parents==[parent,signed],'PR562_CANONICAL_GIT_BINDING')
    binding=dict(canon069=True,signedSourceSHA=signed,canonicalSHA=canonical,tree=ct,parents=parents,
                 prNumber=pr,canonicalObjectSha256=digest(canonical_raw))
    derive.verify_binding(binding,signed_raw,canonical_raw)
    return binding
def m7_pins(intent,policy_pin,intent_pin):
    members=intent.get('archiveMembers',{})
    need(set(members)=={'journal','attempt','run-receipt','cleanup','capsule','cache-manifest'}
         and intent.get('runId')==RUN and intent.get('policySha256')==policy_pin
         and intent.get('cacheManifestSha256')==members['cache-manifest']
         and all(type(x) is str and re.fullmatch('[a-f0-9]{64}',x) for x in
                 (*members.values(),policy_pin,intent_pin,intent.get('sourceBundleSha256'))),'PR562_M7_ARCHIVE_SCOPE')
    return dict(retiredPolicySha256=policy_pin,retiredIntentSha256=intent_pin,
        capsuleSha256=members['capsule'],bundleSha256=intent['sourceBundleSha256'],cacheManifestSha256=members['cache-manifest'],
        journalSha256=members['journal'],attemptSha256=members['attempt'],receiptSha256=members['run-receipt'],
        cleanupSha256=members['cleanup'],runId=RUN,signerFingerprint=SIGNER)
def put(seal,path,data):
    if not os.path.lexists(path):seal.write(path,data,0o600);seal.sync(path.parent)
    need(stat.S_IMODE(path.lstat().st_mode)==0o600 and seal.read(path,0,1024*1024)==data,'PR562_PRIVATE_INPUT_CONFLICT:'+path.name)
def main():
    need(os.getuid()==os.geteuid()==0,'PR562_ROOT_REQUIRED')
    st=Path(__file__).lstat()
    need(stat.S_ISREG(st.st_mode) and st.st_uid==0 and st.st_nlink==1 and not st.st_mode&0o077,'PR562_SCRIPT_CUSTODY')
    cas,_,_=load(B/'release-policy-cas.py',CAS)
    broker,_,_=load(B/'release-broker.py',BROKER)
    prov,_,_=load(B/'release-owner-provision.py',PROV)
    fd=prov.open_base();locks=[]
    try:
        for n in ('broker.lock','lock'):
            l=cas._open_regular_at(fd,n,os.O_RDONLY,0) if n=='broker.lock' else cas._open_controller_lock_at(fd,n,0)
            locks.append(l);fcntl.flock(l,fcntl.LOCK_EX|fcntl.LOCK_NB)
            need(cas._same_inode_at(fd,n,l),'PR562_LOCK_DRIFT')
        regraw=broker.stable_member(B/'registry.json');reg=broker.exact_json(regraw)
        need(digest(regraw)==PRIOR_REG,'PR562_PREDECESSOR_REGISTRY')
        pins=dict(OPS,**{'browsing-pair-admission.py':reg['operatorHashes']['browsing-pair-admission.py']})
        modules={n:load(B/n,h)[0] for n,h in pins.items()}
        seal=modules['browsing-pair-seal.py'];derive=modules['browsing-pair-canonical-derive.py']
        verify=modules['browsing-pair-admission.py'];observer=modules['premerge-provision.py']
        store=modules['release-store-selector.py'].store(B)
        sealer,_,_=load(B/'release-preparer.py',SEALER)
        metadata_raw=prov.pinned_private(cas,fd,'pr561-metadata-retirement-'+WITNESS+'.json',METADATA)
        metadata=broker.exact_json(metadata_raw);baseline=metadata['observation']
        policy=cas._read_regular_at(fd,'broker-policy.json',0)
        need(digest(policy)==RELEASED and broker.policy().get('enabledOperations')==[]
             and metadata.get('kind')=='prepared-generation-metadata-retirement'
             and metadata.get('productionRestarted') is False and metadata.get('successorAcquireAuthorized') is False
             and metadata.get('activationAuthorized') is False and baseline['terminalGuardedRollback']['replayHoldSha256']==HOLD
             and baseline['registrySha256']==PRIOR_REG and baseline['transactionSha256']==JOURNAL,'PR562_RETIREMENT_SCOPE')
        def continuity():
            need(cas._same_inode_at(fd,'broker.lock',locks[0]),'PR562_BROKER_LOCK_DRIFT')
            cas._check_controller_lock_at(fd,'lock',locks[1],0)
            for n,h in {**pins,'release-preparer.py':SEALER,'release-broker.py':BROKER,
                        'release-owner-provision.py':PROV,'release-policy-cas.py':CAS}.items():
                need(digest(broker.stable_member(B/n))==h,'PR562_OPERATOR_DRIFT:'+n)
            need(cas._read_regular_at(fd,'broker-policy.json',0)==policy and not os.path.lexists(B/'premerge-policy.json')
                 and pin(broker.terminal_receipt_inventory())==INVENTORY
                 and broker.stable_member(B/'registry.json')==regraw,'PR562_CONTINUITY')
            with os.fdopen(os.dup(locks[1]),'rb') as held:
                now=wait_prepared_successor(lambda:observer.seal_snapshot(held),deadline=time.monotonic()+120)
            need(now==baseline,'PR562_TERMINAL_BASELINE_DRIFT')
            return now
        continuity()
        source=sealer.source_attestation(SOURCE,C)
        need(source['owner']==1000 and source['originMaster']==C,'PR562_CANONICAL_SOURCE')
        signed_raw=sealer.git(SOURCE,'cat-file','commit',S)
        canonical_raw=sealer.git(SOURCE,'cat-file','commit',C)
        cb=canonical_binding(derive,S,C,signed_raw,canonical_raw,562,PARENT)
        need(cb['tree']==source['tree'],'PR562_CANONICAL_TREE')
        # Independently revalidate the retired M7 chain for this signed subject.
        archive=B/'premerge-retired';observer.protect(archive,True)
        matches=[]
        for path in sorted(archive.glob(S+'-*.intent.json')):
            data=observer.raw(path,16*1024*1024);i=broker.exact_json(data)
            if i.get('runId')==RUN:
                stem=path.name.removesuffix('.intent.json');pp=i.get('policySha256')
                need(stem==S+'-'+str(pp) and digest(observer.raw(archive/(stem+'.policy.json'),1024*1024))==pp,'PR562_M7_POLICY_PIN')
                matches.append(m7_pins(i,pp,digest(data)))
        need(len(matches)==1,'PR562_M7_EXACT_RUN_REQUIRED')
        m7=matches[0]
        prov.m7_retired_admission(observer,broker,dict(schemaVersion=1,desiredPolicy={'authorizedSha':S},m7=m7),baseline)
        journal=broker.exact_json(observer.raw(archive/(S+'-'+m7['retiredPolicySha256']+'.journal.json'),16*1024*1024))
        need(journal.get('before')==baseline,'PR562_M7_BASELINE')
        # Reuse exact historical Browsing signed objects and independent build evidence.
        oldstage=B/('safed-canonical-derivation-native-'+PARENT+'-'+Z)
        oldinputs=B/('native-canonical-inputs-'+PARENT)
        for d in (oldstage,oldinputs):
            seal.chain(d);need(stat.S_IMODE(d.stat().st_mode)==0o700,'PR562_OLD_INPUT_DIRECTORY')
        oldr=derive.decode(seal.private_read(oldstage/'canonical-derivation.json',0,OLD_DERIVE,65536))
        BS=oldr['browsing']['signed']
        need(type(BS) is str and re.fullmatch('[a-f0-9]{40}',BS) and BS!=Z,'PR562_OLD_BROWSING_SIGNED_SHA')
        need(oldr.get('schemaVersion')==2 and oldr.get('consoleBuildSource')=='canonical'
             and oldr['console']['canonical']==PARENT and oldr['browsing']['canonical']==Z
             and oldr['consoleManifestSha256']==OLD_CONSOLE_MANIFEST and oldr['browsingManifestSha256']==OLD_BROWSING_MANIFEST
             and oldr.get('activationEligible') is False and oldr.get('productionChanged') is False,'PR562_OLD_PAIR_SCOPE')
        oldbinding=derive.decode(seal.private_read(oldinputs/'canonical-binding.json',0,oldr['rootCanonicalBindingSha256'],65536))
        bb=oldbinding['canonicalBinding']['browsing']
        bs=seal.private_read(oldinputs/'browsing-signed.commit',0,oldr['browsing']['signedObjectSha256'],1024*1024)
        bz=seal.private_read(oldinputs/'browsing-canonical.commit',0,oldr['browsing']['canonicalObjectSha256'],1024*1024)
        need(derive.verify_binding(bb,bs,bz)==oldr['browsing'],'PR562_BROWSING_GIT_BINDING')
        previous=store/PARENT;oldb=B/'browsing-releases'/PARENT/BS;oldz=B/'browsing-releases'/PARENT/Z
        for d in (previous,oldb,oldz):seal.chain(d)
        prior=verify.verify_pair(previous,oldb,PARENT,BS,OLD_CONSOLE_MANIFEST,oldr['originalBrowsingManifestSha256'],0,worker_source='console')
        verify.verify_pair(previous,oldz,PARENT,Z,OLD_CONSOLE_MANIFEST,OLD_BROWSING_MANIFEST,0,worker_source='console')
        oldmanifest=verify.verify_tree(oldb,BS,oldr['originalBrowsingManifestSha256'],0)
        build=oldmanifest['buildEvidence'];run=B/'premerge-evidence'/build['runId'];seal.chain(run)
        _,inventory,_=seal.evidence(run,BS,build['receiptSha256'],build['inventorySha256'],build['cleanupSha256'],0,verify.__dict__)
        need(oldmanifest['files']==inventory,'PR562_BROWSING_BUILD_PAYLOAD')
        target=store/C;intent_path=B/('pr562-console-seal-intent-'+C+'.json');result_path=B/('pr562-console-seal-result-'+C+'.json')
        intent=dict(schemaVersion=1,source=source,signedSHA=S,canonicalSHA=C,m7=m7,metadataRetirementSha256=METADATA,
                    previousBrowsingDerivationSha256=OLD_DERIVE,productionChanged=False,activationAuthorized=False)
        encoded=derive.canonical(intent)
        if os.path.lexists(target):
            need(os.path.lexists(intent_path) and os.path.lexists(result_path),'PR562_EXISTING_CONSOLE_REVIEW')
            need(seal.read(intent_path,0,65536)==encoded,'PR562_SEAL_INTENT_DRIFT')
            result=derive.decode(seal.read(result_path,0,65536));cp=result['consoleManifestSha256']
            need(result==dict(intentSha256=digest(encoded),consoleManifestSha256=cp,sourceCommit=C),'PR562_SEAL_RESULT_SCOPE')
            verify.verify_tree(target,C,cp,0)
        else:
            need(not os.path.lexists(result_path),'PR562_SEAL_RESULT_WITHOUT_ARTIFACT')
            report('PR562_CANONICAL_SEAL_REVIEW',source=source,m7Run=RUN,browsingRun=build['runId'],
                   browsingBuildReused=True,productionRestarted=False,activationAuthorized=False)
            print('Type SEAL CANONICAL PAIR ONLY:',flush=True)
            with open('/dev/tty') as tty:need(tty.readline().strip()=='SEAL CANONICAL PAIR ONLY','PR562_CANCELLED')
            continuity();put(seal,intent_path,encoded)
            # Installed sealer runs build as alex, never restarts production.
            subprocess.run(['/usr/bin/python3','-I','-B',str(B/'release-preparer.py'),'--source',str(SOURCE),'--sha',C,'--seal'],
                           env={'PATH':'/usr/bin:/bin','HOME':'/root'},check=True,timeout=2500)
            need(sealer.source_attestation(SOURCE,C)==source,'PR562_SOURCE_DRIFT')
            seal.chain(target);cp=digest(verify.read(target/'release.json',0,32*1024*1024))
            verify.verify_tree(target,C,cp,0)
            put(seal,result_path,derive.canonical(dict(intentSha256=digest(encoded),consoleManifestSha256=cp,sourceCommit=C)))
        continuity()
        cm=verify.verify_tree(target,C,cp,0)
        # The changed release must retain the exact prior runtime compatibility
        # modules and Console worker. Never qualify new Browsing bytes implicitly.
        oldcm=verify.verify_tree(previous,PARENT,OLD_CONSOLE_MANIFEST,0)
        need(all(cm['files'][n]==oldcm['files'][n] for n in (verify.LOCK,verify.SESSION,verify.WORKER)),
             'PR562_BROWSING_COMPATIBILITY_DRIFT')
        browse_store=B/'browsing-releases'
        result=seal.seal(target,C,cp,run,BS,build['receiptSha256'],build['inventorySha256'],build['cleanupSha256'],browse_store,0,verify.__dict__)
        bp=result['browsingManifestSha256'];btarget=browse_store/C/BS
        pair=verify.verify_pair(target,btarget,C,BS,cp,bp,0,worker_source='console')
        seal_raw=derive.canonical(dict(schemaVersion=1,kind='native-console-signed-browsing-seal',pair=pair,consolePath=str(target),
                     browsingPath=str(btarget),productionChanged=False,activationEligible=False))
        binding_raw=derive.canonical(dict(schemaVersion=2,kind='native-canonical-pair-binding',consoleBuildSource='canonical',
                    canonicalBinding=dict(console=cb,browsing=bb),pairedSealReceiptSha256=digest(seal_raw),
                    productionChanged=False,activationEligible=False))
        inputs=B/('native-canonical-inputs-'+C)
        if not os.path.lexists(inputs):inputs.mkdir(mode=0o700);inputs.chmod(0o700);seal.sync(B)
        seal.chain(inputs);need(stat.S_IMODE(inputs.stat().st_mode)==0o700,'PR562_NATIVE_INPUT_CUSTODY')
        objects={'console-signed.commit':signed_raw,'console-canonical.commit':canonical_raw,'browsing-signed.commit':bs,'browsing-canonical.commit':bz}
        for n,data in {**objects,'canonical-binding.json':binding_raw,'paired-seal.json':seal_raw}.items():put(seal,inputs/n,data)
        request=derive.canonical(dict(schemaVersion=1,kind='owner-native-canonical-publication',consoleSHA=C,signedBrowsingSHA=BS,canonicalBrowsingSHA=Z,
                 consoleManifestSha256=cp,browsingManifestSha256=bp,bindingSha256=digest(binding_raw),sealSha256=digest(seal_raw),
                 objects={n:digest(data) for n,data in objects.items()},operators=pins,activationEligible=False))
        put(seal,B/('native-canonical-publication-'+C+'.json'),request)
        result=seal.native_publication(B,store,request,digest(request),C,0,verify.__dict__,derive.__dict__,continuity)
        dp=result['receiptSha256']
        qualified=dict(m7,signedSourceSHA=S,canonicalBrowsingSHA=Z,canonicalDerivationSha256=dp)
        prov.m7_retired_admission(observer,broker,dict(schemaVersion=2,desiredPolicy={'authorizedSha':C},sourceTree=source['tree'],
                   originMaster=C,m7=qualified),baseline)
        continuity()
        report('PR562_CANONICAL_PAIR_SEALED',source=source,pair=result['pair'],m7=qualified,canonicalDerivationSha256=dp,
               productionRestarted=False,policyChanged=False,activationAuthorized=False,successorAcquireAuthorized=False)
    finally:
        while locks:os.close(locks.pop())
        os.close(fd)
if __name__=='__main__':main()
