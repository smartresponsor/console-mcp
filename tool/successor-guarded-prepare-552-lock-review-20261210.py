#!/usr/bin/env python3
"""Prepare exact admitted canonical pair. No production restart or activation."""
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

GEN='b16293f84d7b3f90dbd600e1b01728b01ac6f30a0ee099cd84116f9b322b2c56'
NEW_OWNER='safed-owner-m8-0d5f07fe'
BRIDGE='32e5c4c8e714c970a0d68f400171f4a37dc36aae'
BP='7d21a44281b9d71d39dc2516d053b4a341cdd297eeb3c67e699f1c58d98a4f94'
REG='3c6065c34609983f13a409277f604c55cc80349b346ca9c4da8c9718204ca642'
JOURNAL='aeb5a199337fabaec907f31f949f072307fba15410a05f5c11e1633b983acf3e'
APPROVAL='legacy-migrated-successor-acquire-approval.json'
RELEASED='ccacaa4bcf97063c8e4165c1d2bb5e0c58182c00d1fd3f3ee72bbf82e27db647'
MIGRATION='26f3e64230b2a09c0137463778959523c98c0d2178f848d1d2db8c8812a3526b'
INVENTORY='895aff8e22cd540adceb392a22b0c63cde3a04d0a4857ec9f117177bb3364967'
TARGET='6C8323991FC6C836C8DEA3D8B1C07709'
FAILED_TX='adedb95fe9b0424a9731e3ce9e4a05b6'
FAILED_PIN='525b40b1cbf9cedd87f9390b6ba5650159bbda7da4e9c8afd099dd6a965689dd'
TIMER_PATH='/org/freedesktop/systemd1/unit/console_2dmcp_2dwatchdog_2etimer'

