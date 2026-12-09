#!/usr/bin/env python3
"""Retire the exact expired terminal owner using the sealed canonical operators.
No activation, no new lease, no service restart, no historical receipt rewrites."""
import argparse,fcntl,hashlib,json,os,stat,subprocess,sys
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
def main():
    p=argparse.ArgumentParser();p.add_argument('--retire',action='store_true');p.add_argument('--inspect',action='store_true');a=p.parse_args()
    need(sys.flags.isolated and os.getuid()==os.geteuid()==0 and a.retire!=a.inspect,'OWNER_EXPLICIT_ROOT_MODE')
    protect(B,True)
    # The actual release store used in the completed seal receipt.
    release=B/'releases'/C
    raw=read(release/'release.json');need(h(raw)==CP,'OWNER_CONSOLE_MANIFEST_PIN')
    manifest=json.loads(raw)
    need(manifest['sourceCommit']==C and manifest['buildFingerprint']=='7c15074779270ad5','OWNER_CONSOLE_IDENTITY')
    deriv=read(B/('safed-canonical-derivation-native-'+C+'-'+Z)/'canonical-derivation.json',65536)
    need(h(deriv)==DP,'OWNER_PAIR_RECEIPT_PIN')
    pair=json.loads(deriv)
    need(pair['console']['canonical']==C and pair['browsing']['canonical']==Z and pair['activationEligible'] is False,'OWNER_PAIR_IDENTITY')
    new={}
    for n,pin in NEW.items():
        rel='ops/ubuntu/deployment/'+n;v=read(release/rel,1024**2)
        need(blob(v)==pin and h(v)==manifest['files'][rel],'OWNER_SEALED_OPERATOR_PIN:'+n);new[n]=v
    observer_raw=read(B/'premerge-provision.py',1024**2)
    need(h(observer_raw)==PROVISION,'OWNER_OBSERVER_PIN')
    provision=load('release-owner-provision.py',new['release-owner-provision.py'])
    broker=provision.load_verified('release-broker.py',new['release-broker.py'])
    cas=provision.load_verified('release-policy-cas.py',new['release-policy-cas.py'])
    obs=provision.load_verified('premerge-provision.py',observer_raw)
    def exact_witness(g,o,t,held):
        return broker.terminal_owner_handoff_witness(g,o,t,obs.seal_snapshot,held)
    # Read-only witness first: no installed operator or policy changes on a
    # failed terminal witness. Uses exact sealed code and historical journal.
    inspected=provision.inspect_witness(cas,exact_witness,G,OWNER,TX,terminal=True)
    w=inspected['witness'];wp=inspected['witnessSha256']
    need(w['terminalGuardedRollback']['bridgeSHA']=='32e5c4c8e714c970a0d68f400171f4a37dc36aae' and w['activationEligible'] is False,'OWNER_TERMINAL_WITNESS_IDENTITY')
    print(json.dumps(dict(status='TERMINAL_OWNER_RETIREMENT_WITNESS_PASS',witnessSha256=wp,receiptInventorySha256=w['receiptInventorySha256'],unresolvedReceiptCount=w['unresolvedReceiptCount'],mutationPerformed=False),sort_keys=True),flush=True)
    if a.retire:
        with protect(B/'broker.lock').open('rb') as bl,protect(B/'lock').open('rb') as dl:
            for f,n in ((bl,'broker.lock'),(dl,'lock')):
                st=os.fstat(f.fileno());actual=(B/n).lstat()
                need((st.st_dev,st.st_ino)==(actual.st_dev,actual.st_ino),'OWNER_LOCK_INODE')
                provision.no_acl(f.fileno())
                try:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError as e:raise RuntimeError('OWNER_LOCK_BUSY:'+n) from e
            before=obs.terminal_continuity(bl.fileno(),dl.fileno())
            need(exact_witness(G,OWNER,TX,dl)==w,'OWNER_PREINSTALL_WITNESS_DRIFT')
            registry=json.loads(read(B/'registry.json'))
            installed={}
            for n,v in new.items():
                old=read(B/n,1024**2);installed[n]=old
                need(old==v or blob(old)==OLD[n],'OWNER_HISTORICAL_OPERATOR_DRIFT:'+n+':'+h(old))
                if old!=v:
                    need(n not in registry['operatorHashes'],'OWNER_PREDECESSOR_OPERATOR_PINNED:'+n)
                    if n=='release-broker.py':need(h(old)==OLD_BROKER,'OWNER_OLD_BROKER_DRIFT')
                fd=os.open(B/n,os.O_RDONLY|os.O_NOFOLLOW)
                try:provision.no_acl(fd)
                finally:os.close(fd)
            backup=B/('native-owner-operator-backup-'+C)
            if not os.path.lexists(backup):backup.mkdir(mode=0o700);sync(B)
            protect(backup,True);need(stat.S_IMODE(backup.stat().st_mode)==0o700,'OWNER_BACKUP_MODE')
            for n,old in installed.items():
                if old==new[n]:continue
                q=backup/n
                if os.path.lexists(q):need(read(q)==old,'OWNER_BACKUP_DRIFT:'+n)
                else:write(q,old)
            for n,old in installed.items():
                if old==new[n]:continue
                need(read(B/n)==old,'OWNER_PREINSTALL_MEMBER_DRIFT')
                st=(B/n).lstat();tmp=B/('.native-owner-'+C+'-'+n)
                write(tmp,new[n],stat.S_IMODE(st.st_mode));os.chown(tmp,0,st.st_gid)
                os.replace(tmp,B/n);sync(B)
            need(all(read(B/n)==v for n,v in new.items()),'OWNER_INSTALLED_OPERATOR_PIN')
            after=obs.terminal_continuity(bl.fileno(),dl.fileno())
            # The installed broker bytes are intentionally updated, but
            # the production process, policy, registry and replay hold are not.
            need({k:v for k,v in before.items() if k!='brokerSha256'}=={k:v for k,v in after.items() if k!='brokerSha256'},'OWNER_INSTALL_BASELINE_DRIFT')
            need(exact_witness(G,OWNER,TX,dl)==w,'OWNER_POSTINSTALL_WITNESS_DRIFT')
            print('TERMINAL_OWNER_OPERATORS_INSTALL_PASS',flush=True)
        command=('/usr/bin/python3','-I','-B',str(B/'release-owner-provision.py'),'apply-terminal-release','--generation',G,'--owner',OWNER,'--transaction',TX,'--broker-sha256',h(new['release-broker.py']),'--cas-sha256',h(new['release-policy-cas.py']),'--observer-sha256',PROVISION,'--witness-sha256',wp)
        result=json.loads(subprocess.check_output(command,text=True,timeout=180))
        need(result.get('mutationPerformed') is True and result.get('activationAuthorized') is False and result.get('successorAcquireAuthorized') is False,'OWNER_RETIREMENT_RESULT')
        cfg=broker.policy()
        need(cfg.get('enabledOperations')==[] and 'authorizationLease' not in cfg and cfg['ownerLifecycle']['state']=='released' and cfg['ownerLifecycle']['attestationSha256']==wp,'OWNER_RELEASED_POLICY')
        print(json.dumps(dict(status='TERMINAL_OWNER_RELEASE_PASS',releasedGeneration=cfg.generation,witnessSha256=wp,retirement=result,activationAuthorized=False,productionRestarted=False),sort_keys=True),flush=True)
    # Preserve and enumerate actual historical receipts; no decisions are
    # generated here. A separate explicit review is required to acquire.
    inv=broker.terminal_receipt_inventory()
    need(h(canon(inv))==w['receiptInventorySha256'],'OWNER_HISTORICAL_RECEIPT_DRIFT')
    for key in inv['unresolved']:
        folder,name=key.split('/')
        path=(broker.RUNS if folder=='runs' else broker.TRANSACTIONS)/name
        data=read(path,1024**2);need(h(data)==inv['pins'][key],'OWNER_HISTORICAL_RECORD_DRIFT')
        item=json.loads(data);result=item.get('result')
        evidence=item.get('evidence')
        def details(value):
            if not isinstance(value,dict):return None
            return {k:value[k] for k in ('ok','status','exitCode','journalPhase','pairedDisposition','automaticRetryAllowed','authorizationReviewRequired') if k in value}
        summary=dict(key=key,receiptSha256=inv['pins'][key],sha=item.get('sha'),operation=item.get('operation'),state=item.get('state'),result=details(result),evidence={k:details(v) for k,v in evidence.items() if isinstance(v,dict)} if isinstance(evidence,dict) else None,coveredByTerminalWitness=key=='transactions/'+TX+'.json')
        print('HISTORICAL_RECEIPT',json.dumps(summary,sort_keys=True),flush=True)
    print('TERMINAL_HISTORY_REVIEW_REQUIRED',len(inv['unresolved'])-1,h(canon(inv)),flush=True)
if __name__=='__main__':main()
