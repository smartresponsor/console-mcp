#!/usr/bin/env python3
"""Exact separately approved activation admission and owner CAS; no activation dispatch."""
import argparse,fcntl,hashlib,json,os,stat,subprocess,sys,time,uuid,runpy
from pathlib import Path
B=Path('/opt/console-mcp-deploy')
C='0d5f07fe6dafededa62af1907abd0986f1193b73'
Z='e31246b4b6c60c04d34d5a4b711fb830d800fb97'
CP='f32362e72de758192800c69b1b0fe42e8570d251e6e7589a921c2a30e3ff5cdd'
DP='2582d9bbbbf45bf9c193cc8d64e6e2ff2a3ec36df275c2543c3beb225a92caf7'
G='5258ae61987927bd2dd4c8333fd3cb2bd40f606c9f704d4abd5e2e26e324f463'
OWNER='safed-owner-m8-d5b4cdad'
TX='1e1b31ec6d2f452ba120766d45197dbe'
PROVISION='82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc'
OLD_BROKER='e00089d96cc7f7c69260dba9f5ae3718c6baa71a0189f4b30868b6f2b49ad08e'
OLD={'release-broker.py':'59f25a55acf215819bfb3c2fdae5061f94ffaf75','release-policy-cas.py':'9f6ce6c5575f00654a4c2fb72e3d438eec5ed84b','release-owner-provision.py':'349e1027c097f095b49a6920d113dba8b921a3e0'}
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

