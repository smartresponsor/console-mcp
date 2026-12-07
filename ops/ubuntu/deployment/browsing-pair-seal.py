#!/usr/bin/python3
"""Copy independently admitted Browsing bytes into an immutable pair-specific store.

Evidence-only sealing, no service changes or policy grant. Console must already
be sealed by the existing canonical release controller. No rebuild here.
"""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import stat
import sys
import tempfile

BASE=Path('/opt/console-mcp-deploy')
SHA=re.compile('[a-f0-9]{40}')
PIN=re.compile('[a-f0-9]{64}')
RUN=re.compile('m7-[a-f0-9]{8}')
PROVISION='97e81a2f84a65cf5a75d7d44550b641cee1804a0824ef7009c8d1512ff14ea9a'

def require(ok,msg):
    if not ok:raise ValueError(msg)

def digest(raw):return hashlib.sha256(raw).hexdigest()

def unique(pairs):
    out={}
    for k,v in pairs:
        require(k not in out,'SEAL_DUPLICATE_KEY')
        out[k]=v
    return out

def decode(raw):return json.loads(raw,object_pairs_hook=unique)

def protected(path,uid=0,directory=False):
    s=path.lstat()
    require(s.st_uid==uid and not s.st_mode&0o022,'SEAL_UNPROTECTED:'+str(path))
    require(stat.S_ISDIR(s.st_mode) if directory else stat.S_ISREG(s.st_mode) and s.st_nlink==1,'SEAL_MEMBER_TYPE:'+str(path))
    return s

def chain(path):
    for p in reversed(path.parents):protected(p,0,True)
    protected(path,0,True)

def stamp(s):return (s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)

def read(path,uid=0,limit=128*1024**2):
    s=protected(path,uid)
    require(s.st_size<=limit,'SEAL_FILE_LIMIT')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        require(stamp(os.fstat(f.fileno()))==stamp(s),'SEAL_FILE_RACE')
        raw=f.read(limit+1)
        require(len(raw)==s.st_size and stamp(os.fstat(f.fileno()))==stamp(s)==stamp(path.lstat()),'SEAL_FILE_DRIFT')
    return raw

def sync(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def write(path,raw,mode=0o644):
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode),'wb') as f:
        os.fchmod(f.fileno(),mode);f.write(raw);f.flush();os.fsync(f.fileno())

def ensure_dir(path,uid):
    if not os.path.lexists(path):
        path.mkdir(mode=0o755);path.chmod(0o755);sync(path.parent)
    protected(path,uid,True)

def evidence(run,sha,receipt_pin,inventory_pin,cleanup_pin,uid,verify):
    protected(run,uid,True)
    rr=read(run/'browsing-receipt.json',uid,65536)
    ir=read(run/'browsing-inventory.json',uid,32*1024**2)
    cr=read(run/'cleanup.json',uid,1024**2)
    require(digest(rr)==receipt_pin and digest(ir)==inventory_pin and digest(cr)==cleanup_pin,'SEAL_EVIDENCE_PIN')
    r,i,c=map(decode,(rr,ir,cr))
    tree=run/'artifact'/'dist'
    protected(run/'artifact',uid,True);protected(tree,uid,True)
    require(r.get('status')=='BROWSING_LINUX_INDEPENDENT_BUILD_PASS' and r.get('sourceSHA')==sha and r.get('runId')==run.name and r.get('artifactPath')==str(tree) and r.get('inventorySha256')==inventory_pin and r.get('cleanupSha256')==cleanup_pin and r.get('buildMode')=='offline-bwrap' and r.get('lifecycleScripts') is False and r.get('activationEligible') is False and r.get('productionChanged') is False,'SEAL_RECEIPT_IDENTITY')
    require(c.get('status')=='BROWSING_BUILD_CLEANUP_PASS' and c.get('before') is not None and c.get('before')==c.get('after') and c.get('failures')==[] and c.get('errorType') is None and c.get('activationEligible') is False and isinstance(c.get('cleanedUnits'),list) and bool(c['cleanedUnits']),'SEAL_CLEANUP_IDENTITY')
    require(type(i) is dict and len(i)==r.get('fileCount') and 0<len(i)<=50000 and all(type(k) is str and all(n not in ('','.','..') for n in k.split('/')) and k!='release.json' and type(v) is str and PIN.fullmatch(v) for k,v in i.items()),'SEAL_INVENTORY_SCHEMA')
    require(not os.path.lexists(tree/'release.json') and verify['inventory'](tree,uid)==i,'SEAL_EVIDENCE_DRIFT')
    locks=verify['LOCKFILES']
    require(r.get('lockfiles')=={k:i.get(k) for k in locks} and all(k in i for k in (*locks,verify['WORKER'],'.source-inventory.json')),'SEAL_LOCKFILES')
    return tree,i,r

