#!/usr/bin/env python3
"""Exact PR #552 legacy migration. Broker-only refresh, explicit owner review, existing CAS. No deployment or replay."""
import argparse,fcntl,hashlib,json,os,stat,subprocess,sys,time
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
OLD_BROKER='e4cce074ea10776685b96b600e38d065d20bcda588cc042853c70ee0fb5a7a32'
OLD={'release-broker.py':'ce33dbb554c0bead1c733a3e3cdfbb19a6927ae7','release-policy-cas.py':'522f2a9852e5d32ec9ed8f00cf226c823e749784','release-owner-provision.py':'3ba73121090ac522028b028603f9f60b8b4f0ab4'}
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
Q='31f9d0b3e2e268c0da628f52a110242013bbf9f571540aa84bb7c4c661209594'
ORIGINAL='88ee4bb1e8630c68e97241d0e3dd9a3ffcc34be72b6296c40ad5dea9e5d60aca'
UNIT='console-mcp-release-broker.service'
APPROVAL=B/'legacy-prepare-migration-approval.json'
def main():
    p=argparse.ArgumentParser();p.add_argument('--migrate',action='store_true');a=p.parse_args()
    need(a.migrate and sys.flags.isolated and sys.dont_write_bytecode and os.getuid()==os.geteuid()==0,'OWNER_EXPLICIT_ROOT_MODE')
    protect(B,True)
    release=B/'releases'/C
    raw=read(release/'release.json');need(h(raw)==CP,'OWNER_CONSOLE_MANIFEST_PIN')
    manifest=json.loads(raw)
    need(manifest['sourceCommit']==C and manifest['buildFingerprint']=='7c15074779270ad5','OWNER_CONSOLE_IDENTITY')
    deriv=read(B/('safed-canonical-derivation-native-'+C+'-'+Z)/'canonical-derivation.json',65536)
    need(h(deriv)==DP,'OWNER_PAIR_RECEIPT_PIN')
    new={}
    for n,pin in NEW.items():
        rel='ops/ubuntu/deployment/'+n;v=read(release/rel,1024**2)
        need(blob(v)==pin and h(v)==manifest['files'][rel],'OWNER_SEALED_OPERATOR_PIN:'+n);new[n]=v
    observer_raw=read(B/'premerge-provision.py',1024**2);need(h(observer_raw)==PROVISION,'OWNER_OBSERVER_PIN')
    prov=load('release-owner-provision.py',new['release-owner-provision.py'])
    broker=prov.load_verified('release-broker.py',new['release-broker.py'])
    cas=prov.load_verified('release-policy-cas.py',new['release-policy-cas.py'])
    obs=prov.load_verified('premerge-provision.py',observer_raw)
    fd=prov.open_base()
    try:
        def qualify(g,o,t,held):
            cfg=broker.policy();need(cfg.generation==g and o==OWNER,'MIGRATION_GENERATION')
            return prov.qualify_legacy_prepare(cas,broker,obs,fd,cfg,broker.premerge_production_snapshot(),obs.seal_snapshot(held))
        inspected=prov.inspect_witness(cas,qualify,G,OWNER,None,terminal=True)
        q=inspected['witness'];need(inspected['witnessSha256']==Q,'MIGRATION_QUALIFICATION_DRIFT')
        inv=broker.terminal_receipt_inventory()
        need(h(canon(inv))==q['receiptInventorySha256'],'MIGRATION_INVENTORY_DRIFT')
        original=read(B/'successor-acquire-approval.json',1024**2);need(h(original)==ORIGINAL,'MIGRATION_ORIGINAL_APPROVAL')
        historical=json.loads(original)['terminalHistory']['decisions']
        expected=set(historical)|{'transactions/'+TX+'.json'}|set(q['attempts'])
        need(expected==set(inv['unresolved']),'MIGRATION_REVIEW_SCOPE')
        decisions={}
        for key in inv['unresolved']:
            family,name=key.split('/')
            path=(broker.RUNS if family=='runs' else broker.TRANSACTIONS)/name
            data=read(path,1024**2);need(h(data)==inv['pins'][key],'MIGRATION_RECORD_DRIFT')
            item=json.loads(data)
            if key in historical:
                decision=historical[key];need(decision['receiptSha256']==inv['pins'][key],'MIGRATION_HISTORIC_PIN')
            else:
                if key in q['attempts']:
                    need(item['state']=='prepare_failed' and item['operation']=='prepare','MIGRATION_ATTEMPT_STATE')
                    reason='Exact failed prepare attempt under the expired owner; retain recorded evidence without inferring success or retry. Historical replay remains denied.'
                else:
                    need(item['state']=='review_required' and item['operation']=='activate','MIGRATION_TERMINAL_STATE')
                    reason='Historical activation review-required receipt linked to the independently witnessed terminal rollback. Retain without replay or success reclassification.'
                decision=dict(receiptSha256=inv['pins'][key],decision='retain_without_replay',rationale=reason,evidenceSha256=[Q,ORIGINAL])
            decisions[key]=decision
            print('REVIEW',key,item.get('state'),item.get('operation'),item.get('sha'),decision['rationale'],flush=True)
        need(not os.path.lexists(APPROVAL),'MIGRATION_EXISTING_APPROVAL_REVIEW_REQUIRED')
        print('REVIEW_COUNT',len(decisions),'QUALIFICATION',Q,flush=True)
        print('Only the Release Broker service will be refreshed. Release expired authority; no acquisition, activation, runtime restart or receipt rewriting.',flush=True)
        with os.fdopen(os.open('/dev/tty',os.O_RDWR|os.O_NOCTTY),'r+b',buffering=0) as tty:
            tty.write(b'Type YES to approve exact legacy migration and retention of all listed receipts: ')
            need(tty.readline().strip()==b'YES','MIGRATION_NOT_APPROVED')
        history=dict(schemaVersion=1,purpose='abandon_prepare_without_replay',owner=OWNER,policyGeneration=G,
                     receiptInventorySha256=q['receiptInventorySha256'],attempts=q['attempts'],decisions=decisions,reviewer='alex',reviewedAt=time.time())
        prov.abandonment_history(history,inv,q['attempts'],broker.policy(),OWNER)
        def show():
            result=subprocess.check_output(('/usr/bin/systemctl','show',UNIT,'-p','MainPID','-p','ActiveState','-p','FragmentPath','-p','DropInPaths','-p','ExecStart','-p','User','-p','Group','-p','NoNewPrivileges'),text=True,timeout=10)
            fields=dict(line.split('=',1) for line in result.splitlines() if '=' in line)
            need(fields['User']=='root' and fields['Group']=='console-mcp' and fields['NoNewPrivileges']=='yes' and not fields['DropInPaths'],'MIGRATION_UNIT_SCOPE')
            need('argv[]=/usr/bin/python3 -I /opt/console-mcp-deploy/release-broker.py ;' in fields['ExecStart'],'MIGRATION_UNIT_EXEC')
            need(read(Path(fields['FragmentPath']),65536)==read(release/'ops/ubuntu/systemd'/UNIT,65536),'MIGRATION_UNIT_BYTES')
            return fields
        with protect(B/'broker.lock').open('rb') as bl,protect(B/'lock').open('rb') as dl:
            for f,n in ((bl,'broker.lock'),(dl,'lock')):
                st=os.fstat(f.fileno());actual=(B/n).lstat()
                need((st.st_dev,st.st_ino)==(actual.st_dev,actual.st_ino),'MIGRATION_LOCK_INODE')
                prov.no_acl(f.fileno());fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
            before=obs.terminal_continuity(bl.fileno(),dl.fileno())
            need(qualify(G,OWNER,None,dl)==q and broker.terminal_receipt_inventory()==inv,'MIGRATION_PREINSTALL_DRIFT')
            registry=json.loads(read(B/'registry.json'))
            installed={}
            for n,v in new.items():
                old=read(B/n,1024**2);installed[n]=old
                need(old==v or blob(old)==OLD[n],'MIGRATION_HISTORICAL_OPERATOR_DRIFT:'+n)
                if old!=v:
                    need(n not in registry['operatorHashes'],'MIGRATION_PREDECESSOR_OPERATOR_PINNED:'+n)
                    if n=='release-broker.py':need(h(old)==OLD_BROKER,'MIGRATION_OLD_BROKER_DRIFT')
                f=os.open(B/n,os.O_RDONLY|os.O_NOFOLLOW)
                try:prov.no_acl(f)
                finally:os.close(f)
            oldunit=show();need(oldunit['ActiveState']=='active','MIGRATION_BROKER_INACTIVE')
            oldid=broker.premerge_process_identity(oldunit['MainPID'])
            for key in inv['pins']:
                if key.startswith('transactions/'):
                    need(broker.read_transaction(Path(key).stem).get('ok') is True,'MIGRATION_RESTART_SCHEMA:'+key)
            backup=B/('native-owner-operator-backup-'+C)
            if not os.path.lexists(backup):backup.mkdir(mode=0o700);sync(B)
            protect(backup,True);need(stat.S_IMODE(backup.stat().st_mode)==0o700,'MIGRATION_BACKUP_MODE')
            for n,old in installed.items():
                if old==new[n]:continue
                dest=backup/n
                if os.path.lexists(dest):need(read(dest)==old,'MIGRATION_BACKUP_DRIFT:'+n)
                else:write(dest,old)
            for n,old in installed.items():
                if old==new[n]:continue
                need(read(B/n)==old,'MIGRATION_OPERATOR_PREINSTALL_DRIFT')
                st=(B/n).lstat();tmp=B/('.native-owner-'+C+'-'+n)
                write(tmp,new[n],stat.S_IMODE(st.st_mode));os.chown(tmp,0,st.st_gid)
                os.replace(tmp,B/n);sync(B)
            need(all(read(B/n)==v for n,v in new.items()),'MIGRATION_INSTALLED_PINS')
            need(qualify(G,OWNER,None,dl)==q,'MIGRATION_POSTINSTALL_DRIFT')
            print('LEGACY_MIGRATION_OPERATORS_INSTALL_PASS',flush=True)
            subprocess.run(('/usr/bin/systemctl','restart',UNIT),check=True,timeout=60)
            peer="import socket; s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);s.settimeout(2);s.connect('/run/console-mcp-release/release-broker.sock');s.sendall(b'{\"version\":1,\"operation\":\"status\"}\\n');print(s.makefile('rb').readline(65536).decode())"
            end=time.monotonic()+15;status=None
            while time.monotonic()<end:
                try:
                    status=json.loads(subprocess.check_output(('/usr/sbin/runuser','-u','console-mcp','--','/usr/bin/python3','-I','-B','-c',peer),text=True,timeout=4,stderr=subprocess.DEVNULL));break
                except (OSError,subprocess.SubprocessError,ValueError):time.sleep(.25)
            fields=show();pid=fields['MainPID']
            need(fields['ActiveState']=='active' and pid!=oldid['pid'] and type(status) is dict and status.get('ok') is True and status['authorization']['brokerPid']==int(pid) and status['authorization']['policyGeneration']==G and status['authorization']['enabledOperations']==['prepare'],'MIGRATION_BROKER_REFRESH_STATUS')
            identity=broker.premerge_process_identity(pid)
            cmd=(Path('/proc')/pid/'cmdline').read_bytes().split(b'\x00')
            need(cmd==[b'/usr/bin/python3',b'-I',b'/opt/console-mcp-deploy/release-broker.py',b''],'MIGRATION_LOADED_BROKER_COMMAND')
            need(all(read(B/n)==v for n,v in new.items()),'MIGRATION_OPERATOR_DRIFT')
            after=obs.terminal_continuity(bl.fileno(),dl.fileno())
            need({k:v for k,v in before.items() if k!='brokerSha256'}=={k:v for k,v in after.items() if k!='brokerSha256'} and qualify(G,OWNER,None,dl)==q and broker.terminal_receipt_inventory()==inv,'MIGRATION_REFRESH_DRIFT')
            print('BROKER_CODE_REFRESH_PASS',json.dumps(identity,sort_keys=True),flush=True)
            doc=dict(schemaVersion=1,purpose='approve_one_time_legacy_prepare_abandonment_without_replay',qualificationSha256=Q,history=history,brokerProcessIdentity=identity,brokerSha256=h(new['release-broker.py']))
            raw=canon(doc);rp=h(raw)
            prov.broker_process_witness(broker,doc)
            prov.legacy_migration_record(q,doc,rp,inv,broker.policy())
            write(APPROVAL,raw)
            need(read(APPROVAL)==raw and read(B/'successor-acquire-approval.json')==original,'MIGRATION_APPROVAL_CUSTODY')
            print('LEGACY_MIGRATION_APPROVAL_PASS',rp,flush=True)
        common=('--generation',G,'--owner',OWNER,'--broker-sha256',h(new['release-broker.py']),'--cas-sha256',h(new['release-policy-cas.py']),'--observer-sha256',PROVISION,'--abandon-review-sha256',rp)
        command=('/usr/bin/python3','-I','-B',str(B/'release-owner-provision.py'))
        result=json.loads(subprocess.check_output((*command,'inspect-legacy-prepare-migration',*common),text=True,timeout=180))
        wp=result['witnessSha256']
        need(result['mutationPerformed'] is False and result['witness']['qualificationSha256']==Q and result['witness']['activationEligible'] is False,'MIGRATION_INSPECT')
        print('LEGACY_MIGRATION_WITNESS_PASS',wp,flush=True)
        result=json.loads(subprocess.check_output((*command,'apply-legacy-prepare-migration',*common,'--witness-sha256',wp),text=True,timeout=180))
        cfg=broker.policy()
        need(result.get('mutationPerformed') is True and result.get('activationAuthorized') is False and cfg.get('enabledOperations')==[] and 'authorizationLease' not in cfg and cfg['ownerLifecycle']['state']=='released' and cfg['ownerLifecycle']['attestationSha256']==wp,'MIGRATION_RELEASE_RESULT')
        need(broker.premerge_production_snapshot()==q['baseline'] and broker.terminal_receipt_inventory()==inv and read(B/'successor-acquire-approval.json')==original,'MIGRATION_FINAL_CONTINUITY')
        print(json.dumps(dict(status='LEGACY_PREPARE_OWNER_MIGRATION_PASS',releasedGeneration=cfg.generation,witnessSha256=wp,approvalSha256=rp,receiptInventorySha256=q['receiptInventorySha256'],receipt=result,activationAuthorized=False,productionRestarted=False),sort_keys=True),flush=True)
    finally:os.close(fd)
if __name__=='__main__':main()
