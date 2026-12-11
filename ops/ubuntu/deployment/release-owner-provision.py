#!/usr/bin/python3
"""Installed root-only managed validate and explicit legacy retirement; never execute from checkout."""
import argparse
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import math
import time
import subprocess
import types

BASE=Path('/opt/console-mcp-deploy')

def pin(value):
    return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),allow_nan=False).encode()).hexdigest()

def no_acl(fd):
    for name in ('system.posix_acl_access','system.posix_acl_default'):
        try:os.getxattr(fd,name)
        except OSError as error:
            if error.errno!=errno.ENODATA:raise RuntimeError('OWNER_PROVISION_ACL_UNVERIFIED') from error
        else:raise RuntimeError('OWNER_PROVISION_EXTENDED_ACL')

def open_base():
    flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC
    fd=os.open('/',flags)
    try:
        for part in ('/',*BASE.parts[1:]):
            if part!='/':
                child=os.open(part,flags,dir_fd=fd);os.close(fd);fd=child
            s=os.fstat(fd)
            if s.st_uid!=0 or s.st_mode&0o022:raise RuntimeError('OWNER_PROVISION_DIRECTORY_CUSTODY')
            no_acl(fd)
        return fd
    except BaseException:
        os.close(fd);raise

def read_pinned(fd,name,expected,*,trusted_uid=0):
    if name not in ('release-broker.py','release-policy-cas.py','premerge-provision.py','release-preparer.py','release-owner-provision.py') or not re.fullmatch('[a-f0-9]{64}',expected):
        raise ValueError('OWNER_PROVISION_OPERATOR_PIN_INVALID')
    def stamp(s):return (s.st_dev,s.st_ino,s.st_mode,s.st_uid,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
    member=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=fd)
    with os.fdopen(member,'rb') as stream:
        s=os.fstat(stream.fileno())
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=trusted_uid or s.st_mode&0o022 or s.st_nlink!=1 or s.st_size>1024*1024:
            raise RuntimeError('OWNER_PROVISION_OPERATOR_CUSTODY')
        no_acl(stream.fileno())
        raw=stream.read(s.st_size+1)
        if len(raw)!=s.st_size or stamp(s)!=stamp(os.fstat(stream.fileno())) or stamp(s)!=stamp(os.stat(name,dir_fd=fd,follow_symlinks=False)):
            raise RuntimeError('OWNER_PROVISION_OPERATOR_DRIFT')
        if hashlib.sha256(raw).hexdigest()!=expected:raise RuntimeError('OWNER_PROVISION_OPERATOR_PIN_MISMATCH')
    return raw

def load_verified(name,raw):
    module=types.ModuleType('owner_provision_'+name.replace('-','_').replace('.py',''))
    module.__file__=str(BASE/name)
    exec(compile(raw,module.__file__,'exec'),module.__dict__)
    return module

def inspect_witness(cas,witness,expected,owner,transaction,*,terminal=False):
    fd,name=cas._open_parent(BASE/'broker.lock',0)
    locks=[]
    try:
        for lock_name in (name,'lock'):
            lock=(cas._open_regular_at(fd,lock_name,os.O_RDONLY,0) if lock_name==name
                  else cas._open_controller_lock_at(fd,lock_name,0));locks.append(lock)
            no_acl(lock)
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            if not cas._same_inode_at(fd,lock_name,lock):raise RuntimeError('OWNER_PROVISION_LOCK_DRIFT')
        if terminal:
            with os.fdopen(os.dup(locks[1]),'rb') as held:
                result=witness(expected,owner,transaction,held)
        else:result=witness(expected,owner,transaction)
        broker_stat=os.fstat(locks[0])
        if (not stat.S_ISREG(broker_stat.st_mode) or broker_stat.st_uid!=0
                or broker_stat.st_nlink!=1 or broker_stat.st_mode&0o077
                or not cas._same_inode_at(fd,name,locks[0])):
            raise RuntimeError('OWNER_PROVISION_LOCK_DRIFT')
        no_acl(locks[0])
        cas._check_controller_lock_at(fd,'lock',locks[1],0)
        return dict(witness=result,witnessSha256=pin(result),mutationPerformed=False)
    finally:
        for lock in reversed(locks):os.close(lock)
        os.close(fd)

def archive_retirement(cas,fd,record,expected_pin,policy_raw,history_raw,*,trusted_uid=0):
    """Persist exact pre-CAS evidence under both locks; never adopt an archive as authority.

    All writers cooperate under the existing broker and controller locks.
    A matching abandoned archive is harmless and reusable; a conflict denies
    release. Policy publication is separate and the released marker must bind
    the exact witness before any successor can consume it.
    """
    witness_raw=json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
    digest=lambda raw:hashlib.sha256(raw).hexdigest()
    if (not re.fullmatch('[a-f0-9]{64}',expected_pin) or digest(witness_raw)!=expected_pin
            or record.get('activationEligible') is not False or digest(policy_raw)!=record.get('policyGeneration')
            or (history_raw is None)!=('historyApprovalFileSha256' not in record)
            or (history_raw is not None and digest(history_raw)!=record.get('historyApprovalFileSha256'))):
        raise RuntimeError('OWNER_PROVISION_ARCHIVE_PIN_MISMATCH')
    members={
        'owner-retirement-policy-'+digest(policy_raw)+'.json':policy_raw,
        'owner-retirement-witness-'+expected_pin+'.json':witness_raw}
    if history_raw is not None:
        members['owner-retirement-history-'+digest(history_raw)+'.json']=history_raw
    for name,raw in members.items():
        try:existing=cas._read_regular_at(fd,name,trusted_uid)
        except FileNotFoundError:
            # The protected directory and both locks exclude cooperating writers.
            cas._write_atomic_at(fd,name,raw)
            existing=cas._read_regular_at(fd,name,trusted_uid)
        if existing!=raw:raise RuntimeError('OWNER_PROVISION_ARCHIVE_CONFLICT')
    os.fsync(fd)
    if any(cas._read_regular_at(fd,name,trusted_uid)!=raw for name,raw in members.items()):
        raise RuntimeError('OWNER_PROVISION_ARCHIVE_DRIFT')
    return sorted(members)


def pinned_private(cas,fd,name,expected):
    if not re.fullmatch('[a-f0-9]{64}',str(expected)):
        raise RuntimeError('OWNER_ACQUIRE_PIN_INVALID')
    raw=cas._read_regular_at(fd,name,0)
    if hashlib.sha256(raw).hexdigest()!=expected:
        raise RuntimeError('OWNER_ACQUIRE_PIN_MISMATCH')
    return raw


def retired_legacy_proof(cas,broker,fd,config,observation,baseline,transaction):
    marker=config.get('ownerLifecycle')
    if (type(marker) is not dict or marker.get('state')!='released' or marker.get('action')!='release'
            or config.get('enabledOperations')!=[] or 'authorizationLease' in config):
        raise RuntimeError('OWNER_ACQUIRE_RELEASE_REQUIRED')
    previous=marker.get('previousGeneration');witness_pin=marker.get('attestationSha256')
    if any(not re.fullmatch('[a-f0-9]{64}',str(v)) for v in (previous,witness_pin)):
        raise RuntimeError('OWNER_ACQUIRE_RELEASE_PIN_INVALID')
    old=cas._decode(pinned_private(cas,fd,'owner-retirement-policy-'+previous+'.json',previous))
    witness=broker.exact_json(pinned_private(cas,fd,'owner-retirement-witness-'+witness_pin+'.json',witness_pin))
    lease=old.get('authorizationLease')
    expected=dict(old,enabledOperations=[],ownerLifecycle=marker);expected.pop('authorizationLease',None)
    if (expected!=dict(config) or 'ownerLifecycle' in old or type(lease) is not dict
            or lease.get('owner')!=marker.get('owner') or type(lease.get('expiresAt')) not in (int,float)
            or not math.isfinite(lease['expiresAt']) or lease['expiresAt']>time.time()
            or old.get('enabledOperations')!=['prepare','validate']
            or type(witness) is not dict or witness.get('schemaVersion')!=1
            or witness.get('owner')!=marker.get('owner') or witness.get('policyGeneration')!=previous
            or witness.get('sha')!=old.get('authorizedSha') or witness.get('legacyTransactionId')!=transaction
            or witness.get('activationEligible') is not False or witness.get('phase') not in ('committed','rolled_back')
            or witness.get('baseline')!=baseline or observation.get('validatedIncumbent')!=witness.get('validatedIncumbent')):
        raise RuntimeError('OWNER_ACQUIRE_RELEASE_PROOF_DRIFT')
    proof=observation.get('validatedIncumbent')
    if (type(proof) is not dict or proof.get('transactionId')!=transaction
            or proof.get('validationUnitsRetired') is not True or proof.get('activationEligible') is not False
            or observation.get('brokerPolicySha256')!=config.generation
            or observation.get('registrySha256')!=baseline['protectedState']['registry.json']
            or observation.get('transactionSha256')!=baseline['protectedState']['transaction.json']
            or observation.get('processIdentity')!=baseline['processIdentity']
            or observation.get('loadedRelease')!=baseline['runtime']['runtime']['loadedRelease']):
        raise RuntimeError('OWNER_ACQUIRE_INCUMBENT_DRIFT')
    history=None
    if 'historyApprovalFileSha256' in witness:
        hp=witness['historyApprovalFileSha256']
        if not re.fullmatch('[a-f0-9]{64}',str(hp)):raise RuntimeError('OWNER_ACQUIRE_HISTORY_PIN_INVALID')
        history=broker.exact_json(pinned_private(cas,fd,'owner-retirement-history-'+hp+'.json',hp))
        if broker.history_approval(history,dict(observation,brokerPolicySha256=previous),
                marker['owner'],transaction)!=witness.get('historyApprovalSha256'):
            raise RuntimeError('OWNER_ACQUIRE_HISTORY_DRIFT')
    elif 'historyApprovalSha256' in witness:
        raise RuntimeError('OWNER_ACQUIRE_HISTORY_MISSING')
    inventory=broker.owner_handoff_receipts(proof,history=history)
    if pin(inventory)!=witness.get('receiptInventorySha256'):
        raise RuntimeError('OWNER_ACQUIRE_RECEIPT_DRIFT')
    return dict(retirementWitnessSha256=witness_pin,receiptInventorySha256=pin(inventory),validatedIncumbent=proof)