def seal(console,console_sha,console_pin,run,browsing_sha,receipt_pin,inventory_pin,cleanup_pin,store,uid,verify):
    require(SHA.fullmatch(console_sha) and SHA.fullmatch(browsing_sha),'SEAL_SHA')
    c=verify['verify_tree'](console,console_sha,console_pin,uid)
    cf=c['files']
    require(all(type(cf.get(k)) is str and PIN.fullmatch(cf[k]) for k in (verify['LOCK'],verify['SESSION'],'package-lock.json')) and c.get('lockfileSha256')==cf['package-lock.json'],'SEAL_CONSOLE_MEMBERS')
    tree,files,r=evidence(run,browsing_sha,receipt_pin,inventory_pin,cleanup_pin,uid,verify)
    manifest=dict(schemaVersion=2,sourceCommit=browsing_sha,files=files,
        lockfiles=r['lockfiles'],console=dict(sourceCommit=console_sha,manifestSha256=console_pin,
        leaseModuleSha256=cf[verify['LOCK']],sessionModuleSha256=cf[verify['SESSION']]),
        buildEvidence=dict(runId=run.name,receiptSha256=receipt_pin,inventorySha256=inventory_pin,cleanupSha256=cleanup_pin))
    raw=(json.dumps(manifest,sort_keys=True)+'\n').encode();pin=digest(raw)
    protected(store,uid,True);parent=store/console_sha
    ensure_dir(parent,uid);target=parent/browsing_sha
    if os.path.lexists(target):
        verify['verify_pair'](console,target,console_sha,browsing_sha,console_pin,pin,uid)
        return dict(status='BROWSING_PAIR_SEAL_PASS',reused=True,browsingManifestSha256=pin,releasePath=str(target),activationEligible=False)
    staging=Path(tempfile.mkdtemp(prefix='.pair-stage-',dir=parent));staging.chmod(0o700)
    stage=staging/browsing_sha;stage.mkdir(mode=0o755);stage.chmod(0o755)
    for name,expected in sorted(files.items()):
        src=tree/name;dest=stage/name
        for p in reversed(dest.parents):
            if p==stage or stage in p.parents:ensure_dir(p,uid)
        data=read(src,uid)
        require(digest(data)==expected,'SEAL_COPY_DRIFT:'+name)
        write(dest,data)
    write(stage/'release.json',raw)
    verify['verify_pair'](console,stage,console_sha,browsing_sha,console_pin,pin,uid)
    for directory in sorted((p for p in stage.rglob('*') if p.is_dir()),key=lambda p:len(p.parts),reverse=True):sync(directory)
    sync(stage);sync(staging)
    require(not os.path.lexists(target),'SEAL_TARGET_EXISTS')
    stage.rename(target);sync(parent);staging.rmdir();sync(parent)
    verify['verify_pair'](console,target,console_sha,browsing_sha,console_pin,pin,uid)
    return dict(status='BROWSING_PAIR_SEAL_PASS',reused=False,browsingManifestSha256=pin,releasePath=str(target),activationEligible=False)


NATIVE_OPERATORS=('browsing-pair-seal.py','browsing-pair-canonical-derive.py',
                  'browsing-pair-admission.py','release-store-selector.py','premerge-provision.py')
NATIVE_OBJECTS=('console-signed.commit','console-canonical.commit',
                'browsing-signed.commit','browsing-canonical.commit')

