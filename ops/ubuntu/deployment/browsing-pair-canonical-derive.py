"""Canonical identity derivation: pure review implementation, no publication.

Inputs are authenticated by the existing root binding and sealed inventory
verifier. This module performs no privileged I/O, policy change or activation.
The original signed-source manifests remain immutable.
"""
import hashlib,json,re,copy,os,stat,shutil
from pathlib import Path
SHA=re.compile('[a-f0-9]{40}')
PIN=re.compile('[a-f0-9]{64}')
C_FIELDS={'sourceCommit','files','buildFingerprint','lockfileSha256'}
B_FIELDS={'schemaVersion','sourceCommit','files','lockfiles','console','buildEvidence'}
def need(ok,reason):
    if not ok:raise ValueError(reason)
def h(raw):return hashlib.sha256(raw).hexdigest()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()+bytes([10])
def unique(items):
    result={}
    for k,v in items:
        need(k not in result,'DUPLICATE_KEY');result[k]=v
    return result
def decode(raw):
    need(type(raw) is bytes and 0<len(raw)<=32*1024*1024,'MANIFEST_SIZE')
    return json.loads(raw,object_pairs_hook=unique,parse_constant=lambda _:need(False,'NONFINITE'))
def sha(s):return type(s) is str and SHA.fullmatch(s) is not None
def pin(s):return type(s) is str and PIN.fullmatch(s) is not None
def commit(raw,expected):
    need(type(raw) is bytes and 0<len(raw)<=1024*1024 and sha(expected),'GIT_OBJECT_TYPE')
    need(hashlib.sha1(b'commit '+str(len(raw)).encode()+bytes([0])+raw).hexdigest()==expected,'GIT_OBJECT_HASH')
    need(bytes([10,10]) in raw,'GIT_OBJECT_HEADER')
    head=raw.split(bytes([10,10]),1)[0].splitlines()
    trees=[v[5:].decode('ascii') for v in head if v.startswith(b'tree ')]
    parents=[v[7:].decode('ascii') for v in head if v.startswith(b'parent ')]
    need(len(trees)==1 and sha(trees[0]) and all(sha(v) for v in parents),'GIT_OBJECT_SCHEMA')
    return trees[0],parents
def verify_binding(binding,signed_obj,canonical_obj):
    need(type(binding) is dict and binding.get('canon069') is True,'CANONICAL_GATE')
    s,c,t=binding['signedSourceSHA'],binding['canonicalSHA'],binding['tree']
    need(all(sha(x) for x in (s,c,t)) and s!=c,'CANONICAL_IDENTITY')
    st,_=commit(signed_obj,s);ct,parents=commit(canonical_obj,c)
    need(st==ct==t,'CANONICAL_TREE_MISMATCH')
    need(len(parents)==2 and parents==binding['parents'] and parents[1]==s,'CANONICAL_PARENT_MISMATCH')
    need(h(canonical_obj)==binding['canonicalObjectSha256'],'CANONICAL_OBJECT_PIN')
    need(type(binding.get('prNumber')) is int and binding['prNumber']>0,'CANONICAL_PR')
    return dict(signed=s,canonical=c,tree=t,parents=parents,pr=binding['prNumber'],signedObjectSha256=h(signed_obj),canonicalObjectSha256=h(canonical_obj))
def files(m):
    f=m.get('files')
    need(type(f) is dict and 0<len(f)<=50000,'PAYLOAD_SCHEMA')
    for n,v in f.items():
        need(type(n) is str and not n.startswith('/') and all(p not in ('','.','..') for p in n.split('/')) and n!='release.json','PAYLOAD_PATH')
        need(pin(v) or type(v) is str and v.startswith('link:') and len(v)>5,'PAYLOAD_DIGEST')
    return f
