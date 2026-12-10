#!/usr/bin/env python3
"""Prepare exact admitted canonical pair. No production restart or activation."""
import argparse,fcntl,hashlib,json,os,stat,subprocess,sys,time,uuid,runpy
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

GEN='6cc30230fde53d48bb33e67368a3c54b68ad7e8d39391c6db791a9b0f794b430'
NEW_OWNER='safed-owner-m8-fde1a65c'
BRIDGE='32e5c4c8e714c970a0d68f400171f4a37dc36aae'
BP='27523a446b22787fc08e1314c45a4c900e903d241efae4f62d430eb1451c8fa7'
REG='3c6065c34609983f13a409277f604c55cc80349b346ca9c4da8c9718204ca642'
JOURNAL='aeb5a199337fabaec907f31f949f072307fba15410a05f5c11e1633b983acf3e'
APPROVAL='88ee4bb1e8630c68e97241d0e3dd9a3ffcc34be72b6296c40ad5dea9e5d60aca'
def main():
    p=argparse.ArgumentParser();p.add_argument('--prepare',action='store_true');a=p.parse_args()
    need(a.prepare and sys.flags.isolated and os.getuid()==os.geteuid()==0,'PREPARE_EXPLICIT_ROOT')
    release=B/'releases'/C;source=release/'ops/ubuntu/deployment'
    cmraw=read(release/'release.json');need(h(cmraw)==CP,'PREPARE_MANIFEST')
    cm=json.loads(cmraw);need(cm['sourceCommit']==C and cm['buildFingerprint']=='7c15074779270ad5','PREPARE_RELEASE')
    deriv=read(B/('safed-canonical-derivation-native-'+C+'-'+Z)/'canonical-derivation.json',65536)
    need(h(deriv)==DP,'PREPARE_DERIVATION')
    need(h(read(B/'successor-acquire-approval.json'))==APPROVAL,'PREPARE_ACQUIRE_PIN')
    for n,pin in NEW.items():
        raw=read(B/n);need(blob(raw)==pin and h(raw)==cm['files']['ops/ubuntu/deployment/'+n],'PREPARE_ADMIN_PIN:'+n)
    prov=load('release-owner-provision.py',read(B/'release-owner-provision.py'))
    broker=prov.load_verified('release-broker.py',read(B/'release-broker.py'))
    cas=prov.load_verified('release-policy-cas.py',read(B/'release-policy-cas.py'))
    raw=read(B/'premerge-provision.py');need(h(raw)==PROVISION,'PREPARE_OBSERVER')
    obs=prov.load_verified('premerge-provision.py',raw)
    def policy():
        cfg=broker.policy()
        need(cfg.generation==GEN and cfg.get('authorizedSha')==C and cfg.get('enabledOperations')==['prepare'] and cfg.get('authorizationLease',{}).get('owner')==NEW_OWNER,'PREPARE_OWNER_SCOPE')
        need(cfg['authorizationLease']['expiresAt']-time.time()>300,'PREPARE_LEASE_TOO_SHORT')
        return cfg
    policy()
    # Authenticate complete immutable release before importing sealed operators.
    vr=read(B/'browsing-pair-admission.py');need(blob(vr)=='18151073c8be21d26b92016480c843936efbadd9','PREPARE_VERIFIER')
    v=vars(load('browsing-pair-admission.py',vr))
    browsing=B/'browsing-releases'/C/Z
    pair=v['verify_pair'](release,browsing,C,Z,CP,BP,0,worker_source='console')
    def mod(name):
        path=source/name;raw=read(path,1024**2)
        need(h(raw)==cm['files']['ops/ubuntu/deployment/'+name],'PREPARE_SEALED_OPERATOR:'+name)
        return runpy.run_path(str(path),run_name='successor_prepare_'+name)
    w=mod('browsing-pair-independent-witness.py')
    tcp=mod('browsing-pair-host-fence.py');unix=mod('browsing-pair-legacy-unix-fence.py')
    producer=mod('browsing-pair-producer-transition.py');service=mod('browsing-pair-host-service.py')
    bridge=mod('browsing-pair-guarded-rollback.py');prep=mod('prepare.py')
    deploy=mod('deploy.py')
    fd=prov.open_base()
    try:
        with protect(B/'broker.lock').open('rb') as bl,protect(B/'lock').open('rb') as dl:
            for f,n in ((bl,'broker.lock'),(dl,'lock')):
                try:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError as e:raise RuntimeError('PREPARE_LOCK_BUSY:'+n) from e
                prov.no_acl(f.fileno())
                need((os.fstat(f.fileno()).st_dev,os.fstat(f.fileno()).st_ino)==((B/n).lstat().st_dev,(B/n).lstat().st_ino),'PREPARE_LOCK_IDENTITY')
            baseline=obs.terminal_continuity(bl.fileno(),dl.fileno())
            rr=read(B/'registry.json');jr=read(B/'transaction.json')
            need(h(rr)==REG and h(jr)==JOURNAL and baseline['loadedRelease']==BRIDGE,'PREPARE_PREDECESSOR')
            old=json.loads(rr);j=json.loads(jr)
            prior,oldbridge=bridge['predecessor_record'](rr,jr,broker.paired_validator(old)['validate'])
            need(oldbridge['sourceSHA']==BRIDGE,'PREPARE_BRIDGE')
            oldtree=B/'releases'/BRIDGE;oldraw=read(oldtree/'release.json')
            need(h(oldraw)==oldbridge['manifestSha256'],'PREPARE_BRIDGE_MANIFEST')
            oldmanifest=deploy['verify'](oldtree)
            need(deploy['pair_required'](oldtree) is False,'PREPARE_BRIDGE_PAIR')
            deploy['preservation_admission'](oldtree);deploy['preservation_admission'](release)
            def producers():
                result={};restore={}
                for u in producer['UNITS']:
                    props=service['show'](u)
                    need(props.get('LoadState')=='loaded' and props.get('Job')=='' and props.get('NeedDaemonReload')=='no','PREPARE_PRODUCER_UNSTABLE:'+u)
                    service['safe_dependencies'](u,props)
                    need(not os.path.lexists(service['hold_path'](u)),'PREPARE_PRODUCER_HOLD:'+u)
                    pin=dict(unit=u,active=props['ActiveState']=='active',invocation=props.get('InvocationID'),mainPid=props.get('MainPID','0'),config=service['config'](u,props,False),conditions=service['conditions'](u))
                    producer['validate_pin'](u,pin)
                    if u==producer['WATCHDOG']:need(service['empty'](u),'PREPARE_WATCHDOG_BUSY')
                    elif u.endswith('.timer'):restore[u]={'uid':0,'executableSha256':'0'*64}
                    else:
                        e=w['executable'](int(pin['mainPid']));restore[u]={k:e[k] for k in ('uid','executableSha256')}
                    need(service['show'](u)==props,'PREPARE_PRODUCER_DRIFT:'+u)
                    result[u]=pin
                return result,restore
            def directories():
                runfd=os.open('/run',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
                try:return unix['capture'](runfd)
                finally:os.close(runfd)
            def unix_sample(label):
                _,owners,refs=w['checked_scan'](label)
                deadline=time.monotonic()+45;rows=[]
                for key,paths in sorted(refs.items()):
                    n=w['inspect_namespace'](key,paths,owners,deadline)
                    rows.extend(n['unix'])
                return sorted({i for r in rows for i in (r['inode'],r['peerInode']) if i})
            def compare_live(p,q,pins,restore,dirs,inodes,p2,q2,pins2,restore2,dirs2,inodes2):
                drift={}
                if p!=p2:
                    drift['protected']={section:[k for k in sorted(set(p.get(section,{}))|set(p2.get(section,{}))) if p.get(section,{}).get(k)!=p2.get(section,{}).get(k)] for section in ('units','cdp')}
                if q!=q2:
                    a={x['id']:x['disposition'] for x in q};z={x['id']:x['disposition'] for x in q2}
                    changed=sorted(k for k in a.keys()&z.keys() if a[k]!=z[k])
                    drift['queue']={'beforeCount':len(q),'afterCount':len(q2),'added':len(z.keys()-a.keys()),'removed':len(a.keys()-z.keys()),'changed':len(changed),'beforeSha256':w['digest'](q),'afterSha256':w['digest'](q2)}
                if pins!=pins2:
                    # Preview samples only; the sealed cutover controller
                    # independently captures and validates exact invocation
                    # pins at its own preflight and durable close transition.
                    # A completed timer-triggered watchdog invocation is not
                    # part of the maintenance plan. Both samples have already
                    # passed validate_pin(), empty(), and stable show checks.
                    changes={}
                    for u in sorted(set(pins)|set(pins2)):
                        before=pins.get(u,{});after=pins2.get(u,{})
                        fields=[k for k in sorted(set(before)|set(after)) if before.get(k)!=after.get(k)]
                        if not fields:continue
                        if (u==producer['WATCHDOG'] and fields==['invocation']
                            and before.get('active') is False and after.get('active') is False
                            and before.get('mainPid')==after.get('mainPid')=='0'):
                            print('PREPARE_WATCHDOG_COMPLETED_INVOCATION_CHANGE',flush=True)
                            continue
                        changes[u]=fields
                    if changes:drift['producerPins']=changes
                if restore!=restore2:drift['restoredExecutables']=[u for u in restore if restore[u]!=restore2[u]]
                if dirs!=dirs2:drift['unixDirectories']=[k for k in dirs if dirs[k]!=dirs2[k]]
                if inodes!=inodes2:drift['unixInodes']={'before':len(inodes),'after':len(inodes2),'added':len(set(inodes2)-set(inodes)),'removed':len(set(inodes)-set(inodes2))}
                return drift
            for attempt in range(1,4):
                policy()
                # Expensive namespace/queue scans precede the newest process
                # snapshots so the owner reviews a fresh complete plan.
                inodes=unix_sample('successor-plan-unix:'+str(attempt))
                queue=w['outstanding']()
                protected=w['protected']()
                pins,restore=producers()
                dirs=directories()
                q2=w['outstanding']();p2=w['protected']();pins2,restore2=producers();dirs2=directories()
                drift=compare_live(protected,queue,pins,restore,dirs,inodes,p2,q2,pins2,restore2,dirs2,inodes)
                if drift:
                    print('PREPARE_PREVIEW_DRIFT',json.dumps(drift,sort_keys=True),flush=True)
                    continue
                need(len(inodes)<=4096,'PREPARE_UNIX_INODE_LIMIT')
                # The published plan is a fresh observation, not a claimed
                # native exclusion or a proof of external delivery.
                boot=baseline['processIdentity']['bootId']
                g=uuid.uuid4().hex;checkpoint=time.strftime('%Y%m%dT%H%M%SZ',time.gmtime())+'-'+g
                plan=dict(inventory={'bootId':boot},plan={'tcp':{'ports':list(tcp['PORTS'])},'unix':{'directoryBaseline':dirs}},
                          witnesses={'protected':protected,'oldUnixInodes':inodes,'restoredExecutables':restore},
                          restartPolicy={'schemaVersion':1,'kind':'bounded-maintenance-restart','administratorModel':'trusted_cooperative_admin','historicalEngineReplayAllowed':False,'externalDeliveryGuarantee':'not_proven','externalRetryRiskExplicitlyAccepted':True,'producerScope':sorted(producer['UNITS']),'requireCompleteNativeExclusion':True})
                planraw=canon(plan);planpin=h(planraw)
                approval=dict(schemaVersion=2,kind='owner-maintenance-admission',candidate=C,checkpoint=checkpoint,incumbent=BRIDGE,bridge=BRIDGE,
                              bridgeManifestSha256=h(oldraw),bootId=boot,externalFencePlanSha256=planpin,browserIdentitySha256=w['digest'](protected),outstandingInventorySha256=w['digest'](queue),unknownOutcomePolicy='preserve_no_automatic_replay',predecessor=prior)
                appr=canon(approval);ap=h(appr)
                m=dict(schemaVersion=1,incumbentSHA=BRIDGE,incumbentPid=int(baseline['runtime']['MainPID']),incumbentStartTicks=baseline['processIdentity']['startTicks'],bootId=boot,browserIdentitySha256=approval['browserIdentitySha256'],externalFencePlanSha256=planpin,outstandingInventorySha256=approval['outstandingInventorySha256'],activationApprovalSha256=ap,unknownOutcomePolicy=approval['unknownOutcomePolicy'])
                rb=dict(schemaVersion=2,sourceSHA=BRIDGE,incumbentSHA=BRIDGE,manifestSha256=h(oldraw),guardHashes=oldbridge['guardHashes'],admissionSha256=ap,predecessor=prior)
                intent=dict(schemaVersion=1,candidate=C,checkpoint=checkpoint,maintenanceBootstrap=m,guardedRollback=rb)
                reg=dict(candidate=C,sourceSHA=C,checkpoint=checkpoint,rollback=BRIDGE,oldPid=m['incumbentPid'])
                checked=prep['guarded_contract'](reg,intent,planraw,appr,oldmanifest,oldraw,source)
                bridge['successor_binding'](checked,rr,jr,broker.paired_validator(old)['validate'],baseline['terminalGuardedRollback'])
                pairraw=canon(dict(schemaVersion=2,consoleSHA=C,browsingSHA=Z,consoleManifestSha256=CP,browsingManifestSha256=BP,workerSource='console'))
                v['parse_policy'](pairraw,C)
                print(json.dumps(dict(status='SUCCESSOR_PREPARE_PLAN_REVIEW',checkpoint=checkpoint,queueCount=len(queue),queueDispositions={k:sum(x['disposition']==k for x in queue) for k in ('preserve_unknown','preserve_waiting','preserve_completed')},unixInodes=len(inodes),producerScope=sorted(pins),planSha256=planpin,approvalSha256=ap,productionRestarted=False,activationAuthorized=False),sort_keys=True),flush=True)
                # One tty handle; explicit exact-plan confirmation. Accept
                # only a positive token, optionally wrapped in the standard
                # terminal bracketed-paste delimiters. Never default to yes.
                with open('/dev/tty','r+b',buffering=0) as tty:
                    for reply_attempt in range(3):
                        policy()
                        tty.write(('Approve prepare-only plan '+ap+'? External producer retry/delivery is not proven during future maintenance. Historical engine replay stays forbidden. Type YES then Enter (NO cancels): ').encode('ascii'))
                        reply=tty.readline(256)
                        need(bool(reply),'PREPARE_APPROVAL_TTY_EOF')
                        need(len(reply)<256,'PREPARE_APPROVAL_INPUT_TOO_LONG')
                        token=reply.strip()
                        if token.startswith(b'\x1b[200~') and token.endswith(b'\x1b[201~'):
                            token=token[6:-6].strip()
                        if token==b'YES':break
                        if token in (b'NO',b'no',b'n',b'N'):raise RuntimeError('PREPARE_NOT_APPROVED')
                        tty.write(b'Unrecognized confirmation. No approval recorded. Enter YES or NO.\n')
                    else:raise RuntimeError('PREPARE_NOT_APPROVED')
                after_inodes=unix_sample('successor-plan-recheck')
                after_queue=w['outstanding']()
                after_protected=w['protected']()
                after_pins,after_restore=producers()
                after_dirs=directories()
                drift=compare_live(protected,queue,pins,restore,dirs,inodes,after_protected,after_queue,after_pins,after_restore,after_dirs,after_inodes)
                if drift:
                    print('PREPARE_PLAN_INVALIDATED',json.dumps(drift,sort_keys=True),flush=True)
                    print('No inputs published. A new exact plan requires a new explicit approval.',flush=True)
                    continue
                need(obs.terminal_continuity(bl.fileno(),dl.fileno())==baseline,'PREPARE_BASELINE_DRIFT')
                policy()
                break
            else:raise RuntimeError('PREPARE_STABLE_PLAN_NOT_OBTAINED')
            # Preserve prior fixed inputs exactly; never modify the historical
            # checkpoint, journal, receipts or original maintenance evidence.
            archive=B/('successor-prepare-input-backup-'+C)
            if not os.path.lexists(archive):archive.mkdir(mode=0o700);sync(B)
            protect(archive,True);need(stat.S_IMODE(archive.stat().st_mode)==0o700,'PREPARE_BACKUP_MODE')
            for name in ('browsing-pair-policy.json','guarded-prepare-intent.json'):
                path=B/name
                if os.path.lexists(path):
                    data=read(path);saved=archive/(name+'-'+h(data))
                    if os.path.lexists(saved):need(read(saved)==data,'PREPARE_BACKUP_DRIFT')
                    else:write(saved,data)
            for name,data in (('maintenance-plan-'+g+'.json',planraw),('maintenance-admission-'+g+'.json',appr),('canonical-derivation-'+g+'.json',deriv)):
                need(not os.path.lexists(B/name),'PREPARE_GENERATION_COLLISION');write(B/name,data)
            cas._write_atomic_at(fd,'browsing-pair-policy.json',pairraw)
            cas._write_atomic_at(fd,'guarded-prepare-intent.json',canon(intent))
            need(v['authorized_binding'](C)==dict(pair,policySha256=h(pairraw)),'PREPARE_PAIR_POLICY')
            need(obs.terminal_continuity(bl.fileno(),dl.fileno())==baseline,'PREPARE_INPUT_PRODUCTION_DRIFT')
            print('SUCCESSOR_PREPARE_INPUTS_PASS',checkpoint,flush=True)
        policy()
        # Fixed authenticated broker protocol. Do not retry a mutation
        # on transport failure; query the transaction inventory instead.
        code="import socket,json,sys;s=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM);s.settimeout(20);s.connect('/run/console-mcp-release/release-broker.sock');s.sendall((sys.argv[1]+'\\n').encode());print(s.makefile('rb').readline(1048576).decode())"
        def request(doc):
            return json.loads(subprocess.check_output(('/usr/sbin/runuser','-u','console-mcp','--','/usr/bin/python3','-I','-B','-c',code,json.dumps(doc,separators=(',',':'))),text=True,timeout=25))
        accepted=request(dict(version=2,operation='prepare',sha=C,confirmed=True))
        print('PREPARE_DISPATCH',json.dumps(accepted,sort_keys=True),flush=True)
        need(accepted.get('ok') is True and accepted.get('status')=='RELEASE_TRANSACTION_ACCEPTED','PREPARE_DISPATCH_DENIED')
        tx=accepted['transactionId'];end=time.monotonic()+240
        while time.monotonic()<end:
            response=request(dict(version=2,operation='status',transactionId=tx))
            need(response.get('ok') is True,'PREPARE_STATUS_UNAVAILABLE:'+tx)
            item=response['transaction']
            if item['state']!='prepare_running':
                print('PREPARE_TRANSACTION',json.dumps(item,sort_keys=True),flush=True)
                need(item['state']=='prepared' and item['evidence']['prepare']['ok'] is True,'PREPARE_TRANSACTION_NOT_PREPARED:'+tx)
                need(broker.registry_status()['runtime']['pid']=='830149','PREPARE_PRODUCTION_PID_DRIFT')
                print('SUCCESSOR_PREPARE_PASS',tx,checkpoint,flush=True);return
            time.sleep(2)
        print('PREPARE_STATUS_PENDING',tx,flush=True)
    finally:os.close(fd)
if __name__=='__main__':main()