def native_request(raw,expected_pin,console_sha):
    """Private, independently approved exact input pins, never an activation grant.
    Administrator verifies signatures and canonical merge evidence independently.
    This operator checks object hashes/tree/parents and the complete sealed pair;
    it does not claim that parsing a Git object verifies a Git signature.
    """
    require(type(raw) is bytes and len(raw)<=65536 and PIN.fullmatch(expected_pin)
            and digest(raw)==expected_pin,'NATIVE_REQUEST_PIN')
    p=decode(raw)
    fields={'schemaVersion','kind','consoleSHA','signedBrowsingSHA','canonicalBrowsingSHA',
            'consoleManifestSha256','browsingManifestSha256','bindingSha256','sealSha256',
            'objects','operators','activationEligible'}
    require(type(p) is dict and set(p)==fields and type(p['schemaVersion']) is int
            and p['schemaVersion']==1 and p['kind']=='owner-native-canonical-publication'
            and p['activationEligible'] is False,'NATIVE_REQUEST_SCHEMA')
    require(all(type(p[k]) is str and SHA.fullmatch(p[k]) for k in
                ('consoleSHA','signedBrowsingSHA','canonicalBrowsingSHA'))
            and p['consoleSHA']==console_sha and p['signedBrowsingSHA']!=p['canonicalBrowsingSHA'],'NATIVE_REQUEST_PAIR')
    require(all(type(p[k]) is str and PIN.fullmatch(p[k]) for k in
                ('consoleManifestSha256','browsingManifestSha256','bindingSha256','sealSha256')),'NATIVE_REQUEST_MANIFEST_PINS')
    for field,names in (('objects',NATIVE_OBJECTS),('operators',NATIVE_OPERATORS)):
        v=p[field]
        require(type(v) is dict and set(v)==set(names) and all(type(x) is str and PIN.fullmatch(x) for x in v.values()),
                'NATIVE_REQUEST_INVENTORY:'+field)
    return p

def private_read(path,uid,pin,limit):
    s=protected(path,uid)
    require(stat.S_IMODE(s.st_mode)==0o600,'NATIVE_PRIVATE_MEMBER')
    raw=read(path,uid,limit)
    require(digest(raw)==pin,'NATIVE_INPUT_PIN:'+path.name)
    return raw

