#!/usr/bin/python3
"""One-shot administrator migration for the existing PR554 prepared transaction.

Run only from a root-owned, independently hash-verified temporary copy of this
signed review artifact. Never dispatch a transaction or restart any service.
"""
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import secrets
import stat
import subprocess
import time
import types

B=Path('/opt/console-mcp-deploy')
W=Path('/home/alex/smartresponse/mcp/.worktrees/console-555-prepared-recovery')
C='5fee647cfc3ad0745ce62d8197f8eb0a244af0cc'
TX='9b2c216e85674351875bd075f344a208'
OWNER='safed-owner-m8-5fee647c'
GEN='5ed83dd4ca44ab33445dadb527c7c1cb43105617b91337e2b57d134886de2583'
REG='6f99f988dce1effd477fd50400ebfd1c40fb50eb897eed219f95b01201fefc77'
JOURNAL='0557ad54cb0e3fcd8c6c4fc53eca7a6cbf70c93deeac38da8e13c9c058c2dd1e'
BROKER='fb8893a03f421de72508f82394ef9a14312247e926b66bb41a44c71e348969ed'
OLD={'release-policy-cas.py':'5248fd0b3f5e93381fde3f0d1d9d1aeed47e6e112b752b9685af9b0d2abcb34a',
     'release-owner-provision.py':'11431045e44163f85576a344ac96d279816680f80bcc14c376956dee3f0b7215'}
NEW={'release-policy-cas.py':'58e28b946b31b30acddf3c6137e7f094db5f97e07d07993693c76191bba2ab43',
     'release-owner-provision.py':'d442f7bee9b64ff9f6051da4212bdab9fef9549f4a929e2ac619c0cce3f09c65'}

def need(ok,message):
    if not ok:raise RuntimeError(message)
def h(raw):return hashlib.sha256(raw).hexdigest()
def canon(obj):return json.dumps(obj,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def report(status,**fields):
    print(json.dumps(dict(status=status,**fields),sort_keys=True),flush=True)
def no_acl(fd):
    for name in ('system.posix_acl_access','system.posix_acl_default'):
        try:os.getxattr(fd,name)
        except OSError as error:
            if error.errno!=errno.ENODATA:raise
        else:raise RuntimeError('PR555_EXTENDED_ACL')
def open_base():
    flags=os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW|os.O_CLOEXEC
    fd=os.open('/',flags)
    try:
        for name in ('/',*B.parts[1:]):
            if name!='/':
                child=os.open(name,flags,dir_fd=fd);os.close(fd);fd=child
            s=os.fstat(fd)
            need(s.st_uid==0 and not s.st_mode&0o022,'PR555_DIRECTORY_CUSTODY')
            no_acl(fd)
        return fd
    except BaseException:
        os.close(fd);raise
def stamp(s):
    return (s.st_dev,s.st_ino,s.st_uid,s.st_gid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def member(fd,name,pins,*,uid=0):
    x=os.open(name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK|os.O_CLOEXEC,dir_fd=fd)
    with os.fdopen(x,'rb') as stream:
        s=os.fstat(stream.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and not s.st_mode&0o022
             and s.st_nlink==1 and 0<s.st_size<=1024*1024,'PR555_MEMBER_CUSTODY:'+name)
        no_acl(stream.fileno())
        raw=stream.read(s.st_size+1)
        need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(stream.fileno()))
             and stamp(s)==stamp(os.stat(name,dir_fd=fd,follow_symlinks=False))
             and h(raw) in pins,'PR555_MEMBER_PIN:'+name)
    return raw,s
def module(name,raw):
    m=types.ModuleType('pr555_admin_'+name.replace('-','_').replace('.py',''))
    m.__file__=str(B/name)
    exec(compile(raw,m.__file__,'exec'),m.__dict__)
    return m
def backup_name(name):return 'pr555-previous-'+name+'-'+OLD[name]+'.bin'
def atomic_replace(fd,name,raw,uid,gid,mode):
    tmp='.pr555-operator-'+secrets.token_hex(12)
    x=os.open(tmp,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=fd)
    try:
        with os.fdopen(x,'wb',closefd=False) as stream:
            stream.write(raw);stream.flush()
            os.fchown(x,uid,gid);os.fchmod(x,mode);os.fsync(x)
        os.replace(tmp,name,src_dir_fd=fd,dst_dir_fd=fd);os.fsync(fd)
    finally:
        try:os.unlink(tmp,dir_fd=fd)
        except FileNotFoundError:pass
        os.close(x)