GEN='b044f4114cf6cf5efd54b0253b8729a4467ea1d2e7122bb4d097691c43fe00bf'
TX='67b8b9a2c3854ebdb590860b582fd46c'
OWNER='safed-owner-m8-0d5f07fe'
CHECKPOINT='20261210T050059Z-259edd7c5c3e4d75a9824d09ead01cb6'
REG='b675901cb17d48a4d5b54e14bc869194ea9f037ac6a045f7f31e9da5bbc288be'
JOURNAL='aeb5a199337fabaec907f31f949f072307fba15410a05f5c11e1633b983acf3e'
BINDING='dca30ae2ff4500c57d4de8ea9ed87f660e85224778e11f59670ba1bf09d57a76'
FAILED='525b40b1cbf9cedd87f9390b6ba5650159bbda7da4e9c8afd099dd6a965689dd'
def main():
    p=argparse.ArgumentParser();p.add_argument('--authorize-activate',action='store_true');a=p.parse_args()
    need(a.authorize_activate and os.getuid()==os.geteuid()==0 and sys.flags.isolated,'ACTIVATION_EXPLICIT_ROOT')
    raws={n:read(B/n,1024**2) for n in NEW}
    need(all(blob(raws[n])==pin for n,pin in NEW.items()),'ACTIVATION_OWNER_OPERATORS')
    prov=load('release-owner-provision.py',raws['release-owner-provision.py'])
    broker=prov.load_verified('release-broker.py',raws['release-broker.py'])
    cas=prov.load_verified('release-policy-cas.py',raws['release-policy-cas.py'])
    def policy():
        cfg=broker.policy()
        need(cfg.generation==GEN and cfg['enabledOperations']==['validate'] and cfg['authorizedSha']==C and cfg['authorizedTransactionId']==TX and cfg['authorizationLease']['owner']==OWNER,'ACTIVATION_POLICY_SCOPE')
        need(cfg['authorizationLease']['expiresAt']-time.time()>120,'ACTIVATION_LEASE_TOO_SHORT')
        return cfg
    def lock_pair():
        import contextlib
        stack=contextlib.ExitStack()
        try:
            for n in ('broker.lock','lock'):
                f=stack.enter_context(protect(B/n).open('rb'));prov.no_acl(f.fileno())
                fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
                st=os.fstat(f.fileno());q=(B/n).lstat()
                need((st.st_dev,st.st_ino)==(q.st_dev,q.st_ino),'ACTIVATION_LOCK_IDENTITY')
            return stack
        except BaseException:stack.close();raise
    def basis():
        cfg=policy()
        need(h(read(B/'registry.json'))==REG and h(read(B/'transaction.json'))==JOURNAL,'ACTIVATION_PROTECTED_STATE')
        need(h(read(B/'broker-transactions'/'adedb95fe9b0424a9731e3ce9e4a05b6.json'))==FAILED,'ACTIVATION_HISTORICAL_RECEIPT')
        snapshot=broker.read_transaction(TX);need(snapshot.get('ok') is True,'ACTIVATION_TRANSACTION_READ')
        t=snapshot['transaction']
        need(t['state']=='validated' and t['sha']==C and t['operation']=='validate' and t['phaseAuthority']==broker.leased_phase_authority(cfg,'validate',C),'ACTIVATION_VALIDATED_TRANSACTION')
        need(all(t['evidence'][phase]['ok'] is True and t['evidence'][phase]['authorizationReviewRequired'] is False for phase in ('prepare','validate')),'ACTIVATION_PHASE_EVIDENCE')
        d=t['deploymentBinding'];b=d['pairedJournalBinding'];reg=json.loads(read(B/'registry.json'))
        need(d['registrySha256']==REG and d['operatorHashes']==reg['operatorHashes'] and b['checkpoint']==CHECKPOINT and h(canon(b))==BINDING,'ACTIVATION_BINDING')
        need(broker._prepare_completion_observation(t)==t['prepareCompletion'],'ACTIVATION_COMPLETION_DRIFT')
        def module(n):
            raw=read(B/n,1024**2);need(h(raw)==reg['operatorHashes'][n],'ACTIVATION_OPERATOR:'+n)
            return vars(load(n,raw))
        for n,pin in reg['operatorHashes'].items():need(h(read(B/n,1024**2))==pin,'ACTIVATION_OPERATOR:'+n)
        prep=module('prepare.py');deploy=module('deploy.py');gates=module('gates.py')
        admission=module('browsing-pair-activation-admission.py')
        sandbox=prep['admit_sandbox'](reg,deploy,gates)
        rollback=gates['sandbox_record']('rollback')
        g=CHECKPOINT.rsplit('-',1)[-1]
        deriv=read(B/('canonical-derivation-'+g+'.json'),65536)
        need(h(deriv)==DP,'ACTIVATION_DERIVATION')
        proof=admission['decode_derivation'](deriv)
        ap=b['maintenanceBootstrap']['activationApprovalSha256']
        need(h(read(B/('maintenance-admission-'+g+'.json'),65536))==ap,'ACTIVATION_MAINTENANCE_APPROVAL')
        static=dict(candidate=C,signedConsoleSHA='5f09e3c06f505eff5e5c61c3320ca23160ea406b',canonicalSHA=C,browsingSHA=Z,signedBrowsingSHA='9e04c9eded740f5ba69acce248532be27d2109a5',browsingCanonicalSHA=Z,checkpoint=CHECKPOINT,registrySha256=REG,bindingSha256=BINDING,controllerInventorySha256=h(canon(reg['operatorHashes'])),canonicalBindingSha256=DP,maintenanceApprovalSha256=ap,candidateSandboxSha256=h(canon(sandbox)),rollbackSandboxSha256=sandbox['rollbackProofSha256'])
        need(proof['console']['signed']==static['signedConsoleSHA'] and proof['browsing']['signed']==static['signedBrowsingSHA'] and h(canon(rollback))==static['rollbackSandboxSha256'],'ACTIVATION_PROOF_IDENTITY')
        expiry=min(cfg['authorizationLease']['expiresAt'],sandbox['at']+599,rollback['at']+599)
        return static,expiry,h(canon(t))
    with lock_pair():
        static,expiry,txpin=basis()
        need(expiry-time.time()>120,'ACTIVATION_SANDBOX_WINDOW_TOO_SHORT')
        print(json.dumps(dict(status='PAIRED_ACTIVATION_BASIS_PASS',basis=static,transactionSha256=txpin,latestExpiry=expiry),sort_keys=True),flush=True)
    print('Activation switches Console and Browsing with bounded maintenance restart; historical replay remains denied. External delivery is not guaranteed. This step grants authority only; no activation dispatch.',flush=True)
    with os.fdopen(os.open('/dev/tty',os.O_RDWR|os.O_NOCTTY),'r+b',buffering=0) as tty:
        tty.write(b'Type YES to authorize this exact paired activation: ')
        need(tty.readline().strip()==b'YES','ACTIVATION_NOT_APPROVED')
    with lock_pair():
        need(basis()==(static,expiry,txpin),'ACTIVATION_REVIEW_DRIFT')
        now=time.time();expires=min(now+900,expiry)
        need(expires-now>120,'ACTIVATION_TICKET_TOO_SHORT')
        ticket=dict(static,schemaVersion=1,kind='owner-paired-activation-admission',issuedAt=now,expiresAt=expires)
        raw=canon(ticket);tp=h(raw)
        name='activation-admission-'+CHECKPOINT.rsplit('-',1)[-1]+'.json'
        need(not os.path.lexists(B/name),'ACTIVATION_EXISTING_TICKET_REVIEW_REQUIRED')
        write(B/name,raw);print('PAIRED_ACTIVATION_TICKET_PASS',tp,expires,flush=True)
    cmd=['/usr/bin/python3','-I','-B',str(B/'release-owner-provision.py')]
    args=['--generation',GEN,'--owner',OWNER,'--transaction',TX,'--broker-sha256',h(raws['release-broker.py']),'--cas-sha256',h(raws['release-policy-cas.py'])]
    w=json.loads(subprocess.check_output(cmd+['inspect-activate']+args))
    need(w['mutationPerformed'] is False and w['witness']['activationAdmissionSha256']==tp and w['witness']['activationAdmissionExpiresAt']==expires and w['witness']['transactionSha256']==txpin,'ACTIVATION_INSPECT_DRIFT')
    print('PAIRED_ACTIVATION_WITNESS_PASS',w['witnessSha256'],flush=True)
    result=json.loads(subprocess.check_output(cmd+['apply-activate']+args+['--witness-sha256',w['witnessSha256'],'--activation-admission-sha256',tp,'--activation-expires-at',str(expires)]))
    cfg=broker.policy()
    need(result['activationAuthorized'] is True and result['mutationPerformed'] is True and cfg['enabledOperations']==['activate'] and cfg['authorizedTransactionId']==TX and cfg['activationAdmissionSha256']==tp,'ACTIVATION_CAS_SCOPE')
    print(json.dumps(dict(status='PAIRED_ACTIVATION_AUTHORITY_PASS',receipt=result,transactionId=TX,activationDispatched=False),sort_keys=True),flush=True)
if __name__=='__main__':main()