def m7_canonical_subject(observer,broker,request):
    """Bind signed independently admitted subject to native canonical release.
    Root acquire approval pins derivation and raw Git objects; the existing
    signed M7 acceptance verifies the signature, not this object parser."""
    m=request['m7'];canonical=request['desiredPolicy']['authorizedSha']
    if type(m) is not dict:raise RuntimeError('OWNER_ACQUIRE_M7_SCHEMA')
    if request.get('schemaVersion') not in (2,3,4,5):
        return canonical
    signed=m.get('signedSourceSHA');z=m.get('canonicalBrowsingSHA');dp=m.get('canonicalDerivationSha256')
    if (not all(type(x) is str and re.fullmatch('[a-f0-9]{40}',x) for x in (signed,canonical,z))
            or signed==canonical or not isinstance(dp,str) or not re.fullmatch('[a-f0-9]{64}',dp)
            or request['originMaster']!=canonical):
        raise RuntimeError('OWNER_ACQUIRE_M7_CANONICAL_REQUEST')
    stage=BASE/('safed-canonical-derivation-native-'+canonical+'-'+z)
    inputs=BASE/('native-canonical-inputs-'+canonical)
    for directory in (stage,inputs):
        observer.protect(directory,True)
        if stat.S_IMODE(directory.lstat().st_mode)!=0o700:
            raise RuntimeError('OWNER_ACQUIRE_M7_CANONICAL_CUSTODY')
    def read(path,expected,limit):
        if stat.S_IMODE(observer.protect(path).lstat().st_mode)!=0o600:
            raise RuntimeError('OWNER_ACQUIRE_M7_CANONICAL_CUSTODY')
        data=observer.raw(path,limit)
        if hashlib.sha256(data).hexdigest()!=expected:
            raise RuntimeError('OWNER_ACQUIRE_M7_CANONICAL_PIN')
        return data
    r=broker.exact_json(read(stage/'canonical-derivation.json',dp,65536))
    c=r.get('console');b=r.get('browsing')
    if (r.get('schemaVersion')!=2 or r.get('kind')!='canonical-pair-derivation'
            or r.get('consoleBuildSource')!='canonical' or r.get('recompiled') is not False
            or r.get('productionChanged') is not False or r.get('activationEligible') is not False
            or r.get('originalConsoleManifestSha256')!=r.get('consoleManifestSha256')
            or type(c) is not dict or type(b) is not dict or b.get('canonical')!=z
            or set(c)!={'signed','canonical','tree','parents','pr','signedObjectSha256','canonicalObjectSha256'}
            or c['signed']!=signed or c['canonical']!=canonical or c['tree']!=request['sourceTree']
            or type(c['parents']) is not list or len(c['parents'])!=2 or c['parents'][1]!=signed
            or type(c['pr']) is not int or c['pr']<=0):
        raise RuntimeError('OWNER_ACQUIRE_M7_CANONICAL_BINDING')
    def git_object(which,expected,pin):
        raw=read(inputs/('console-'+which+'.commit'),pin,1024*1024)
        if hashlib.sha1(b'commit '+str(len(raw)).encode()+b'\0'+raw).hexdigest()!=expected or b'\n\n' not in raw:
            raise RuntimeError('OWNER_ACQUIRE_M7_GIT_OBJECT')
        head=raw.split(b'\n\n',1)[0].splitlines()
        trees=[v[5:].decode('ascii') for v in head if v.startswith(b'tree ')]
        parents=[v[7:].decode('ascii') for v in head if v.startswith(b'parent ')]
        if trees!=[c['tree']] or any(not re.fullmatch('[a-f0-9]{40}',x) for x in parents):
            raise RuntimeError('OWNER_ACQUIRE_M7_GIT_TREE')
        return parents
    git_object('signed',signed,c['signedObjectSha256'])
    if git_object('canonical',canonical,c['canonicalObjectSha256'])!=c['parents']:
        raise RuntimeError('OWNER_ACQUIRE_M7_GIT_PARENTS')
    binding=broker.exact_json(read(inputs/'canonical-binding.json',r['rootCanonicalBindingSha256'],65536))
    bc=binding.get('canonicalBinding',{}).get('console',{})
    if (binding.get('schemaVersion')!=2 or binding.get('kind')!='native-canonical-pair-binding'
            or binding.get('consoleBuildSource')!='canonical' or binding.get('activationEligible') is not False
            or binding.get('productionChanged') is not False or bc.get('canon069') is not True
            or bc.get('signedSourceSHA')!=signed or bc.get('canonicalSHA')!=canonical
            or bc.get('tree')!=c['tree'] or bc.get('parents')!=c['parents']
            or bc.get('prNumber')!=c['pr'] or bc.get('canonicalObjectSha256')!=c['canonicalObjectSha256']):
        raise RuntimeError('OWNER_ACQUIRE_M7_ROOT_BINDING')
    return signed

def m7_retired_admission(observer,broker,request,observation):
    m=request['m7'];sha=m7_canonical_subject(observer,broker,request)
    fields={'retiredPolicySha256','retiredIntentSha256','capsuleSha256','bundleSha256','cacheManifestSha256',
            'journalSha256','attemptSha256','receiptSha256','cleanupSha256','runId','signerFingerprint'}
    if request.get('schemaVersion') in (2,3,4,5):fields|={'signedSourceSHA','canonicalBrowsingSHA','canonicalDerivationSha256'}
    if (type(m) is not dict or set(m)!=fields
            or any(not re.fullmatch('[a-f0-9]{64}',str(m[k])) for k in fields if k.endswith('Sha256'))
            or not re.fullmatch('m7-[a-f0-9]{8}',str(m['runId']))
            or not re.fullmatch('SHA256:[A-Za-z0-9+/]{43}',str(m['signerFingerprint']))
            or os.path.lexists(BASE/'premerge-policy.json')):
        raise RuntimeError('OWNER_ACQUIRE_M7_RETIREMENT_REQUIRED')
    stem=sha+'-'+m['retiredPolicySha256'];archive=BASE/'premerge-retired'
    def read(path,expected,limit=16*1024*1024):
        raw=observer.raw(path,limit)
        if hashlib.sha256(raw).hexdigest()!=expected:raise RuntimeError('OWNER_ACQUIRE_M7_PIN_DRIFT')
        return raw
    pol=broker.exact_json(read(archive/(stem+'.policy.json'),m['retiredPolicySha256']))
    intent=broker.exact_json(read(archive/(stem+'.intent.json'),m['retiredIntentSha256']))
    members={'journal':m['journalSha256'],'attempt':m['attemptSha256'],'run-receipt':m['receiptSha256'],
             'cleanup':m['cleanupSha256'],'capsule':m['capsuleSha256'],'cache-manifest':m['cacheManifestSha256']}
    if (intent.get('archiveMembers')!=members or intent.get('policySha256')!=m['retiredPolicySha256']
            or intent.get('runId')!=m['runId'] or intent.get('sourceBundleSha256')!=m['bundleSha256']
            or intent.get('cacheManifestSha256')!=m['cacheManifestSha256']):
        raise RuntimeError('OWNER_ACQUIRE_M7_ARCHIVE_INVALID')
    raw={k:read(archive/(stem+'.'+k+'.json'),v) for k,v in members.items()}
    j,a,r,c,cap=(broker.exact_json(raw[k]) for k in ('journal','attempt','run-receipt','cleanup','capsule'))
    identity=j.get('identity');proof=r.get('proof',{})
    if (type(identity) is not dict or identity!=intent.get('identity') or j.get('phase')!='accepted'
            or j.get('runId')!=m['runId'] or j.get('attempt')!=intent.get('attempt')
            or intent.get('journalSha256')!=m['journalSha256'] or intent.get('receiptSha256')!=m['attemptSha256']
            or identity.get('sourceSHA')!=sha or identity.get('signerFingerprint')!=m['signerFingerprint']
            or identity.get('capsuleSha256')!=m['capsuleSha256']
            or observer.policy_identity(cap)!=identity.get('policy')
            or pol!=dict(identity['policy'],expiresAt=j['policyExpiresAt'])
            or pol.get('bundleSha256')!=m['bundleSha256'] or pol.get('cacheManifestSha256')!=m['cacheManifestSha256']
            or a.get('status')!='M7_ADMIN_ATTEMPT_PASS' or a.get('sourceSHA')!=sha or a.get('runId')!=m['runId']
            or a.get('attempt')!=j['attempt'] or a.get('failures')!=[] or a.get('errorType') is not None
            or a.get('activationEligible') is not False or a.get('productionChanged') is not False
            or a.get('before')!=j.get('before') or a.get('after')!=j.get('before')
            or j['before'].get('loadedRelease')!=observation.get('loadedRelease')
            or j['before'].get('processIdentity')!=observation.get('processIdentity')
            or a.get('acceptance')!=dict(r,receiptPath=str(BASE/'premerge-evidence'/m['runId']/'receipt.json'))
            or r.get('status')!='RELEASE_PREMERGE_ACCEPTANCE_PASS' or r.get('sourceSHA')!=sha
            or r.get('signerFingerprint')!=m['signerFingerprint'] or r.get('sourceBundleSha256')!=m['bundleSha256']
            or r.get('cacheManifestSha256')!=m['cacheManifestSha256'] or r.get('cleanupSha256')!=m['cleanupSha256']
            or r.get('activationEligible') is not False or r.get('productionChanged') is not False
            or not all(proof.get(k) is True for k in ('expectedBaselineVerified','independentWireWitness','ownerDenied'))
            or proof.get('ownerUid')!=1000 or proof.get('clientUid')!=993 or proof.get('isolationBackend')!='bubblewrap'
            or c.get('status')!='M7_ADMISSION_CLEANUP_PASS' or c.get('runId')!=m['runId'] or c.get('sourceSHA')!=sha
            or c.get('failures')!=[] or c.get('errorType') is not None or c.get('activationEligible') is not False
            or c.get('before')!=j['before'] or c.get('after')!=j['before']):
        raise RuntimeError('OWNER_ACQUIRE_M7_CHAIN_INVALID')
    if request.get('schemaVersion') in (2,3,4,5):
        baseline=j['before'];proof=baseline.get('terminalGuardedRollback')
        if (type(proof) is not dict or proof.get('sealingOnly') is not True or proof.get('activationEligible') is not False
                or any(baseline.get(k)!=observation.get(k) for k in ('registrySha256','transactionSha256','terminalGuardedRollback','processIdentity','loadedRelease'))):
            raise RuntimeError('OWNER_ACQUIRE_M7_TERMINAL_BASELINE_DRIFT')
    units=observer.cleanup_run(m['runId'],verify_only=True)
    roles=[re.fullmatch('cmcp-premerge-(source|build|proof)-[a-f0-9]{12}',u) for u in units]
    if (len(units)!=3 or not all(roles) or {u.group(1) for u in roles}!={'source','build','proof'}
            or units!=a.get('cleanedUnits') or units!=c.get('cleanedUnits') or units!=intent.get('quiescentUnits')):
        raise RuntimeError('OWNER_ACQUIRE_M7_UNITS_DRIFT')
    read(BASE/'premerge-inputs'/sha/'source.bundle',m['bundleSha256'],512*1024*1024)
    read(BASE/'premerge-inputs'/sha/'npm-cache.json',m['cacheManifestSha256'])
    return dict(m,cleanedUnits=units)



def terminal_history_review(review,inventory,retirement,transaction):
    """Independent per-receipt disposition, not a result or replay grant.

    The owner must review and pin the complete current inventory. No default
    approval for failed, validated, or review_required records is generated.
    The exact current terminal transaction is already covered by its durable
    retirement witness. All other unresolved records require explicit review.
    """
    required={'schemaVersion','purpose','receiptInventorySha256','reviewer','reviewedAt','decisions'}
    if (type(review) is not dict or set(review)!=required or type(review['schemaVersion']) is not int
            or review['schemaVersion']!=1 or review['purpose']!='retain_historical_receipts_without_replay'
            or review['receiptInventorySha256']!=pin(inventory)
            or not re.fullmatch('[A-Za-z0-9_.:@-]{1,128}',str(review['reviewer']))
            or type(review['reviewedAt']) not in (int,float) or not math.isfinite(review['reviewedAt'])
            or not 0<review['reviewedAt']<=time.time() or type(review['decisions']) is not dict):
        raise RuntimeError('OWNER_TERMINAL_HISTORY_REVIEW')
    exempt=set()
    if retirement is not None:
        key='transactions/'+transaction+'.json'
        if (key not in inventory['unresolved'] or inventory['pins'].get(key)!=retirement.get('transactionSha256')
                or retirement.get('receiptInventorySha256')!=pin(inventory)):
            raise RuntimeError('OWNER_TERMINAL_HISTORY_SCOPE')
        exempt.add(key)
    if set(review['decisions'])!=set(inventory['unresolved'])-exempt:
        raise RuntimeError('OWNER_TERMINAL_HISTORY_SCOPE')
    for k,v in review['decisions'].items():
        if (type(v) is not dict or set(v)!={'receiptSha256','decision','rationale','evidenceSha256'}
                or v['receiptSha256']!=inventory['pins'][k] or v['decision']!='retain_without_replay'
                or type(v['rationale']) is not str or not 32<=len(v['rationale'].strip())<=4096
                or type(v['evidenceSha256']) is not list or not 1<=len(v['evidenceSha256'])<=32
                or any(type(p) is not str or not re.fullmatch('[a-f0-9]{64}',p) for p in v['evidenceSha256'])
                or len(set(v['evidenceSha256']))!=len(v['evidenceSha256'])
                or v['receiptSha256'] in v['evidenceSha256']):
            raise RuntimeError('OWNER_TERMINAL_HISTORY_DECISION')
    return pin(review)