def confirm(phrase):
    with open('/dev/tty','r') as tty:
        print('Type '+phrase+' to proceed, or anything else to stop:',flush=True)
        need(tty.readline().strip()==phrase,'PR555_ADMIN_CANCELLED')
def check_prepared(cas,broker,fd):
    raw=cas._read_regular_at(fd,'broker-policy.json',0)
    need(h(raw)==GEN,'PR555_POLICY_GENERATION_DRIFT')
    cfg=cas._decode(raw)
    need(cfg['authorizedSha']==C and cfg['enabledOperations']==['prepare']
         and cfg['authorizationLease']['owner']==OWNER
         and cfg['authorizationLease']['expiresAt']<=time.time()
         and cfg['ownerLifecycle']['state']=='held','PR555_POLICY_SCOPE')
    tx=broker.read_transaction(TX)
    need(tx.get('ok') and tx['transaction']['state']=='prepared' and tx['transaction']['sha']==C
         and tx['transaction']['deploymentBinding']['registrySha256']==REG,
         'PR555_PREPARED_RECEIPT_DRIFT')
    need(h(broker.stable_member(B/'registry.json'))==REG
         and h(broker.stable_member(B/'transaction.json'))==JOURNAL,
         'PR555_DEPLOYMENT_BINDING_DRIFT')
    return raw
def stage_operators(fd,cas,broker,new):
    locks=[]
    try:
        for name in ('broker.lock','lock'):
            lock=(cas._open_regular_at(fd,name,os.O_RDONLY,0) if name=='broker.lock'
                  else cas._open_controller_lock_at(fd,name,0))
            locks.append(lock)
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            need(cas._same_inode_at(fd,name,lock),'PR555_LOCK_DRIFT')
        policy=check_prepared(cas,broker,fd)
        # Confirm the entire operator set before changing either file.
        previous={}
        for name in OLD:
            raw,s=member(fd,name,{OLD[name],NEW[name]})
            if h(raw)==OLD[name]:
                try:old,_=member(fd,backup_name(name),{OLD[name]})
                except FileNotFoundError:
                    cas._write_atomic_at(fd,backup_name(name),raw);old,_=member(fd,backup_name(name),{OLD[name]})
                need(old==raw,'PR555_BACKUP_DRIFT')
            else:member(fd,backup_name(name),{OLD[name]})
            previous[name]=(raw,s)
        # CAS first: the prior provisioning operator remains compatible if
        # interrupted before the second replacement.
        for name in OLD:
            raw,s=previous[name]
            if h(raw)!=NEW[name]:
                need(member(fd,name,{OLD[name]})[0]==raw,'PR555_PREINSTALL_DRIFT')
                atomic_replace(fd,name,new[name],0,s.st_gid,stat.S_IMODE(s.st_mode))
            member(fd,name,{NEW[name]})
        member(fd,'release-broker.py',{BROKER})
        need(check_prepared(cas,broker,fd)==policy,'PR555_POSTINSTALL_POLICY_DRIFT')
        for name,lock in zip(('broker.lock','lock'),locks):
            need(cas._same_inode_at(fd,name,lock),'PR555_LOCK_DRIFT')
        cas._check_controller_lock_at(fd,'lock',locks[1],0)
    finally:
        for lock in reversed(locks):os.close(lock)
def approval_file(fd,name,raw):
    # Exclusive creation; never silently replace a previous approval.
    x=os.open(name,os.O_WRONLY|os.O_CREAT|os.O_EXCL|os.O_NOFOLLOW|os.O_CLOEXEC,0o600,dir_fd=fd)
    with os.fdopen(x,'wb') as stream:
        stream.write(raw);stream.flush();os.fsync(stream.fileno())
    os.fsync(fd)