def native_publication(base,console_store,raw,request_pin,console_sha,uid,verify,derive,continuity):
    """Internal composition. Production caller owns both existing locks and
    independently pins installed code. All release/evidence paths are derived.
    Fixture tests use private temporary paths. No policy or journal writes.
    """
    base,console_store=map(Path,(base,console_store))
    require(os.getuid()==os.geteuid()==uid and callable(continuity),'NATIVE_INVOCATION_UID')
    p=native_request(raw,request_pin,console_sha)
    c,b,z=(p[k] for k in ('consoleSHA','signedBrowsingSHA','canonicalBrowsingSHA'))
    inputs=base/('native-canonical-inputs-'+c);store=base/'browsing-releases'
    console=console_store/c;browsing=store/c/b
    for directory in (base,console_store,console,store,store/c,browsing,inputs):
        require(directory.is_absolute() and directory.resolve(strict=True)==directory,'NATIVE_INVOCATION_PATH')
        protected(directory,uid,True)
    require(stat.S_IMODE(inputs.stat().st_mode)==0o700,'NATIVE_INPUT_DIRECTORY')
    baseline=continuity()
    def stable():
        now=continuity();require(now==baseline,'NATIVE_INVOCATION_CONTINUITY');return now
    def inputs_read():
        br=private_read(inputs/'canonical-binding.json',uid,p['bindingSha256'],65536)
        sr=private_read(inputs/'paired-seal.json',uid,p['sealSha256'],65536)
        objects={n:private_read(inputs/n,uid,p['objects'][n],1024**2) for n in NATIVE_OBJECTS}
        return br,sr,objects
    br,sr,obj=inputs_read()
    bindings=derive['decode'](br);seal_receipt=derive['decode'](sr)
    require(type(bindings) is dict and set(bindings)=={'schemaVersion','kind','consoleBuildSource','canonicalBinding',
                'pairedSealReceiptSha256','productionChanged','activationEligible'}
            and type(bindings['schemaVersion']) is int and bindings['schemaVersion']==2
            and bindings['kind']=='native-canonical-pair-binding' and bindings['consoleBuildSource']=='canonical'
            and bindings['pairedSealReceiptSha256']==p['sealSha256']
            and bindings['productionChanged'] is False and bindings['activationEligible'] is False
            and type(bindings['canonicalBinding']) is dict and set(bindings['canonicalBinding'])=={'console','browsing'},
            'NATIVE_INVOCATION_BINDING')
    git_objects={name:{k:obj[name+'-'+k+'.commit'] for k in ('signed','canonical')}
                 for name in ('console','browsing')}
    cb,bb=(derive['verify_binding'](bindings['canonicalBinding'][n],git_objects[n]['signed'],git_objects[n]['canonical'])
           for n in ('console','browsing'))
    require(cb['canonical']==c and bb['signed']==b and bb['canonical']==z,'NATIVE_INVOCATION_GIT')
    cp,bp=p['consoleManifestSha256'],p['browsingManifestSha256']
    proof=verify['verify_pair'](console,browsing,c,b,cp,bp,uid,worker_source='console')
    require(seal_receipt==dict(schemaVersion=1,kind='native-console-signed-browsing-seal',pair=proof,
                consolePath=str(console),browsingPath=str(browsing),productionChanged=False,activationEligible=False)
            and type(seal_receipt.get('schemaVersion')) is int,'NATIVE_INVOCATION_SEAL')
    cr=verify['read'](console/'release.json',uid,32*1024**2)
    oldbr=verify['read'](browsing/'release.json',uid,32*1024**2)
    manifest=derive['decode'](oldbr);build=manifest.get('buildEvidence')
    require(type(build) is dict and set(build)=={'runId','receiptSha256','inventorySha256','cleanupSha256'}
            and type(build['runId']) is str and RUN.fullmatch(build['runId'])
            and all(type(build[k]) is str and PIN.fullmatch(build[k]) for k in build if k.endswith('Sha256')),
            'NATIVE_BUILD_EVIDENCE')
    run=base/'premerge-evidence'/build['runId']
    protected(run.parent,uid,True)
    _,inventory,_=evidence(run,b,build['receiptSha256'],build['inventorySha256'],build['cleanupSha256'],uid,verify)
    require(manifest['files']==inventory,'NATIVE_BUILD_PAYLOAD_DRIFT')
    _,_,receipt=derive['derive'](cr,oldbr,proof,cb,bb,lease=verify['LOCK'],session=verify['SESSION'],
        worker=verify['WORKER'],lockfiles=verify['LOCKFILES'],console_build_source='canonical')
    receipt.update(rootCanonicalBindingSha256=p['bindingSha256'],pairedSealReceiptSha256=p['sealSha256'])
    expected=derive['canonical'](receipt);receipt_pin=digest(expected)
    stable()
    stage=base/('safed-canonical-derivation-native-'+c+'-'+z)
    if not os.path.lexists(stage):
        stage.mkdir(mode=0o700);stage.chmod(0o700);sync(base)
    protected(stage,uid,True)
    require(stat.S_IMODE(stage.stat().st_mode)==0o700 and stage.resolve(strict=True)==stage,'NATIVE_INVOCATION_STAGE')
    if not any(stage.iterdir()):
        result=derive['_native_stage'](console,browsing,stage,binding_raw=br,binding_pin=p['bindingSha256'],
            seal_raw=sr,seal_pin=p['sealSha256'],objects=git_objects,verify=verify,uid=uid)
        require(result['receiptSha256']==receipt_pin,'NATIVE_INVOCATION_DERIVATION')
    else:
        # A partial stage without its durable receipt is not adoptable.
        # Preserve it for explicit review; never remove or overwrite it.
        require(os.path.lexists(stage/'canonical-derivation.json'),'NATIVE_INCOMPLETE_STAGE_REVIEW')
    require(private_read(stage/'canonical-derivation.json',uid,receipt_pin,65536)==expected,'NATIVE_INVOCATION_RECEIPT')
    require(inputs_read()==(br,sr,obj),'NATIVE_INVOCATION_INPUT_DRIFT')
    result=derive['_publish_native'](console,browsing,stage,store,receipt_pin=receipt_pin,
        binding_pin=p['bindingSha256'],seal_pin=p['sealSha256'],verify=verify,uid=uid,continuity=stable)
    require(inputs_read()==(br,sr,obj) and stable()==baseline,'NATIVE_INVOCATION_POST_DRIFT')
    return dict(result,receiptPath=str(stage/'canonical-derivation.json'),requestSha256=request_pin)