def derive(craw,braw,proof,console_binding,browsing_binding,*,lease,session,worker,lockfiles,console_build_source='signed'):
    need(type(proof) is dict and proof.get('status')=='BROWSING_PAIR_INVENTORY_PASS' and proof.get('activationEligible') is False,'SEALED_PROOF')
    c,b=decode(craw),decode(braw)
    need(type(c) is dict and set(c)==C_FIELDS and type(b) is dict and set(b)==B_FIELDS and type(b['schemaVersion']) is int and b['schemaVersion']==2,'MANIFEST_SCHEMA')
    need(console_build_source in ('signed','canonical'),'DERIVE_CONSOLE_BUILD_SOURCE')
    # The direct canonical build is already sealed from the independently
    # verified canonical Git tree. Its original manifest is that exact seal.
    need(c['sourceCommit']==console_binding[console_build_source]==proof['consoleSHA'] and b['sourceCommit']==browsing_binding['signed']==proof['browsingSHA'],'SIGNED_SOURCE_IDENTITY')
    need(h(craw)==proof['consoleManifestSha256'] and h(braw)==proof['browsingManifestSha256'],'ORIGINAL_MANIFEST_PIN')
    cf,bf=files(c),files(b)
    need(type(c['buildFingerprint']) is str and re.fullmatch('[a-f0-9]{16}',c['buildFingerprint']) and pin(c['lockfileSha256']) and cf['package-lock.json']==c['lockfileSha256'],'CONSOLE_LOCK')
    need(all(pin(cf.get(n)) for n in (lease,session)) and pin(bf.get(worker)),'REQUIRED_PAYLOAD')
    need(b['console']==dict(sourceCommit=c['sourceCommit'],manifestSha256=h(craw),leaseModuleSha256=cf[lease],sessionModuleSha256=cf[session]),'ORIGINAL_PAIR_BINDING')
    need(b['lockfiles']=={n:bf[n] for n in lockfiles} and all(pin(v) for v in b['lockfiles'].values()),'BROWSING_LOCK')
    # Legacy proofs omit workerSource. An explicit source is admitted only
    # for the Console-owned worker contract; no fallback to Browsing on drift.
    source=proof.get('workerSource','browsing')
    need('workerSource' not in proof or source=='console','DERIVE_WORKER_SOURCE')
    if source=='console':
        required=(worker,'playwright-worker/package.json','playwright-worker/package-lock.json',
                  'playwright-worker/node_modules/express/package.json',
                  'playwright-worker/node_modules/@playwright/test/package.json')
        need(all(pin(cf.get(n)) for n in required),'DERIVE_CONSOLE_WORKER_INCOMPLETE')
    selected=cf if source=='console' else bf
    need(proof['leaseModuleSha256']==cf[lease] and proof['workerSha256']==selected[worker],'SEALED_PAYLOAD_PIN')
    newc=copy.deepcopy(c);newc['sourceCommit']=console_binding['canonical'];newcr=craw if console_build_source=='canonical' else canonical(newc)
    newb=copy.deepcopy(b);newb['sourceCommit']=browsing_binding['canonical'];newb['console']['sourceCommit']=newc['sourceCommit'];newb['console']['manifestSha256']=h(newcr);newbr=canonical(newb)
    need({k:v for k,v in newc.items() if k!='sourceCommit'}=={k:v for k,v in c.items() if k!='sourceCommit'},'CONSOLE_PAYLOAD_DRIFT')
    need({k:v for k,v in newb.items() if k not in ('sourceCommit','console')}=={k:v for k,v in b.items() if k not in ('sourceCommit','console')},'BROWSING_PAYLOAD_DRIFT')
    need(newb['console']['leaseModuleSha256']==b['console']['leaseModuleSha256'] and newb['console']['sessionModuleSha256']==b['console']['sessionModuleSha256'],'PAIR_MODULE_DRIFT')
    receipt=dict(schemaVersion=1,kind='canonical-pair-derivation',console=console_binding,browsing=browsing_binding,originalConsoleManifestSha256=h(craw),originalBrowsingManifestSha256=h(braw),consoleManifestSha256=h(newcr),browsingManifestSha256=h(newbr),consolePayloadSha256=h(canonical(cf)),browsingPayloadSha256=h(canonical(bf)),buildFingerprint=c['buildFingerprint'],recompiled=False,activationEligible=False,productionChanged=False)
    if source=='console':receipt.update(workerSource=source,workerSha256=proof['workerSha256'])
    if console_build_source=='canonical':
        receipt.update(schemaVersion=2,consoleBuildSource='canonical')
        need(newcr==craw and receipt['originalConsoleManifestSha256']==receipt['consoleManifestSha256'],'DERIVE_NATIVE_CONSOLE_DRIFT')
    return newcr,newbr,receipt