def main():
    p=argparse.ArgumentParser();p.add_argument('--prepare',action='store_true');a=p.parse_args()
    need(a.prepare and sys.flags.isolated and os.getuid()==os.geteuid()==0,'PREPARE_EXPLICIT_ROOT')
    release=B/'releases'/C;source=release/'ops/ubuntu/deployment'
    cmraw=read(release/'release.json');need(h(cmraw)==CP,'PREPARE_MANIFEST')
    cm=json.loads(cmraw);need(cm['sourceCommit']==C and cm['buildFingerprint']=='7c15074779270ad5','PREPARE_RELEASE')
    deriv=read(B/('safed-canonical-derivation-native-'+C+'-'+Z)/'canonical-derivation.json',65536)
    need(h(deriv)==DP,'PREPARE_DERIVATION')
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
    cfg=policy()
    marker=cfg['ownerLifecycle'];wp=marker['attestationSha256']
    need(marker['state']=='held' and marker['action']=='acquire' and marker['previousGeneration']==RELEASED and marker['owner']==NEW_OWNER and len(wp)==64 and all(x in '0123456789abcdef' for x in wp),'PREPARE_ACQUIRE_MARKER')
    witness_raw=read(B/('owner-acquisition-witness-'+wp+'.json'))
    need(h(witness_raw)==wp,'PREPARE_DURABLE_ACQUISITION_WITNESS')
    witness=json.loads(witness_raw)
    approval_raw=read(B/APPROVAL)
    need(h(approval_raw)==witness['acquireRequestSha256'],'PREPARE_ACQUIRE_PIN')
    operator_pins={n:h(read(B/n)) for n in NEW};operator_pins['premerge-provision.py']=PROVISION
    req=prov.acquire_request(approval_raw,broker,RELEASED,NEW_OWNER,MIGRATION,operator_pins)
    desired={k:cfg[k] for k in ('schemaVersion','authorizedSha','sourcePath','enabledOperations')}
    need(req['schemaVersion']==4 and req['desiredPolicy']==desired and witness['desiredPolicy']==desired and witness['kind']=='migrated-legacy-successor-prepare-only' and witness['activationEligible'] is False and witness['automaticRetryAllowed'] is False and req['m7']['runId']=='m7-38bdc2d8' and req['m7']['canonicalDerivationSha256']==DP,'PREPARE_ACQUIRE_SCOPE')
    prov.broker_process_witness(broker,req)
    def no_prior_dispatch():
        # Only this exact additional pre-entry lock failure is reviewable.
        # Every earlier record must reproduce the admitted inventory digest.
        inv=broker.terminal_receipt_inventory()
        key='transactions/'+FAILED_TX+'.json'
        need(inv['pins'].get(key)==FAILED_PIN and key in inv['unresolved'],'PREPARE_FAILED_RECEIPT_PIN')
        prior=dict(pins={k:v for k,v in inv['pins'].items() if k!=key},
                   unresolved=[k for k in inv['unresolved'] if k!=key])
        need(h(canon(prior))==INVENTORY,'PREPARE_OTHER_RECEIPT_DRIFT_NO_RETRY')
        raw=read(broker.TRANSACTIONS/(FAILED_TX+'.json'),1024**2)
        need(h(raw)==FAILED_PIN,'PREPARE_FAILED_RECEIPT_BYTES')
        item=broker.exact_json(raw)
        e=item['evidence']['prepare'];a=e['authorizationAfterDispatch']
        auth=broker.leased_phase_authority(policy(),'prepare',C)
        diagnostic=e.get('diagnostic','')
        expected_diag=(
            'Traceback (most recent call last):\n'
            '  File "'+str(source/'prepare.py')+'", line 745, in <module>\n'
            '    main()\n'
            '  File "'+str(source/'prepare.py')+'", line 737, in main\n'
            '    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)\n'
            'BlockingIOError: [Errno 11] Resource temporarily unavailable\n')
        need(item['transactionId']==FAILED_TX and item['sha']==C and item['schemaVersion']==1 and item['state']=='prepare_failed' and item['operation']=='prepare'
             and set(item['evidence'])=={'prepare'} and not any(k in item for k in ('deploymentBinding','prepareCompletion','failedValidationHandoff'))
             and item['phaseAuthority']==auth and e['phaseAuthority']==auth and item['releaseOwner']=={k:auth[k] for k in ('owner','sourcePathSha256','sha')}
             and e['ok'] is False and e['exitCode']==1 and e['status']=='RELEASE_CONTROLLER_FAILED' and e['output']=='' and diagnostic==expected_diag
             and e['dispatchAttempted'] is True and e['automaticRetryAllowed'] is False and e['authorizationReviewRequired'] is False
             and a==dict(acceptedPolicyGeneration=GEN,observedPolicyGeneration=GEN,status='unchanged',continuousAuthorizationVerified=False,automaticRetryAllowed=False),'PREPARE_FAILED_RECEIPT_SCOPE')
        need(broker.premerge_production_snapshot()==witness['baseline'],'PREPARE_FAILED_BASELINE_DRIFT')
        return h(canon(inv))
    reviewed_inventory=no_prior_dispatch()
    print('PREPARE_EXACT_LOCK_FAILURE_REVIEW_PASS',FAILED_TX,FAILED_PIN,reviewed_inventory,flush=True)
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
    gates=mod('gates.py')
    def native_gate():
        need(read(B/'target-id',65536).decode().strip()==TARGET,'PREPARE_TARGET_DRIFT')
        result=gates['agent']('verify',targetId=TARGET)
        need(isinstance(result,dict) and result.get('ok') is True,'PREPARE_NATIVE_GATE_DENIED:'+json.dumps(prep['native_proof_diagnostic'](result,TARGET),sort_keys=True))
        print('PREPARE_NATIVE_FOREGROUND_PASS',TARGET,flush=True)
    native_gate()
    def watchdog_window():
        # No timer stop, mask, manual trigger, or config edit. Sample only.
        timer=service['show'](producer['TIMER']);dog=service['show'](producer['WATCHDOG'])
        need(timer['ActiveState']=='active' and timer.get('NeedDaemonReload')=='no','PREPARE_WATCHDOG_TIMER_SCOPE')
        if timer.get('Job')!='' or dog['ActiveState']!='inactive' or dog.get('Job')!='' or dog.get('MainPID')!='0' or not service['empty'](producer['WATCHDOG']):
            return 0.0
        raw=subprocess.check_output(('/usr/bin/busctl','--system','--timeout=2s','get-property','org.freedesktop.systemd1',TIMER_PATH,'org.freedesktop.systemd1.Timer','NextElapseUSecMonotonic'),text=True,timeout=4).split()
        need(len(raw)==2 and raw[0]=='t' and raw[1].isdigit(),'PREPARE_WATCHDOG_TIMER_CLOCK')
        stamp=int(raw[1])
        need(0<stamp<2**63,'PREPARE_WATCHDOG_TIMER_UNSCHEDULED')
        if service['show'](producer['TIMER'])!=timer or service['show'](producer['WATCHDOG'])!=dog:
            return 0.0
        return stamp/1000000-time.monotonic()
    def wait_window():
        deadline=time.monotonic()+45
        while time.monotonic()<deadline:
            policy()
            if watchdog_window()>=18:
                native_gate()
                if watchdog_window()>=14:
                    return
            time.sleep(.2)
        raise RuntimeError('PREPARE_WATCHDOG_WINDOW_NOT_PROVEN')
    fd=prov.open_base()
    try:
        with protect(B/'broker.lock').open('rb') as bl,protect(B/'lock').open('rb') as dl:
            for f,n in ((bl,'broker.lock'),(dl,'lock')):
                try:fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
                except BlockingIOError as e:raise RuntimeError('PREPARE_LOCK_BUSY:'+n) from e
                prov.no_acl(f.fileno())
                need((os.fstat(f.fileno()).st_dev,os.fstat(f.fileno()).st_ino)==((B/n).lstat().st_dev,(B/n).lstat().st_ino),'PREPARE_LOCK_IDENTITY')
            no_prior_dispatch()
            baseline=obs.terminal_continuity(bl.fileno(),dl.fileno())
            rr=read(B/'registry.json');jr=read(B/'transaction.json')
            need(h(rr)==REG and h(jr)==JOURNAL and baseline['loadedRelease']==BRIDGE and baseline['terminalGuardedRollback']==witness['retirement']['terminalGuardedRollback'],'PREPARE_PREDECESSOR')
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
                print(json.dumps(dict(status='SUCCESSOR_PREPARE_PLAN_REVIEW',priorFailedTransaction=FAILED_TX,priorFailedReceiptSha256=FAILED_PIN,receiptInventorySha256=reviewed_inventory,checkpoint=checkpoint,queueCount=len(queue),queueDispositions={k:sum(x['disposition']==k for x in queue) for k in ('preserve_unknown','preserve_waiting','preserve_completed')},unixInodes=len(inodes),producerScope=sorted(pins),planSha256=planpin,approvalSha256=ap,productionRestarted=False,activationAuthorized=False),sort_keys=True),flush=True)
                # One tty handle; explicit exact-plan confirmation. Accept
                # only a positive token, optionally wrapped in the standard
                # terminal bracketed-paste delimiters. Never default to yes.
                with open('/dev/tty','r+b',buffering=0) as tty:
                    for reply_attempt in range(3):
                        policy()
                        tty.write(('Approve a distinct new prepare transaction after retaining failed receipt '+FAILED_TX+' (SHA256 '+FAILED_PIN+'), and exact prepare-only plan '+ap+'? External producer retry/delivery is not proven during future maintenance. No historical engine replay or automatic retry. Type YES then Enter (NO cancels): ').encode('ascii'))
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
            native_gate()
            need(no_prior_dispatch()==reviewed_inventory,'PREPARE_REVIEW_INVENTORY_DRIFT')
            reviewraw=canon(dict(schemaVersion=1,purpose='explicit_fresh_prepare_after_exact_preentry_lock_failure',candidate=C,policyGeneration=GEN,previousTransaction=FAILED_TX,previousReceiptSha256=FAILED_PIN,receiptInventorySha256=reviewed_inventory,checkpoint=checkpoint,planSha256=planpin,maintenanceApprovalSha256=ap,reviewer='alex',reviewedAt=time.time(),automaticRetryAllowed=False))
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
            for name,data in (('maintenance-plan-'+g+'.json',planraw),('maintenance-admission-'+g+'.json',appr),('canonical-derivation-'+g+'.json',deriv),('prepare-lock-failure-review-'+g+'.json',reviewraw)):
                need(not os.path.lexists(B/name),'PREPARE_GENERATION_COLLISION');write(B/name,data)
            cas._write_atomic_at(fd,'browsing-pair-policy.json',pairraw)
            cas._write_atomic_at(fd,'guarded-prepare-intent.json',canon(intent))
            need(v['authorized_binding'](C)==dict(pair,policySha256=h(pairraw)),'PREPARE_PAIR_POLICY')
            need(obs.terminal_continuity(bl.fileno(),dl.fileno())==baseline,'PREPARE_INPUT_PRODUCTION_DRIFT')
            print('SUCCESSOR_PREPARE_INPUTS_PASS',checkpoint,flush=True)
            print('EXPLICIT_FRESH_PREPARE_REVIEW_PASS',h(reviewraw),flush=True)
            # Hold both locks until an adequate native timer gap is observed.
            # If a watchdog fires during this bounded wait it defers naturally.
            wait_window()
            need(no_prior_dispatch()==reviewed_inventory and obs.terminal_continuity(bl.fileno(),dl.fileno())==baseline,'PREPARE_HANDOFF_DRIFT')
            need(watchdog_window()>=12,'PREPARE_WATCHDOG_WINDOW_LOST')
        policy()
        need(no_prior_dispatch()==reviewed_inventory,'PREPARE_HANDOFF_RECEIPT_DRIFT')
        # Minimize the unlocked interval. The sealed controller still takes
        # its own exclusive lock and independently verifies native proof.
        window=watchdog_window()
        need(window>=10,'PREPARE_WATCHDOG_WINDOW_LOST_NO_DISPATCH')
        print('PREPARE_WATCHDOG_HANDOFF_WINDOW_PASS',round(window,2),flush=True)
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
