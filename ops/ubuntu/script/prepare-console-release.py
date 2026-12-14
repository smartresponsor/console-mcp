#!/usr/bin/env python3
"""Prepare an immutable release; never change registry, units, sessions, or services."""
import sys
if not sys.flags.isolated:
    raise SystemExit('Use /usr/bin/python3 -I to exclude repository-local Python imports')
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import pwd
import re
import runpy
import stat
import subprocess
import tarfile
import uuid


def git(source, *args):
    owner=pwd.getpwuid(source.lstat().st_uid)
    if owner.pw_uid==0 or os.geteuid() not in (0,owner.pw_uid):
        raise RuntimeError('SOURCE_OWNERSHIP_INVALID')
    command=['/usr/bin/git','--no-replace-objects','--no-optional-locks',
             '-c','core.fsmonitor=false','-c','core.hooksPath=/dev/null',
             '-c','safe.directory=','-C',str(source),*args]
    clean={'HOME':owner.pw_dir,'PATH':'/usr/bin:/bin','GIT_CONFIG_NOSYSTEM':'1',
           'GIT_CONFIG_GLOBAL':'/dev/null','GIT_TERMINAL_PROMPT':'0','LC_ALL':'C'}
    if os.geteuid()==0:
        command=['/usr/sbin/runuser','-u',owner.pw_name,'--','/usr/bin/setpriv',
                 '--no-new-privs','/usr/bin/env','-i',*(k+'='+v for k,v in clean.items()),*command]
    return subprocess.check_output(command,env=clean,timeout=120)


def source_attestation(source,sha):
    if not source.is_absolute() or source.resolve(strict=True)!=source:
        raise RuntimeError('SOURCE_PATH_UNTRUSTED')
    st=source.lstat()
    if not stat.S_ISDIR(st.st_mode) or st.st_uid==0 or st.st_mode&0o022:
        raise RuntimeError('SOURCE_OWNERSHIP_INVALID')
    if re.fullmatch('[a-f0-9]{40}',sha) is None:
        raise RuntimeError('SOURCE_SHA_INVALID')
    def ref(*args):
        value=git(source,*args).decode().strip()
        if re.fullmatch('[a-f0-9]{40}',value) is None:raise RuntimeError('SOURCE_REF_INVALID')
        return value
    if ref('rev-parse','HEAD')!=sha:raise RuntimeError('SOURCE_SHA_MISMATCH')
    tree=ref('rev-parse',sha+'^{tree}')
    origin=ref('rev-parse','--verify','refs/remotes/origin/master')
    git(source,'merge-base','--is-ancestor',sha,origin)
    if git(source,'status','--porcelain=v1','--untracked-files=all','--ignore-submodules=none').strip():
        raise RuntimeError('SOURCE_NOT_CLEAN')
    end=source.lstat()
    if (end.st_dev,end.st_ino,end.st_uid,end.st_mode)!=(st.st_dev,st.st_ino,st.st_uid,st.st_mode) or source.resolve(strict=True)!=source:
        raise RuntimeError('SOURCE_IDENTITY_DRIFT')
    return {'sha':sha,'tree':tree,'originMaster':origin,'source':str(source),
            'owner':st.st_uid,'device':st.st_dev,'inode':st.st_ino}


def canonical_inputs(args):
    values=(args.deployment,args.deployment_sha,args.infrastructure,args.infrastructure_sha,args.assembler_sha256)
    if not all(v is not None for v in values):
        raise RuntimeError('CANONICAL_OPERATOR_PINS_REQUIRED')
    if not re.fullmatch('[0-9a-f]{64}',args.assembler_sha256):
        raise RuntimeError('CANONICAL_ASSEMBLER_PIN_INVALID')
    roots=(args.source,args.deployment,args.infrastructure)
    if len(set(roots))!=3:
        raise RuntimeError('CANONICAL_SOURCE_ROOTS_NOT_DISTINCT')
    return tuple(zip(roots,(args.sha,args.deployment_sha,args.infrastructure_sha)))