def modes(root):
    result={}
    for path in [root,*root.rglob('*')]:
        st=path.lstat();n='.' if path==root else path.relative_to(root).as_posix()
        need(stat.S_ISDIR(st.st_mode) or stat.S_ISREG(st.st_mode) or stat.S_ISLNK(st.st_mode),'DERIVE_SPECIAL_MEMBER')
        result[n]=(stat.S_IFMT(st.st_mode),stat.S_IMODE(st.st_mode))
    return result
def fsync_dir(path):
    fd=os.open(path,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)
def new_file(path,data,mode):
    with os.fdopen(os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode),'wb') as f:
        os.fchmod(f.fileno(),mode);f.write(data);f.flush();os.fsync(f.fileno())
    fsync_dir(path.parent)
def _stage(console,browsing,stage,*,binding_raw,binding_pin,seal_raw,seal_pin,objects,verify,uid):
    # Internal staging function. The production caller must already hold
    # the existing broker/deployment locks and authenticate root receipt
    # custody. Never select a release, replace a manifest or alter a policy.
    console,browsing,stage=map(Path,(console,browsing,stage))
    need(os.getuid()==os.geteuid()==uid and all(x.is_absolute() and x.resolve(strict=True)==x for x in (console,browsing,stage)),'DERIVE_STAGE_CUSTODY')
    st=stage.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o700 and not any(stage.iterdir()),'DERIVE_STAGE_NOT_PRIVATE')
    need(not any(a==b or a in b.parents or b in a.parents for a,b in ((console,stage),(browsing,stage),(console,browsing))),'DERIVE_STAGE_OVERLAP')
    need(pin(binding_pin) and pin(seal_pin) and h(binding_raw)==binding_pin and h(seal_raw)==seal_pin,'DERIVE_RECEIPT_PIN')
    binding,seal=decode(binding_raw),decode(seal_raw)
    need(binding.get('canonicalPublished') is True and binding.get('productionContinuityVerified') is True and binding.get('activationEligible') is False and binding.get('rootAdmission') is False,'DERIVE_ROOT_BINDING_BOUNDARY')
    need(all(binding.get('checks',{}).get(k)=='PASS' for k in ('canonical_exact_tree_and_ancestry','sealed_pair_and_bridge')),'DERIVE_ROOT_BINDING_CHECKS')
    need(seal.get('productionContinuityVerified') is True and seal.get('activationEligible') is False and seal.get('rootAdmission') is False,'DERIVE_SEAL_BOUNDARY')
    evidence=seal['pairEvidence'];proof=evidence['pair']
    need(evidence.get('status')=='M3_P0_PAIRED_EVIDENCE_SEAL_PASS' and binding['pair']==proof and binding['console']==seal['console']==proof['consoleSHA'] and binding['browsing']==seal['browsing']==proof['browsingSHA'],'DERIVE_PAIR_RECEIPT')
    need(str(console)==evidence['consoleEvidencePath'] and str(browsing)==evidence['browsingEvidencePath'],'DERIVE_SEAL_PATH')
    need(type(objects) is dict and set(objects)=={'console','browsing'},'DERIVE_GIT_OBJECT_SET')
    c,b=(verify_binding(binding['canonicalBinding'][n],objects[n]['signed'],objects[n]['canonical']) for n in ('console','browsing'))
    source=proof.get('workerSource','browsing')
    need('workerSource' not in proof or source=='console','DERIVE_WORKER_SOURCE')
    checked=verify['verify_pair'](console,browsing,c['signed'],b['signed'],proof['consoleManifestSha256'],proof['browsingManifestSha256'],uid,worker_source=source)
    need(checked==proof,'DERIVE_SOURCE_PAIR')
    cr=verify['read'](console/'release.json',uid,32*1024*1024);br=verify['read'](browsing/'release.json',uid,32*1024*1024)
    cr2,br2,receipt=derive(cr,br,proof,c,b,lease=verify['LOCK'],session=verify['SESSION'],worker=verify['WORKER'],lockfiles=verify['LOCKFILES'])
    cm,bm=modes(console),modes(browsing)
    cs=stage/'console';bs=stage/'browsing';cs.mkdir(mode=0o700);bs.mkdir(mode=0o700)
    cs.chmod(0o700);bs.chmod(0o700)
    cnew=cs/c['canonical'];bnew=bs/b['canonical']
    for old,new,contents in ((console,cnew,cr2),(browsing,bnew,br2)):
        shutil.copytree(old,new,symlinks=True)
        # Only the newly created copy changes. No original manifest rewrite.
        mode=stat.S_IMODE((new/'release.json').lstat().st_mode)
        (new/'release.json').unlink();new_file(new/'release.json',contents,mode)
        for path in sorted((p for p in new.rglob('*') if not p.is_symlink()),key=lambda p:len(p.parts),reverse=True):
            if path.is_dir():fsync_dir(path)
            else:
                fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
                try:os.fsync(fd)
                finally:os.close(fd)
        fsync_dir(new);fsync_dir(new.parent)
    got=verify['verify_pair'](cnew,bnew,c['canonical'],b['canonical'],receipt['consoleManifestSha256'],receipt['browsingManifestSha256'],uid,worker_source=source)
    need(got.get('workerSource')==proof.get('workerSource'),'DERIVE_NEW_WORKER_SOURCE')
    need(got['status']=='BROWSING_PAIR_INVENTORY_PASS' and got['activationEligible'] is False and got['leaseModuleSha256']==proof['leaseModuleSha256'] and got['workerSha256']==proof['workerSha256'],'DERIVE_NEW_PAIR')
    need(modes(cnew)==cm==modes(console) and modes(bnew)==bm==modes(browsing),'DERIVE_MODE_DRIFT')
    need(verify['verify_pair'](console,browsing,c['signed'],b['signed'],proof['consoleManifestSha256'],proof['browsingManifestSha256'],uid,worker_source=source)==proof,'DERIVE_SOURCE_CHANGED')
    receipt.update(rootCanonicalBindingSha256=binding_pin,pairedSealReceiptSha256=seal_pin)
    raw_receipt=canonical(receipt)
    new_file(stage/'canonical-derivation.json',raw_receipt,0o600);fsync_dir(stage)
    return dict(status='CANONICAL_PAIR_PRIVATE_STAGE_PASS',consolePath=str(cnew),browsingPath=str(bnew),receiptPath=str(stage/'canonical-derivation.json'),receiptSha256=h(raw_receipt),pair=got,activationEligible=False,productionChanged=False)