def retired_terminal_proof(cas,broker,fd,config,observation,baseline,transaction,review,desired):
    marker=config.get('ownerLifecycle')
    if (type(marker) is not dict or marker.get('state')!='released' or marker.get('action')!='release'
            or config.get('enabledOperations')!=[] or 'authorizationLease' in config):
        raise RuntimeError('OWNER_TERMINAL_RELEASE_REQUIRED')
    previous=marker.get('previousGeneration');wp=marker.get('attestationSha256')
    if any(not re.fullmatch('[a-f0-9]{64}',str(v)) for v in (previous,wp)):
        raise RuntimeError('OWNER_TERMINAL_RELEASE_PIN')
    old=cas._decode(pinned_private(cas,fd,'owner-retirement-policy-'+previous+'.json',previous))
    w=broker.exact_json(pinned_private(cas,fd,'owner-retirement-witness-'+wp+'.json',wp))
    lease=old.get('authorizationLease');om=old.get('ownerLifecycle')
    expected=dict(old,enabledOperations=[],ownerLifecycle=marker);expected.pop('authorizationLease',None)
    proof=observation.get('terminalGuardedRollback')
    if (expected!=dict(config) or type(lease) is not dict or lease.get('owner')!=marker.get('owner')
            or type(lease.get('expiresAt')) not in (int,float) or not math.isfinite(lease['expiresAt']) or lease['expiresAt']>time.time()
            or type(om) is not dict or om.get('state')!='held' or om.get('action')!='advance_activate'
            or om.get('owner')!=lease['owner'] or old.get('enabledOperations')!=['activate']
            or old.get('authorizedTransactionId')!=transaction or old.get('activationAdmissionExpiresAt')!=lease['expiresAt']
            or type(w) is not dict or w.get('schemaVersion')!=1 or w.get('kind')!='terminal-rollback-owner-retirement'
            or w.get('phase')!='rolled_back' or w.get('owner')!=marker.get('owner') or w.get('policyGeneration')!=previous
            or w.get('sha')!=old.get('authorizedSha') or w.get('transactionId')!=transaction
            or w.get('activationAdmissionSha256')!=old.get('activationAdmissionSha256')
            or w.get('activationEligible') is not False or w.get('automaticRetryAllowed') is not False
            or w.get('baseline')!=baseline or type(proof) is not dict or proof!=w.get('terminalGuardedRollback')
            or proof.get('sealingOnly') is not True or proof.get('activationEligible') is not False):
        raise RuntimeError('OWNER_TERMINAL_RELEASE_PROOF_DRIFT')
    runtime=baseline['runtime']['runtime']
    if (observation.get('brokerPolicySha256')!=config.generation
            or observation.get('registrySha256')!=baseline['protectedState']['registry.json']
            or observation.get('transactionSha256')!=baseline['protectedState']['transaction.json']
            or observation.get('loadedRelease')!=runtime.get('loadedRelease')
            or proof.get('bridgeSHA')!=runtime.get('loadedRelease') or runtime.get('activeState')!='active'
            or baseline['runtime'].get('transactionPhase')!='rolled_back'
            or any(observation.get('processIdentity',{}).get(k)!=baseline['processIdentity'].get(k) for k in ('bootId','startTicks'))
            or desired.get('authorizedSha') in (old.get('authorizedSha'),runtime.get('loadedRelease'))):
        raise RuntimeError('OWNER_TERMINAL_INCUMBENT_DRIFT')
    inventory=broker.terminal_receipt_inventory()
    if len(inventory['unresolved'])!=w.get('unresolvedReceiptCount'):
        raise RuntimeError('OWNER_TERMINAL_RECEIPT_DRIFT')
    review_pin=terminal_history_review(review,inventory,w,transaction)
    return dict(retirementWitnessSha256=wp,receiptInventorySha256=pin(inventory),
        historyReviewSha256=review_pin,terminalGuardedRollback=proof,automaticRetryAllowed=False)

# Exact completed incident #561, not a general missing-witness exception.
FAILED_METADATA_RETIREMENT = dict(
    policy='a9b40f206956a583f560e531e8949d061f0447d94839a035edac00f1dd19eb20',
    witness='8fda59d43f09a9f36ba4ff9e29abf4c428dd56a1ff645c19e5f67f8f2ca85797',
    receipt='2700a3f2d65fa9f328af1c16c4910d2a08bef8f0266e4dcaeba94e8d9f06bc47',
    transaction='9b2c216e85674351875bd075f344a208',
    preparedRegistry='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77',
    predecessorRegistry='b675901cb17d48a4d5b54e14bc869194ea9f037ac6a045f7f31e9da5bbc288be',
    journal='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e',
    checkpoint='f9b89bd56c28ad34dd51bbf53adbfd4fbbb4287b26faa743f2983e65b4e02e87',
    hold='31b2268aa5b70b9fb213cd410b850661730993a511d8c8b7bdf4fdc0dac9cd34',
    inventory='19232293873bc505bd28b4f7058e83f084962b13444edef45085d87626b86329')

def failed_metadata_archive(cas,broker,fd,config,marker,baseline,proof,metadata_pin):
    """Authenticate original release and completed six-member retirement.
    No failed deployment binding is adopted as a live generation.
    """
    incident=FAILED_METADATA_RETIREMENT
    wp=marker.get('attestationSha256');previous=marker.get('previousGeneration')
    if (marker.get('state')!='released' or marker.get('action')!='release'
            or config.generation!=incident['policy'] or wp!=incident['witness'] or metadata_pin!=incident['receipt']):
        raise RuntimeError('OWNER_FAILED_METADATA_RELEASE_SCOPE')
    old=cas._decode(pinned_private(cas,fd,'owner-retirement-policy-'+str(previous)+'.json',previous))
    w=broker.exact_json(pinned_private(cas,fd,'owner-retirement-witness-'+wp+'.json',wp))
    m=broker.exact_json(pinned_private(cas,fd,'pr561-metadata-retirement-'+wp+'.json',metadata_pin))
    i=broker.exact_json(pinned_private(cas,fd,'pr561-metadata-intent-'+wp+'.json',m.get('intentSha256')))
    lease=old.get('authorizationLease',{});om=old.get('ownerLifecycle',{})
    expected=dict(old,enabledOperations=[],ownerLifecycle=marker);expected.pop('authorizationLease',None)
    txid=incident['transaction']
    if (expected!=dict(config) or old.get('enabledOperations')!=['validate']
            or old.get('authorizedTransactionId')!=txid or om.get('state')!='held'
            or om.get('action')!='advance_validate' or om.get('owner')!=marker.get('owner')
            or lease.get('owner')!=marker.get('owner') or type(lease.get('expiresAt')) not in (int,float)
            or not math.isfinite(lease['expiresAt']) or lease['expiresAt']>time.time()
            or any(k in old for k in ('activationAdmissionSha256','activationAdmissionExpiresAt'))
            or w.get('kind')!='failed-validation-owner-retirement' or w.get('schemaVersion')!=1
            or w.get('phase')!='validate_failed' or w.get('transactionId')!=txid or w.get('sha')!=old.get('authorizedSha')
            or w.get('policyGeneration')!=previous or w.get('owner')!=marker.get('owner') or w.get('expiredAt')!=lease['expiresAt']
            or w.get('receiptInventorySha256')!=incident['inventory'] or w.get('unitsRetired') is not True
            or w.get('originalReceiptRetained') is not True or w.get('automaticRetryAllowed') is not False
            or w.get('activationEligible') is not False or w.get('successorAcquireAuthorized') is not False):
        raise RuntimeError('OWNER_FAILED_METADATA_RETIREMENT_CHAIN')
    common=dict(transactionId=txid,policyGeneration=incident['policy'],retirementWitnessSha256=wp,
                receiptInventorySha256=incident['inventory'],preparedRegistrySha256=incident['preparedRegistry'],
                predecessorRegistrySha256=incident['predecessorRegistry'],terminalJournalSha256=incident['journal'],
                automaticRetryAllowed=False,activationAuthorized=False,successorAcquireAuthorized=False)
    if (m.get('schemaVersion')!=1 or m.get('kind')!='prepared-generation-metadata-retirement'
            or i.get('schemaVersion')!=1 or i.get('kind')!='prepared-generation-metadata-retirement-intent'
            or any(m.get(k)!=v or i.get(k)!=v for k,v in common.items())
            or m.get('productionRestarted') is not False or i.get('failedReceiptSha256')!=w.get('transactionSha256')
            or i.get('checkpointManifestSha256')!=incident['checkpoint'] or i.get('replayHoldSha256')!=incident['hold']):
        raise RuntimeError('OWNER_FAILED_METADATA_COMPLETION_CHAIN')
    obs=m.get('observation',{});prior=w.get('prepareCompletion',{}).get('baseline',{})
    runtime=baseline['runtime']['runtime']
    if (type(proof) is not dict or proof.get('sealingOnly') is not True or proof.get('activationEligible') is not False
            or obs.get('terminalGuardedRollback')!=proof or proof.get('replayHoldSha256')!=incident['hold']
            or obs.get('brokerPolicySha256')!=incident['policy'] or obs.get('registrySha256')!=incident['predecessorRegistry']
            or obs.get('transactionSha256')!=incident['journal']
            or baseline['protectedState']!={'registry.json':incident['predecessorRegistry'],'transaction.json':incident['journal']}
            or prior.get('protectedState')!={'registry.json':incident['preparedRegistry'],'transaction.json':incident['journal']}
            or baseline['processIdentity']!=prior.get('processIdentity') or obs.get('processIdentity')!=baseline['processIdentity']
            or runtime!=prior.get('runtime',{}).get('runtime') or runtime.get('activeState')!='active'
            or runtime.get('loadedRelease')!=proof.get('bridgeSHA') or obs.get('loadedRelease')!=runtime.get('loadedRelease')
            or baseline['runtime'].get('transactionPhase')!='rolled_back'):
        raise RuntimeError('OWNER_FAILED_METADATA_INCUMBENT_DRIFT')
    receipt_pin=w.get('transactionSha256')
    archived=pinned_private(cas,fd,'pr560-failed-validation-'+str(receipt_pin)+'.json',receipt_pin)
    live=broker.stable_member(broker.TRANSACTIONS/(txid+'.json'),limit=1024*1024)
    tx=broker.exact_json(archived)
    if (live!=archived or tx.get('state')!='validate_failed' or tx.get('operation')!='validate'
            or tx.get('transactionId')!=txid or tx.get('sha')!=old.get('authorizedSha')
            or tx.get('prepareCompletion')!=w.get('prepareCompletion') or tx.get('evidence',{}).get('validate',{}).get('ok') is not False
            or tx.get('evidence',{}).get('prepare',{}).get('ok') is not True
            or tx.get('deploymentBinding',{}).get('registrySha256')!=incident['preparedRegistry']):
        raise RuntimeError('OWNER_FAILED_METADATA_RECEIPT_DRIFT')
    approval_pin=w.get('historyApprovalFileSha256')
    approval=broker.exact_json(pinned_private(cas,fd,'owner-retirement-history-'+str(approval_pin)+'.json',approval_pin))
    if (approval.get('kind')!='owner-approved-failed-validation-release-only'
            or approval.get('receiptInventorySha256')!=incident['inventory']
            or approval.get('historyResolved') is not False or approval.get('retainAllReceipts') is not True
            or approval.get('successorAcquireAuthorized') is not False):
        raise RuntimeError('OWNER_FAILED_METADATA_HISTORICAL_APPROVAL')
    return w,m