def main():
    need(os.geteuid()==0,'PR555_ADMIN_ROOT_REQUIRED')
    s=Path(__file__).lstat()
    need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o077,
         'PR555_ADMIN_SCRIPT_CUSTODY')
    new={}
    for name,digest in NEW.items():
        raw=(W/'ops/ubuntu/deployment'/name).read_bytes()
        need(h(raw)==digest,'PR555_REVIEWED_OPERATOR_DRIFT:'+name)
        new[name]=raw
    fd=open_base()
    try:
        broker_raw,_=member(fd,'release-broker.py',{BROKER})
        cas_raw,_=member(fd,'release-policy-cas.py',{OLD['release-policy-cas.py'],NEW['release-policy-cas.py']})
        if h(cas_raw)!=OLD['release-policy-cas.py']:
            cas_raw,_=member(fd,backup_name('release-policy-cas.py'),{OLD['release-policy-cas.py']})
        cas=module('release-policy-cas.py',cas_raw)
        broker=module('release-broker.py',broker_raw)
        check_prepared(cas,broker,fd)
        report('PR555_OPERATOR_MIGRATION_REVIEW',candidate=C,transactionId=TX,
               oldOperatorPins=OLD,newOperatorPins=NEW,brokerUnchanged=True,
               productionRestarted=False)
        confirm('INSTALL RECOVERY OPERATORS')
        stage_operators(fd,cas,broker,new)
        report('PR555_OPERATOR_MIGRATION_PASS',operatorPins=NEW,productionRestarted=False)
        cmd=['/usr/bin/python3','-I','-B',str(B/'release-owner-provision.py')]
        scope=['--generation',GEN,'--owner',OWNER,'--transaction',TX,
               '--broker-sha256',BROKER,'--cas-sha256',NEW['release-policy-cas.py']]
        inspected=json.loads(subprocess.check_output(cmd+['inspect-recover-validate']+scope))
        w=inspected['witness'];pin=inspected['witnessSha256']
        need(inspected['mutationPerformed'] is False and h(canon(w))==pin
             and w['kind']=='expired-prepared-validate-witness' and w['sha']==C and w['transactionId']==TX
             and w['policyGeneration']==GEN and w['owner']==OWNER and w['phase']=='prepared'
             and w['operators']==dict(NEW,**{'release-broker.py':BROKER})
             and w['activationAuthorized'] is False,'PR555_INSPECTION_SCOPE')
        report('PR555_RECOVERY_APPROVAL_REVIEW',witnessSha256=pin,transactionId=TX,
               transactionSha256=w['transactionSha256'],candidate=C,owner=OWNER,oldGeneration=GEN,
               oldExpiry=w['expiredAt'],newLeaseSeconds=3600,activationAuthorized=False,
               completion=w['completion'])
        confirm('AUTHORIZE VALIDATE RECOVERY')
        check_prepared(cas,broker,fd)
        approved=dict(schemaVersion=1,kind='expired-prepared-validate-approval',
                      policyGeneration=GEN,owner=OWNER,transactionId=TX,sha=C,
                      witnessSha256=pin,leaseSeconds=3600,expiresAt=time.time()+900)
        raw=canon(approved);ap=h(raw)
        approval_file(fd,'prepared-recovery-approval-'+TX+'.json',raw)
        result=json.loads(subprocess.check_output(cmd+['apply-recover-validate']+scope+
                ['--witness-sha256',pin,'--recovery-approval-sha256',ap]))
        policy_raw=cas._read_regular_at(fd,'broker-policy.json',0);cfg=cas._decode(policy_raw)
        need(result['mutationPerformed'] is True and result['activationAuthorized'] is False
             and result['receipt']['recoveredExpiredLease'] is True
             and result['receipt']['continuousAuthorizationVerified'] is False
             and h(policy_raw)==result['receipt']['generation']
             and cfg['enabledOperations']==['validate'] and cfg['authorizedTransactionId']==TX
             and cfg['authorizedSha']==C and cfg['authorizationLease']['owner']==OWNER
             and cfg['authorizationLease']['expiresAt']>time.time()
             and cfg['ownerLifecycle']['previousGeneration']==GEN
             and h(broker.stable_member(B/'registry.json'))==REG
             and h(broker.stable_member(B/'transaction.json'))==JOURNAL,
             'PR555_RECOVERY_POSTCONDITION')
        report('PR555_VALIDATE_AUTHORIZATION_PASS',receipt=result['receipt'],
               transactionId=TX,enabledOperations=['validate'],prepareRepeated=False,
               validateDispatched=False,activationAuthorized=False,productionRestarted=False)
    finally:os.close(fd)

if __name__=='__main__':main()