def _native_stage(console,browsing,stage,*,binding_raw,binding_pin,seal_raw,seal_pin,objects,verify,uid):
    """Private stage for an already-canonical Console and signed Browsing.
    The caller authenticates root evidence, Git signatures and both locks.
    No owner policy, activation authority or original manifest is changed.
    """
    console,browsing,stage=map(Path,(console,browsing,stage))
    need(os.getuid()==os.geteuid()==uid and all(p.is_absolute() and p.resolve(strict=True)==p for p in (console,browsing,stage)),
         'NATIVE_STAGE_CUSTODY')
    st=stage.lstat()
    need(stat.S_ISDIR(st.st_mode) and st.st_uid==uid and stat.S_IMODE(st.st_mode)==0o700 and not any(stage.iterdir()),'NATIVE_STAGE_NOT_PRIVATE')
    need(not any(a==b or a in b.parents or b in a.parents for a,b in ((console,stage),(browsing,stage),(console,browsing))), 'NATIVE_STAGE_OVERLAP')
    need(pin(binding_pin) and pin(seal_pin) and h(binding_raw)==binding_pin and h(seal_raw)==seal_pin,'NATIVE_EVIDENCE_PIN')
    binding,seal=decode(binding_raw),decode(seal_raw)
    need(type(binding) is dict and set(binding)=={'schemaVersion','kind','consoleBuildSource','canonicalBinding','pairedSealReceiptSha256',
         'productionChanged','activationEligible'} and type(binding['schemaVersion']) is int and binding['schemaVersion']==2
         and binding['kind']=='native-canonical-pair-binding' and binding['consoleBuildSource']=='canonical'
         and binding['pairedSealReceiptSha256']==seal_pin and binding['productionChanged'] is False and binding['activationEligible'] is False,
         'NATIVE_BINDING_SCHEMA')
    need(type(seal) is dict and set(seal)=={'schemaVersion','kind','pair','consolePath','browsingPath','productionChanged','activationEligible'}
         and type(seal['schemaVersion']) is int and seal['schemaVersion']==1 and seal['kind']=='native-console-signed-browsing-seal'
         and seal['productionChanged'] is False and seal['activationEligible'] is False
         and seal['consolePath']==str(console) and seal['browsingPath']==str(browsing),'NATIVE_SEAL_SCHEMA')
    need(type(objects) is dict and set(objects)=={'console','browsing'} and type(binding['canonicalBinding']) is dict
         and set(binding['canonicalBinding'])=={'console','browsing'},'NATIVE_GIT_BINDING_SET')
    c,b=(verify_binding(binding['canonicalBinding'][n],objects[n]['signed'],objects[n]['canonical']) for n in ('console','browsing'))
    proof=seal['pair']
    need(console.name==c['canonical'] and browsing.name==b['signed'] and proof.get('workerSource')=='console','NATIVE_SOURCE_IDENTITY')
    cr=verify['read'](console/'release.json',uid,32*1024*1024)
    br=verify['read'](browsing/'release.json',uid,32*1024*1024)
    checked=verify['verify_pair'](console,browsing,c['canonical'],b['signed'],h(cr),h(br),uid,worker_source='console')
    need(checked==proof,'NATIVE_SOURCE_PAIR')
    cr2,br2,receipt=derive(cr,br,proof,c,b,lease=verify['LOCK'],session=verify['SESSION'],worker=verify['WORKER'],
         lockfiles=verify['LOCKFILES'],console_build_source='canonical')
    need(cr2==cr,'NATIVE_CONSOLE_BYTES')
    original_modes=modes(browsing);target=stage/b['canonical']
    shutil.copytree(browsing,target,symlinks=True)
    mode=stat.S_IMODE((target/'release.json').lstat().st_mode)
    (target/'release.json').unlink();new_file(target/'release.json',br2,mode)
    for path in sorted((p for p in target.rglob('*') if not p.is_symlink()),key=lambda p:len(p.parts),reverse=True):
        if path.is_dir():fsync_dir(path)
        else:
            fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
            try:os.fsync(fd)
            finally:os.close(fd)
    fsync_dir(target);fsync_dir(stage)
    newproof=verify['verify_pair'](console,target,c['canonical'],b['canonical'],h(cr),h(br2),uid,worker_source='console')
    need(modes(target)==original_modes==modes(browsing)
         and newproof['workerSha256']==proof['workerSha256'] and newproof['leaseModuleSha256']==proof['leaseModuleSha256'],'NATIVE_STAGED_PAYLOAD')
    need(verify['verify_pair'](console,browsing,c['canonical'],b['signed'],h(cr),h(br),uid,worker_source='console')==proof,'NATIVE_SOURCE_DRIFT')
    receipt.update(rootCanonicalBindingSha256=binding_pin,pairedSealReceiptSha256=seal_pin)
    raw=canonical(receipt);new_file(stage/'canonical-derivation.json',raw,0o600)
    return dict(status='NATIVE_CANONICAL_PAIR_STAGE_PASS',consolePath=str(console),browsingPath=str(target),
        receiptPath=str(stage/'canonical-derivation.json'),receiptSha256=h(raw),pair=newproof,productionChanged=False,activationEligible=False)

