#!/usr/bin/python3
"""Root-owned preparation and isolated proof; never restart the production unit."""
import sys
if not sys.flags.isolated:
    raise SystemExit('Use /usr/bin/python3 -I')
import argparse
import copy
import stat
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import runpy
import secrets
import shutil
import subprocess
import time
import tempfile
import uuid

B = Path('/opt/console-mcp-deploy')
L = Path('/home/alex/smartresponse/mcp/console-mcp')
SYSTEM = Path('/etc/systemd/system')
OPERATORS = ('deploy.py', 'gates.py', 'permissions-check.py', 'lease-check.mjs', 'diagnostic-test.ps1', 'prepare.py', 'release-store-selector.py', 'preservation-admission.py', 'browsing-pair-admission.py', 'browsing-pair-runtime.py', 'browsing-pair-cutover.py', 'browsing-pair-live-witness.py', 'browsing-pair-publication.py', 'browsing-pair-lifecycle.py', 'browsing-pair-checkpoint.py', 'browsing-pair-ingress-publication.py', 'browsing-pair-maintenance.py', 'browsing-pair-replay-publication.py', 'browsing-pair-host-fence.py', 'browsing-pair-legacy-unix-fence.py', 'browsing-pair-startup-transition.py', 'browsing-pair-diagnostic-receiver.py', 'browsing-pair-diagnostic-host.py', 'browsing-pair-host-files.py', 'browsing-pair-resume.py', 'browsing-pair-journal-adoption.py', 'browsing-pair-repo-tunnel-transition.py', 'browsing-pair-host-service.py', 'browsing-pair-guarded-rollback.py', 'browsing-pair-producer-transition.py', 'browsing-pair-runtime-switch.py', 'browsing-pair-guarded-host-operations.py', 'browsing-pair-root-session.py', 'browsing-pair-root-boundaries.py', 'browsing-pair-fixed-host.py', 'browsing-pair-independent-witness.py', 'admission-lock.py', 'browsing-pair-release-fence.py', 'browsing-pair-activation-admission.py')
STORE_SELECTOR = runpy.run_path(str(Path(__file__).with_name('release-store-selector.py')))['store']


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def protected(path):
    st = path.lstat()
    if path.is_symlink() or st.st_uid != 0 or st.st_mode & 0o022:
        raise RuntimeError('Untrusted administrative path: ' + str(path))


def load(path):
    return json.loads(path.read_text())