def retired_failed_metadata_proof(cas,broker,fd,config,observation,baseline,transaction,review,desired,metadata_pin):
    marker=config.get('ownerLifecycle',{});proof=observation.get('terminalGuardedRollback')
    if (transaction!=FAILED_METADATA_RETIREMENT['transaction'] or config.get('enabledOperations')!=[]
            or 'authorizationLease' in config):
        raise RuntimeError('OWNER_FAILED_METADATA_ACQUIRE_SCOPE')
    abandonment_continuity(config,observation,baseline,proof)
    w,m=failed_metadata_archive(cas,broker,fd,config,marker,baseline,proof,metadata_pin)
    if m.get('observation')!=observation:
        raise RuntimeError('OWNER_FAILED_METADATA_OBSERVATION_DRIFT')
    inventory=broker.terminal_receipt_inventory()
    if pin(inventory)!=FAILED_METADATA_RETIREMENT['inventory']:
        raise RuntimeError('OWNER_FAILED_METADATA_INVENTORY_DRIFT')
    review_pin=terminal_history_review(review,inventory,w,transaction)
    sha=desired['authorizedSha']
    if sha in (config.get('authorizedSha'),baseline['runtime']['runtime']['loadedRelease']):
        raise RuntimeError('OWNER_FAILED_METADATA_REPLAY_DENIED')
    for key,expected in inventory['pins'].items():
        folder,name=key.split('/')
        if folder not in ('runs','transactions') or not re.fullmatch('[a-f0-9]{32}[.]json',name):
            raise RuntimeError('OWNER_FAILED_METADATA_INVENTORY_SCOPE')
        raw=broker.stable_member((broker.RUNS if folder=='runs' else broker.TRANSACTIONS)/name,limit=1024*1024)
        if hashlib.sha256(raw).hexdigest()!=expected:
            raise RuntimeError('OWNER_FAILED_METADATA_INVENTORY_DRIFT')
        if broker.exact_json(raw).get('sha')==sha:
            raise RuntimeError('OWNER_FAILED_METADATA_REPLAY_DENIED')
    return dict(kind='failed-metadata-retirement',retirementWitnessSha256=marker['attestationSha256'],
                metadataRetirementSha256=metadata_pin,receiptInventorySha256=pin(inventory),
                historyReviewSha256=review_pin,terminalGuardedRollback=proof,automaticRetryAllowed=False)


def abandonment_history(review,inventory,attempts,config,owner):
    """Root review binds every unresolved receipt, including every failed attempt."""
    if (type(review) is not dict or set(review)!={'schemaVersion','purpose','owner','policyGeneration',
            'receiptInventorySha256','attempts','decisions','reviewer','reviewedAt'}
            or type(review['schemaVersion']) is not int or review['schemaVersion']!=1
            or review['purpose']!='abandon_prepare_without_replay' or review['owner']!=owner
            or review['policyGeneration']!=config.generation or review['attempts']!=attempts):
        raise RuntimeError('OWNER_ABANDON_REVIEW_SCOPE')
    # Reuse the strict retention-review format without the activation path's
    # special exemption for its own terminal receipt.
    retained=dict(review)
    for k in ('owner','policyGeneration','attempts'):retained.pop(k)
    retained['purpose']='retain_historical_receipts_without_replay'
    return terminal_history_review(retained,inventory,None,None)


def abandonment_continuity(config,observation,baseline,proof):
    runtime=baseline['runtime']['runtime']
    if (type(proof) is not dict or proof.get('sealingOnly') is not True
            or proof.get('activationEligible') is not False or proof!=observation.get('terminalGuardedRollback')
            or not re.fullmatch('[a-f0-9]{64}',str(proof.get('replayHoldSha256')))
            or baseline['runtime'].get('transactionPhase')!='rolled_back'
            or runtime.get('activeState')!='active' or runtime.get('loadedRelease')==config.get('authorizedSha')
            or observation.get('loadedRelease')!=runtime.get('loadedRelease')
            or proof.get('bridgeSHA')!=runtime.get('loadedRelease')
            or str(observation.get('runtime',{}).get('MainPID'))!=str(runtime.get('pid'))
            or any(observation.get('processIdentity',{}).get(k)!=baseline['processIdentity'].get(k) for k in ('bootId','startTicks'))
            or observation.get('brokerPolicySha256')!=config.generation
            or any(not re.fullmatch('[a-f0-9]{64}',str(observation.get(k)))
                   or observation[k]!=baseline['protectedState'][name]
                   for k,name in (('registrySha256','registry.json'),('transactionSha256','transaction.json')))):
        raise RuntimeError('OWNER_ABANDON_PREDECESSOR_DRIFT')


def abandonment_acquisition(cas,broker,fd,config,baseline,proof):
    """Recover the original inspected acquisition record, never synthesize it."""
    marker=config['ownerLifecycle']; acquisition_pin=marker['attestationSha256']
    a=broker.exact_json(pinned_private(cas,fd,'owner-acquisition-witness-'+acquisition_pin+'.json',acquisition_pin))
    desired={k:config[k] for k in ('schemaVersion','authorizedSha','sourcePath','enabledOperations')}
    if (a.get('schemaVersion')!=1 or a.get('kind') not in ('terminal-successor-prepare-only','abandoned-successor-prepare-only','migrated-legacy-successor-prepare-only')
            or a.get('phase')!='released' or a.get('owner')!=marker['owner']
            or a.get('policyGeneration')!=marker['previousGeneration'] or a.get('desiredPolicy')!=desired
            or a.get('activationEligible') is not False or a.get('automaticRetryAllowed') is not False
            or a.get('baseline')!=baseline or type(a.get('retirement')) is not dict
            or a['retirement'].get('terminalGuardedRollback')!=proof):
        raise RuntimeError('OWNER_ABANDON_ACQUISITION_DRIFT')
    released=a.get('releasedMarker')
    if (type(released) is not dict or released.get('state')!='released' or released.get('action')!='release'
            or released.get('attestationSha256')!=a['retirement'].get('retirementWitnessSha256')):
        raise RuntimeError('OWNER_ABANDON_RETIREMENT_LINK')
    previous=released.get('previousGeneration'); wp=released.get('attestationSha256')
    prior=cas._decode(pinned_private(cas,fd,'owner-retirement-policy-'+str(previous)+'.json',previous))
    w=broker.exact_json(pinned_private(cas,fd,'owner-retirement-witness-'+str(wp)+'.json',wp))
    prior_released=dict(prior,enabledOperations=[],ownerLifecycle=released)
    prior_released.pop('authorizationLease',None)
    encoded=(json.dumps(prior_released,indent=2,sort_keys=True,allow_nan=False)+'\n').encode()
    if a['retirement'].get('kind')=='failed-metadata-retirement':
        class ReleasedPolicy(dict):pass
        restored=ReleasedPolicy(prior_released);restored.generation=hashlib.sha256(encoded).hexdigest()
        if restored.generation!=marker['previousGeneration'] or a['kind']!='terminal-successor-prepare-only':
            raise RuntimeError('OWNER_ABANDON_FAILED_METADATA_DRIFT')
        failed_metadata_archive(cas,broker,fd,restored,released,baseline,proof,a['retirement'].get('metadataRetirementSha256'))
        return acquisition_pin
    expected_kind=('terminal-rollback-owner-retirement' if a['kind']=='terminal-successor-prepare-only'
                   else 'legacy-prepare-only-owner-migration' if a['kind']=='migrated-legacy-successor-prepare-only'
                   else 'prepare-only-owner-abandonment')
    if (hashlib.sha256(encoded).hexdigest()!=marker['previousGeneration']
            or w.get('kind')!=expected_kind or w.get('policyGeneration')!=previous
            or w.get('owner')!=released.get('owner') or w.get('sha')!=prior.get('authorizedSha')
            or w.get('baseline')!=baseline or w.get('terminalGuardedRollback')!=proof
            or w.get('activationEligible') is not False or w.get('automaticRetryAllowed') is not False):
        raise RuntimeError('OWNER_ABANDON_RETIREMENT_DRIFT')
    return acquisition_pin


def prepare_abandonment_record(cas,broker,fd,config,baseline,observation,owner,review,review_pin):
    proof=observation.get('terminalGuardedRollback')
    abandonment_continuity(config,observation,baseline,proof)
    inventory,attempts=broker.abandoned_prepare_inventory(config,owner)
    abandonment_history(review,inventory,attempts,config,owner)
    acquisition_pin=abandonment_acquisition(cas,broker,fd,config,baseline,proof)
    return dict(schemaVersion=1,kind='prepare-only-owner-abandonment',phase='prepare_failed',
                policyGeneration=config.generation,owner=owner,sha=config['authorizedSha'],
                baseline=baseline,terminalGuardedRollback=proof,attempts=attempts,
                receiptInventorySha256=pin(inventory),historyApprovalFileSha256=review_pin,
                acquisitionWitnessSha256=acquisition_pin,activationEligible=False,automaticRetryAllowed=False)


# Issue #392: deliberately not a reusable missing-witness exception.
LEGACY_PREPARE = dict(
    generation='6cc30230fde53d48bb33e67368a3c54b68ad7e8d39391c6db791a9b0f794b430',
    owner='safed-owner-m8-fde1a65c',
    acquisition='6fa12cd5af3490348b2e4c7ca4c017a06f14c82c980112d001752fb86da87e24',
    released='e4ac2c1fc6adffdbe7945cf53d796d4617468242e5a451ab8e71202d97d3a16b',
    retired='5258ae61987927bd2dd4c8333fd3cb2bd40f606c9f704d4abd5e2e26e324f463',
    retirement='4fc7e72beb84ec3fc2d22c8e26adc6ad946a9a0c1359073ef5a4139a5ff7afe0',
    terminal='1e1b31ec6d2f452ba120766d45197dbe',
    sha='fde1a65cd6ec66ed9327b7f9bc72ca951acaaabd',
    attempts=('dacbf43774894aad930aa74d79697266','7c77aba36a8244edb902eeac048adb14'))