def _publish_native(console,browsing,stage,store,*,receipt_pin,binding_pin,seal_pin,verify,uid,continuity):
    """Internal immutable publication with a durable private receipt.
    Existing controller must hold broker/deployment locks. No policy writes.
    A retry accepts only an identical, fully verified published artifact.
    """
    import ctypes
    console,browsing,stage,store=map(Path,(console,browsing,stage,store))
    need(os.getuid()==os.geteuid()==uid and all(p.is_absolute() and p.resolve(strict=True)==p for p in (console,browsing,stage,store)),
         'NATIVE_PUBLISH_CUSTODY')
    for directory in (stage,store,browsing.parent):
        st=directory.lstat()
        need(stat.S_ISDIR(st.st_mode) and st.st_uid==uid and not st.st_mode&0o022,'NATIVE_PUBLISH_DIRECTORY')
    need(stat.S_IMODE(stage.stat().st_mode)==0o700 and not(stage==store or stage in store.parents or store in stage.parents)
         and callable(continuity),'NATIVE_PUBLISH_STAGE')
    baseline=continuity()
    need(type(baseline) is dict and bool(baseline),'NATIVE_CONTINUITY_REQUIRED')
    raw=verify['read'](stage/'canonical-derivation.json',uid,65536)
    need(all(pin(p) for p in (receipt_pin,binding_pin,seal_pin)) and h(raw)==receipt_pin,'NATIVE_PUBLISH_RECEIPT_PIN')
    r=decode(raw)
    need(type(r) is dict and r.get('schemaVersion')==2 and r.get('consoleBuildSource')=='canonical'
         and r.get('kind')=='canonical-pair-derivation' and r['originalConsoleManifestSha256']==r['consoleManifestSha256']
         and r['rootCanonicalBindingSha256']==binding_pin and r['pairedSealReceiptSha256']==seal_pin
         and r['workerSource']=='console' and r['activationEligible'] is False and r['productionChanged'] is False
         and r['recompiled'] is False,'NATIVE_PUBLISH_RECEIPT')
    c,b,z=r['console']['canonical'],r['browsing']['signed'],r['browsing']['canonical']
    need(all(sha(x) for x in (c,b,z)) and b!=z and console.name==c and browsing==store/c/b,'NATIVE_PUBLISH_PATH')
    cp,bp,zp=r['consoleManifestSha256'],r['originalBrowsingManifestSha256'],r['browsingManifestSha256']
    old=verify['verify_pair'](console,browsing,c,b,cp,bp,uid,worker_source='console')
    def checked(target):
        q=verify['verify_pair'](console,target,c,z,cp,zp,uid,worker_source='console')
        need(q['workerSha256']==old['workerSha256']==r['workerSha256'] and q['leaseModuleSha256']==old['leaseModuleSha256'],'NATIVE_PUBLISH_WORKER')
        cm=verify['verify_tree'](console,c,cp,uid);bm=verify['verify_tree'](target,z,zp,uid)
        need(h(canonical(cm['files']))==r['consolePayloadSha256'] and
             h(canonical(bm['files']))==r['browsingPayloadSha256'],'NATIVE_PUBLISH_PAYLOAD')
        need(modes(target)==modes(browsing),'NATIVE_PUBLISH_MODES')
        return q
    src=stage/z;dst=store/c/z
    exists=os.path.lexists(dst)
    if exists:
        q=checked(dst)
        if os.path.lexists(src):need(checked(src)==q,'NATIVE_PUBLISH_STAGE_DRIFT')
    else:
        q=checked(src)
        need(continuity()==baseline and verify['read'](stage/'canonical-derivation.json',uid,65536)==raw,'NATIVE_PUBLISH_PRECOMMIT')
        fd=os.open(stage,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:
            parent=os.open(browsing.parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
            try:
                fn=ctypes.CDLL(None,use_errno=True).renameat2
                fn.argtypes=(ctypes.c_int,ctypes.c_char_p,ctypes.c_int,ctypes.c_char_p,ctypes.c_uint)
                fn.restype=ctypes.c_int
                if fn(fd,os.fsencode(z),parent,os.fsencode(z),1):
                    err=ctypes.get_errno();raise OSError(err,os.strerror(err))
                os.fsync(parent);os.fsync(fd)
            finally:os.close(parent)
        finally:os.close(fd)
        need(checked(dst)==q,'NATIVE_PUBLISH_POST')
    # Reused destination may be a crash after rename but before directory sync.
    fsync_dir(browsing.parent);fsync_dir(stage)
    need(verify['verify_pair'](console,browsing,c,b,cp,bp,uid,worker_source='console')==old
         and verify['read'](stage/'canonical-derivation.json',uid,65536)==raw
         and continuity()==baseline,'NATIVE_PUBLISH_CONTINUITY')
    return dict(status='NATIVE_CANONICAL_PAIR_PUBLICATION_PASS',reused=exists,pair=q,
         consolePath=str(console),browsingPath=str(dst),receiptSha256=receipt_pin,
         productionChanged=False,policyChanged=False,activationEligible=False)

def stage_pair(console,browsing,stage,**kwargs):
    # Root-only, under the fixed private evidence hierarchy; publication to
    # the live release store is intentionally not implemented here.
    root=Path('/opt/console-mcp-deploy')
    s=Path(stage)
    need(os.getuid()==os.geteuid()==0 and s.parent==root and s.name.startswith('safed-canonical-derivation-'),'DERIVE_ROOT_ONLY_STAGE')
    for p in (root,Path(console),Path(browsing),s):
        need(p.is_absolute() and p.resolve(strict=True)==p and (p==root or root in p.parents),'DERIVE_ROOT_PATH')
        for ancestor in (*p.parents,p):
            st=ancestor.lstat();need(stat.S_ISDIR(st.st_mode) and st.st_uid==0 and not st.st_mode&0o022,'DERIVE_ROOT_CHAIN')
    return _stage(console,browsing,stage,uid=0,**kwargs)