def guarded_member(path, *, optional=False):
    # Fixed root-owned private inputs; never infer an approval from a build,
    # a queue observation or the mere presence of a protected directory.
    try:fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    except FileNotFoundError:
        if optional:return None
        raise
    with os.fdopen(fd,'rb') as f:
        a=os.fstat(f.fileno())
        if not (stat.S_ISREG(a.st_mode) and a.st_uid==0 and a.st_nlink==1 and stat.S_IMODE(a.st_mode)==0o600 and 0<a.st_size<=4*1024*1024):
            raise RuntimeError('GUARDED_PREPARE_MEMBER_CUSTODY')
        raw=f.read(a.st_size+1)
        stamp=lambda x:(x.st_dev,x.st_ino,x.st_uid,x.st_gid,x.st_mode,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
        if len(raw)!=a.st_size or stamp(a)!=stamp(os.fstat(f.fileno())) or stamp(a)!=stamp(path.lstat()):
            raise RuntimeError('GUARDED_PREPARE_MEMBER_DRIFT')
    return raw


def guarded_json(raw):
    def unique(items):
        d={}
        for k,v in items:
            if k in d:raise RuntimeError('GUARDED_PREPARE_DUPLICATE_JSON')
            d[k]=v
        return d
    value=json.loads(raw,object_pairs_hook=unique)
    if type(value) is not dict:raise RuntimeError('GUARDED_PREPARE_JSON')
    return value


def guarded_contract(reg,intent,plan_raw,approval_raw,bridge_manifest,bridge_manifest_raw,source):
    """Validate and assemble the exact existing journal schema.
    This is preparation only; it never authorizes a service transition.
    The owner approval is a separately supplied, immutable record.
    """
    def require(ok,reason):
        if not ok:raise RuntimeError(reason)
    pin=lambda raw:hashlib.sha256(raw).hexdigest()
    require(type(intent) is dict and set(intent)=={'schemaVersion','candidate','checkpoint','maintenanceBootstrap','guardedRollback'} and type(intent['schemaVersion']) is int and intent['schemaVersion']==1,'GUARDED_PREPARE_INTENT_SCHEMA')
    require(intent['candidate']==reg['candidate']==reg['sourceSHA'] and intent['checkpoint']==reg['checkpoint'],'GUARDED_PREPARE_INTENT_IDENTITY')
    source=Path(source)
    maintenance=runpy.run_path(str(source/'browsing-pair-maintenance.py'),run_name='guarded_prepare_maintenance')
    bridge=runpy.run_path(str(source/'browsing-pair-guarded-rollback.py'),run_name='guarded_prepare_bridge')
    cut=runpy.run_path(str(source/'browsing-pair-cutover.py'),run_name='guarded_prepare_cutover')
    result=copy.deepcopy(reg)
    result['maintenanceBootstrap']=copy.deepcopy(intent['maintenanceBootstrap'])
    result['guardedRollback']=copy.deepcopy(intent['guardedRollback'])
    m=maintenance['plan'](result);b=bridge['binding'](result)
    require(m is not None and b is not None,'GUARDED_PREPARE_REQUIRED')
    require(pin(plan_raw)==m['externalFencePlanSha256'] and pin(approval_raw)==m['activationApprovalSha256']==b['admissionSha256'],'GUARDED_PREPARE_EVIDENCE_PIN')
    require(pin(bridge_manifest_raw)==b['manifestSha256'] and bridge_manifest==guarded_json(bridge_manifest_raw) and bridge_manifest['sourceCommit']==b['sourceSHA'],'GUARDED_PREPARE_BRIDGE_MANIFEST')
    require(all(bridge_manifest['files'].get(k)==v for k,v in b['guardHashes'].items()),'GUARDED_PREPARE_BRIDGE_GUARDS')
    plan=guarded_json(plan_raw)
    require(plan['inventory']['bootId']==m['bootId'],'GUARDED_PREPARE_BOOT')
    w=plan.get('witnesses')
    require(type(w) is dict and set(w)=={'protected','oldUnixInodes','restoredExecutables'},'GUARDED_PREPARE_WITNESSES')
    require(maintenance['digest'](w['protected'])==m['browserIdentitySha256'],'GUARDED_PREPARE_BROWSER_PIN')
    old=w['oldUnixInodes']
    require(type(old) is list and old==sorted(set(old)) and len(old)<=4096 and all(type(i) is int and i>0 for i in old),'GUARDED_PREPARE_OLD_INODES')
    tcp=runpy.run_path(str(source/'browsing-pair-host-fence.py'),run_name='guarded_prepare_tcp')
    unix=runpy.run_path(str(source/'browsing-pair-legacy-unix-fence.py'),run_name='guarded_prepare_unix')
    generation=result['checkpoint'].rsplit('-',1)[-1]
    tcp['render'](generation,plan['plan']['tcp']['ports'])
    baseline=plan['plan']['unix']['directoryBaseline']
    require(type(baseline) is dict and set(baseline)==set(unix['PATHS']),'GUARDED_PREPARE_UNIX_SET')
    require(all(type(v) is dict and set(v)=={'dev','ino','uid','gid','mode'} and all(type(x) is int for x in v.values()) and v['dev']>=0 and v['ino']>0 and (v['uid'],v['gid'],v['mode'])==(993,1001,0o710) for v in baseline.values()),'GUARDED_PREPARE_UNIX_BASELINE')
    producer=runpy.run_path(str(source/'browsing-pair-producer-transition.py'),run_name='guarded_prepare_producer')
    expected_policy={'schemaVersion':1,'kind':'bounded-maintenance-restart','administratorModel':'trusted_cooperative_admin','historicalEngineReplayAllowed':False,'externalDeliveryGuarantee':'not_proven','externalRetryRiskExplicitlyAccepted':True,'producerScope':sorted(producer['UNITS']),'requireCompleteNativeExclusion':True}
    require(type(plan.get('restartPolicy')) is dict and type(plan['restartPolicy'].get('schemaVersion')) is int and plan['restartPolicy']==expected_policy,'GUARDED_PREPARE_RESTART_POLICY')
    require(type(w['restoredExecutables']) is dict and set(w['restoredExecutables'])==set(producer['UNITS'])-{producer['WATCHDOG']},'GUARDED_PREPARE_PRODUCER_SET')
    require(all(type(v) is dict and set(v)=={'uid','executableSha256'} and type(v['uid']) is int and v['uid']>=0 and re.fullmatch('[0-9a-f]{64}',v['executableSha256']) for v in w['restoredExecutables'].values()),'GUARDED_PREPARE_PRODUCER_PIN')
    # Exact approval binding, with no implicit wildcard or automatically
    # generated approval. This schema is not itself activation permission:
    # the independent host admission denials remain in force.
    expected={'schemaVersion':1,'kind':'owner-maintenance-admission','candidate':result['candidate'],'checkpoint':result['checkpoint'],'incumbent':result['rollback'],'bridge':b['sourceSHA'],'bridgeManifestSha256':b['manifestSha256'],'bootId':m['bootId'],'externalFencePlanSha256':m['externalFencePlanSha256'],'browserIdentitySha256':m['browserIdentitySha256'],'outstandingInventorySha256':m['outstandingInventorySha256'],'unknownOutcomePolicy':m['unknownOutcomePolicy']}
    if b['schemaVersion']==2:expected.update(schemaVersion=2,predecessor=b['predecessor'])
    require(guarded_json(approval_raw)==expected,'GUARDED_PREPARE_APPROVAL_BINDING')
    # The checkpoint pin is added only after the existing checkpoint
    # mechanism completes. Validate the real cutover schema whenever present.
    if 'checkpointManifestSha256' in result:cut['binding'](result)
    return result


def load_guarded_intent():
    raw=guarded_member(B/'guarded-prepare-intent.json')
    i=guarded_json(raw)
    if not re.fullmatch('[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}',i.get('checkpoint','')):
        raise RuntimeError('GUARDED_PREPARE_GENERATION')
    return raw,i


def verify_guarded_inputs(reg,source,deploy,intent_raw,*,deployment_lock=None,prepared=False):
    current,i=load_guarded_intent()
    if current!=intent_raw:raise RuntimeError('GUARDED_PREPARE_INTENT_DRIFT')
    g=i['checkpoint'].rsplit('-',1)[-1]
    plan=guarded_member(B/('maintenance-plan-'+g+'.json'))
    approval=guarded_member(B/('maintenance-admission-'+g+'.json'))
    tree=deploy['release']({'bridge':i['guardedRollback']['sourceSHA']},'bridge')
    manifest=deploy['verify'](tree)
    if deploy['pair_required'](tree) is not False:raise RuntimeError('GUARDED_PREPARE_BRIDGE_PAIR')
    deploy['preservation_admission'](tree)
    result=guarded_contract(reg,i,plan,approval,manifest,(tree/'release.json').read_bytes(),source)
    if result['guardedRollback']['schemaVersion']==2:
        if prepared:verify_prepared_successor(result,source,deploy,deployment_lock)
        else:successor_evidence(result,source,deployment_lock)
    # All observations are fresh and independently obtained. Root namespace
    # admission and no-replay are intentionally NOT inferred here.
    m=result['maintenanceBootstrap'];w=runpy.run_path(str(source/'browsing-pair-independent-witness.py'),run_name='guarded_prepare_witness')
    live=runpy.run_path(str(source/'browsing-pair-live-witness.py'),run_name='guarded_prepare_live')
    identity=live['proc_identity'](m['incumbentPid'])
    if identity[0]!=m['incumbentStartTicks'] or Path('/proc/sys/kernel/random/boot_id').read_text().strip()!=m['bootId']:
        raise RuntimeError('GUARDED_PREPARE_INCUMBENT_DRIFT')
    a=w['outstanding']();z=w['outstanding']()
    if a!=z or w['digest'](a)!=m['outstandingInventorySha256']:raise RuntimeError('GUARDED_PREPARE_QUEUE_DRIFT')
    if w['digest'](w['protected']())!=m['browserIdentitySha256']:raise RuntimeError('GUARDED_PREPARE_BROWSER_DRIFT')
    if live['proc_identity'](m['incumbentPid'])!=identity or load_guarded_intent()[0]!=intent_raw:
        raise RuntimeError('GUARDED_PREPARE_OBSERVATION_DRIFT')
    return result,tree


def successor_evidence(reg,source,lock):
    """Protected pre-prepare observation, before any registry/operator change.
    Called under the deployment lock; managed caller also owns broker.lock.
    The reviewed observer is pinned to exact sealed and installed bytes.
    """
    if lock is None or os.getuid()!=0 or os.geteuid()!=0:
        raise RuntimeError('SUCCESSOR_PREPARE_LOCK_REQUIRED')
    fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
    operator=B/'premerge-provision.py';protected(operator)
    if digest(operator)!='82c773605d2ec244a7b8fabd9d4a645c147c6e902b14d8890c6daba2a4c71fcc' or operator.read_bytes()!=(source/operator.name).read_bytes():
        raise RuntimeError('SUCCESSOR_PREPARE_OBSERVER_PIN')
    observer=runpy.run_path(str(operator),run_name='successor_prepare_observer')
    snapshot=observer['seal_snapshot'](lock)
    witness=snapshot.get('terminalGuardedRollback')
    if type(witness) is not dict or snapshot.get('loadedRelease')!=reg['rollback'] or int(snapshot['runtime']['MainPID'])!=reg['oldPid']:
        raise RuntimeError('SUCCESSOR_PREPARE_LIVE_IDENTITY')
    rr=observer['raw'](B/'registry.json',4*1024*1024)
    jr=observer['raw'](B/'transaction.json',4*1024*1024)
    if observer['digest'](rr)!=snapshot['registrySha256'] or observer['digest'](jr)!=snapshot['transactionSha256']:
        raise RuntimeError('SUCCESSOR_PREPARE_PREDECESSOR_DRIFT')
    # seal_snapshot already authenticated the historical operator inventory.
    prior=runpy.run_path(str(B/'browsing-pair-cutover.py'),run_name='successor_prior_cutover')
    bridge=runpy.run_path(str(source/'browsing-pair-guarded-rollback.py'),run_name='successor_bridge')
    bridge['successor_binding'](reg,rr,jr,prior['validate'],witness)
    ingress=runpy.run_path(str(source/'browsing-pair-ingress-publication.py'))
    publication=runpy.run_path(str(source/'browsing-pair-publication.py'))
    replay=runpy.run_path(str(source/'browsing-pair-replay-publication.py'))
    fd=ingress['open_production_parent']()
    try:
        hold=publication['read_member'](fd,replay['NAME'],0)
        resume=publication['read_member'](fd,replay['RESUME_NAME'],0)
    finally:os.close(fd)
    if hold!=replay['expected'](witness['checkpoint'].rsplit('-',1)[-1],guarded_json(jr)) or resume is not None:
        raise RuntimeError('SUCCESSOR_PREPARE_DENY_ONLY_REQUIRED')
    if observer['digest'](hold)!=witness['replayHoldSha256'] or observer['seal_snapshot'](lock)!=snapshot:
        raise RuntimeError('SUCCESSOR_PREPARE_WITNESS_DRIFT')
    return rr,jr,witness,hold

def observe_retained(reg,source,deploy,gates,prior_raw):
    runtime=runpy.run_path(str(source/'browsing-pair-runtime.py'))
    publication=runpy.run_path(str(source/'browsing-pair-publication.py'))
    live=runpy.run_path(str(source/'browsing-pair-live-witness.py'))
    pid=reg['oldPid'];identity=live['proc_identity'](pid)
    root=runtime['LEASE']
    metadata=runtime['lease_metadata'](root.lstat())
    fd=os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        originals=publication['snapshot'](fd,0)
        pair=reg['browsingPair']
        result=runtime['retained_plan'](deploy['release'](reg,'candidate'),
            B/'browsing-releases'/pair['consoleSHA']/pair['browsingSHA'],pair,gates['show'],
            reg['guardedRollback'],guarded_json(prior_raw)['binding']['plan'],
            publication['inventory'](originals),metadata)
        if (result['baseline']['consolePid']!=pid or runtime['incumbent_lease'](pid,metadata) is not True
                or live['proc_identity'](pid)!=identity or publication['snapshot'](fd,0)!=originals
                or gates['show']('console-mcp.service','MainPID')!=str(pid)):
            raise RuntimeError('PAIR_RETAINED_OBSERVATION_DRIFT')
        return result,publication['retained_record'](originals,result)
    finally:os.close(fd)


def verify_prepared_successor(reg,source,deploy,lock):
    if lock is None:raise RuntimeError('SUCCESSOR_VALIDATE_LOCK_REQUIRED')
    m=runpy.run_path(str(source/'browsing-pair-root-session.py'))
    session=m['RootSession'](lock,reg,deploy)
    try:
        prior,hold=session.successor_checkpoint()
        if session.read_member('transaction.json')!=prior:
            raise RuntimeError('SUCCESSOR_VALIDATE_PREDECESSOR_DRIFT')
        i=runpy.run_path(str(source/'browsing-pair-ingress-publication.py'))
        p=runpy.run_path(str(source/'browsing-pair-publication.py'))
        r=runpy.run_path(str(source/'browsing-pair-replay-publication.py'))
        fd=i['open_production_parent']()
        try:
            if p['read_member'](fd,r['NAME'],0)!=hold or p['read_member'](fd,r['RESUME_NAME'],0) is not None:
                raise RuntimeError('SUCCESSOR_VALIDATE_DENY_ONLY_REQUIRED')
        finally:os.close(fd)
        plan=reg['browsingRuntimePlan']
        gates=runpy.run_path(str(source/'gates.py'),run_name='successor_validate_gates')
        if plan['schemaVersion']==2:
            actual,raw=observe_retained(reg,source,deploy,gates,prior)
            if actual!=plan or raw!=(B/'checkpoints'/reg['checkpoint']/'retained-pair-files.json').read_bytes():
                raise RuntimeError('PAIR_RETAINED_CHECKPOINT_DRIFT')
        elif deploy['pair_runtime_plan'](deploy['release'](reg,'candidate'),reg['browsingPair'],gates['show'])!=plan:
            raise RuntimeError('PAIR_RUNTIME_PLAN_DRIFT')
        if session.successor_checkpoint()!=(prior,hold):
            raise RuntimeError('SUCCESSOR_VALIDATE_ARCHIVE_DRIFT')
    finally:session.close()


def capture_successor_checkpoint(generation,pid,*,destination,reg,source,lock,deploy,gates):
    rr,jr,witness,hold=successor_evidence(reg,source,lock)
    dest=checkpoint(generation,pid,destination=destination)
    archive=dest/'deployment-controller'
    if (archive/'registry.json').read_bytes()!=rr or (archive/'transaction.json').read_bytes()!=jr:
        raise RuntimeError('SUCCESSOR_CHECKPOINT_PREDECESSOR_DRIFT')
    raw=(json.dumps(witness,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode()
    records=[('successor-predecessor-witness.json',raw),('successor-predecessor-hold',hold)]
    if reg['browsingRuntimePlan']['schemaVersion']==2:
        plan,original=observe_retained(reg,source,deploy,gates,jr)
        if plan!=reg['browsingRuntimePlan']:raise RuntimeError('PAIR_RETAINED_PLAN_DRIFT')
        retained=dest/'dropins'/'91-paired-runtime.conf'
        if digest(retained)!=plan['baseline']['retainedFiles'][str(SYSTEM/'console-mcp.service.d'/'91-paired-runtime.conf')]:
            raise RuntimeError('PAIR_RETAINED_CHECKPOINT_CONSOLE_DRIFT')
        retained.unlink()
        records.append(('retained-pair-files.json',original))
    for name,data in records:
        with os.fdopen(os.open(dest/name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as f:
            f.write(data);f.flush();os.fsync(f.fileno())
    if reg['browsingRuntimePlan']['schemaVersion']==2 and observe_retained(reg,source,deploy,gates,jr)!=(plan,original):
        raise RuntimeError('PAIR_RETAINED_CAPTURE_DRIFT')
    if successor_evidence(reg,source,lock)!=(rr,jr,witness,hold):
        raise RuntimeError('SUCCESSOR_CHECKPOINT_CAPTURE_DRIFT')
    return dest

def check_pending():
    state = B / 'transaction.json'
    if state.exists() and load(state)['phase'] not in ('committed', 'rolled_back'):
        raise RuntimeError('Recover the pending production transaction before preparation')


def current_release(gates):
    # Read the actual loaded mount namespace contract, never the historical registry.
    bindings = gates['show']('console-mcp.service', 'BindReadOnlyPaths').split()
    sources = [entry.split(':')[0] for entry in bindings
               if len(entry.split(':')) >= 2 and entry.split(':')[1] == str(L / 'dist')]
    if len(sources) != 1:
        raise RuntimeError('Active release binding is ambiguous')
    tree = Path(sources[0]).parent
    if tree.is_symlink() or tree.resolve().parent != STORE_SELECTOR(B).resolve():
        raise RuntimeError('Active runtime is not a protected versioned release')
    return tree


def checkpoint(generation, pid, *, destination=None):
    dest = B / 'checkpoints' / generation if destination is None else destination
    dest.mkdir(parents=True, mode=0o700)
    shutil.copyfile(SYSTEM / 'console-mcp.service', dest / 'console-mcp.service')
    shutil.copytree(SYSTEM / 'console-mcp.service.d', dest / 'dropins')
    shutil.copyfile('/etc/console-mcp/console-mcp.env', dest / 'environment')
    (dest / 'process-environment').write_bytes(Path(f'/proc/{pid}/environ').read_bytes())
    originals = dest / 'deployment-controller'
    originals.mkdir(mode=0o700)
    for name in (*OPERATORS, 'registry.json', 'transaction.json', 'browser-baseline.json', 'browser-processes.json', 'target-id', 'sandbox-result.json', 'rollback-sandbox-result.json'):
        if (B / name).is_file():
            shutil.copyfile(B / name, originals / name)
    sandbox = dest / 'sandbox-units'
    sandbox.mkdir(mode=0o700)
    for role in ('candidate', 'rollback'):
        unit = Path('/run/systemd/system/console-mcp-' + role + '-check.service')
        if unit.is_file():
            shutil.copyfile(unit, sandbox / unit.name)
        dropins = unit.with_name(unit.name + '.d')
        if dropins.is_dir():
            shutil.copytree(dropins, sandbox / dropins.name)
    for path in dest.rglob('*'):
        path.chmod(0o700 if path.is_dir() else 0o600)
    return dest


def publish_guarded_checkpoint(generation,pid,checkpoint_module,identity,*,capture=checkpoint,uid=0):
    """Publish or reuse only a complete, exact pre-effect checkpoint.
    Caller holds the administrative flock and verified sealed owner intent.
    """
    if not re.fullmatch(r'[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}',generation):
        raise RuntimeError('PREPARE_CHECKPOINT_GENERATION')
    parent=B/'checkpoints'
    parent.mkdir(mode=0o700,exist_ok=True)
    st=parent.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid!=uid or st.st_mode&0o022:
        raise RuntimeError('PREPARE_CHECKPOINT_PARENT')
    final=parent/generation
    existing=os.path.lexists(final)
    with tempfile.TemporaryDirectory(prefix='.prepare-checkpoint-',dir=parent) as directory:
        staged=Path(directory)/generation
        capture(generation,pid,destination=staged)
        receipt=staged/'prepare-origin.json'
        with os.fdopen(os.open(receipt,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,0o600),'wb') as stream:
            stream.write((json.dumps(identity,sort_keys=True,separators=(',',':'),allow_nan=False)+'\n').encode())
            stream.flush();os.fsync(stream.fileno())
        pin=checkpoint_module['seal'](staged,generation,uid)
        if existing:
            try:
                checkpoint_module['verify'](final,generation,pin,uid)
            except (OSError,ValueError,RuntimeError) as error:
                raise RuntimeError('PREPARE_CHECKPOINT_REVIEW_REQUIRED') from error
            return final,pin,True
        if os.path.lexists(final):
            raise RuntimeError('PREPARE_CHECKPOINT_PUBLICATION_RACE')
        # Cooperating root operators serialize through the existing lock.
        staged.rename(final)
        fd=os.open(parent,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:os.fsync(fd)
        finally:os.close(fd)
        checkpoint_module['verify'](final,generation,pin,uid)
        return final,pin,False


def stop_check(unit):
    command = ['/usr/bin/systemctl', 'stop', unit]
    stopped = subprocess.run(command, capture_output=True, text=True, timeout=45, check=False)
    if stopped.returncode == 0:
        return
    loaded = subprocess.run(
        ['/usr/bin/systemctl', 'show', unit, '-p', 'LoadState', '--value'],
        capture_output=True, text=True, timeout=10, check=False,
    )
    if loaded.returncode == 0 and loaded.stdout.strip() == 'not-found':
        return
    raise subprocess.CalledProcessError(
        stopped.returncode, command, output=stopped.stdout, stderr=stopped.stderr,
    )


def configure_check(role, tree, port, deploy, reg):
    unit = 'console-mcp-' + role + '-check.service'
    stop_check(unit)
    path = Path('/run/systemd/system') / unit
    dropins = path.with_name(unit + '.d')
    dropins.mkdir(exist_ok=True)
    allowed = {'90-validation.conf'} | {p.name for p in (SYSTEM / 'console-mcp.service.d').glob('*.conf') if p.name != '90-versioned-runtime.conf'}
    if any(p.name not in allowed for p in dropins.iterdir()):
        raise RuntimeError('Unexpected sandbox drop-in preserved; review before preparation')
    deploy['atomic'](path, (SYSTEM / 'console-mcp.service').read_bytes(), 0o644)
    for source in (SYSTEM / 'console-mcp.service.d').glob('*.conf'):
        if source.name != '90-versioned-runtime.conf':
            deploy['atomic'](dropins / source.name, source.read_bytes(), 0o644)
    scratch = Path('/var/lib/console-mcp/deployment-check') / reg['checkpoint'] / role
    import pwd
    owner = pwd.getpwnam('console-mcp')
    for directory in (scratch.parent, scratch):
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chown(directory, owner.pw_uid, owner.pw_gid)
    for name in ('run', 'log', 'transcript', 'workspace'):
        directory = scratch / name
        directory.mkdir(parents=True, exist_ok=True, mode=0o700)
        os.chown(directory, owner.pw_uid, owner.pw_gid)
    env_path = B / (role + '-probe.env')
    values = {
        'CONSOLE_MCP_BEARER_TOKEN': secrets.token_urlsafe(48),
        'CONSOLE_MCP_AUTH_MODE': 'bearer', 'CONSOLE_MCP_HOST': '127.0.0.1',
        'CONSOLE_MCP_PORT': str(port), 'CONSOLE_MCP_MANAGED_RUNTIME': 'smoke-test',
        'CONSOLE_MCP_RELEASE_PROBE': '1', 'CONSOLE_MCP_INTERACTIVE_UID': '1000',
        'CONSOLE_MCP_DEPLOY_ROLE': role,
        'CONSOLE_MCP_WORKSPACE_ROOT': str(scratch / 'workspace'),
    }
    deploy['atomic'](env_path, ''.join(k + '=' + v + '\n' for k, v in values.items()).encode())
    # Sandbox probes intentionally use bearer auth. Production's inherited Network
    # Tunnel Unix socket belongs only to the OAuth runtime and must never leak
    # into rollback/candidate isolated checks (systemd applies UnsetEnvironment last).
    lines = ['[Service]', 'BindPaths=', 'BindReadOnlyPaths=', 'ExecStartPost=', 'Restart=no',
             'EnvironmentFile=' + str(env_path),
             'UnsetEnvironment=CONSOLE_MCP_NETWORK_TUNNEL_SOCKET CONSOLE_MCP_NETWORK_TUNNEL_GID CONSOLE_MCP_LOOPING_TUNNEL_SOCKET CONSOLE_MCP_LOOPING_TUNNEL_GID CONSOLE_MCP_REPO_TUNNEL_SOCKET CONSOLE_MCP_REPO_TUNNEL_GID CONSOLE_MCP_PRESERVATION_SOCKET CONSOLE_MCP_PRESERVATION_BUNDLE_SHA256 CONSOLE_MCP_PRESERVATION_CONFIG_SHA256']
    lines.extend('BindReadOnlyPaths=' + str(tree / n) + ':' + str(L / n)
                 for n in deploy['PARTS'] if (tree / n).exists())
    lines.extend('BindPaths=' + str(scratch / n) + ':' + str(L / 'var' / n)
                 for n in ('run', 'log', 'transcript'))
    lines += ['ExecStartPost=/usr/bin/python3 -I ' + str(B / 'permissions-check.py'),
              'ExecStartPost=/usr/bin/pwsh -NoProfile -File ' + str(B / 'diagnostic-test.ps1'),
              'ExecStartPost=/usr/bin/node ' + str(B / 'lease-check.mjs')]
    deploy['atomic'](dropins / '90-validation.conf', ('\n'.join(lines) + '\n').encode(), 0o644)


def native_proof_diagnostic(result, target):
    if not isinstance(result, dict):
        return {'status': 'DESKTOP_AGENT_INVALID_RESPONSE', 'reason': 'RESULT_NOT_OBJECT', 'targetId': target}
    evidence = result.get('evidence') if isinstance(result.get('evidence'), dict) else {}
    evidence_fields = ('host', 'os', 'userId', 'guiSessionId', 'browserPid', 'processStartedAt',
                       'profile', 'display', 'windowId', 'cdpWindowId', 'endpoint', 'browserInstance',
                       'targetId', 'verificationStage', 'x11Diagnostic')
    diagnostic_fields = ('reason', 'correlationId', 'states', 'discovery_diagnostic')
    summary = {'status': result.get('status', 'DESKTOP_AGENT_UNKNOWN'),
               'targetId': target, 'requestId': result.get('requestId')}
    for key in diagnostic_fields:
        if key in result:
            summary[key] = result[key]
    summary['evidence'] = {key: evidence[key] for key in evidence_fields if key in evidence}
    return summary


def prepare(sha, source, deploy, gates, *, deployment_lock=None):
    check_pending()
    candidate = STORE_SELECTOR(B) / sha
    manifest = deploy['verify'](candidate)
    if manifest.get('sourceCommit') != sha or source != candidate / 'ops/ubuntu/deployment':
        raise RuntimeError('Run the preparation controller from the exact sealed candidate')
    old = current_release(gates)
    if old == candidate:
        raise RuntimeError('Candidate is already the loaded release')
    old_manifest = deploy['verify'](old)
    pair = deploy['pair_admission'](candidate)
    deploy['preservation_admission'](candidate)
    deploy['preservation_admission'](old)
    pid = int(gates['show']('console-mcp.service', 'MainPID'))
    health = gates['rpc'](pid, 3334, 'read_.system.console.health')
    if not health.get('ok') or health.get('pid') != pid or health.get('buildFingerprint') != old_manifest['buildFingerprint']:
        raise RuntimeError('Actual production health does not match the sealed rollback')
    guarded=load_guarded_intent() if pair is not None else None
    if guarded is None:gates['queue']()
    browser = gates['browser']()
    processes = gates['browser_processes']()
    target = (B / 'target-id').read_text().strip()
    if not any(t[0] == target and t[1] == 'page' for t in browser['cdp']['9224']['targets']):
        raise RuntimeError('Preserved visible target is no longer present')
    proof = gates['agent']('verify', targetId=target)
    if not isinstance(proof, dict) or proof.get('ok') is not True:
        detail = native_proof_diagnostic(proof, target)
        raise RuntimeError('NATIVE_PROOF_DENIED:' + json.dumps(detail, sort_keys=True, separators=(',', ':')))
    retained = guarded is not None and guarded[1].get('guardedRollback',{}).get('schemaVersion')==2 and os.path.lexists('/run/console-mcp-browser-leases')
    runtime_plan = deploy['pair_runtime_plan'](candidate,pair,gates['show']) if pair is not None and not retained else None
    if runtime_plan is not None and runtime_plan['baseline']['consolePid'] != pid:
        raise RuntimeError('PAIR_RUNTIME_PID_DRIFT')
    generation = guarded[1]['checkpoint'] if guarded is not None else time.strftime('%Y%m%dT%H%M%SZ', time.gmtime()) + '-' + uuid.uuid4().hex
    reg = dict(schemaVersion=2, candidate=sha, sourceSHA=sha, rollback=old.name, oldPid=pid,
               checkpoint=generation, preparedAt=time.time(), probePort=53446, rollbackProbePort=53447,
               targetPort=9224, expectedWindowCount=len(browser['windows']),
               expectedPageCount=sum(t[1] == 'page' for c in browser['cdp'].values() for t in c['targets']),
               rollbackRegistryFingerprint=health['canonicalRegistryFingerprint'],
               operatorHashes={name: digest(source / name) for name in OPERATORS})
    rollback_runtime=old
    if pair is not None:
        reg['browsingPair']=pair
        reg['browsingRuntimePlan']=runtime_plan
        reg,rollback_runtime=verify_guarded_inputs(reg,source,deploy,guarded[0],deployment_lock=deployment_lock)
        if retained:
            _,prior,_,_=successor_evidence(reg,source,deployment_lock)
            reg['browsingRuntimePlan'],_=observe_retained(reg,source,deploy,gates,prior)
    if pair is None:
        saved_checkpoint=checkpoint(generation,pid)
    else:
        checkpoint_module=runpy.run_path(str(source/'browsing-pair-checkpoint.py'),run_name='pair_checkpoint')
        origin=dict(schemaVersion=1,candidate=sha,checkpoint=generation,incumbent=old.name,
                    processIdentity=gates['process_identity'](pid),guardedIntentSha256=hashlib.sha256(guarded[0]).hexdigest())
        if reg['guardedRollback']['schemaVersion']==2:
            from functools import partial
            capture=partial(capture_successor_checkpoint,reg=reg,source=source,lock=deployment_lock,deploy=deploy,gates=gates)
            saved_checkpoint,pin,reused=publish_guarded_checkpoint(generation,pid,checkpoint_module,origin,capture=capture)
        else:
            saved_checkpoint,pin,reused=publish_guarded_checkpoint(generation,pid,checkpoint_module,origin)
        reg['checkpointManifestSha256']=pin
        if gates['process_identity'](pid)!=origin['processIdentity'] or int(gates['show']('console-mcp.service','MainPID'))!=pid:
            raise RuntimeError('PREPARE_CHECKPOINT_INCUMBENT_DRIFT')
        if reused:
            fence=runpy.run_path(str(source/'browsing-pair-release-fence.py'),run_name='prepare_retirement_fence')
            service=runpy.run_path(str(source/'browsing-pair-host-service.py'),run_name='prepare_retirement_service')
            if fence['require_retired'](service['empty']) is not True:
                raise RuntimeError('PREPARE_CHECKPOINT_REVIEW_REQUIRED')
        checkpoint_module['verify_console_config'](saved_checkpoint,generation,reg['checkpointManifestSha256'],SYSTEM/'console-mcp.service',SYSTEM/'console-mcp.service.d',Path('/etc/console-mcp/console-mcp.env'),retained_plan=reg['browsingRuntimePlan'] if reg['browsingRuntimePlan']['schemaVersion']==2 else None)
        checked,selected=verify_guarded_inputs(reg,source,deploy,guarded[0],deployment_lock=deployment_lock)
        if retained:
            _,prior,_,_=successor_evidence(reg,source, deployment_lock)
            actual,raw=observe_retained(reg,source,deploy,gates,prior)
            if actual!=reg['browsingRuntimePlan'] or raw!=(saved_checkpoint/'retained-pair-files.json').read_bytes():
                raise RuntimeError('PAIR_RETAINED_PREPARE_POST_DRIFT')
        if checked!=reg or selected!=rollback_runtime:raise RuntimeError('GUARDED_PREPARE_BINDING_DRIFT')
    for name in OPERATORS:
        deploy['atomic'](B / name, (source / name).read_bytes(), 0o644)
    deploy['atomic'](B / 'browser-baseline.json', json.dumps(browser).encode(), 0o644)
    deploy['atomic'](B / 'browser-processes.json', json.dumps(processes).encode(), 0o644)
    deploy['atomic'](B / 'registry.json', json.dumps(reg, indent=2).encode(), 0o644)
    configure_check('rollback', rollback_runtime, reg['rollbackProbePort'], deploy, reg)
    configure_check('candidate', candidate, reg['probePort'], deploy, reg)
    deploy['ctl']('daemon-reload')
    if int(gates['show']('console-mcp.service', 'MainPID')) != pid:
        raise RuntimeError('Production PID changed during preparation')
    result=dict(prepared=True,sourceSHA=sha,rollback=old.name,checkpoint=generation,productionRestarted=False)
    if pair is not None:
        result.update(checkpointReused=reused,checkpointManifestSha256=reg['checkpointManifestSha256'])
    print(json.dumps(result))


def attest_incumbent(reg,deploy,gates):
    expected=deploy['release'](reg,'rollback')
    unit='console-mcp.service'
    pid=reg.get('oldPid')
    if type(pid) is not int or pid<=0 or gates['show'](unit,'ActiveState')!='active':
        raise RuntimeError('VALIDATE_INCUMBENT_INACTIVE')
    if int(gates['show'](unit,'MainPID'))!=pid or current_release(gates)!=expected:
        raise RuntimeError('VALIDATE_INCUMBENT_IDENTITY_DRIFT')
    identity=gates['process_identity'](pid)
    manifest=deploy['verify'](expected)
    health=gates['rpc'](pid,3334,'read_.system.console.health')
    if (type(health) is not dict or health.get('ok') is not True or health.get('pid')!=pid
            or health.get('buildFingerprint')!=manifest.get('buildFingerprint')
            or not manifest.get('buildFingerprint')
            or not reg.get('rollbackRegistryFingerprint')
            or health.get('canonicalRegistryFingerprint')!=reg['rollbackRegistryFingerprint']):
        raise RuntimeError('VALIDATE_INCUMBENT_HEALTH_DRIFT')
    if gates['show'](unit,'ActiveState')!='active' or int(gates['show'](unit,'MainPID'))!=pid or current_release(gates)!=expected:
        raise RuntimeError('VALIDATE_INCUMBENT_OBSERVATION_DRIFT')
    if gates['process_identity'](pid)!=identity:raise RuntimeError('VALIDATE_INCUMBENT_PROCESS_DRIFT')
    return {'pid':pid,'release':expected.name,'processIdentity':identity,'buildFingerprint':manifest['buildFingerprint'],
            'registryFingerprint':reg['rollbackRegistryFingerprint']}


def admit_sandbox(reg,deploy,gates):
    incumbent=attest_incumbent(reg,deploy,gates)
    candidate=deploy['release'](reg,'candidate')
    rollback=deploy['release'](reg,'rollback') if reg.get('browsingPair') is None else deploy['release']({'bridge':reg['guardedRollback']['sourceSHA']},'bridge')
    manifests={role:{**deploy['verify'](tree),'expectedCatalog':gates['expected_catalog'](tree)} for role,tree in (('candidate',candidate),('rollback',rollback))}
    first=gates['sandbox_record']('candidate')
    old=gates['sandbox_record']('rollback')
    result=gates['verify_sandbox_set'](reg,incumbent,manifests,first,old,time.time())
    if gates['sandbox_record']('candidate')!=first or gates['sandbox_record']('rollback')!=old or attest_incumbent(reg,deploy,gates)!=incumbent:
        raise RuntimeError('SANDBOX_ADMISSION_DRIFT')
    return result


def retire_validation_check(unit, deploy, fence, service):
    # A restart timeout does not prove that systemd stopped the queued job.
    # Stop only the exact isolated unit owned by this validation attempt.
    if unit not in ('console-mcp-candidate-check.service','console-mcp-rollback-check.service'):
        raise RuntimeError('SANDBOX_RETIREMENT_SCOPE')
    try:
        deploy['ctl']('stop',unit)
    finally:
        # A failed stop or failed validation must still be independently
        # witnessed. Never start a successor while either cgroup is populated.
        try:
            if fence['require_retired'](service['empty']) is not True:
                raise RuntimeError('SANDBOX_RETIREMENT_UNVERIFIED')
        except Exception as error:
            raise RuntimeError('SANDBOX_RETIREMENT_REVIEW_REQUIRED') from error


def validate(sha, deploy, gates, *, admission, deployment_lock=None):
    admission.assert_empty()
    check_pending()
    reg = load(B / 'registry.json')
    if reg['sourceSHA'] != sha or reg['candidate'] != sha:
        raise RuntimeError('Prepared source identity mismatch')
    for name, expected in reg['operatorHashes'].items():
        protected(B / name)
        if digest(B / name) != expected:
            raise RuntimeError('Administrative controller drift')
    pair=deploy['check_pair_generation'](deploy['release'](reg,'candidate'),reg)
    incumbent=attest_incumbent(reg,deploy,gates)
    if pair is not None:
        checkpoint_module=runpy.run_path(str(B/'browsing-pair-checkpoint.py'),run_name='pair_checkpoint')
        checkpoint_module['verify_console_config'](B/'checkpoints'/reg['checkpoint'],reg['checkpoint'],reg['checkpointManifestSha256'],SYSTEM/'console-mcp.service',SYSTEM/'console-mcp.service.d',Path('/etc/console-mcp/console-mcp.env'),retained_plan=reg['browsingRuntimePlan'] if reg['browsingRuntimePlan']['schemaVersion']==2 else None)
    if pair is not None and reg['guardedRollback']['schemaVersion']!=2 and deploy['pair_runtime_plan'](deploy['release'](reg,'candidate'),pair,gates['show'])!=reg.get('browsingRuntimePlan'):
        raise RuntimeError('PAIR_RUNTIME_PLAN_DRIFT')
    guarded=load_guarded_intent() if pair is not None else None
    selected_rollback=None
    if guarded is not None:
        checked,selected_rollback=verify_guarded_inputs(reg,B,deploy,guarded[0],deployment_lock=deployment_lock,prepared=True)
        if checked!=reg:raise RuntimeError('GUARDED_VALIDATE_BINDING_DRIFT')
    else:gates['queue']()
    gates['verify_browser_snapshot'](reg)
    # Before starting either check, require fresh retirement of both fixed
    # units. A failed or orphaned prior validation must be reconciled first.
    fence=runpy.run_path(str(B/'browsing-pair-release-fence.py'),run_name='validation_release_fence')
    service=runpy.run_path(str(B/'browsing-pair-host-service.py'),run_name='validation_service_witness')
    fence['require_retired'](service['empty'])
    validation_id=uuid.uuid4().hex
    proofs={}
    # Candidate record is the commit marker for both checks. Invalidate any
    # previous marker before launching either isolated check.
    deploy['atomic'](B/'sandbox-result.json',json.dumps({'passed':False,'validationId':validation_id}).encode())
    for role, port in (('rollback', reg['rollbackProbePort']), ('candidate', reg['probePort'])):
        tree = selected_rollback if role=='rollback' and selected_rollback is not None else deploy['release'](reg, role)
        manifest = deploy['verify'](tree)
        unit = 'console-mcp-' + role + '-check.service'
        try:
            deploy['ctl']('restart', unit)
            if gates['show'](unit, 'ActiveState') != 'active':
                raise RuntimeError('Isolated check unit is not active')
            pid = int(gates['show'](unit, 'MainPID'))
            identity=gates['process_identity'](pid)
            health = gates['rpc'](pid, port, 'read_.system.console.health')
            catalog=gates['catalog_witness'](gates['rpc'](pid,port,None),gates['expected_catalog'](tree))
            if int(gates['show'](unit,'MainPID'))!=pid or gates['process_identity'](pid)!=identity:
                raise RuntimeError('SANDBOX_CATALOG_PROCESS_DRIFT')
            if not health.get('ok') or health.get('pid') != pid or health.get('buildFingerprint') != manifest['buildFingerprint']:
                raise RuntimeError('Isolated authenticated build verification failed')
            if role == 'rollback' and health['canonicalRegistryFingerprint'] != reg['rollbackRegistryFingerprint']:
                raise RuntimeError('Rollback registry differs from current production')
            gates['verify_browser_snapshot'](reg)
            proof = dict(passed=True, at=time.time(), validationId=validation_id, registrySha256=gates['proof_digest'](reg), checkpoint=reg['checkpoint'], incumbent=incumbent, registryFingerprint=health['canonicalRegistryFingerprint'],
                         buildFingerprint=health['buildFingerprint'], pid=pid, sourceSHA=sha, **catalog, **{role:reg[role]})
            if pair is not None:
                proof['browsingPair']=pair
                proof['browsingRuntimePlan']=reg['browsingRuntimePlan']
                proof['runtimeSHA']=tree.name
                proof['guardedRollback']=reg['guardedRollback']
                proof['maintenanceBootstrap']=reg['maintenanceBootstrap']
            proofs[role]=proof
        finally:
            retire_validation_check(unit,deploy,fence,service)
    deploy['check_pair_generation'](deploy['release'](reg,'candidate'),reg)
    if pair is not None and reg['guardedRollback']['schemaVersion']!=2 and deploy['pair_runtime_plan'](deploy['release'](reg,'candidate'),pair,gates['show'])!=reg.get('browsingRuntimePlan'):
        raise RuntimeError('PAIR_RUNTIME_PLAN_DRIFT')
    if guarded is not None:
        checked,selected=verify_guarded_inputs(reg,B,deploy,guarded[0],deployment_lock=deployment_lock,prepared=True)
        if checked!=reg or selected!=selected_rollback:raise RuntimeError('GUARDED_VALIDATE_POST_DRIFT')
    if attest_incumbent(reg,deploy,gates)!=incumbent:
        raise RuntimeError('VALIDATE_INCUMBENT_POST_DRIFT')
    # All operator pins were verified above. A stopped MainPID alone is
    # insufficient: require stable idle systemd state and empty cgroups.
    fence['require_retired'](service['empty'])
    admission.assert_empty()
    proofs['candidate']['rollbackProofSha256']=gates['proof_digest'](proofs['rollback'])
    deploy['atomic'](B/'rollback-sandbox-result.json',json.dumps(proofs['rollback'],indent=2).encode())
    deploy['atomic'](B/'sandbox-result.json',json.dumps(proofs['candidate'],indent=2).encode())
    print(json.dumps(dict(validated=True, sourceSHA=sha, productionRestarted=False)))


def validate_with_admission(sha,deploy,gates,*,deployment_lock=None):
    """Existing administrative lock must already be held by main.
    Hold the exact shared/exclusive boundary from before validation's queue
    witness through durable proof publication; never create/repair the fence.
    """
    reg=load(B/'registry.json')
    if reg.get('sourceSHA')!=sha or reg.get('candidate')!=sha:
        raise RuntimeError('Prepared source identity mismatch')
    name='admission-lock.py'
    member=B/name
    protected(member)
    before=member.lstat()
    if not stat.S_ISREG(before.st_mode) or before.st_uid!=0 or before.st_nlink!=1 or before.st_mode&0o022 or not 0<before.st_size<=65536:
        raise RuntimeError('VALIDATION_ADMISSION_HELPER_CUSTODY')
    stamp=lambda s:(s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
    fd=os.open(member,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    with os.fdopen(fd,'rb') as stream:
        if stamp(os.fstat(stream.fileno()))!=stamp(before):
            raise RuntimeError('VALIDATION_ADMISSION_HELPER_DRIFT')
        raw=stream.read(65537)
        if len(raw)!=before.st_size or stamp(os.fstat(stream.fileno()))!=stamp(before) or stamp(member.lstat())!=stamp(before):
            raise RuntimeError('VALIDATION_ADMISSION_HELPER_DRIFT')
    if hashlib.sha256(raw).hexdigest()!=reg.get('operatorHashes',{}).get(name):
        raise RuntimeError('VALIDATION_ADMISSION_HELPER_PIN')
    # Execute the verified bytes, not a second pathname lookup. The
    # module is registered because dataclasses resolves its annotations.
    import types
    module=types.ModuleType('validation_admission_'+uuid.uuid4().hex)
    module.__file__=str(member)
    sys.modules[module.__name__]=module
    try:
        exec(compile(raw,str(member),'exec'),module.__dict__)
        with module.Fence(module.production_boundary(),'exclusive',15) as fence:
            fence.assert_empty()
            if load(B/'registry.json')!=reg:
                raise RuntimeError('VALIDATION_ADMISSION_REGISTRY_DRIFT')
            # validate checks every installed operator pin, candidate and
            # rollback, existing queue/guarded-intent and browser gates.
            validate(sha,deploy,gates,admission=fence,**({} if deployment_lock is None else {'deployment_lock':deployment_lock}))
    finally:
        sys.modules.pop(module.__name__,None)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('prepare', 'validate'))
    parser.add_argument('--sha', required=True)
    args = parser.parse_args()
    if os.geteuid() != 0 or not re.fullmatch('[0-9a-f]{40}', args.sha):
        raise RuntimeError('Root and exact master SHA required')
    for path in (B, STORE_SELECTOR(B), B / 'deploy.py', B / 'gates.py'):
        protected(path)
    source = Path(__file__).resolve().parent
    # Only installed protected code or the fully verified sealed candidate may run.
    if source not in (B, STORE_SELECTOR(B) / args.sha / 'ops/ubuntu/deployment'):
        raise RuntimeError('Unsealed preparation controller')
    deploy = runpy.run_path(str(B / 'deploy.py'), run_name='controller_library')
    if source != B:
        manifest = deploy['verify'](STORE_SELECTOR(B) / args.sha)
        if manifest.get('sourceCommit') != args.sha:
            raise RuntimeError('Candidate source attestation mismatch')
        # The installed verifier authenticates the new controller first. Preparation
        # then uses that sealed controller's runtime parts, not stale loaded constants.
        deploy = runpy.run_path(str(source / 'deploy.py'), run_name='sealed_controller_library')
    gates = runpy.run_path(str(source / 'gates.py'), run_name='gate_library')
    with (B / 'lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action == 'prepare':
            prepare(args.sha, source, deploy, gates, deployment_lock=lock)
        else:
            validate_with_admission(args.sha, deploy, gates,deployment_lock=lock)


if __name__ == '__main__':
    main()