def qualify_legacy_prepare(cas,broker,observer,fd,config,baseline,observation):
    """Independently attest the surviving evidence, not the missing preimage."""
    legacy=LEGACY_PREPARE
    marker=config.get('ownerLifecycle',{})
    if (config.generation!=legacy['generation'] or config.get('authorizedSha')!=legacy['sha']
            or marker.get('attestationSha256')!=legacy['acquisition']
            or marker.get('previousGeneration')!=legacy['released']):
        raise RuntimeError('OWNER_LEGACY_PREPARE_EXACT_GENERATION_REQUIRED')
    try:
        cas._read_regular_at(fd,'owner-acquisition-witness-'+legacy['acquisition']+'.json',0)
    except FileNotFoundError:
        pass
    else:
        raise RuntimeError('OWNER_LEGACY_PREPARE_USE_ORIGINAL_WITNESS')
    proof=observation.get('terminalGuardedRollback')
    abandonment_continuity(config,observation,baseline,proof)
    inventory,attempts=broker.abandoned_prepare_inventory(config,legacy['owner'])
    if set(attempts)!={'transactions/'+tx+'.json' for tx in legacy['attempts']}:
        raise RuntimeError('OWNER_LEGACY_PREPARE_ATTEMPTS_DRIFT')

    approval_raw=cas._read_regular_at(fd,'successor-acquire-approval.json',0)
    approval=broker.exact_json(approval_raw)
    request=acquire_request(approval_raw,broker,legacy['released'],legacy['owner'],legacy['terminal'],approval['operators'])
    desired={k:config[k] for k in ('schemaVersion','authorizedSha','sourcePath','enabledOperations')}
    if (request['desiredPolicy']!=desired or request['originMaster']!=legacy['sha']
            or request['schemaVersion']!=2 or request['leaseSeconds']!=3600
            or request['sourceTree']!='e2dbdf177486b526677fd72e7ecd42418d75e23f'
            or request['m7'].get('signedSourceSHA')!='b47dd1a3dd571972d4e488e82e67029d587abaab'
            or request['m7'].get('signerFingerprint')!='SHA256:Bt2B2CF6uL5A9VwIjUkPfzIr48lT0Eqv5rvo2Oj4rWo'):
        raise RuntimeError('OWNER_LEGACY_PREPARE_ORIGINAL_APPROVAL_SCOPE')
    # The historical approval and publication archives are the evidence.
    # Their bytes do not recreate the unsaved acquisition witness.
    w=broker.exact_json(pinned_private(cas,fd,'owner-retirement-witness-'+legacy['retirement']+'.json',legacy['retirement']))
    old=cas._decode(pinned_private(cas,fd,'owner-retirement-policy-'+legacy['retired']+'.json',legacy['retired']))
    hist=request['terminalHistory']
    tx='transactions/'+legacy['terminal']+'.json'
    if (w.get('kind')!='terminal-rollback-owner-retirement' or w.get('phase')!='rolled_back'
            or w.get('policyGeneration')!=legacy['retired'] or w.get('transactionId')!=legacy['terminal']
            or old.get('enabledOperations')!=['activate'] or old.get('authorizedTransactionId')!=legacy['terminal']
            or old.get('authorizedSha')!=w.get('sha') or old.get('activationAdmissionSha256')!=w.get('activationAdmissionSha256')
            or old.get('ownerLifecycle',{}).get('action')!='advance_activate'
            or old.get('authorizationLease',{}).get('owner')!=w.get('owner')
            or w.get('baseline')!=baseline or w.get('terminalGuardedRollback')!=proof
            or w.get('activationEligible') is not False or w.get('automaticRetryAllowed') is not False
            or inventory['pins'].get(tx)!=w.get('transactionSha256')
            or type(hist) is not dict or type(hist.get('decisions')) is not dict
            or type(hist.get('reviewedAt')) not in (int,float) or not math.isfinite(hist['reviewedAt'])):
        raise RuntimeError('OWNER_LEGACY_PREPARE_RETIREMENT_CHAIN')
    # Recover only the historical *inventory*, never a witness. The
    # original digest authoritatively checks the candidate membership,
    # order and exact bytes of every record, including resolved records.
    keys=set(hist['decisions'])|{tx}
    for key in set(inventory['pins'])-set(inventory['unresolved']):
        folder,name=key.split('/')
        raw=broker.stable_member((broker.RUNS if folder=='runs' else broker.TRANSACTIONS)/name,limit=1024*1024)
        if hashlib.sha256(raw).hexdigest()!=inventory['pins'][key]:raise RuntimeError('OWNER_LEGACY_PREPARE_RECEIPT_DRIFT')
        item=broker.exact_json(raw)
        dates=[item.get(k) for k in ('createdAt','acceptedAt','startedAt','updatedAt','finishedAt','completedAt')]
        dates=[v for v in dates if type(v) in (int,float) and math.isfinite(v)]
        if dates and max(dates)<=hist['reviewedAt']:keys.add(key)
    if not keys.issubset(inventory['pins']):raise RuntimeError('OWNER_LEGACY_PREPARE_HISTORY_MISSING')
    historic=dict(pins={k:inventory['pins'][k] for k in keys},unresolved=[k for k in inventory['unresolved'] if k in keys])
    terminal_history_review(hist,historic,w,legacy['terminal'])
    m7=m7_retired_admission(observer,broker,request,observation)
    return dict(schemaVersion=1,kind='legacy-prepare-only-evidence-qualification',owner=legacy['owner'],
                policyGeneration=config.generation,sha=legacy['sha'],baseline=baseline,
                terminalGuardedRollback=proof,attempts=attempts,receiptInventorySha256=pin(inventory),
                missingAcquisitionCommitment=legacy['acquisition'],originalApprovalSha256=hashlib.sha256(approval_raw).hexdigest(),
                previousReleasedGeneration=legacy['released'],retirementWitnessSha256=legacy['retirement'],
                previousReceiptInventorySha256=pin(historic),originalM7=m7,
                historicalWitnessRecovered=False,activationEligible=False,automaticRetryAllowed=False)


def legacy_migration_record(qualification,approval,approval_pin,inventory,config):
    if (qualification.get('kind')!='legacy-prepare-only-evidence-qualification'
            or qualification.get('historicalWitnessRecovered') is not False
            or qualification.get('activationEligible') is not False or qualification.get('automaticRetryAllowed') is not False
            or type(approval) is not dict or set(approval)!={'schemaVersion','purpose','qualificationSha256','history','brokerProcessIdentity','brokerSha256'}
            or type(approval['schemaVersion']) is not int or approval['schemaVersion']!=1
            or approval['purpose']!='approve_one_time_legacy_prepare_abandonment_without_replay'
            or approval['qualificationSha256']!=pin(qualification)
            or qualification['receiptInventorySha256']!=pin(inventory)):
        raise RuntimeError('OWNER_LEGACY_PREPARE_MIGRATION_APPROVAL')
    abandonment_history(approval['history'],inventory,qualification['attempts'],config,qualification['owner'])
    return dict(qualification,kind='legacy-prepare-only-owner-migration',phase='prepare_failed',
                qualificationSha256=pin(qualification),historyApprovalFileSha256=approval_pin)


def retired_prepare_abandonment(cas,broker,fd,config,observation,baseline,expected_witness,desired,*,migration_observer=None):
    marker=config.get('ownerLifecycle')
    if (type(marker) is not dict or marker.get('state')!='released' or marker.get('action')!='release'
            or marker.get('attestationSha256')!=expected_witness or config.get('enabledOperations')!=[]
            or 'authorizationLease' in config):
        raise RuntimeError('OWNER_ABANDON_RELEASE_REQUIRED')
    previous=marker.get('previousGeneration')
    old=cas._decode(pinned_private(cas,fd,'owner-retirement-policy-'+str(previous)+'.json',previous))
    w=broker.exact_json(pinned_private(cas,fd,'owner-retirement-witness-'+expected_witness+'.json',expected_witness))
    released=dict(old,enabledOperations=[],ownerLifecycle=marker);released.pop('authorizationLease',None)
    proof=observation.get('terminalGuardedRollback')
    if (released!=dict(config) or desired['authorizedSha'] in (old['authorizedSha'],proof and proof.get('bridgeSHA'))):
        raise RuntimeError('OWNER_ABANDON_REACQUIRE_SCOPE')
    abandonment_continuity(config,observation,baseline,proof)
    history_pin=w.get('historyApprovalFileSha256')
    review=broker.exact_json(pinned_private(cas,fd,'owner-retirement-history-'+str(history_pin)+'.json',history_pin))
    old_config=broker.PolicySnapshot(old,previous)
    prior_observation=dict(observation,brokerPolicySha256=previous)
    if migration_observer is None:
        reconstructed=prepare_abandonment_record(cas,broker,fd,old_config,baseline,
                                prior_observation,marker['owner'],review,history_pin)
    else:
        q=qualify_legacy_prepare(cas,broker,migration_observer,fd,old_config,baseline,prior_observation)
        reconstructed=legacy_migration_record(q,review,history_pin,broker.terminal_receipt_inventory(),old_config)
    if reconstructed!=w:raise RuntimeError('OWNER_ABANDON_REACQUIRE_DRIFT')
    # A fresh source admission is not permission to replay any previously
    # recorded deployment transaction, including earlier abandoned generations.
    inventory=broker.terminal_receipt_inventory()
    if pin(inventory)!=w['receiptInventorySha256']:raise RuntimeError('OWNER_ABANDON_REACQUIRE_DRIFT')
    for name,expected in inventory['pins'].items():
        if name.startswith('transactions/'):
            raw=broker.stable_member(broker.TRANSACTIONS/Path(name).name,limit=1024*1024)
            if hashlib.sha256(raw).hexdigest()!=expected:raise RuntimeError('OWNER_ABANDON_REACQUIRE_DRIFT')
            if broker.exact_json(raw)['sha']==desired['authorizedSha']:
                raise RuntimeError('OWNER_ABANDON_REPLAY_DENIED')
    return dict(retirementWitnessSha256=expected_witness,receiptInventorySha256=w['receiptInventorySha256'],
                terminalGuardedRollback=proof,automaticRetryAllowed=False)


def acquire_request(raw,broker,expected,owner,transaction,operator_pins):
    req=broker.exact_json(raw)
    keys={'schemaVersion','purpose','policyGeneration','owner','legacyTransactionId','desiredPolicy','leaseSeconds',
          'sourceTree','originMaster','sealerSha256','operators','brokerProcessIdentity','m7'}
    if type(req) is not dict or type(req.get('schemaVersion')) is not int or req['schemaVersion'] not in (1,2,3,4,5):
        raise RuntimeError('OWNER_ACQUIRE_REQUEST_INVALID')
    terminal=req['schemaVersion']==2
    if terminal:keys=(keys-{'legacyTransactionId'})|{'terminalTransactionId','terminalHistory'}
    purpose='independently_admitted_terminal_successor_acquire' if terminal else 'independently_admitted_prepare_only_acquire'
    txkey='terminalTransactionId' if terminal else 'legacyTransactionId'
    if req['schemaVersion']==5:
        keys=(keys-{'legacyTransactionId'})|{'failedTransactionId','terminalHistory','metadataRetirementSha256'}
        purpose='independently_admitted_failed_metadata_successor_acquire'
        txkey='failedTransactionId'
        if (req.get('metadataRetirementSha256')!=FAILED_METADATA_RETIREMENT['receipt']
                or transaction!=FAILED_METADATA_RETIREMENT['transaction']):
            raise RuntimeError('OWNER_FAILED_METADATA_REQUEST_SCOPE')
    if req['schemaVersion'] in (3,4):
        keys=(keys-{'legacyTransactionId'})|{'abandonmentWitnessSha256'}
        purpose=('independently_admitted_abandoned_successor_acquire' if req['schemaVersion']==3
                 else 'independently_admitted_migrated_legacy_successor_acquire')
        txkey='abandonmentWitnessSha256'
    if not re.fullmatch('[a-f0-9]{64}' if req['schemaVersion'] in (3,4) else '[a-f0-9]{32}',str(transaction)):
        raise RuntimeError('OWNER_ACQUIRE_REQUEST_INVALID')
    if (set(req)!=keys or req['purpose']!=purpose
            or req['policyGeneration']!=expected or req['owner']!=owner or req[txkey]!=transaction
            or req['operators']!=operator_pins or type(req['leaseSeconds']) is not int or not 1<=req['leaseSeconds']<=3600
            or any(not isinstance(req[k],str) or not re.fullmatch('[a-f0-9]{40}',req[k]) for k in ('sourceTree','originMaster'))
            or not re.fullmatch('[a-f0-9]{64}',str(req['sealerSha256']))):
        raise RuntimeError('OWNER_ACQUIRE_REQUEST_INVALID')
    desired=req['desiredPolicy']
    if (type(desired) is not dict or set(desired)!={'schemaVersion','authorizedSha','sourcePath','enabledOperations'}
            or type(desired['schemaVersion']) is not int or desired['schemaVersion']!=1 or desired['enabledOperations']!=['prepare']
            or not re.fullmatch('[a-f0-9]{40}',str(desired['authorizedSha'])) or not isinstance(desired['sourcePath'],str)
            or not desired['sourcePath'].startswith('/home/alex/smartresponse/mcp/.worktrees/')
            or str(Path(desired['sourcePath']))!=desired['sourcePath'] or '..' in Path(desired['sourcePath']).parts):
        raise RuntimeError('OWNER_ACQUIRE_SCOPE_INVALID')
    identity=req['brokerProcessIdentity']
    if (type(identity) is not dict or set(identity)!={'bootId','pid','startTicks'}
            or any(not isinstance(v,str) for v in identity.values())
            or not re.fullmatch('[0-9a-f-]{36}',identity['bootId'])
            or not re.fullmatch('[1-9][0-9]*',identity['pid']) or not identity['startTicks'].isdecimal()):
        raise RuntimeError('OWNER_ACQUIRE_BROKER_IDENTITY_INVALID')
    return req