def native_main(argv):
    parser=argparse.ArgumentParser(description='Publish exact native canonical pair; evidence only')
    parser.add_argument('--console-sha',required=True)
    parser.add_argument('--request-sha',required=True)
    args=parser.parse_args(argv)
    require(sys.flags.isolated and os.getuid()==os.geteuid()==0 and
            Path(__file__).resolve(strict=True)==BASE/'browsing-pair-seal.py','NATIVE_INSTALLED_ROOT_REQUIRED')
    require(SHA.fullmatch(args.console_sha) and PIN.fullmatch(args.request_sha),'NATIVE_EXACT_PINS_REQUIRED')
    chain(BASE)
    request=BASE/('native-canonical-publication-'+args.console_sha+'.json')
    raw=private_read(request,0,args.request_sha,65536)
    p=native_request(raw,args.request_sha,args.console_sha)
    require(p['operators']['premerge-provision.py']==PROVISION,'NATIVE_PROVISION_PIN')
    def pinned_operators():
        return {name:read(BASE/name,0,1024**2) for name in NATIVE_OPERATORS}
    original=pinned_operators()
    require(all(digest(v)==p['operators'][n] for n,v in original.items()),'NATIVE_OPERATOR_PIN')
    # Execute only exact pinned bytes after every operator was checked.
    def load(name):
        ns={'__name__':'native_publication_'+name,'__file__':str(BASE/name)}
        exec(compile(original[name],str(BASE/name),'exec'),ns)
        return ns
    verify=load('browsing-pair-admission.py')
    derive=load('browsing-pair-canonical-derive.py')
    helper=load('premerge-provision.py')
    selector=load('release-store-selector.py')
    with (BASE/'broker.lock').open('rb') as broker,(BASE/'lock').open('rb') as deployment:
        for lock,name in ((broker,'broker.lock'),(deployment,'lock')):
            s=protected(BASE/name);opened=os.fstat(lock.fileno())
            require(stamp(s)==stamp(opened) and stat.S_IMODE(s.st_mode) in
                    ((0o600,) if name=='broker.lock' else (0o600,0o644)),'NATIVE_LOCK_CUSTODY')
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        def continuity():
            for lock,name in ((broker,'broker.lock'),(deployment,'lock')):
                require(stamp(os.fstat(lock.fileno()))==stamp(protected(BASE/name)),'NATIVE_LOCK_DRIFT')
            require(pinned_operators()==original and private_read(request,0,args.request_sha,65536)==raw,
                    'NATIVE_OPERATOR_OR_REQUEST_DRIFT')
            return helper['seal_snapshot'](deployment)
        before=continuity()
        try:
            result=native_publication(BASE,selector['store'](BASE),raw,args.request_sha,args.console_sha,0,
                verify,derive,continuity)
        finally:require(continuity()==before,'NATIVE_PRODUCTION_CONTINUITY')
    print(json.dumps(result,sort_keys=True))

def main():
    if sys.argv[1:2]==['publish-native-canonical']:
        return native_main(sys.argv[2:])
    p=argparse.ArgumentParser(description=__doc__)
    for name in ('console-sha','console-manifest-sha','browsing-sha','run-id','receipt-sha','inventory-sha','cleanup-sha','verifier-sha','selector-sha'):p.add_argument('--'+name,required=True)
    args=p.parse_args()
    require(sys.flags.isolated and os.getuid()==os.geteuid()==0,'SEAL_ADMIN_REQUIRED')
    require(all(SHA.fullmatch(x) for x in (args.console_sha,args.browsing_sha)) and RUN.fullmatch(args.run_id) and all(PIN.fullmatch(x) for x in (args.console_manifest_sha,args.receipt_sha,args.inventory_sha,args.cleanup_sha,args.verifier_sha,args.selector_sha)),'SEAL_EXACT_PINS_REQUIRED')
    chain(BASE)
    own=Path(__file__).absolute();chain(own.parent);protected(own)
    verifier=BASE/'browsing-pair-admission.py';selector=BASE/'release-store-selector.py';provision=BASE/'premerge-provision.py'
    for path,pin in ((verifier,args.verifier_sha),(selector,args.selector_sha),(provision,PROVISION)):
        require(digest(read(path,0,1024**2))==pin,'SEAL_OPERATOR_PIN')
    v=runpy.run_path(str(verifier),run_name='pair_seal_verifier')
    root=runpy.run_path(str(selector),run_name='pair_seal_store')['store'](BASE)
    helper=runpy.run_path(str(provision),run_name='pair_seal_continuity')
    console=root/args.console_sha;run=BASE/'premerge-evidence'/args.run_id
    chain(console);chain(run)
    for path in (BASE/'broker.lock',BASE/'lock'):protected(path)
    with (BASE/'broker.lock').open('rb') as lock,(BASE/'lock').open('rb') as deploy_lock:
        fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);fcntl.flock(deploy_lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        before=helper['seal_snapshot'](deploy_lock)
        try:
            store=BASE/'browsing-releases'
            evidence(run,args.browsing_sha,args.receipt_sha,args.inventory_sha,args.cleanup_sha,0,v)
            v['verify_tree'](console,args.console_sha,args.console_manifest_sha,0)
            ensure_dir(store,0)
            result=seal(console,args.console_sha,args.console_manifest_sha,run,args.browsing_sha,args.receipt_sha,args.inventory_sha,args.cleanup_sha,store,0,v)
        finally:require(helper['seal_snapshot'](deploy_lock)==before,'SEAL_PRODUCTION_CONTINUITY')
    print(json.dumps(dict(result,consoleSHA=args.console_sha,browsingSHA=args.browsing_sha,consoleManifestSha256=args.console_manifest_sha,productionChanged=False,policyChanged=False)))

if __name__=='__main__':main()
