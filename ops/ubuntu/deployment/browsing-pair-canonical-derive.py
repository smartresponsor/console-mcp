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
def derive(craw,braw,proof,console_binding,browsing_binding,*,lease,session,worker,lockfiles):
    need(type(proof) is dict and proof.get('status')=='BROWSING_PAIR_INVENTORY_PASS' and proof.get('activationEligible') is False,'SEALED_PROOF')
    c,b=decode(craw),decode(braw)
    need(type(c) is dict and set(c)==C_FIELDS and type(b) is dict and set(b)==B_FIELDS and type(b['schemaVersion']) is int and b['schemaVersion']==2,'MANIFEST_SCHEMA')
    need(c['sourceCommit']==console_binding['signed']==proof['consoleSHA'] and b['sourceCommit']==browsing_binding['signed']==proof['browsingSHA'],'SIGNED_SOURCE_IDENTITY')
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
    newc=copy.deepcopy(c);newc['sourceCommit']=console_binding['canonical'];newcr=canonical(newc)
    newb=copy.deepcopy(b);newb['sourceCommit']=browsing_binding['canonical'];newb['console']['sourceCommit']=newc['sourceCommit'];newb['console']['manifestSha256']=h(newcr);newbr=canonical(newb)
    need({k:v for k,v in newc.items() if k!='sourceCommit'}=={k:v for k,v in c.items() if k!='sourceCommit'},'CONSOLE_PAYLOAD_DRIFT')
    need({k:v for k,v in newb.items() if k not in ('sourceCommit','console')}=={k:v for k,v in b.items() if k not in ('sourceCommit','console')},'BROWSING_PAYLOAD_DRIFT')
    need(newb['console']['leaseModuleSha256']==b['console']['leaseModuleSha256'] and newb['console']['sessionModuleSha256']==b['console']['sessionModuleSha256'],'PAIR_MODULE_DRIFT')
    receipt=dict(schemaVersion=1,kind='canonical-pair-derivation',console=console_binding,browsing=browsing_binding,originalConsoleManifestSha256=h(craw),originalBrowsingManifestSha256=h(braw),consoleManifestSha256=h(newcr),browsingManifestSha256=h(newbr),consolePayloadSha256=h(canonical(cf)),browsingPayloadSha256=h(canonical(bf)),buildFingerprint=c['buildFingerprint'],recompiled=False,activationEligible=False,productionChanged=False)
    if source=='console':receipt.update(workerSource=source,workerSha256=proof['workerSha256'])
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
