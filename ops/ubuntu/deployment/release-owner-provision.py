#!/usr/bin/python3
"""Installed root-only managed validate provisioning; never execute from checkout."""
import argparse
import errno
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import stat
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
    if name not in ('release-broker.py','release-policy-cas.py') or not re.fullmatch('[a-f0-9]{64}',expected):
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

def inspect_validate(cas,broker,expected,owner,transaction):
    fd,name=cas._open_parent(BASE/'broker.lock',0)
    locks=[]
    try:
        for lock_name in (name,'lock'):
            lock=cas._open_regular_at(fd,lock_name,os.O_RDONLY,0);locks.append(lock)
            no_acl(lock)
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
            if not cas._same_inode_at(fd,lock_name,lock):raise RuntimeError('OWNER_PROVISION_LOCK_DRIFT')
        result=broker.owner_validate_witness(expected,owner,transaction)
        return dict(witness=result,witnessSha256=pin(result),mutationPerformed=False)
    finally:
        for lock in reversed(locks):os.close(lock)
        os.close(fd)

def main():
    if os.geteuid()!=0 or Path(__file__).resolve(strict=True)!=BASE/'release-owner-provision.py':
        raise RuntimeError('OWNER_PROVISION_INSTALLED_ROOT_REQUIRED')
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action',choices=('inspect-validate','apply-validate'))
    parser.add_argument('--generation',required=True)
    parser.add_argument('--owner',required=True)
    parser.add_argument('--transaction',required=True)
    parser.add_argument('--broker-sha256',required=True)
    parser.add_argument('--cas-sha256',required=True)
    parser.add_argument('--witness-sha256')
    args=parser.parse_args()
    if (not re.fullmatch('[a-f0-9]{64}',args.generation) or not re.fullmatch('[A-Za-z0-9_.:-]{1,128}',args.owner)
            or not re.fullmatch('[a-f0-9]{32}',args.transaction)
            or (args.action=='apply-validate')!=(args.witness_sha256 is not None)
            or (args.witness_sha256 is not None and not re.fullmatch('[a-f0-9]{64}',args.witness_sha256))):
        raise ValueError('OWNER_PROVISION_REQUEST_INVALID')
    fd=open_base()
    try:
        s=os.stat('release-owner-provision.py',dir_fd=fd,follow_symlinks=False)
        if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_nlink!=1 or s.st_mode&0o022:
            raise RuntimeError('OWNER_PROVISION_SELF_CUSTODY')
        broker_raw=read_pinned(fd,'release-broker.py',args.broker_sha256)
        cas_raw=read_pinned(fd,'release-policy-cas.py',args.cas_sha256)
        broker=load_verified('release-broker.py',broker_raw)
        cas=load_verified('release-policy-cas.py',cas_raw)
        if args.action=='inspect-validate':
            result=inspect_validate(cas,broker,args.generation,args.owner,args.transaction)
        else:
            receipt=cas._advance_owner_validate(BASE/'broker-policy.json',BASE/'broker.lock',BASE/'lock',
                args.generation,args.owner,args.transaction,args.witness_sha256,broker.owner_validate_witness,trusted_uid=0)
            result=dict(receipt=receipt,mutationPerformed=True,activationAuthorized=False)
        print(json.dumps(result,sort_keys=True,allow_nan=False))
    finally:os.close(fd)

if __name__=='__main__':main()