def protected_bytes(base,name,pin):
    # Execute only the exact bytes read from an installed, protected file.
    # Never import the assembler directly from a mutable source checkout.
    path=base/name
    for parent in reversed(path.parents):
        st=parent.lstat()
        if not stat.S_ISDIR(st.st_mode) or st.st_uid!=0 or st.st_mode&0o022:
            raise RuntimeError('CANONICAL_ASSEMBLER_CUSTODY')
    with os.fdopen(os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK),'rb') as stream:
        st=os.fstat(stream.fileno())
        if not stat.S_ISREG(st.st_mode) or st.st_uid!=0 or st.st_nlink!=1 or st.st_mode&0o022 or st.st_size>1024**2:
            raise RuntimeError('CANONICAL_ASSEMBLER_CUSTODY')
        raw=stream.read(1024**2+1)
        end=os.fstat(stream.fileno())
        def stamp(v):return (v.st_dev,v.st_ino,v.st_uid,v.st_mode,v.st_nlink,v.st_size,v.st_mtime_ns,v.st_ctime_ns)
        if stamp(st)!=stamp(end) or stamp(st)!=stamp(path.lstat()) or len(raw)!=st.st_size:
            raise RuntimeError('CANONICAL_ASSEMBLER_DRIFT')
    if hashlib.sha256(raw).hexdigest()!=pin:
        raise RuntimeError('CANONICAL_ASSEMBLER_PIN')
    return raw


def protected_assembler(base,pin):
    return protected_bytes(base,'assemble-operators.py',pin)


def canonical_payload(args,base,attestations):
    raw=protected_assembler(base,args.assembler_sha256)
    committed=git(args.deployment,'show',args.deployment_sha+':release/assemble-operators.py')
    if raw!=committed:
        raise RuntimeError('CANONICAL_ASSEMBLER_SOURCE_DRIFT')
    # The protected bytes and explicit administrator pin were checked before exec.
    ns={'__name__':'canonical_assembler','__file__':str(base/'assemble-operators.py')}
    exec(compile(raw,ns['__file__'],'exec'),ns)
    manifest,flat,sources=ns['collect_sources'](
        args.deployment,args.deployment_sha,args.infrastructure,args.infrastructure_sha,
        console=args.source,console_sha=args.sha,reader=git)
    if not flat or not sources or manifest.get('deploymentAuthorized') is not False:
        raise RuntimeError('CANONICAL_PAYLOAD_INVALID')
    if tuple(source_attestation(root,sha) for root,sha in canonical_inputs(args))!=attestations:
        raise RuntimeError('CANONICAL_SOURCE_ATTESTATION_DRIFT')
    manifest['sourceAttestations']=list(attestations)
    manifest['assemblerSha256']=args.assembler_sha256
    provenance=(json.dumps(manifest,sort_keys=True,indent=2)+'\n').encode()
    receipt='ops/ubuntu/deployment/canonical-source-manifest.json'
    if any(name==receipt for name,_,_ in sources):
        raise RuntimeError('CANONICAL_PROVENANCE_COLLISION')
    return ns,sources+[(receipt,provenance,'100644')]


def verify_payload(tree,ns,sources):
    if ns['release_members'](tree,sources,private_parent=False):
        raise RuntimeError('CANONICAL_PAYLOAD_INCOMPLETE')


def extract_release_archive(archive,stage):
    # Git archive modes may include group-write bits (tar.umask). Normalize
    # only newly extracted members to the same executable-bit policy as seal.
    def release_filter(member,path):
        if not (member.isfile() or member.isdir()):
            raise RuntimeError('Unexpected tracked link/special file; staging preserved for review')
        filtered=tarfile.data_filter(member,path)
        return filtered.replace(mode=0o755 if member.isdir() or member.mode&stat.S_IXUSR else 0o644)
    with tarfile.open(fileobj=io.BytesIO(archive)) as tar:
        for member in tar.getmembers():
            if not (member.isfile() or member.isdir()):
                raise RuntimeError('Unexpected tracked link/special file; staging preserved for review')
        tar.extractall(stage,filter=release_filter)