def source_witness(fd,request):
    raw=read_pinned(fd,'release-preparer.py',request['sealerSha256'])
    sealer=load_verified('release-preparer.py',raw)
    desired=request['desiredPolicy']
    evidence=sealer.source_attestation(Path(desired['sourcePath']),desired['authorizedSha'])
    if (evidence.get('sha')!=desired['authorizedSha'] or evidence.get('tree')!=request['sourceTree']
            or evidence.get('originMaster')!=request['originMaster'] or evidence.get('owner')!=1000
            or evidence.get('source')!=desired['sourcePath']
            or read_pinned(fd,'release-preparer.py',request['sealerSha256'])!=raw):
        raise RuntimeError('OWNER_ACQUIRE_SOURCE_DRIFT')
    return evidence


def broker_process_witness(broker,request):
    raw=subprocess.check_output(['/usr/bin/systemctl','show','console-mcp-release-broker.service',
        '-p','MainPID','-p','ActiveState'],env={'PATH':'/usr/bin:/bin','LC_ALL':'C'},text=True,timeout=10)
    fields=dict(line.split('=',1) for line in raw.splitlines() if '=' in line)
    if fields.get('ActiveState')!='active' or broker.premerge_process_identity(fields.get('MainPID'))!=request['brokerProcessIdentity']:
        raise RuntimeError('OWNER_ACQUIRE_BROKER_PROCESS_DRIFT')
    # An independent administrator attests loaded code identity in the request.
    # The live PID and installed bytes alone are not proof of loaded Python code.
    return request['brokerProcessIdentity']


def successor_witness(cas,broker,observer,fd,expected,owner,transaction,request,request_pin,*,held=None):
    migrated=request.get('schemaVersion')==4
    abandoned=request.get('schemaVersion') in (3,4)
    terminal=request.get('schemaVersion') in (2,3,4,5)
    if terminal and held is None:raise RuntimeError('OWNER_TERMINAL_ACQUIRE_LOCK_REQUIRED')
    def observe():
        config=broker.policy()
        if config.generation!=expected:raise RuntimeError('OWNER_ACQUIRE_POLICY_DRIFT')
        observation=observer.seal_snapshot(held) if terminal else observer.snapshot()
        baseline=broker.premerge_production_snapshot()
        if observation.get('brokerSha256')!=request['operators']['release-broker.py']:
            raise RuntimeError('OWNER_ACQUIRE_BROKER_PIN_DRIFT')
        if migrated:
            retirement=retired_prepare_abandonment(cas,broker,fd,config,observation,baseline,transaction,
                                                   request['desiredPolicy'],migration_observer=observer)
        elif abandoned:
            retirement=retired_prepare_abandonment(cas,broker,fd,config,observation,baseline,transaction,request['desiredPolicy'])
        elif request.get('schemaVersion')==5:
            retirement=retired_failed_metadata_proof(cas,broker,fd,config,observation,baseline,transaction,
                request['terminalHistory'],request['desiredPolicy'],request['metadataRetirementSha256'])
        elif terminal:
            retirement=retired_terminal_proof(cas,broker,fd,config,observation,baseline,transaction,request['terminalHistory'],request['desiredPolicy'])
        else:retirement=retired_legacy_proof(cas,broker,fd,config,observation,baseline,transaction)
        m7=m7_retired_admission(observer,broker,request,observation)
        source=source_witness(fd,request)
        process=broker_process_witness(broker,request)
        result=dict(schemaVersion=1,phase='released',owner=owner,policyGeneration=expected,
                    releasedMarker=config['ownerLifecycle'],desiredPolicy=request['desiredPolicy'],
                    leaseSeconds=request['leaseSeconds'],retirement=retirement,m7=m7,source=source,
                    baseline=baseline,brokerProcessIdentity=process,acquireRequestSha256=request_pin,activationEligible=False)
        if terminal:result.update(kind=('migrated-legacy-successor-prepare-only' if migrated else
                                      'abandoned-successor-prepare-only' if abandoned else 'terminal-successor-prepare-only'),
                                  automaticRetryAllowed=False)
        return result
    result=observe()
    if observe()!=result:raise RuntimeError('OWNER_ACQUIRE_WITNESS_DRIFT')
    return result


def expired_prepared_witness(cas,broker,fd,expected,owner,transaction,held,operators):
    """Read-only recovery witness for an exact completed prepare after expiry."""
    config=broker.policy();marker=config.get('ownerLifecycle');lease=config.get('authorizationLease')
    sha=config.get('authorizedSha');source=config.get('sourcePath')
    if (config.generation!=expected or set(config)!={'schemaVersion','authorizedSha','sourcePath','enabledOperations','authorizationLease','ownerLifecycle'}
            or config.get('enabledOperations')!=['prepare'] or type(marker) is not dict
            or marker.get('state')!='held' or marker.get('action')!='acquire' or marker.get('owner')!=owner
            or type(lease) is not dict or lease.get('owner')!=owner
            or broker.authorization_lease_failure(config)!='RELEASE_POLICY_LEASE_EXPIRED'
            or not isinstance(source,str) or not broker.SHA.fullmatch(str(sha))):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_POLICY_SCOPE')
    authority=dict(owner=owner,sourcePathSha256=hashlib.sha256(source.encode()).hexdigest(),
                   sha=sha,operation='prepare',policyGeneration=expected,expiresAt=lease['expiresAt'])
    identity={k:authority[k] for k in ('owner','sourcePathSha256','sha')}
    snapshot=broker.read_transaction(transaction);tx=snapshot.get('transaction')
    if (not snapshot.get('ok') or type(tx) is not dict or tx.get('transactionId')!=transaction
            or tx.get('state')!='prepared' or tx.get('operation')!='prepare' or tx.get('sha')!=sha
            or tx.get('phaseAuthority')!=authority or tx.get('releaseOwner')!=identity
            or not broker.prepare_evidence_matches(tx,sha) or set(tx.get('evidence',{}))!={'prepare'}):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_RECEIPT_SCOPE')
    ev=tx['evidence']['prepare'];after=ev.get('authorizationAfterDispatch',{})
    if (ev.get('ok') is not True or ev.get('exitCode')!=0 or ev.get('status')!='RELEASE_CONTROLLER_COMPLETED'
            or ev.get('phaseAuthority')!=authority or ev.get('dispatchAttempted') is not True
            or ev.get('automaticRetryAllowed') is not False or ev.get('authorizationReviewRequired') is not False
            or after.get('status')!='unchanged' or after.get('acceptedPolicyGeneration')!=expected
            or after.get('observedPolicyGeneration')!=expected or after.get('automaticRetryAllowed') is not False
            or type(tx.get('updatedAt')) not in (int,float) or not tx['updatedAt']<=lease['expiresAt']):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_AUTHORITY_UNPROVEN')
    acq_pin=marker.get('attestationSha256')
    acq=broker.exact_json(pinned_private(cas,fd,'owner-acquisition-witness-'+str(acq_pin)+'.json',acq_pin))
    desired={k:config[k] for k in ('schemaVersion','authorizedSha','sourcePath','enabledOperations')}
    if (acq.get('schemaVersion')!=1 or acq.get('kind') not in ('terminal-successor-prepare-only','abandoned-successor-prepare-only','migrated-legacy-successor-prepare-only')
            or acq.get('phase')!='released' or acq.get('owner')!=owner or acq.get('policyGeneration')!=marker.get('previousGeneration')
            or acq.get('desiredPolicy')!=desired or acq.get('activationEligible') is not False or acq.get('automaticRetryAllowed') is not False):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_ACQUISITION_DRIFT')
    request_pin=acq.get('acquireRequestSha256')
    request_name=('legacy-migrated-successor-acquire-approval.json' if acq['kind']=='migrated-legacy-successor-prepare-only'
                  else 'successor-acquire-approval.json')
    request=broker.exact_json(pinned_private(cas,fd,request_name,request_pin))
    if request.get('desiredPolicy')!=desired or source_witness(fd,request)!=acq.get('source') or broker_process_witness(broker,request)!=acq.get('brokerProcessIdentity'):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_SOURCE_OR_BROKER_DRIFT')
    broker.sealed_candidate(sha)
    completion=broker._prepare_completion_observation(tx)
    if completion!=tx.get('prepareCompletion'):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_COMPLETION_DRIFT')
    inventory=broker.terminal_receipt_inventory()
    key='transactions/'+transaction+'.json'
    if key not in inventory['unresolved'] or key not in inventory['pins']:
        raise RuntimeError('OWNER_EXPIRED_PREPARED_INVENTORY_MISSING')
    prior=dict(pins={k:v for k,v in inventory['pins'].items() if k!=key},
               unresolved=[k for k in inventory['unresolved'] if k!=key])
    if pin(prior)!=acq.get('retirement',{}).get('receiptInventorySha256'):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_HISTORY_DRIFT')
    old=acq['baseline'];live=completion['baseline']
    if (old['processIdentity']!=live['processIdentity']
            or old['protectedState']['transaction.json']!=live['protectedState']['transaction.json']
            or old['runtime']['runtime']!=live['runtime']['runtime']
            or old['runtime']['transactionPhase']!=live['runtime']['transactionPhase']):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_INCUMBENT_DRIFT')
    binding=tx['deploymentBinding'];registry_raw=broker.stable_member(BASE/'registry.json')
    reg=broker.exact_json(registry_raw);hashes=binding['operatorHashes']
    if (hashlib.sha256(registry_raw).hexdigest()!=binding['registrySha256'] or reg.get('operatorHashes')!=hashes
            or 'pairedJournalBinding' not in binding):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_BINDING_DRIFT')
    def member(name):
        raw=broker.stable_member(BASE/name)
        if hashlib.sha256(raw).hexdigest()!=hashes.get(name):raise RuntimeError('OWNER_EXPIRED_PREPARED_OPERATOR_DRIFT')
        return raw
    def module(name):
        ns={'__name__':'prepared_recovery_observer','__file__':str(BASE/name)}
        exec(compile(member(name),str(BASE/name),'exec'),ns);return ns
    root=module('browsing-pair-root-session.py')
    scope=root['declared_operator_scope'](member('prepare.py'),hashes)
    for name in scope:member(name)
    prep=module('prepare.py');deploy=module('deploy.py')
    prep['verify_prepared_successor'](reg,BASE,deploy,held)
    for name in scope:member(name)
    if (broker.read_transaction(transaction)!=snapshot or broker.policy().generation!=expected
            or broker.terminal_receipt_inventory()!=inventory or broker._prepare_completion_observation(tx)!=completion
            or broker.stable_member(BASE/'registry.json')!=registry_raw):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_WITNESS_DRIFT')
    for name,digest in operators.items():read_pinned(fd,name,digest)
    return dict(schemaVersion=1,kind='expired-prepared-validate-witness',owner=owner,policyGeneration=expected,
                transactionId=transaction,sha=sha,phase='prepared',expiredAt=lease['expiresAt'],
                acquisitionWitnessSha256=acq_pin,transactionSha256=pin(tx),receiptInventorySha256=pin(inventory),
                completion=completion,operators=operators,activationAuthorized=False,automaticRetryAllowed=False,
                continuousAuthorizationVerified=False)


def recovery_approval(cas,fd,expected,owner,transaction,witness_pin,approval_pin):
    name='prepared-recovery-approval-'+transaction+'.json'
    raw=pinned_private(cas,fd,name,approval_pin)
    value=cas._decode(raw)
    if (type(value) is not dict or set(value)!={'schemaVersion','kind','policyGeneration','owner','transactionId','sha','witnessSha256','leaseSeconds','expiresAt'}
            or type(value['schemaVersion']) is not int or value['schemaVersion']!=1 or value['kind']!='expired-prepared-validate-approval'
            or value['policyGeneration']!=expected or value['owner']!=owner or value['transactionId']!=transaction
            or value['witnessSha256']!=witness_pin or not re.fullmatch('[a-f0-9]{40}',str(value['sha']))
            or type(value['leaseSeconds']) is not int or not 1<=value['leaseSeconds']<=3600
            or type(value['expiresAt']) not in (int,float) or not math.isfinite(value['expiresAt'])
            or not time.time()<value['expiresAt']<=time.time()+900):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_APPROVAL_INVALID')
    return raw,value


