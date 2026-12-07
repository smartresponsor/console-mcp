#!/usr/bin/python3
"""Independently reviewed root-only administrative provisioning. Never modifies the production broker."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import tempfile
import time
import uuid

BASE=Path('/opt/console-mcp-deploy')
INCOMING=BASE/'premerge-incoming'
INPUT=BASE/'premerge-inputs'
EVIDENCE=BASE/'premerge-evidence'
POLICY=BASE/'premerge-policy.json'
SIGNERS=BASE/'premerge-allowed-signers'
OPS=('premerge-admission.py','premerge-bwrap-launcher.py','premerge-provision.py')
SHA=re.compile('[0-9a-f]{40}')
DIGEST=re.compile('[0-9a-f]{64}')
ENV={'PATH':'/usr/bin:/bin','HOME':'/nonexistent','LC_ALL':'C','GIT_CONFIG_NOSYSTEM':'1','GIT_CONFIG_GLOBAL':'/dev/null','GIT_NO_REPLACE_OBJECTS':'1','GIT_TERMINAL_PROMPT':'0','GIT_ALLOW_PROTOCOL':'file'}

def unique(pairs):
    d={}
    for k,v in pairs:
        if k in d:raise ValueError('PROVISION_DUPLICATE_KEY')
        d[k]=v
    return d

def protect(path,directory=False):
    path=Path(path)
    if not path.is_absolute() or '..' in path.parts:raise ValueError('PROVISION_PATH')
    for p in (*reversed(path.parents),path):
        s=p.lstat()
        if s.st_uid!=0 or s.st_mode&0o022 or stat.S_ISLNK(s.st_mode):raise PermissionError('PROVISION_UNTRUSTED_PATH')
        if p!=path or directory:
            if not stat.S_ISDIR(s.st_mode):raise PermissionError('PROVISION_DIRECTORY')
        elif not stat.S_ISREG(s.st_mode) or s.st_nlink!=1:raise PermissionError('PROVISION_FILE')
    return path

def raw(path,limit=512*1024*1024):
    path=protect(path)
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as f:
        a=os.fstat(f.fileno())
        if a.st_size>limit:raise ValueError('PROVISION_SIZE')
        b=f.read(limit+1);c=os.fstat(f.fileno());n=path.lstat()
        stamp=lambda x:(x.st_dev,x.st_ino,x.st_mode,x.st_uid,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
        if len(b)!=a.st_size or stamp(a)!=stamp(c) or stamp(a)!=stamp(n):raise ValueError('PROVISION_CHANGED')
        return b

def digest(b):return hashlib.sha256(b).hexdigest()
def read_json(path):return json.loads(raw(path,16*1024*1024),object_pairs_hook=unique)
def write(path,data,mode=0o600):
    fd=os.open(path,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW,mode)
    with os.fdopen(fd,'wb') as f:
        f.write(data);f.flush();os.fsync(f.fileno())
    path.chmod(mode)

def sync(path):
    fd=os.open(path,os.O_DIRECTORY|os.O_NOFOLLOW)
    try:os.fsync(fd)
    finally:os.close(fd)

def ensure_dir(p):
    if not os.path.lexists(p):
        p.mkdir(mode=0o700);p.chmod(0o700)
    protect(p,True)
    if stat.S_IMODE(p.stat().st_mode)!=0o700:raise PermissionError('PROVISION_PRIVATE_DIR')

def validate_capsule(incoming,sha,pin,signer,approved):
    if set(p.name for p in incoming.iterdir())!={'capsule.json','source.bundle','npm-cache','npm-cache.json',*OPS}:
        raise ValueError('PROVISION_CAPSULE_MEMBERS')
    data=raw(incoming/'capsule.json',65536)
    if digest(data)!=pin:raise ValueError('PROVISION_CAPSULE_PIN')
    m=json.loads(data,object_pairs_hook=unique)
    if type(m) is not dict or set(m)!={'schemaVersion','sourceSHA','signerFingerprint','lockfileSha256','sourceBundleSha256','cacheManifestSha256','operators'} or m['schemaVersion']!=1 or m['sourceSHA']!=sha or m['signerFingerprint']!=signer or m['operators']!=approved:
        raise ValueError('PROVISION_CAPSULE_IDENTITY')
    if any(type(m[k]) is not str or not DIGEST.fullmatch(m[k]) for k in ('lockfileSha256','sourceBundleSha256','cacheManifestSha256')):raise ValueError('PROVISION_DIGEST')
    if digest(raw(incoming/'source.bundle'))!=m['sourceBundleSha256'] or digest(raw(incoming/'npm-cache.json',16*1024*1024))!=m['cacheManifestSha256']:
        raise ValueError('PROVISION_INPUT_PIN')
    for name in OPS:
        if digest(raw(incoming/name,1024*1024))!=approved[name]:raise ValueError('PROVISION_OPERATOR_PIN')
    return m

def cache_inventory(cache,expected,copy_to=None):
    protect(cache,True)
    if type(expected) is not dict or not expected or len(expected)>10000:raise ValueError('PROVISION_CACHE_SCHEMA')
    found={};total=0
    for p in cache.rglob('*'):
        if p.is_symlink():raise ValueError('PROVISION_CACHE_LINK')
        if p.is_dir():protect(p,True);continue
        key=p.relative_to(cache).as_posix()
        if key not in expected or not key.startswith('_cacache/') or type(expected[key]) is not str or not DIGEST.fullmatch(expected[key]):
            raise ValueError('PROVISION_CACHE_MEMBER')
        data=raw(p,64*1024*1024);total+=len(data)
        if total>512*1024*1024 or digest(data)!=expected[key]:raise ValueError('PROVISION_CACHE_DIGEST')
        found[key]=digest(data)
        if copy_to is not None:
            q=copy_to/key;q.parent.mkdir(mode=0o700,parents=True,exist_ok=True);write(q,data)
    if found!=expected:raise ValueError('PROVISION_CACHE_INVENTORY')

def process_identity(pid):
    if not re.fullmatch('[1-9][0-9]*',str(pid)):raise ValueError('PROVISION_PID')
    boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
    if not re.fullmatch('[0-9a-f-]{36}',boot):raise ValueError('PROVISION_BOOT_ID')
    fields=Path('/proc')/str(pid)/'stat'
    text=fields.read_text();end=text.rfind(')')
    if end<0 or text.split(' ',1)[0]!=str(pid):raise ValueError('PROVISION_PID_STAT')
    start=text[end+2:].split()[19]
    if not start.isdecimal():raise ValueError('PROVISION_PID_START')
    return {'bootId':boot,'pid':str(pid),'startTicks':start}

def failed_validation_incumbent(selected, loaded, pid, controller):
    """Recognize the incumbent of an exact failed generation without changing it."""
    checkpoint=selected.get('checkpoint')
    candidate=selected.get('candidate')
    fingerprint=selected.get('rollbackRegistryFingerprint')
    if (selected.get('schemaVersion')!=2 or selected.get('rollback')!=loaded or type(selected.get('oldPid')) is not int
            or str(selected['oldPid'])!=pid or not isinstance(candidate,str) or not SHA.fullmatch(candidate)
            or selected.get('sourceSHA')!=candidate or not isinstance(checkpoint,str)
            or not re.fullmatch(r'[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}',checkpoint)
            or not isinstance(fingerprint,str) or not fingerprint):
        raise RuntimeError('PROVISION_LOADED_RELEASE_UNKNOWN')
    if controller is not None and (not isinstance(controller,dict) or controller.get('phase') not in ('committed','rolled_back')):
        raise RuntimeError('PROVISION_CONTROLLER_NOT_QUIESCENT')
    previous=BASE/'checkpoints'/checkpoint/'deployment-controller'/'registry.json'
    previous_raw=raw(previous,1024*1024)
    incumbent=json.loads(previous_raw,object_pairs_hook=unique)
    if not isinstance(incumbent,dict) or incumbent.get('candidate')!=loaded:
        raise RuntimeError('PROVISION_ROLLBACK_REGISTRY_MISMATCH')
    directory=protect(BASE/'broker-transactions',True)
    matches=[]
    for member in directory.iterdir():
        if not re.fullmatch(r'[0-9a-f]{32}\.json',member.name):
            continue
        transaction_raw=raw(member,1024*1024)
        transaction=json.loads(transaction_raw,object_pairs_hook=unique)
        if not isinstance(transaction,dict) or transaction.get('sha')!=candidate:
            continue
        binding=transaction.get('deploymentBinding')
        if not isinstance(binding,dict) or binding.get('deploymentGeneration')!=checkpoint:
            continue
        evidence=transaction.get('evidence')
        validation=evidence.get('validate') if isinstance(evidence,dict) else None
        if (transaction.get('schemaVersion')!=1 or transaction.get('transactionId')!=member.stem
                or transaction.get('state')!='validate_failed' or transaction.get('operation')!='validate'
                or any(binding.get(k)!=v for k,v in dict(candidate=candidate,sourceSHA=candidate,
                    rollbackCheckpoint=checkpoint,rollbackIdentity=loaded,oldPid=int(pid),
                    rollbackRegistryFingerprint=fingerprint).items())
                or not isinstance(validation,dict) or validation.get('ok') is not False):
            raise RuntimeError('PROVISION_FAILED_VALIDATION_UNPROVEN')
        matches.append((member.stem,digest(transaction_raw)))
    if len(matches)!=1:
        raise RuntimeError('PROVISION_FAILED_VALIDATION_UNPROVEN')
    transaction_id,transaction_digest=matches[0]
    return dict(transactionId=transaction_id,transactionSha256=transaction_digest,
                checkpoint=checkpoint,rollbackRegistrySha256=digest(previous_raw))

def guarded_validated_incumbent(selected,registry_raw,loaded,pid,controller,identity):
    """Evidence-only baseline for an exact guarded validated generation.

    The checkpoint's prior registry is historical controller metadata, not
    the loaded release selector. Verify the sealed checkpoint and live
    rollback configuration instead. Never grant activation from this proof.
    """
    pin=selected.get('checkpointManifestSha256')
    if pin is None:return None
    candidate=selected.get('candidate')
    generation=selected.get('checkpoint')
    if (selected.get('schemaVersion')!=2 or not SHA.fullmatch(str(candidate))
            or candidate==loaded or selected.get('sourceSHA')!=candidate
            or selected.get('rollback')!=loaded or type(selected.get('oldPid')) is not int
            or selected['oldPid']!=int(pid)
            or not re.fullmatch(r'[0-9]{8}T[0-9]{6}Z-[0-9a-f]{32}',str(generation))
            or not DIGEST.fullmatch(str(pin))):
        raise RuntimeError('PROVISION_VALIDATED_BINDING_INVALID')
    matches=[]
    directory=protect(BASE/'broker-transactions',True)
    members=sorted(directory.iterdir())
    if len(members)>4096:raise RuntimeError('PROVISION_VALIDATED_INVENTORY_LIMIT')
    for member in members:
        if not re.fullmatch('[0-9a-f]{32}[.]json',member.name):continue
        data=raw(member,1024*1024)
        tx=json.loads(data,object_pairs_hook=unique)
        if not isinstance(tx,dict) or tx.get('sha')!=candidate:continue
        binding=tx.get('deploymentBinding')
        if isinstance(binding,dict) and binding.get('deploymentGeneration')==generation:
            matches.append((member,tx,data,binding))
    if not any(tx.get('state')=='validated' for _,tx,_,_ in matches):return None
    if len(matches)!=1:raise RuntimeError('PROVISION_VALIDATED_TRANSACTION_AMBIGUOUS')
    member,tx,data,binding=matches[0]
    if not isinstance(controller,dict) or controller.get('phase') not in ('committed','rolled_back'):
        raise RuntimeError('PROVISION_CONTROLLER_NOT_QUIESCENT')
    hashes=selected.get('operatorHashes')
    bootstrap=selected.get('maintenanceBootstrap')
    guarded=selected.get('guardedRollback')
    pair=selected.get('browsingPair')
    plan=selected.get('browsingRuntimePlan')
    if (not all(type(x) is dict for x in (hashes,bootstrap,guarded,pair,plan))
            or bootstrap.get('incumbentSHA')!=loaded or bootstrap.get('incumbentPid')!=int(pid)
            or bootstrap.get('bootId')!=identity.get('bootId')
            or bootstrap.get('incumbentStartTicks')!=identity.get('startTicks')
            or guarded.get('incumbentSHA')!=loaded or not SHA.fullmatch(str(guarded.get('sourceSHA')))
            or not DIGEST.fullmatch(str(guarded.get('admissionSha256')))
            or bootstrap.get('activationApprovalSha256')!=guarded.get('admissionSha256')
            or pair.get('consoleSHA')!=candidate or pair.get('activationEligible') is not False
            or plan.get('pair')!=pair or plan.get('activationEligible') is not False
            or plan.get('baseline',{}).get('consolePid')!=int(pid)):
        raise RuntimeError('PROVISION_VALIDATED_INCUMBENT_UNPROVEN')
    def canonical(value):
        return digest(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
    paired=dict(candidate=candidate,rollback=loaded,sourceSHA=candidate,checkpoint=generation,
                checkpointManifestSha256=pin,pair=pair,plan=plan,maintenanceBootstrap=bootstrap,guardedRollback=guarded)
    expected=dict(candidate=candidate,sourceSHA=candidate,deploymentGeneration=generation,rollbackCheckpoint=generation,
                  rollbackIdentity=loaded,oldPid=int(pid),rollbackRegistryFingerprint=selected.get('rollbackRegistryFingerprint'),
                  browsingPair=pair,browsingRuntimePlan=plan,pairedJournalBinding=paired,
                  pairedJournalBindingSha256=canonical(paired),registrySha256=digest(registry_raw),operatorHashes=hashes)
    if (tx.get('schemaVersion')!=1 or tx.get('transactionId')!=member.stem or tx.get('operation')!='validate'
            or binding!=expected or not isinstance(expected['rollbackRegistryFingerprint'],str)
            or not expected['rollbackRegistryFingerprint']):
        raise RuntimeError('PROVISION_VALIDATED_TRANSACTION_BINDING')
    evidence=tx.get('evidence')
    def successful(name):
        e=evidence.get(name) if isinstance(evidence,dict) else None
        if (not isinstance(e,dict) or e.get('ok') is not True or type(e.get('exitCode')) is not int
                or e['exitCode']!=0 or e.get('status')!='RELEASE_CONTROLLER_COMPLETED'
                or not isinstance(e.get('output'),str) or len(e['output'])>8192):
            raise RuntimeError('PROVISION_VALIDATED_RECEIPT_INVALID')
        result=json.loads(e['output'],object_pairs_hook=unique)
        if not isinstance(result,dict) or result.get('sourceSHA')!=candidate or result.get('productionRestarted') is not False:
            raise RuntimeError('PROVISION_VALIDATED_RECEIPT_INVALID')
        return result
    prepared=successful('prepare');validated=successful('validate')
    # Historical controllers emitted exactly five prepare receipt fields.
    # The authenticated transaction binding already pins the registry and
    # checkpoint manifest; the sealed checkpoint is verified independently
    # below. An explicit manifest pin must match, never be ignored.
    legacy_prepare_fields={'prepared','sourceSHA','rollback','checkpoint','productionRestarted'}
    prepare_pin_valid=(prepared['checkpointManifestSha256']==pin if 'checkpointManifestSha256' in prepared
                       else set(prepared)==legacy_prepare_fields)
    if (prepared.get('prepared') is not True or prepared.get('checkpoint')!=generation
            or prepared.get('rollback')!=loaded or not prepare_pin_valid
            or validated.get('validated') is not True):
        raise RuntimeError('PROVISION_VALIDATED_RECEIPT_INVALID')
    # Require both durable sandbox records, tied to this exact registry and
    # original incumbent. They are historical evidence, not fresh activation proof.
    records={}
    for role,name in (('candidate','sandbox-result.json'),('rollback','rollback-sandbox-result.json')):
        raw_record=raw(BASE/name,1024*1024)
        proof=json.loads(raw_record,object_pairs_hook=unique)
        inc=proof.get('incumbent') if isinstance(proof,dict) else None
        if (not isinstance(inc,dict) or proof.get('passed') is not True
                or proof.get('sourceSHA')!=candidate or proof.get('checkpoint')!=generation
                or proof.get('registrySha256')!=canonical(selected)
                or proof.get(role)!=selected[role] or proof.get('authenticatedMcpSmoke') is not True
                or inc.get('release')!=loaded or inc.get('pid')!=int(pid)
                or inc.get('processIdentity')!={'bootId':identity['bootId'],'startTicks':identity['startTicks']}
                or inc.get('registryFingerprint')!=expected['rollbackRegistryFingerprint']
                or any(proof.get(k)!=selected[k] for k in ('browsingPair','browsingRuntimePlan','guardedRollback','maintenanceBootstrap'))
                or proof.get('runtimeSHA')!=(candidate if role=='candidate' else guarded['sourceSHA'])):
            raise RuntimeError('PROVISION_VALIDATED_SANDBOX_BINDING')
        records[role]=(proof,digest(raw_record))
    c,r=records['candidate'][0],records['rollback'][0]
    if (not re.fullmatch('[0-9a-f]{32}',str(c.get('validationId'))) or r.get('validationId')!=c['validationId']
            or c.get('incumbent')!=r.get('incumbent') or c.get('rollbackProofSha256')!=canonical(r)
            or r.get('registryFingerprint')!=expected['rollbackRegistryFingerprint']):
        raise RuntimeError('PROVISION_VALIDATED_SANDBOX_PAIR')
    # All three installed observers must match the authenticated registry
    # before any is executed. Never load from the candidate checkout.
    names=('browsing-pair-checkpoint.py','browsing-pair-release-fence.py','browsing-pair-host-service.py')
    pinned={}
    for name in names:
        content=raw(BASE/name,1024*1024)
        if digest(content)!=hashes.get(name):raise RuntimeError('PROVISION_VALIDATED_OPERATOR_PIN')
        pinned[name]=content
    compiled={name:compile(content,str(BASE/name),'exec') for name,content in pinned.items()}
    modules={}
    for name,code in compiled.items():
        namespace={'__name__':'premerge_validated_observer','__file__':str(BASE/name)}
        exec(code,namespace)
        modules[name]=namespace
    checkpoint=BASE/'checkpoints'/generation
    if modules[names[0]]['verify_console_config'](checkpoint,generation,pin,
            Path('/etc/systemd/system/console-mcp.service'),Path('/etc/systemd/system/console-mcp.service.d'),
            Path('/etc/console-mcp/console-mcp.env')) is not True:
        raise RuntimeError('PROVISION_VALIDATED_CHECKPOINT_UNVERIFIED')
    if modules[names[1]]['require_retired'](modules[names[2]]['empty']) is not True:
        raise RuntimeError('PROVISION_VALIDATED_UNITS_UNVERIFIED')
    previous_raw=raw(checkpoint/'deployment-controller'/'registry.json',1024*1024)
    if (raw(member,1024*1024)!=data or any(raw(BASE/name,1024*1024)!=content for name,content in pinned.items())
            or digest(raw(BASE/'sandbox-result.json',1024*1024))!=records['candidate'][1]
            or digest(raw(BASE/'rollback-sandbox-result.json',1024*1024))!=records['rollback'][1]):
        raise RuntimeError('PROVISION_VALIDATED_EVIDENCE_DRIFT')
    return dict(transactionId=member.stem,transactionSha256=digest(data),checkpoint=generation,
                checkpointManifestSha256=pin,rollbackRegistrySha256=digest(previous_raw),
                candidateSandboxSha256=records['candidate'][1],rollbackSandboxSha256=records['rollback'][1],
                validationUnitsRetired=True,activationEligible=False)

def terminal_rollback_seal_route(selected,loaded,seal_lock):
    # This narrow route is not available to admission, retirement or activation.
    bridge=selected.get('guardedRollback')
    return seal_lock is not None and type(bridge) is dict and bridge.get('sourceSHA')==loaded

def historical_seal_admission(authority,ticket,basis,record):
    """Verify the original issuance, not a new lease or a recovery intent."""
    doc=authority['decode'](ticket)
    authority['verify_basis'](doc,basis)
    at=record.get('admittedAt') if type(record) is dict else None
    if (type(record) is not dict or type(record.get('schemaVersion')) is not int
            or not authority['finite'](at) or not doc['issuedAt']<=at<doc['expiresAt']
            or record!=authority['durable_record'](ticket,doc,at)):
        raise RuntimeError('PROVISION_TERMINAL_ADMISSION_DRIFT')
    return digest(ticket)

def terminal_seal_runtime_pin(pid,proc_identity):
    value=dict(direction='rollback',consolePid=pid,consoleIdentity=list(proc_identity))
    return digest(json.dumps(value,sort_keys=True,separators=(',',':')).encode())

def guarded_terminal_rollback_seal(selected,registry_raw,loaded,pid,controller,identity,lock):
    """Evidence-only continuity for sealing with the existing deployment lock.

    Keep the original registry, journal, and owner tickets. Never create a
    pending transaction, bind activation, dispatch recovery, or write state.
    The sealer already owns broker.lock and lock in that order.
    """
    def need(ok,reason):
        if not ok:raise RuntimeError('PROVISION_TERMINAL_'+reason)
    need(os.getuid()==os.geteuid()==0 and selected.get('schemaVersion')==2,'ROOT_SCHEMA')
    need(type(controller) is dict and controller.get('phase')==controller.get('decision')=='rolled_back'
         and controller.get('direction')=='rollback' and controller.get('intent') is None,'JOURNAL')
    hashes=selected.get('operatorHashes')
    need(type(hashes) is dict,'OPERATORS')
    # The existing RootSession contract requires checking the exact literal
    # preparation inventory before executing any dependent installed module.
    def pinned(name):
        value=raw(BASE/name,1024*1024)
        need(type(hashes.get(name)) is str and digest(value)==hashes[name],'OPERATOR_PIN:'+name)
        return value
    def module(name,content):
        ns={'__name__':'terminal_seal_observer','__file__':str(BASE/name)}
        exec(compile(content,str(BASE/name),'exec'),ns)
        return ns
    root_name='browsing-pair-root-session.py'
    root=module(root_name,pinned(root_name))
    names=root['declared_operator_scope'](pinned('prepare.py'),hashes)
    for name in names:pinned(name)
    cut=module('browsing-pair-cutover.py',pinned('browsing-pair-cutover.py'))
    deploy=module('deploy.py',pinned('deploy.py'))
    authority=module('browsing-pair-activation-admission.py',pinned('browsing-pair-activation-admission.py'))
    fixed=module('browsing-pair-fixed-host.py',pinned('browsing-pair-fixed-host.py'))
    fence=module('browsing-pair-release-fence.py',pinned('browsing-pair-release-fence.py'))
    service=module('browsing-pair-host-service.py',pinned('browsing-pair-host-service.py'))
    session=root['RootSession'](lock,selected,deploy)
    try:
        # bind_transaction with recover=True only reads and validates the exact
        # journal, including terminal state. No admit_recovery/bind_activation.
        state=session.bind_transaction(cut['validate'],recover=True)
        need(state==controller and session.registry_raw==registry_raw,'STATE_DRIFT')
        b=cut['binding'](selected);g=b['checkpoint'].rsplit('-',1)[-1]
        bridge=b.get('guardedRollback');m=b.get('maintenanceBootstrap')
        need(type(bridge) is dict and type(m) is dict and bridge['sourceSHA']==loaded
             and m['bootId']==identity['bootId'],'BRIDGE_IDENTITY')
        ticket,basis,pins=authority['read_basis'](session,b,journal=state)
        admission=historical_seal_admission(authority,ticket,basis,state['activationAdmission'])
        need(fence['require_retired'](service['empty']) is True,'VALIDATION_UNITS')
        host=fixed['factory'](session,b,cut,deploy)
        need(host.verify_recovery_identity(b) is True and host.verify_maintenance_authority(b) is True,'OWNER_CHECKPOINT')
        switch=host.ops.switch
        live=host.m['live'];show=fixed['fixed_show'];wp=fixed['WORKER'];cp=int(pid)
        need(switch.verify_console('rollback')==cp,'LIVE_BRIDGE')
        process=live['proc_identity'](cp)
        need(process[0]==identity['startTicks'],'PROCESS_START')
        evidence=state['resumeProgress']['evidence']
        need(terminal_seal_runtime_pin(cp,process)==evidence['runtimeIdentitySha256'],'RUNTIME_PIN')
        need(show(wp,'ActiveState')=='inactive' and show(wp,'MainPID')=='0' and show(wp,'Job')=='','PAIR_WORKER_ACTIVE')
        need(host.verify_replay_hold(g,b) is True,'REPLAY_HOLD')
        static=host.exposure_static_pins(b,g,state,evidence['coldFenceSha256'])
        need(static=={k:v for k,v in evidence.items() if k!='runtimeIdentitySha256'},'EXPOSURE_EVIDENCE')
        # Actual post-rollback boundaries: no maintenance ingress marker or
        # maintenance TCP table. The deny-only replay hold remains installed.
        ingress=host.files.m['ingress'];fd=ingress['open_production_parent']()
        try:need(ingress['read'](fd,0) is None,'UNIX_INGRESS_CLOSED')
        finally:os.close(fd)
        tcp=host.m['tcp'];boot,net,hostnet=tcp['identity']()
        need(boot==identity['bootId'] and net==hostnet,'NETWORK_NAMESPACE')
        tables=json.loads(tcp['invoke'](['-j','list','tables']))
        need(not any(x.get('table',{}).get('name','').startswith('cmcp_maintenance_') for x in tables['nftables']),'TCP_FENCE_PRESENT')
        for name,pin in pins.items():session.pin_member(name,pin)
        for name in names:pinned(name)
        need(fence['require_retired'](service['empty']) is True and host.verify_replay_hold(g,b) is True
             and live['proc_identity'](cp)==process and live['listener_pid'](3334)==cp
             and session.read()==state and session.guard() is True,'POST_DRIFT')
        return dict(checkpoint=b['checkpoint'],bridgeSHA=loaded,manifestSha256=bridge['manifestSha256'],
                    activationAdmissionSha256=admission,bindingSha256=state['bindingSha256'],
                    runtimeIdentitySha256=evidence['runtimeIdentitySha256'],
                    replayHoldSha256=evidence['replayHoldSha256'],sealingOnly=True,activationEligible=False)
    finally:session.close()

def seal_snapshot(deployment_lock):
    # Deliberately not a replacement for general snapshot()/retirement_observation().
    return _snapshot(require_admissible=True,seal_lock=deployment_lock)

def terminal_continuity(broker_fd,deployment_fd):
    """Read-only, explicitly selected M7 continuity. Both existing locks
    must remain held for the complete isolated admission/retirement."""
    if os.getuid()!=0 or os.geteuid()!=0 or broker_fd==deployment_fd:
        raise RuntimeError('PROVISION_TERMINAL_LOCK_REQUIRED')
    def locks():
        for fd,name in ((broker_fd,'broker.lock'),(deployment_fd,'lock')):
            path=protect(BASE/name)
            s=os.fstat(fd);t=path.lstat()
            stamp=lambda x:(x.st_dev,x.st_ino,x.st_uid,x.st_gid,x.st_mode,x.st_nlink,x.st_size,x.st_mtime_ns,x.st_ctime_ns)
            if stamp(s)!=stamp(t) or stat.S_IMODE(s.st_mode) not in ((0o600,) if name=='broker.lock' else (0o600,0o644)):
                raise RuntimeError('PROVISION_TERMINAL_LOCK_IDENTITY')
            fcntl.flock(fd,fcntl.LOCK_EX|fcntl.LOCK_NB)
    locks()
    with os.fdopen(os.dup(deployment_fd),'rb') as held:
        observed=seal_snapshot(held)
    locks()
    proof=observed.get('terminalGuardedRollback')
    if type(proof) is not dict or proof.get('sealingOnly') is not True or proof.get('activationEligible') is not False:
        raise RuntimeError('PROVISION_TERMINAL_BASELINE_REQUIRED')
    return observed

def admission_continuity(sha,run_id,broker_fd,deployment_fd):
    # Child is a fixed root operator; prove exact parent journal/run/phase,
    # and never use a caller-selected file or a general snapshot fallback.
    if not SHA.fullmatch(sha) or not re.fullmatch('m7-[a-f0-9]{8}',run_id):
        raise RuntimeError('PROVISION_TERMINAL_CHILD_IDENTITY')
    path=BASE/'premerge-journals'/(sha+'.json')
    before=raw(path,1024*1024);j=json.loads(before,object_pairs_hook=unique)
    if j.get('phase')!='accepting' or j.get('runId')!=run_id or j.get('identity',{}).get('sourceSHA')!=sha:
        raise RuntimeError('PROVISION_TERMINAL_CHILD_JOURNAL')
    observed=terminal_continuity(broker_fd,deployment_fd)
    if j.get('before')!=observed or raw(path,1024*1024)!=before:
        raise RuntimeError('PROVISION_TERMINAL_CHILD_BASELINE_DRIFT')
    return observed

def snapshot():
    return _snapshot(require_admissible=True)

def retirement_observation():
    # Observation is not an admission baseline. Never use this path to
    # authorize build, proof, activation, or successor policy provisioning.
    return _snapshot(require_admissible=False)

def _snapshot(*,require_admissible,seal_lock=None):
    r=raw(BASE/'registry.json',1024*1024)
    journal=BASE/'transaction.json'
    def journal_bytes():
        try:return raw(journal,1024*1024)
        except FileNotFoundError:return None
    prior_journal=journal_bytes()
    def runtime():
        state=subprocess.check_output(['/usr/bin/systemctl','show','console-mcp.service','-p','MainPID','-p','ActiveState','-p','BindReadOnlyPaths'],env=ENV,text=True,timeout=10)
        fields=dict(line.split('=',1) for line in state.splitlines() if '=' in line)
        if fields.get('ActiveState')!='active' or not re.fullmatch('[1-9][0-9]*',fields.get('MainPID','')) or not fields.get('BindReadOnlyPaths'):raise RuntimeError('PROVISION_RUNTIME_UNKNOWN')
        return fields
    fields=runtime()
    selected=json.loads(r,object_pairs_hook=unique)
    loaded=[]
    for binding in fields['BindReadOnlyPaths'].split():
        parts=binding.split(':')
        if len(parts)>=2 and parts[1]=='/home/alex/smartresponse/mcp/console-mcp/dist':loaded.append(Path(parts[0]).parent.name)
    if len(loaded)!=1 or not SHA.fullmatch(loaded[0]):raise RuntimeError('PROVISION_LOADED_RELEASE_UNKNOWN')
    failed=None;validated=None;terminal=None
    identity=process_identity(fields['MainPID'])
    controller=json.loads(prior_journal,object_pairs_hook=unique) if prior_journal is not None and (not require_admissible or selected.get('candidate')!=loaded[0]) else None
    if require_admissible and selected.get('candidate')!=loaded[0]:
        if terminal_rollback_seal_route(selected,loaded[0],seal_lock):
            terminal=guarded_terminal_rollback_seal(selected,r,loaded[0],fields['MainPID'],controller,identity,seal_lock)
        else:
            validated=guarded_validated_incumbent(selected,r,loaded[0],fields['MainPID'],controller,identity)
            if validated is None:failed=failed_validation_incumbent(selected,loaded[0],fields['MainPID'],controller)
    if not require_admissible:
        if not isinstance(controller,dict) or controller.get('phase') not in ('committed','rolled_back'):
            raise RuntimeError('PROVISION_RETIRE_OBSERVATION_NOT_QUIESCENT')
        if selected.get('candidate')!=loaded[0] and (selected.get('schemaVersion')!=2 or selected.get('rollback')!=loaded[0] or selected.get('oldPid')!=int(fields['MainPID'])):
            raise RuntimeError('PROVISION_RETIRE_OBSERVATION_INCUMBENT_UNKNOWN')
    result={'registrySha256':digest(r),'transactionSha256':digest(prior_journal) if prior_journal is not None else None,'runtime':fields,'processIdentity':identity,'loadedRelease':loaded[0],
            'brokerSha256':digest(raw(BASE/'release-broker.py',1024*1024)),'brokerPolicySha256':digest(raw(BASE/'broker-policy.json',1024*1024))}
    if runtime()!=fields or process_identity(fields['MainPID'])!=identity or digest(raw(BASE/'registry.json',1024*1024))!=result['registrySha256'] or journal_bytes()!=prior_journal:raise RuntimeError('PROVISION_RUNTIME_RACE')
    if failed is not None:
        if failed_validation_incumbent(selected,loaded[0],fields['MainPID'],controller)!=failed:
            raise RuntimeError('PROVISION_RUNTIME_RACE')
        result['failedValidation']=failed
    if validated is not None:
        if guarded_validated_incumbent(selected,r,loaded[0],fields['MainPID'],controller,identity)!=validated:
            raise RuntimeError('PROVISION_RUNTIME_RACE')
        if runtime()!=fields or process_identity(fields['MainPID'])!=identity or raw(BASE/'registry.json',1024*1024)!=r or journal_bytes()!=prior_journal:
            raise RuntimeError('PROVISION_RUNTIME_RACE')
        result['validatedIncumbent']=validated
    if terminal is not None:
        result['terminalGuardedRollback']=terminal
        if runtime()!=fields or process_identity(fields['MainPID'])!=identity or raw(BASE/'registry.json',1024*1024)!=r or journal_bytes()!=prior_journal:
            raise RuntimeError('PROVISION_RUNTIME_RACE')
    if not require_admissible or validated is not None or terminal is not None:
        if (digest(raw(BASE/'release-broker.py',1024*1024))!=result['brokerSha256']
                or digest(raw(BASE/'broker-policy.json',1024*1024))!=result['brokerPolicySha256']):
            raise RuntimeError('PROVISION_RETIRE_OBSERVATION_DRIFT')
        if not require_admissible:result['observationOnly']=True
    return result

def atomic_json(path,value,replace=False):
    # Root-private directory, serialized by existing broker lock.
    protect(path.parent,True)
    tmp=path.parent/('.write-'+uuid.uuid4().hex)
    try:
        write(tmp,(json.dumps(value,sort_keys=True)+'\n').encode())
        if replace:
            protect(path);os.replace(tmp,path)
        else:
            if os.path.lexists(path):raise FileExistsError('PROVISION_JOURNAL_EXISTS')
            os.rename(tmp,path)
        sync(path.parent)
    finally:
        if tmp.exists():tmp.unlink()

def publish_file(path,data,mode=0o600):
    tmp=path.parent/('.write-'+uuid.uuid4().hex)
    try:
        write(tmp,data,mode)
        if os.path.lexists(path):raise FileExistsError('PROVISION_OPERATOR_EXISTS')
        os.rename(tmp,path);sync(path.parent)
    finally:
        if tmp.exists():tmp.unlink()

def policy_identity(m):
    return dict(schemaVersion=3,sha=m['sourceSHA'],cacheManifestSha256=m['cacheManifestSha256'],bundleSha256=m['sourceBundleSha256'],signerFingerprint=m['signerFingerprint'],lockfileSha256=m['lockfileSha256'],operators=m['operators'])

def verify_inputs(path,m,expected):
    protect(path,True)
    if {p.name for p in path.iterdir()}!={'source.bundle','npm-cache.json','npm-cache'}:raise ValueError('PROVISION_INPUT_MEMBERS')
    if digest(raw(path/'source.bundle'))!=m['sourceBundleSha256'] or digest(raw(path/'npm-cache.json',16*1024*1024))!=m['cacheManifestSha256']:raise ValueError('PROVISION_INPUT_PIN')
    cache_inventory(path/'npm-cache',expected)

def provision(args,m,incoming,journal):
    sha=args.sha;approved=m['operators'];expected=read_json(incoming/'npm-cache.json')
    cache_inventory(incoming/'npm-cache',expected)
    ensure_dir(INPUT);ensure_dir(EVIDENCE)
    for name in OPS[:2]:
        target=BASE/name
        if os.path.lexists(target):
            if digest(raw(target,1024*1024))!=approved[name]:raise FileExistsError('PROVISION_OPERATOR_EXISTS')
        else:publish_file(target,raw(incoming/name,1024*1024),0o644)
    target=INPUT/sha
    if not os.path.lexists(target):
        work=Path(tempfile.mkdtemp(prefix='.provision-',dir=INPUT));work.chmod(0o700)
        try:
            staged=work/'inputs';staged.mkdir(mode=0o700)
            (staged/'npm-cache').mkdir(mode=0o700)
            write(staged/'source.bundle',raw(incoming/'source.bundle'))
            write(staged/'npm-cache.json',raw(incoming/'npm-cache.json'))
            cache_inventory(incoming/'npm-cache',expected,staged/'npm-cache')
            for p in sorted((staged/'npm-cache').rglob('*'),reverse=True):
                if p.is_dir():sync(p)
            sync(staged/'npm-cache');sync(staged)
            verify_inputs(staged,m,expected)
            staged.rename(target);sync(INPUT)
        finally:shutil.rmtree(work)
    verify_inputs(target,m,expected)
    policy=dict(policy_identity(m),expiresAt=journal['policyExpiresAt'])
    if os.path.lexists(POLICY):
        existing=read_json(POLICY)
        previous=dict(policy_identity(m),expiresAt=journal['priorPolicyExpiresAt'])
        if existing!=policy and (journal['priorPolicyExpiresAt'] is None or existing!=previous):
            raise FileExistsError('PROVISION_POLICY_DIVERGED')
        if existing!=policy:atomic_json(POLICY,policy,replace=True)
    else:atomic_json(POLICY,policy)
    return dict(status='M7_ADMIN_PROVISION_PASS',sourceSHA=sha,capsuleSha256=args.capsule_sha,activationEligible=False,productionBrokerChanged=False)

def cleanup_run(run_id, verify_only=False):
    if run_id is None:return []
    if not re.fullmatch(r'm7-[0-9a-f]{8}',run_id):raise ValueError('PROVISION_RUN_ID')
    run=EVIDENCE/run_id
    if not os.path.lexists(run):
        if verify_only:raise RuntimeError('PROVISION_RUN_EVIDENCE_MISSING')
        return []
    protect(run,True)
    cleaned=[];errors=[]
    for marker in sorted(run.glob('unit-*')):
        name=marker.name[5:]
        try:
            protect(marker)
            if not re.fullmatch(r'cmcp-premerge-(?:source|build|proof)-[0-9a-f]{12}',name):raise ValueError('PROVISION_UNIT_MARKER')
            # Unit names are fixed, randomly generated and durably recorded.
            if not verify_only:
                subprocess.run(['/usr/bin/systemctl','stop',name],env=ENV,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL,timeout=20)
            res=subprocess.run(['/usr/bin/systemctl','show',name,'-p','LoadState','-p','ActiveState','-p','ControlGroup','-p','MainPID','-p','Job'],env=ENV,capture_output=True,text=True,timeout=10)
            fields=dict(x.split('=',1) for x in res.stdout.splitlines() if '=' in x)
            if fields.get('LoadState')!='not-found' and (res.returncode or fields.get('ActiveState') not in ('inactive','failed')):raise RuntimeError('PROVISION_CLEANUP_FAILED')
            if verify_only and (fields.get('LoadState') not in ('loaded','not-found')
                                or res.returncode not in ((0,1) if fields.get('LoadState')=='not-found' else (0,))
                                or fields.get('ActiveState') not in ('inactive','failed')
                                or fields.get('MainPID')!='0' or fields.get('Job')!=''):
                raise RuntimeError('PROVISION_RETIRE_UNIT_NOT_QUIESCENT')
            cg=fields.get('ControlGroup') or '/system.slice/'+name+'.service'
            if cg!='/system.slice/'+name+'.service':raise RuntimeError('PROVISION_CGROUP_IDENTITY')
            events=Path('/sys/fs/cgroup')/cg.lstrip('/')/'cgroup.events'
            if verify_only and events.parent.exists() and not events.is_file():raise RuntimeError('PROVISION_CGROUP_UNKNOWN')
            if events.exists() and 'populated 0' not in events.read_text().splitlines():raise RuntimeError('PROVISION_CGROUP_POPULATED')
            cleaned.append(name)
        except (OSError,ValueError,RuntimeError,subprocess.SubprocessError) as e:
            errors.append(name+':'+type(e).__name__)
    if errors:raise RuntimeError('PROVISION_CLEANUP_FAILED:'+','.join(errors))
    return cleaned

def journal_identity(args,m):
    return dict(sourceSHA=args.sha,capsuleSha256=args.capsule_sha,signerFingerprint=args.signer,operators=m['operators'],policy=policy_identity(m))

def finish_attempt(path,journal,before,run_id,error,receipt=None,*,observe=None):
    observe=snapshot if observe is None else observe
    # Finally-path: both checks attempted even when one fails.
    failures=[];cleaned=[];after=None
    try:cleaned=cleanup_run(run_id)
    except BaseException as e:failures.append('cleanup:'+type(e).__name__)
    try:after=observe()
    except BaseException as e:failures.append('continuity:'+type(e).__name__)
    if after!=before:failures.append('production_drift_or_unknown')
    result=dict(status='M7_ADMIN_ATTEMPT_PASS' if error is None and not failures else 'M7_ADMIN_ATTEMPT_FAILED',
                sourceSHA=journal['identity']['sourceSHA'],attempt=journal['attempt'],runId=run_id,
                before=before,after=after,cleanedUnits=cleaned,failures=failures,
                errorType=type(error).__name__ if error else None,acceptance=receipt if not failures and error is None else None,
                activationEligible=False,productionChanged=None if after is None else after!=before)
    receipt_path=path.parent/(path.stem+'-attempt-'+str(journal['attempt'])+'.json')
    # If interrupted after receipt publication, preserve the original receipt;
    # the caller can recover the terminal journal from that immutable evidence.
    if os.path.lexists(receipt_path):raise RuntimeError('PROVISION_ATTEMPT_RECEIPT_EXISTS')
    atomic_json(receipt_path,result)
    journal['phase']='blocked' if failures else ('accepted' if error is None and receipt is not None else 'provisioned' if error is None else 'failed')
    journal['receiptPath']=str(receipt_path)
    atomic_json(path,journal,replace=True)
    return result

def invoke_admission(operator,sha,run_id,lock_fd=None,*,deployment_fd=None):
    command=['/usr/bin/python3','-I','-B',str(operator),'--sha',sha,'--run-id',run_id]
    fds=() if lock_fd is None else (lock_fd,)
    if deployment_fd is not None:
        if lock_fd is None:raise RuntimeError('PROVISION_TERMINAL_LOCK_REQUIRED')
        command+=['--terminal-lock-fds',str(lock_fd),str(deployment_fd)]
        fds+=(deployment_fd,)
    # Child retains the broker flock's open file description if the provisioner
    # is killed. Resume cannot race a surviving controller. No candidate child
    # inherits this fd (all downstream subprocesses use close_fds).
    with subprocess.Popen(command,env=ENV,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,start_new_session=True,pass_fds=fds) as proc:
        try:out,err=proc.communicate(timeout=1200)
        except BaseException:
            try:os.killpg(proc.pid,signal.SIGKILL)
            except ProcessLookupError:pass
            proc.communicate(timeout=10);raise
        return subprocess.CompletedProcess(command,proc.returncode,out,err)

def administer(args,lock_fd=None,*,deployment_fd=None):
    terminal=deployment_fd is not None
    observe=(lambda:terminal_continuity(lock_fd,deployment_fd)) if terminal else snapshot
    incoming=protect(INCOMING/args.sha,True)
    approved=dict(zip(OPS,(args.admission_sha,args.launcher_sha,args.provision_sha)))
    if digest(raw(Path(__file__)))!=approved['premerge-provision.py']:raise ValueError('PROVISION_SELF_PIN')
    m=validate_capsule(incoming,args.sha,args.capsule_sha,args.signer,approved)
    protect(SIGNERS)
    # Parsing the Git bundle is deliberately deferred to the independent
    # UID 993 source sandbox; root only hashes opaque bytes.
    journals=BASE/'premerge-journals';ensure_dir(journals)
    path=journals/(args.sha+'.json');identity=journal_identity(args,m)
    before=observe()
    if os.path.lexists(path):
        if not args.resume:raise FileExistsError('PROVISION_RESUME_REQUIRED')
        old=read_json(path)
        if old.get('identity')!=identity or old.get('phase') not in ('prepared','accepting','accepted','provisioned','failed','blocked') or type(old.get('attempt')) is not int or old['attempt']<1:raise ValueError('PROVISION_JOURNAL_IDENTITY')
        if old.get('phase')=='blocked':raise RuntimeError('PROVISION_MANUAL_REVIEW_REQUIRED')
        if ('terminalGuardedRollback' in old.get('before',{}))!=terminal or terminal and old.get('before')!=before:
            raise RuntimeError('PROVISION_TERMINAL_RESUME_BASELINE_DRIFT')
        if old.get('phase')=='accepted':
            prior=path.parent/(path.stem+'-attempt-'+str(old['attempt'])+'.json')
            if old.get('receiptPath')!=str(prior):raise ValueError('PROVISION_RECEIPT_PATH')
            result=read_json(prior)
            if result.get('status')!='M7_ADMIN_ATTEMPT_PASS' or result.get('acceptance') is None or result.get('sourceSHA')!=args.sha or result.get('before')!=before or result.get('after')!=before:raise ValueError('PROVISION_ACCEPTED_RECEIPT')
            print(json.dumps(result),flush=True);return
        if old.get('phase') in ('prepared','accepting'):
            # Recover interruption before renewing a lease or starting another run.
            prior_receipt=path.parent/(path.stem+'-attempt-'+str(old['attempt'])+'.json')
            if os.path.lexists(prior_receipt):
                result=read_json(prior_receipt)
                if result.get('sourceSHA')!=args.sha or result.get('attempt')!=old['attempt'] or result.get('runId')!=old['runId'] or result.get('before')!=old['before'] or result.get('activationEligible') is not False:raise RuntimeError('PROVISION_RECOVERY_RECEIPT_IDENTITY')
                cleanup_run(old['runId'])
                if observe()!=old['before'] or result.get('failures') or result.get('after')!=old['before']:
                    old['phase']='blocked';atomic_json(path,old,replace=True);raise RuntimeError('PROVISION_MANUAL_REVIEW_REQUIRED')
                old['phase']='accepted' if result.get('acceptance') is not None and result.get('status')=='M7_ADMIN_ATTEMPT_PASS' else 'failed' if result.get('errorType') else 'provisioned'
                old['receiptPath']=str(prior_receipt);atomic_json(path,old,replace=True)
                if old['phase']=='accepted':print(json.dumps(result),flush=True);return
            else:
                result=finish_attempt(path,old,old['before'],old['runId'],RuntimeError('PROVISION_INTERRUPTED'),observe=observe) if terminal else finish_attempt(path,old,old['before'],old['runId'],RuntimeError('PROVISION_INTERRUPTED'))
                if result['failures']:raise RuntimeError('PROVISION_MANUAL_REVIEW_REQUIRED')
        expiry=old['policyExpiresAt'];attempt=old['attempt']+1
        # The previous intended policy may not have been published yet.
        existing=read_json(POLICY) if os.path.lexists(POLICY) else None
        if existing is not None:
            actual=existing.get('expiresAt')
            if existing!=dict(policy_identity(m),expiresAt=actual) or actual not in (expiry,old.get('priorPolicyExpiresAt')):raise RuntimeError('PROVISION_POLICY_DIVERGED')
            expiry=actual
    else:
        if args.resume:raise ValueError('PROVISION_NO_JOURNAL')
        if os.path.lexists(POLICY) or os.path.lexists(INPUT/args.sha):raise FileExistsError('PROVISION_EXISTING_STATE')
        expiry=None;attempt=1
    run_id='m7-'+uuid.uuid4().hex[:8] if args.accept else None
    journal=dict(identity=identity,phase='prepared',attempt=attempt,before=before,runId=run_id,
                 priorPolicyExpiresAt=expiry,policyExpiresAt=time.time()+args.lease_seconds)
    atomic_json(path,journal,replace=os.path.lexists(path))
    error=None;receipt=None
    try:
        result=provision(args,m,incoming,journal)
        print(json.dumps(result),flush=True)
        if args.accept:
            journal['phase']='accepting';atomic_json(path,journal,replace=True)
            operator=protect(BASE/'premerge-admission.py')
            if digest(raw(operator,1024*1024))!=args.admission_sha:raise RuntimeError('PROVISION_OPERATOR_DRIFT')
            run=(invoke_admission(operator,args.sha,run_id,lock_fd,deployment_fd=deployment_fd) if terminal
                 else invoke_admission(operator,args.sha,run_id,lock_fd))
            if run.returncode:raise RuntimeError('PROVISION_ISOLATED_ACCEPTANCE_FAILED:'+run.stderr[-4096:])
            receipt=json.loads(run.stdout,object_pairs_hook=unique)
            if receipt.get('status')!='RELEASE_PREMERGE_ACCEPTANCE_PASS' or receipt.get('sourceSHA')!=args.sha or receipt.get('activationEligible') is not False or receipt.get('productionChanged') is not False or receipt.get('proof',{}).get('expectedBaselineVerified') is not True:raise RuntimeError('PROVISION_RECEIPT_INVALID')
    except BaseException as e:
        error=e
        raise
    finally:
        final=(finish_attempt(path,journal,before,run_id,error,receipt,observe=observe) if terminal
               else finish_attempt(path,journal,before,run_id,error,receipt))
        print(json.dumps(final),flush=True)
        if final['failures']:raise RuntimeError('PROVISION_MANUAL_REVIEW_REQUIRED')

def retire_accepted_policy(args,*,observe=None):
    terminal=observe is not None
    observe=snapshot if observe is None else observe
    """Under the existing broker lock, retire an exact accepted policy only."""
    sha=args.sha
    archive=BASE/'premerge-retired'
    inspect_stale=getattr(args,'inspect_stale_retirement',False)
    review_pin=getattr(args,'retire_stale_review_sha',None)
    stale_mode=inspect_stale or review_pin is not None
    if terminal and stale_mode:raise RuntimeError('PROVISION_TERMINAL_STALE_RETIREMENT_DENIED')
    if not inspect_stale:ensure_dir(archive)
    stem=sha+'-'+args.retire_policy_sha
    retired=archive/(stem+'.policy.json')
    intent=archive/(stem+'.intent.json')
    final=dict(status='M7_ADMIN_POLICY_RETIRED',sourceSHA=sha,policySha256=args.retire_policy_sha,
               activationEligible=False,productionBrokerChanged=False)
    def review_digest(evidence):
        return digest(json.dumps(evidence,sort_keys=True,separators=(',',':'),allow_nan=False).encode())
    if stale_mode:
        final.update(status='M7_ADMIN_STALE_POLICY_RETIRED',successorAdmissionAuthorized=False)
    def archive_members(evidence):
        members=evidence.get('archiveMembers')
        if type(members) is not dict or set(members)!={'journal','attempt','run-receipt','cleanup','capsule','cache-manifest'}:
            raise RuntimeError('PROVISION_RETIRE_ARCHIVE_MISMATCH')
        for name,pin in members.items():
            if digest(raw(archive/(stem+'.'+name+'.json'),16*1024*1024))!=pin:
                raise RuntimeError('PROVISION_RETIRE_ARCHIVE_MISMATCH')
    if os.path.lexists(retired):
        historical=read_json(intent)
        if inspect_stale or ('staleRetirement' in historical)!=stale_mode or (stale_mode and review_digest(historical)!=review_pin):
            raise RuntimeError('PROVISION_RETIRE_REVIEW_MISMATCH')
        if (historical.get('identity',{}).get('sourceSHA')!=sha
                or historical.get('identity',{}).get('capsuleSha256')!=args.capsule_sha
                or historical.get('identity',{}).get('signerFingerprint')!=args.signer
                or historical.get('policySha256')!=args.retire_policy_sha
                or digest(raw(retired,1024*1024))!=args.retire_policy_sha
                or (os.path.lexists(POLICY) and raw(POLICY,1024*1024)==raw(retired,1024*1024))):
            raise RuntimeError('PROVISION_RETIRE_ARCHIVE_MISMATCH')
        archive_members(historical)
        sync(archive);sync(POLICY.parent)
        return final
    def attest():
        policy_bytes=raw(POLICY,1024*1024)
        if digest(policy_bytes)!=args.retire_policy_sha:
            raise RuntimeError('PROVISION_RETIRE_POLICY_CHANGED')
        policy=json.loads(policy_bytes,object_pairs_hook=unique)
        path=BASE/'premerge-journals'/(sha+'.json')
        journal_bytes=raw(path,1024*1024)
        journal=json.loads(journal_bytes,object_pairs_hook=unique)
        identity=journal.get('identity',{})
        attempt=journal.get('attempt');run_id=journal.get('runId')
        if (journal.get('phase')!='accepted' or type(attempt) is not int or attempt<1
                or not isinstance(run_id,str) or not re.fullmatch(r'm7-[0-9a-f]{8}',run_id)
                or identity.get('sourceSHA')!=sha or identity.get('capsuleSha256')!=args.capsule_sha
                or identity.get('signerFingerprint')!=args.signer
                or policy!=dict(identity.get('policy',{}),expiresAt=journal.get('policyExpiresAt'))):
            raise RuntimeError('PROVISION_RETIRE_JOURNAL_MISMATCH')
        receipt_path=path.parent/(path.stem+'-attempt-'+str(attempt)+'.json')
        if journal.get('receiptPath')!=str(receipt_path):
            raise RuntimeError('PROVISION_RETIRE_RECEIPT_PATH')
        receipt_bytes=raw(receipt_path,16*1024*1024)
        receipt=json.loads(receipt_bytes,object_pairs_hook=unique)
        acceptance=receipt.get('acceptance')
        if (receipt.get('status')!='M7_ADMIN_ATTEMPT_PASS' or receipt.get('sourceSHA')!=sha
                or receipt.get('runId')!=run_id or receipt.get('attempt')!=attempt or receipt.get('failures')!=[]
                or receipt.get('errorType') is not None
                or receipt.get('productionChanged') is not False or receipt.get('activationEligible') is not False
                or receipt.get('before')!=journal.get('before') or receipt.get('after')!=journal.get('before')
                or not isinstance(acceptance,dict) or acceptance.get('status')!='RELEASE_PREMERGE_ACCEPTANCE_PASS'
                or acceptance.get('sourceSHA')!=sha or acceptance.get('activationEligible') is not False
                or acceptance.get('productionChanged') is not False
                or acceptance.get('signerFingerprint')!=args.signer
                or acceptance.get('sourceBundleSha256')!=policy.get('bundleSha256')
                or acceptance.get('cacheManifestSha256')!=policy.get('cacheManifestSha256')
                or acceptance.get('proof',{}).get('expectedBaselineVerified') is not True):
            raise RuntimeError('PROVISION_RETIRE_RECEIPT_INVALID')
        run=protect(EVIDENCE/run_id,True)
        inner_bytes=raw(run/'receipt.json',16*1024*1024)
        cleanup_bytes=raw(run/'cleanup.json',16*1024*1024)
        inner=json.loads(inner_bytes,object_pairs_hook=unique)
        cleanup=json.loads(cleanup_bytes,object_pairs_hook=unique)
        if (acceptance!=dict(inner,receiptPath=str(run/'receipt.json'))
                or inner.get('cleanupSha256')!=digest(cleanup_bytes)
                or cleanup.get('status')!='M7_ADMISSION_CLEANUP_PASS' or cleanup.get('runId')!=run_id
                or cleanup.get('sourceSHA')!=sha or cleanup.get('failures')!=[] or cleanup.get('errorType') is not None
                or cleanup.get('activationEligible') is not False
                or cleanup.get('before')!=journal.get('before') or cleanup.get('after')!=journal.get('before')
                or cleanup.get('cleanedUnits')!=receipt.get('cleanedUnits')):
            raise RuntimeError('PROVISION_RETIRE_RUN_EVIDENCE_INVALID')
        units=cleanup_run(run_id,verify_only=True)
        if units!=receipt.get('cleanedUnits'):
            raise RuntimeError('PROVISION_RETIRE_CLEANUP_MISMATCH')
        roles=[re.fullmatch(r'cmcp-premerge-(source|build|proof)-[0-9a-f]{12}',u) for u in units]
        if len(roles)!=3 or not all(roles) or {r.group(1) for r in roles}!={'source','build','proof'}:
            raise RuntimeError('PROVISION_RETIRE_UNIT_INVENTORY')
        capsule=raw(INCOMING/sha/'capsule.json',65536)
        if digest(capsule)!=args.capsule_sha:
            raise RuntimeError('PROVISION_RETIRE_CAPSULE_CHANGED')
        manifest=json.loads(capsule,object_pairs_hook=unique)
        if policy_identity(manifest)!=identity.get('policy') or manifest.get('signerFingerprint')!=args.signer:
            raise RuntimeError('PROVISION_RETIRE_CAPSULE_CHANGED')
        cache=raw(INPUT/sha/'npm-cache.json',16*1024*1024)
        if digest(cache)!=policy.get('cacheManifestSha256') or digest(raw(INPUT/sha/'source.bundle'))!=policy.get('bundleSha256'):
            raise RuntimeError('PROVISION_RETIRE_INPUT_CHANGED')
        if stale_mode:
            # Explicitly retire only expired historical authority. Preserve its
            # original acceptance evidence; a new observation is not a new
            # acceptance or a substitute for the strict admission snapshot.
            expiry=policy.get('expiresAt')
            if type(expiry) not in (int,float) or not 0<expiry<=time.time():
                raise RuntimeError('PROVISION_RETIRE_STALE_NOT_EXPIRED')
            old=journal.get('before')
            current=retirement_observation()
            if (not isinstance(old,dict) or current.get('observationOnly') is not True
                    or not SHA.fullmatch(str(old.get('loadedRelease','')))
                    or type(old.get('processIdentity')) is not dict
                    or set(old['processIdentity'])!={'bootId','pid','startTicks'}
                    or current.get('loadedRelease')!=old['loadedRelease']
                    or current.get('processIdentity')!=old['processIdentity']
                    or all(current.get(k)==old.get(k) for k in ('registrySha256','transactionSha256','brokerSha256','brokerPolicySha256'))):
                raise RuntimeError('PROVISION_RETIRE_STALE_BASELINE_UNPROVEN')
        elif ('terminalGuardedRollback' in journal.get('before',{}))!=terminal or observe()!=journal.get('before'):
            raise RuntimeError('PROVISION_RETIRE_PRODUCTION_DRIFT')
        members={'journal':journal_bytes,'attempt':receipt_bytes,'run-receipt':inner_bytes,
                 'cleanup':cleanup_bytes,'capsule':capsule,'cache-manifest':cache}
        evidence=dict(identity=identity,policySha256=args.retire_policy_sha,journalSha256=digest(journal_bytes),
                    receiptSha256=digest(receipt_bytes),attempt=attempt,runId=run_id,quiescentUnits=units,
                    archiveMembers={name:digest(data) for name,data in members.items()},
                    sourceBundleSha256=policy['bundleSha256'],cacheManifestSha256=policy['cacheManifestSha256'])
        if stale_mode:
            evidence['staleRetirement']={'historicalBaselineSha256':review_digest(old),'currentObservation':current,'successorAdmissionAuthorized':False}
        return evidence,members
    evidence,members=attest()
    if stale_mode:
        observed=review_digest(evidence)
        if inspect_stale:
            if attest()!=(evidence,members):raise RuntimeError('PROVISION_RETIRE_EVIDENCE_CHANGED')
            return dict(status='M7_STALE_RETIREMENT_REVIEW',reviewSha256=observed,evidence=evidence,activationEligible=False,successorAdmissionAuthorized=False)
        if observed!=review_pin:raise RuntimeError('PROVISION_RETIRE_REVIEW_MISMATCH')
    # Publish exact immutable copies first. A crash during staging is resumable
    # only with identical bytes; never overwrite a conflicting historical copy.
    for name,data in members.items():
        dest=archive/(stem+'.'+name+'.json')
        if not os.path.lexists(dest):publish_file(dest,data)
        elif raw(dest,16*1024*1024)!=data:raise RuntimeError('PROVISION_RETIRE_ARCHIVE_MISMATCH')
    if os.path.lexists(intent):
        if read_json(intent)!=evidence:
            raise RuntimeError('PROVISION_RETIRE_INTENT_MISMATCH')
    else:
        atomic_json(intent,evidence)
    archive_members(evidence)
    if attest()!=(evidence,members):
        raise RuntimeError('PROVISION_RETIRE_EVIDENCE_CHANGED')
    os.rename(POLICY,retired)
    sync(archive)
    sync(POLICY.parent)
    return final

def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('--sha',required=True);ap.add_argument('--capsule-sha',required=True)
    ap.add_argument('--admission-sha',required=True);ap.add_argument('--launcher-sha',required=True);ap.add_argument('--provision-sha',required=True)
    ap.add_argument('--signer',required=True);ap.add_argument('--lease-seconds',type=int,default=3600)
    ap.add_argument('--accept',action='store_true',help='Explicit isolated admission; never activates')
    ap.add_argument('--resume',action='store_true',help='Resume exact prior journal; never overwrite unrelated state')
    ap.add_argument('--terminal-successor',action='store_true',help='Explicit independent M7 on protected terminal rollback; no activation')
    ap.add_argument('--retire-policy-sha',help='Explicitly retire the exact accepted policy digest; never provisions a successor')
    stale=ap.add_mutually_exclusive_group()
    stale.add_argument('--inspect-stale-retirement',action='store_true',help='Read-only review of expired authority; not admission')
    stale.add_argument('--retire-stale-review-sha',help='Explicit exact review digest for retirement only')
    a=ap.parse_args()
    if a.terminal_successor and (a.inspect_stale_retirement or a.retire_stale_review_sha or not (a.accept or a.retire_policy_sha)):
        raise SystemExit('PROVISION_TERMINAL_EXACT_ACTION_REQUIRED')
    if (a.inspect_stale_retirement or a.retire_stale_review_sha is not None) and (not a.retire_policy_sha or (a.retire_stale_review_sha is not None and not DIGEST.fullmatch(a.retire_stale_review_sha))):raise SystemExit('PROVISION_RETIRE_EXACT_REVIEW_REQUIRED')
    if os.geteuid()!=0:raise SystemExit('PROVISION_ROOT_REQUIRED')
    if not SHA.fullmatch(a.sha) or not all(DIGEST.fullmatch(x) for x in (a.capsule_sha,a.admission_sha,a.launcher_sha,a.provision_sha)) or not re.fullmatch('SHA256:[A-Za-z0-9+/]{43}',a.signer) or not 900<=a.lease_seconds<=7200:
        raise SystemExit('PROVISION_EXACT_PINS_REQUIRED')
    protect(BASE,True);protect(Path(__file__))
    lock=protect(BASE/'broker.lock')
    with lock.open('rb') as f:
        fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        if a.retire_policy_sha:
            if (a.accept or a.resume or not DIGEST.fullmatch(a.retire_policy_sha)
                    or digest(raw(Path(__file__)))!=a.provision_sha):
                raise SystemExit('PROVISION_RETIRE_EXACT_PINS_REQUIRED')
            if a.terminal_successor:
                with protect(BASE/'lock').open('rb') as held:
                    fcntl.flock(held,fcntl.LOCK_EX|fcntl.LOCK_NB)
                    print(json.dumps(retire_accepted_policy(a,observe=lambda:terminal_continuity(f.fileno(),held.fileno()))),flush=True)
            else:print(json.dumps(retire_accepted_policy(a)),flush=True)
        elif a.terminal_successor:
            with protect(BASE/'lock').open('rb') as held:
                fcntl.flock(held,fcntl.LOCK_EX|fcntl.LOCK_NB)
                administer(a,f.fileno(),deployment_fd=held.fileno())
        else:
            administer(a,f.fileno())

if __name__=='__main__':main()