def fingerprint(dist):
    digest = hashlib.sha256()
    for name in sorted(p.relative_to(dist).as_posix() for p in dist.rglob('*') if p.is_file()):
        digest.update(name.encode()); digest.update(b'\0')
        digest.update((dist / name).read_bytes()); digest.update(b'\0')
    return digest.hexdigest()[:16]


def pinned_package_lock(package_root):
    lock = json.loads((package_root / 'package-lock.json').read_text())
    for name, item in lock['packages'].items():
        if name and (item.get('link') or not item.get('integrity') or not item.get('resolved', '').startswith('https://registry.npmjs.org/')):
            raise RuntimeError('Unpinned dependency; staging preserved')


def worker_package(stage):
    worker = stage / 'playwright-worker'
    if not worker.exists():
        return None  # Historical releases remain buildable.
    for name in ('package.json', 'package-lock.json', 'src/worker.js'):
        if not (worker / name).is_file():
            raise RuntimeError('CONSOLE_WORKER_SOURCE_INCOMPLETE')
    pinned_package_lock(worker)
    return worker


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--sha', required=True)
    parser.add_argument('--seal', action='store_true', help='Requires an explicitly authorized root session')
    parser.add_argument('--deployment',type=Path)
    parser.add_argument('--deployment-sha')
    parser.add_argument('--infrastructure',type=Path)
    parser.add_argument('--infrastructure-sha')
    parser.add_argument('--assembler-sha256')
    args = parser.parse_args()
    source = args.source
    attestation = source_attestation(source,args.sha)
    base = Path('/opt/console-mcp-deploy')
    selector = base / 'release-store-selector.py'
    if selector.exists():
        if selector.is_symlink() or selector.stat().st_uid != 0 or selector.stat().st_mode & 0o022:
            raise RuntimeError('Untrusted installed release-store selector')
        release_root = runpy.run_path(str(selector))['store'](base)
    else:
        release_root = base / 'releases'
    final = release_root / args.sha
    if not args.seal:
        print(json.dumps(dict(source=str(source), sourceCommit=args.sha, destination=str(final),
                              rootRequiredForSeal=True, registryChanged=False, serviceRestarted=False)))
        return
    if os.geteuid() != 0:
        raise RuntimeError('Authorized administrative root session required; no escalation attempted')
    # New seals require explicit external source pins. The read-only legacy plan
    # remains compatible; old already sealed releases are never rewritten.
    inputs=canonical_inputs(args)
    attestations=tuple(source_attestation(root,sha) for root,sha in inputs)
    if attestations[0]!=attestation:
        raise RuntimeError('SOURCE_ATTESTATION_DRIFT')
    if final.exists():
        raise RuntimeError('Existing release preserved; verify it separately, never overwrite')
    for parent in (base, release_root):
        if parent.is_symlink() or parent.stat().st_uid != 0 or parent.stat().st_mode & 0o022:
            raise RuntimeError('Untrusted deploy root')
    if Path(__file__).resolve(strict=True)!=base/'prepare-console-release.py':
        raise RuntimeError('CANONICAL_SEALER_INSTALLED_PATH_REQUIRED')
    sealer=git(args.deployment,'show',args.deployment_sha+':release/prepare-console-release.py')
    if protected_bytes(base,'prepare-console-release.py',hashlib.sha256(sealer).hexdigest())!=sealer:
        raise RuntimeError('CANONICAL_SEALER_SOURCE_DRIFT')
    ns,payload=canonical_payload(args,base,attestations)
    alex = pwd.getpwnam('alex')
    stage = base / ('.staging-' + uuid.uuid4().hex)
    stage.mkdir(mode=0o700)
    # Use committed bytes, not mutable source/dependency files owned by the running service.
    wanted = ['src', 'tool', 'policy', 'config', 'ops', 'bin', 'prompt', 'playwright-worker', 'package.json', 'package-lock.json', 'tsconfig.json']
    paths = [name for name in wanted if git(source, 'ls-tree', '--name-only', args.sha, '--', name).strip()]
    archive = git(source, 'archive', '--format=tar', args.sha, '--', *paths)
    if source_attestation(source,args.sha)!=attestation:
        raise RuntimeError('SOURCE_ATTESTATION_DRIFT')
    extract_release_archive(archive,stage)
    # Populate while the newly extracted stage is still root-owned and private.
    # Refuse a tracked provenance file rather than silently replacing it.
    if os.path.lexists(stage/payload[-1][0]):
        raise RuntimeError('CANONICAL_PROVENANCE_COLLISION')
    ns['write_release_members'](stage,payload,private_parent=False)
    verify_payload(stage,ns,payload)
    package = json.loads((stage / 'package.json').read_text())
    if package['scripts']['build'] != 'tsc -p tsconfig.json':
        raise RuntimeError('Build command changed; explicit review required')
    pinned_package_lock(stage)
    worker = worker_package(stage)
    for item in [stage, *stage.rglob('*')]:
        os.chown(item, alex.pw_uid, alex.pw_gid, follow_symlinks=False)
    env = ['HOME=' + alex.pw_dir, 'USER=alex', 'PATH=/usr/bin:/bin']
    for command in (['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
                    ['npm', 'run', 'build'], ['npm', 'prune', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund']):
        subprocess.run(['/usr/sbin/runuser', '-u', 'alex', '--', '/usr/bin/setpriv', '--no-new-privs', '/usr/bin/env', '-i', *env, *command], cwd=stage, check=True, timeout=600)
    if worker is not None:
        subprocess.run(['/usr/sbin/runuser', '-u', 'alex', '--', '/usr/bin/setpriv', '--no-new-privs', '/usr/bin/env', '-i', *env,
                        'npm', 'ci', '--omit=dev', '--ignore-scripts', '--no-audit', '--no-fund'], cwd=worker, check=True, timeout=600)
    files = {}
    for item in [stage, *stage.rglob('*')]:
        info = item.lstat()
        if item.is_symlink():
            if not item.resolve().is_relative_to(stage.resolve()):
                raise RuntimeError('Escaping dependency link; staging preserved')
            files[item.relative_to(stage).as_posix()] = 'link:' + os.readlink(item)
        elif item.is_file():
            files[item.relative_to(stage).as_posix()] = hashlib.sha256(item.read_bytes()).hexdigest()
        elif not item.is_dir():
            raise RuntimeError('Special release member; staging preserved')
        os.chown(item, 0, 0, follow_symlinks=False)
        if not item.is_symlink():
            item.chmod(0o755 if item.is_dir() or info.st_mode & stat.S_IXUSR else 0o644)
    # Build ran unprivileged. After the existing custody/mode sealing, verify
    # every canonical operator and provenance byte again before publication.
    verify_payload(stage,ns,payload)
    if tuple(source_attestation(root,sha) for root,sha in inputs)!=attestations:
        raise RuntimeError('CANONICAL_SOURCE_ATTESTATION_DRIFT')
    manifest = dict(sourceCommit=args.sha, buildFingerprint=fingerprint(stage / 'dist'), files=files,
                    lockfileSha256=hashlib.sha256((stage / 'package-lock.json').read_bytes()).hexdigest())
    (stage / 'release.json').write_text(json.dumps(manifest, indent=2) + '\n')
    (stage / 'release.json').chmod(0o644)
    verifier = runpy.run_path(str(base / 'deploy.py'), run_name='seal_verifier_only')['verify']
    verifier(stage)
    stage.rename(final)
    print(json.dumps(dict(sourceCommit=args.sha, release=str(final), buildFingerprint=manifest['buildFingerprint'],
                          verified=True, registryChanged=False, serviceRestarted=False)))


if __name__ == '__main__':
    main()