def archive_prepared_recovery(cas,fd,record,policy_raw,approval_raw):
    raw=json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
    digest=lambda x:hashlib.sha256(x).hexdigest()
    members={
        'owner-prepared-recovery-policy-'+digest(policy_raw)+'.json':policy_raw,
        'owner-prepared-recovery-approval-'+digest(approval_raw)+'.json':approval_raw,
        'owner-prepared-recovery-witness-'+digest(raw)+'.json':raw}
    for name,data in members.items():
        try:existing=cas._read_regular_at(fd,name,0)
        except FileNotFoundError:
            cas._write_atomic_at(fd,name,data);existing=cas._read_regular_at(fd,name,0)
        if existing!=data:raise RuntimeError('OWNER_EXPIRED_PREPARED_ARCHIVE_CONFLICT')
    os.fsync(fd)
    if any(cas._read_regular_at(fd,name,0)!=data for name,data in members.items()):
        raise RuntimeError('OWNER_EXPIRED_PREPARED_ARCHIVE_DRIFT')
    return sorted(members)


def inspect_validate(cas,broker,expected,owner,transaction):
    return inspect_witness(cas,broker.owner_validate_witness,expected,owner,transaction)


def main():
    if os.geteuid()!=0 or Path(__file__).resolve(strict=True)!=BASE/'release-owner-provision.py':
        raise RuntimeError('OWNER_PROVISION_INSTALLED_ROOT_REQUIRED')
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=('inspect-validate','apply-validate','inspect-recover-validate','apply-recover-validate','inspect-legacy-release','apply-legacy-release','inspect-acquire','apply-acquire','inspect-activate','apply-activate','inspect-terminal-release','apply-terminal-release','inspect-abandon-prepare','apply-abandon-prepare','inspect-legacy-prepare-migration','apply-legacy-prepare-migration'))
    parser.add_argument('--generation',required=True)
    parser.add_argument('--owner',required=True)
    parser.add_argument('--transaction')
    parser.add_argument('--abandonment-sha256')
    parser.add_argument('--legacy-migrated-acquire',action='store_true')
    parser.add_argument('--abandon-review-sha256')
    parser.add_argument('--broker-sha256',required=True)
    parser.add_argument('--cas-sha256',required=True)
    parser.add_argument('--witness-sha256')
    parser.add_argument('--observer-sha256')
    parser.add_argument('--history-sha256',help='Exact installed private legacy history approval document')
    parser.add_argument('--acquire-sha256',help='Exact private independently admitted successor request')
    parser.add_argument('--activation-admission-sha256')
    parser.add_argument('--activation-expires-at',type=float)
    parser.add_argument('--recovery-approval-sha256')
    args=parser.parse_args()
    if ((args.action=='apply-recover-validate')!=(args.recovery_approval_sha256 is not None)
            or (args.recovery_approval_sha256 is not None and not re.fullmatch('[a-f0-9]{64}',args.recovery_approval_sha256))):
        raise ValueError('OWNER_EXPIRED_PREPARED_APPROVAL_SCOPE')
    applying_activation=args.action=='apply-activate'
    if (applying_activation!=(args.activation_admission_sha256 is not None)
            or applying_activation!=(args.activation_expires_at is not None)
            or (applying_activation and not re.fullmatch('[a-f0-9]{64}',args.activation_admission_sha256))):
        raise ValueError('OWNER_PROVISION_ACTIVATION_REQUEST_INVALID')
    legacy=args.action.endswith('legacy-release')
    terminal=args.action.endswith('terminal-release')
    acquire=args.action.endswith('acquire')
    abandon=args.action.endswith('abandon-prepare')
    migration=args.action.endswith('legacy-prepare-migration')
    reacquire=acquire and args.abandonment_sha256 is not None
    if (args.legacy_migrated_acquire and not reacquire):raise ValueError('OWNER_LEGACY_MIGRATED_ACQUIRE_SCOPE')
    if (((abandon or args.action=='apply-legacy-prepare-migration') and args.abandon_review_sha256 is None)
            or (not abandon and not migration and args.abandon_review_sha256 is not None)
            or (args.abandon_review_sha256 is not None and not re.fullmatch('[a-f0-9]{64}',args.abandon_review_sha256))
            or (not acquire and args.abandonment_sha256 is not None)
            or ((abandon or reacquire or migration) and args.transaction is not None)
            or (reacquire and not re.fullmatch('[a-f0-9]{64}',args.abandonment_sha256))):
        raise ValueError('OWNER_ABANDON_REQUEST_INVALID')
    if reacquire:args.transaction=args.abandonment_sha256
    if (not re.fullmatch('[a-f0-9]{64}',args.generation) or not re.fullmatch('[A-Za-z0-9_.:-]{1,128}',args.owner)
            or (not abandon and not reacquire and not migration and not re.fullmatch('[a-f0-9]{32}',args.transaction or ''))
            or args.action.startswith('apply-')!=(args.witness_sha256 is not None)
            or (args.witness_sha256 is not None and not re.fullmatch('[a-f0-9]{64}',args.witness_sha256))
            or (legacy or acquire or terminal or abandon or migration)!=(args.observer_sha256 is not None)
            or ((legacy or acquire or terminal or abandon or migration) and not re.fullmatch('[a-f0-9]{64}',args.observer_sha256))
            or acquire!=(args.acquire_sha256 is not None)
            or (acquire and not re.fullmatch('[a-f0-9]{64}',args.acquire_sha256))
            or (args.history_sha256 is not None and (not legacy or not re.fullmatch('[a-f0-9]{64}',args.history_sha256)))):
        raise ValueError('OWNER_PROVISION_REQUEST_INVALID')
    fd=open_base()
    try:
        s=os.stat('release-owner-provision.py',dir_fd=fd,follow_symlinks=False)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_nlink!=1 or s.st_mode&0o022:
            raise RuntimeError('OWNER_PROVISION_SELF_CUSTODY')
        broker_raw=read_pinned(fd,'release-broker.py',args.broker_sha256)
        cas_raw=read_pinned(fd,'release-policy-cas.py',args.cas_sha256)
        observer_raw=read_pinned(fd,'premerge-provision.py',args.observer_sha256) if legacy or acquire or terminal or abandon or migration else None
        broker=load_verified('release-broker.py',broker_raw)
        cas=load_verified('release-policy-cas.py',cas_raw)
        if migration:
            observer=load_verified('premerge-provision.py',observer_raw)
            self_sha=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
            def inputs():
                for name,expected in (('release-broker.py',args.broker_sha256),('release-policy-cas.py',args.cas_sha256),
                                      ('premerge-provision.py',args.observer_sha256),('release-owner-provision.py',self_sha)):
                    read_pinned(fd,name,expected)
            def qualify(generation,owner,_transaction,held):
                inputs()
                cfg=broker.policy()
                if cfg.generation!=generation or owner!=LEGACY_PREPARE['owner']:
                    raise RuntimeError('OWNER_LEGACY_PREPARE_POLICY_DRIFT')
                def sample():
                    return qualify_legacy_prepare(cas,broker,observer,fd,cfg,broker.premerge_production_snapshot(),
                                                   observer.seal_snapshot(held))
                q=sample()
                if sample()!=q or broker.policy().generation!=generation:
                    raise RuntimeError('OWNER_LEGACY_PREPARE_OBSERVATION_DRIFT')
                inputs()
                return q
            def approval():
                return pinned_private(cas,fd,'legacy-prepare-migration-approval.json',args.abandon_review_sha256)
            def approved_record(generation,owner,held):
                cfg=broker.policy()
                q=qualify(generation,owner,None,held)
                approved=approval()
                doc=broker.exact_json(approved)
                if doc.get('brokerSha256')!=args.broker_sha256:
                    raise RuntimeError('OWNER_LEGACY_PREPARE_LOADED_BROKER_APPROVAL')
                broker_process_witness(broker,doc)
                record=legacy_migration_record(q,doc,args.abandon_review_sha256,broker.terminal_receipt_inventory(),cfg)
                if approval()!=approved or qualify(generation,owner,None,held)!=q:
                    raise RuntimeError('OWNER_LEGACY_PREPARE_APPROVAL_DRIFT')
                return record,approved
            if args.action.startswith('inspect-'):
                def preview(generation,owner,_unused,held):
                    if args.abandon_review_sha256 is None:
                        return qualify(generation,owner,None,held)
                    return approved_record(generation,owner,held)[0]
                result=inspect_witness(cas,preview,args.generation,args.owner,None,terminal=True)
            else:
                def migration_archive(generation,owner,held):
                    record,approved=approved_record(generation,owner,held)
                    policy_raw=cas._read_regular_at(fd,'broker-policy.json',0)
                    archive_retirement(cas,fd,record,args.witness_sha256,policy_raw,approved)
                    if approved_record(generation,owner,held)!=(record,approved):
                        raise RuntimeError('OWNER_LEGACY_PREPARE_ARCHIVE_DRIFT')
                    return record
                receipt=cas._release_owner_with_witness(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                    args.generation,args.owner,args.witness_sha256,migration_archive,trusted_uid=0,
                    abandon_prepare=True,legacy_prepare_migration=True)
                result=dict(receipt=receipt,mutationPerformed=True,activationAuthorized=False,
                            successorAcquireAuthorized=False,automaticRetryAllowed=False)
        elif abandon:
            observer=load_verified('premerge-provision.py',observer_raw)
            self_raw=Path(__file__).read_bytes()
            review_pin=args.abandon_review_sha256
            def inputs():
                for name,expected,original in (
                    ('release-broker.py',args.broker_sha256,broker_raw),
                    ('release-policy-cas.py',args.cas_sha256,cas_raw),
                    ('premerge-provision.py',args.observer_sha256,observer_raw),
                    ('release-owner-provision.py',hashlib.sha256(self_raw).hexdigest(),self_raw)):
                    if read_pinned(fd,name,expected)!=original:raise RuntimeError('OWNER_ABANDON_OPERATOR_DRIFT')
                return pinned_private(cas,fd,'prepare-abandonment-approval.json',review_pin)
            def witness(generation,owner,_transaction,held):
                review_raw=inputs()
                def sample():
                    cfg=broker.policy()
                    if cfg.generation!=generation:raise RuntimeError('OWNER_ABANDON_POLICY_DRIFT')
                    return prepare_abandonment_record(cas,broker,fd,cfg,broker.premerge_production_snapshot(),
                        observer.seal_snapshot(held),owner,broker.exact_json(review_raw),review_pin)
                record=sample()
                if sample()!=record or inputs()!=review_raw:raise RuntimeError('OWNER_ABANDON_WITNESS_DRIFT')
                return record
            if args.action=='inspect-abandon-prepare':
                result=inspect_witness(cas,witness,args.generation,args.owner,None,terminal=True)
            else:
                archived=[]
                def attest_abandonment(generation,owner,held):
                    record=witness(generation,owner,None,held)
                    policy_raw=cas._read_regular_at(fd,'broker-policy.json',0)
                    archived[:]=archive_retirement(cas,fd,record,args.witness_sha256,policy_raw,inputs())
                    if witness(generation,owner,None,held)!=record:
                        raise RuntimeError('OWNER_ABANDON_ARCHIVE_DRIFT')
                    return record
                receipt=cas._release_owner_with_witness(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                    args.generation,args.owner,args.witness_sha256,attest_abandonment,trusted_uid=0,abandon_prepare=True)
                result=dict(receipt=receipt,retirementArchive=archived,mutationPerformed=True,
                    activationAuthorized=False,successorAcquireAuthorized=False,automaticRetryAllowed=False)
        elif terminal:
            observer=load_verified('premerge-provision.py',observer_raw)
            self_pin=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
            def witness(generation,owner,transaction,held):
                def verify_inputs():
                    for name,expected,original in (
                        ('release-broker.py',args.broker_sha256,broker_raw),
                        ('release-policy-cas.py',args.cas_sha256,cas_raw),
                        ('premerge-provision.py',args.observer_sha256,observer_raw),
                        ('release-owner-provision.py',self_pin,Path(__file__).read_bytes())):
                        if read_pinned(fd,name,expected)!=original:raise RuntimeError('OWNER_TERMINAL_OPERATOR_DRIFT')
                verify_inputs()
                record=broker.terminal_owner_handoff_witness(generation,owner,transaction,observer.seal_snapshot,held)
                verify_inputs()
                return record
            if args.action=='inspect-terminal-release':
                result=inspect_witness(cas,witness,args.generation,args.owner,args.transaction,terminal=True)
            else:
                archived=[]
                def witnessed_archive(generation,owner,held):
                    record=witness(generation,owner,args.transaction,held)
                    policy_raw=cas._read_regular_at(fd,'broker-policy.json',0)
                    archived[:]=archive_retirement(cas,fd,record,args.witness_sha256,policy_raw,None)
                    if (witness(generation,owner,args.transaction,held)!=record
                            or cas._read_regular_at(fd,'broker-policy.json',0)!=policy_raw):
                        raise RuntimeError('OWNER_TERMINAL_ARCHIVE_DRIFT')
                    return record
                receipt=cas._release_owner_with_witness(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                    args.generation,args.owner,args.witness_sha256,witnessed_archive,trusted_uid=0,
                    terminal_transaction_id=args.transaction)
                result=dict(receipt=receipt,retirementArchive=archived,mutationPerformed=True,
                    activationAuthorized=False,successorAcquireAuthorized=False)
        elif acquire:
            observer=load_verified('premerge-provision.py',observer_raw)
            self_pin=hashlib.sha256(Path(__file__).read_bytes()).hexdigest()
            approval_name=('legacy-migrated-successor-acquire-approval.json' if args.legacy_migrated_acquire
                           else 'successor-acquire-approval.json')
            request_raw=pinned_private(cas,fd,approval_name,args.acquire_sha256)
            operator_pins={'release-broker.py':args.broker_sha256,'release-policy-cas.py':args.cas_sha256,
                'premerge-provision.py':args.observer_sha256,'release-owner-provision.py':self_pin}
            request=acquire_request(request_raw,broker,args.generation,args.owner,args.transaction,operator_pins)
            terminal_acquire=request['schemaVersion'] in (2,3,4,5)
            if args.legacy_migrated_acquire!=(request['schemaVersion']==4):
                raise RuntimeError('OWNER_LEGACY_MIGRATED_ACQUIRE_SCOPE')
            if reacquire!=(request['schemaVersion'] in (3,4)):raise RuntimeError('OWNER_ABANDON_ACQUIRE_SCOPE')
            def acquire_witness(generation,owner,transaction=args.transaction,held=None):
                def verify_inputs():
                    if (pinned_private(cas,fd,approval_name,args.acquire_sha256)!=request_raw
                            or read_pinned(fd,'release-broker.py',args.broker_sha256)!=broker_raw
                            or read_pinned(fd,'release-policy-cas.py',args.cas_sha256)!=cas_raw
                            or read_pinned(fd,'premerge-provision.py',args.observer_sha256)!=observer_raw
                            or read_pinned(fd,'release-owner-provision.py',self_pin)!=Path(__file__).read_bytes()):
                        raise RuntimeError('OWNER_ACQUIRE_OPERATOR_DRIFT')
                verify_inputs()
                result=successor_witness(cas,broker,observer,fd,generation,owner,transaction,request,args.acquire_sha256,held=held)
                verify_inputs()
                return result
            if args.action=='inspect-acquire':
                result=inspect_witness(cas,acquire_witness,args.generation,args.owner,args.transaction,terminal=terminal_acquire)
            else:
                def acquire_attest(generation,owner,held):
                    record=acquire_witness(generation,owner,args.transaction,held)
                    # Preserve the exact acquisition record for any later abandonment.
                    # Write only inside the same two locks, and only at its expected pin.
                    if pin(record)!=args.witness_sha256:raise RuntimeError('OWNER_ACQUIRE_WITNESS_DRIFT')
                    raw=json.dumps(record,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
                    name='owner-acquisition-witness-'+args.witness_sha256+'.json'
                    try:existing=cas._read_regular_at(fd,name,0)
                    except FileNotFoundError:
                        cas._write_atomic_at(fd,name,raw)
                        existing=cas._read_regular_at(fd,name,0)
                    if existing!=raw:raise RuntimeError('OWNER_ACQUIRE_ARCHIVE_CONFLICT')
                    if acquire_witness(generation,owner,args.transaction,held)!=record:
                        raise RuntimeError('OWNER_ACQUIRE_ARCHIVE_DRIFT')
                    return record
                receipt=cas._acquire_owner_with_witness(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                    args.generation,args.owner,request['leaseSeconds'],request['desiredPolicy'],args.witness_sha256,
                    acquire_attest if terminal_acquire else acquire_witness,trusted_uid=0,terminal=terminal_acquire,after_abandonment=reacquire,
                    after_legacy_migration=request['schemaVersion']==4)
                result=dict(receipt=receipt,mutationPerformed=True,activationAuthorized=False)
        elif legacy:
            observer=load_verified('premerge-provision.py',observer_raw)
            def read_history():
                if args.history_sha256 is None:return None
                raw=cas._read_regular_at(fd,'legacy-history-approval.json',0)
                if hashlib.sha256(raw).hexdigest()!=args.history_sha256:
                    raise RuntimeError('OWNER_PROVISION_HISTORY_PIN_MISMATCH')
                return raw
            def witness(generation,owner,transaction=args.transaction):
                if read_pinned(fd,'premerge-provision.py',args.observer_sha256)!=observer_raw:
                    raise RuntimeError('OWNER_PROVISION_OBSERVER_DRIFT')
                history_raw=read_history()
                history=broker.exact_json(history_raw) if history_raw is not None else None
                if history_raw is not None and type(history) is not dict:
                    raise RuntimeError('OWNER_PROVISION_HISTORY_INVALID')
                result=broker.legacy_owner_handoff_witness(generation,owner,transaction,observer.snapshot,history=history)
                if read_history()!=history_raw:
                    raise RuntimeError('OWNER_PROVISION_HISTORY_DRIFT')
                if history_raw is not None:result['historyApprovalFileSha256']=args.history_sha256
                if read_pinned(fd,'premerge-provision.py',args.observer_sha256)!=observer_raw:
                    raise RuntimeError('OWNER_PROVISION_OBSERVER_DRIFT')
                return result
            if args.action=='inspect-legacy-release':
                result=inspect_witness(cas,witness,args.generation,args.owner,args.transaction)
            else:
                archived=[]
                def witnessed_archive(generation,owner):
                    record=witness(generation,owner)
                    policy_raw=cas._read_regular_at(fd,'broker-policy.json',0)
                    history_raw=read_history()
                    archived[:]=archive_retirement(cas,fd,record,args.witness_sha256,policy_raw,history_raw)
                    if (witness(generation,owner)!=record or read_history()!=history_raw
                            or cas._read_regular_at(fd,'broker-policy.json',0)!=policy_raw):
                        raise RuntimeError('OWNER_PROVISION_ARCHIVE_WITNESS_DRIFT')
                    return record
                receipt=cas._release_owner_with_witness(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                    args.generation,args.owner,args.witness_sha256,witnessed_archive,trusted_uid=0,legacy_transaction_id=args.transaction)
                result=dict(receipt=receipt,retirementArchive=archived,mutationPerformed=True,activationAuthorized=False)
        elif args.action in ('inspect-activate','apply-activate'):
            def activation_witness(generation,owner,transaction):
                if (read_pinned(fd,'release-broker.py',args.broker_sha256)!=broker_raw
                        or read_pinned(fd,'release-policy-cas.py',args.cas_sha256)!=cas_raw):
                    raise RuntimeError('OWNER_ACTIVATION_OPERATOR_DRIFT')
                result=broker.owner_activate_witness(generation,owner,transaction)
                if (read_pinned(fd,'release-broker.py',args.broker_sha256)!=broker_raw
                        or read_pinned(fd,'release-policy-cas.py',args.cas_sha256)!=cas_raw):
                    raise RuntimeError('OWNER_ACTIVATION_OPERATOR_DRIFT')
                return result
            if args.action=='inspect-activate':
                result=inspect_witness(cas,activation_witness,args.generation,args.owner,args.transaction)
            else:
                receipt=cas._advance_owner_activate(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                    args.generation,args.owner,args.transaction,args.witness_sha256,args.activation_admission_sha256,
                    args.activation_expires_at,activation_witness,trusted_uid=0)
                result=dict(receipt=receipt,mutationPerformed=True,activationAuthorized=True)
        elif args.action in ('inspect-recover-validate','apply-recover-validate'):
            operators={'release-broker.py':args.broker_sha256,'release-policy-cas.py':args.cas_sha256,
                       'release-owner-provision.py':hashlib.sha256(Path(__file__).read_bytes()).hexdigest()}
            def observed(generation,owner,transaction,held):
                return expired_prepared_witness(cas,broker,fd,generation,owner,transaction,held,operators)
            if args.action=='inspect-recover-validate':
                result=inspect_witness(cas,observed,args.generation,args.owner,args.transaction,terminal=True)
            else:
                def approval():
                    return recovery_approval(cas,fd,args.generation,args.owner,args.transaction,args.witness_sha256,args.recovery_approval_sha256)
                approval_raw,approved=approval();archived=[]
                def attest(generation,owner,transaction,held):
                    w=observed(generation,owner,transaction,held)
                    if (pin(w)!=args.witness_sha256 or w['sha']!=approved['sha'] or approval()!=(approval_raw,approved)):
                        raise RuntimeError('OWNER_EXPIRED_PREPARED_APPROVAL_DRIFT')
                    old=cas._read_regular_at(fd,'broker-policy.json',0)
                    if hashlib.sha256(old).hexdigest()!=generation:raise RuntimeError('OWNER_EXPIRED_PREPARED_POLICY_DRIFT')
                    record=dict(schemaVersion=1,kind='expired-prepared-validate-recovery',witness=w,
                                approvalSha256=args.recovery_approval_sha256,approvalExpiresAt=approved['expiresAt'],
                                leaseSeconds=approved['leaseSeconds'],activationAuthorized=False,continuousAuthorizationVerified=False)
                    archived[:]=archive_prepared_recovery(cas,fd,record,old,approval_raw)
                    if approval()!=(approval_raw,approved) or observed(generation,owner,transaction,held)!=w:
                        raise RuntimeError('OWNER_EXPIRED_PREPARED_ARCHIVE_WITNESS_DRIFT')
                    return record
                receipt=cas._recover_owner_validate(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                    args.generation,args.owner,args.transaction,args.witness_sha256,args.recovery_approval_sha256,
                    approved['expiresAt'],approved['leaseSeconds'],attest,trusted_uid=0)
                result=dict(receipt=receipt,recoveryArchive=archived,mutationPerformed=True,activationAuthorized=False,
                            prepareRepeated=False,validateDispatched=False,continuousAuthorizationVerified=False)
        elif args.action=='inspect-validate':
            result=inspect_validate(cas,broker,args.generation,args.owner,args.transaction)
        else:
            receipt=cas._advance_owner_validate(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                args.generation,args.owner,args.transaction,args.witness_sha256,broker.owner_validate_witness,trusted_uid=0)
            result=dict(receipt=receipt,mutationPerformed=True,activationAuthorized=False)
        print(json.dumps(result,sort_keys=True,allow_nan=False))
    finally:os.close(fd)

if __name__=='__main__':main()
