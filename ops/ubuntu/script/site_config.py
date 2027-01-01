"""Read the same root-owned v1 site contract as Console's TypeScript loader.
Only the fixed admin file is consumed here; no env/user-supplied path override.
"""
import json
import os
import re
import stat
from pathlib import PurePosixPath
import pwd

_SITE = '/etc/console-mcp/site.json'
_REQUIRED = {'schemaVersion','platform','profile','workspaceRoot','deploymentRoot','stateRoot','ownerUid','sharedGid','serviceUid'}
_OPTIONAL = {'desktop','uploadRoot','messagingRoot','linkedinInboxRoot'}

def _deny():
    raise PermissionError('SITE_CONFIGURATION_INVALID')

def _unique(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            _deny()
        out[k] = v
    return out

def _canonical(v):
    if (type(v) is not str or not v.startswith('/') or v.startswith('//') or str(PurePosixPath(v)) != v
            or os.path.normpath(v) != v or len([p for p in v.split('/') if p]) < 2
            or v.endswith('/') or any(ord(c) < 32 or ord(c) == 127 for c in v)):
        _deny()
    return v

def _uid(v):
    if type(v) is not int or not 1 <= v < 4294967295:
        _deny()
    return v

def _within(root, value):
    return value == root or value.startswith(root + '/')

def _decode(raw):
    site = json.loads(raw, object_pairs_hook=_unique)
    if (type(site) is not dict or not _REQUIRED <= set(site) <= _REQUIRED | _OPTIONAL
            or type(site['schemaVersion']) is not int or site['schemaVersion'] != 1
            or site['platform'] != 'linux' or site['profile'] not in ('headless','desktop')):
        _deny()
    workspace, deployment, state = map(_canonical,(site['workspaceRoot'],site['deploymentRoot'],site['stateRoot']))
    uid, gid, service = map(_uid,(site['ownerUid'],site['sharedGid'],site['serviceUid']))
    if any(_within(a,b) for a,b in ((workspace,state),(state,workspace),(deployment,state),(state,deployment))):
        _deny()
    if site['profile'] == 'headless':
        if ('desktop' in site or uid == service or _within(workspace,deployment) or _within(deployment,workspace)):
            _deny()
    else:
        desktop = site.get('desktop')
        if (type(desktop) is not dict or not {'username','profileRoot','nodeExecutable'} <= set(desktop)
                <= {'username','profileRoot','nodeExecutable','visibleServiceUid'}
                or type(desktop['username']) is not str or not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}',desktop['username'])):
            _deny()
        profile = _canonical(desktop['profileRoot'])
        _canonical(desktop['nodeExecutable'])
        if _within(workspace,profile) or _within(profile,workspace):
            _deny()
        if 'visibleServiceUid' in desktop and _uid(desktop['visibleServiceUid']) in (uid,service):
            _deny()
    if 'uploadRoot' in site:
        upload = _canonical(site['uploadRoot'])
        if upload == workspace or not _within(workspace,upload) or '.git' in upload.lower().split('/'):
            _deny()
    if 'messagingRoot' in site and _canonical(site['messagingRoot']) != workspace+'/messaging':
        _deny()
    if 'linkedinInboxRoot' in site and _canonical(site['linkedinInboxRoot']) != workspace+'/mcp/linkedin-mcp/inbox':
        _deny()
    return site

def read_site():
    fd = os.open('/',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
    try:
        for part in ('etc','console-mcp'):
            current = os.fstat(fd)
            if current.st_uid != 0 or current.st_mode & 0o022:
                _deny()
            nxt = os.open(part,os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW,dir_fd=fd)
            os.close(fd)
            fd=nxt
        parent=os.fstat(fd)
        if parent.st_uid != 0 or parent.st_mode & 0o022:
            _deny()
        with os.fdopen(os.open('site.json',os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK,dir_fd=fd),'rb') as file:
            s=os.fstat(file.fileno())
            if not stat.S_ISREG(s.st_mode) or s.st_uid!=0 or s.st_mode&0o022 or s.st_nlink!=1 or not 1<=s.st_size<=16384:
                _deny()
            raw=file.read(16385)
            e=os.fstat(file.fileno())
            named=os.stat('site.json',dir_fd=fd,follow_symlinks=False)
            sig=lambda v:(v.st_dev,v.st_ino,v.st_uid,v.st_gid,v.st_mode,v.st_nlink,v.st_size,v.st_mtime_ns,v.st_ctime_ns)
            if len(raw)!=s.st_size or sig(s)!=sig(e) or sig(s)!=sig(named):
                _deny()
    finally:
        os.close(fd)
    return _decode(raw)

def desktop_site():
    site=read_site()
    if site['profile']!='desktop':
        raise PermissionError('DESKTOP_AGENT_NOT_CONFIGURED')
    if pwd.getpwuid(site['ownerUid']).pw_name!=site['desktop']['username']:
        _deny()
    return site

def desktop_owner_uid():
    return desktop_site()['ownerUid']

def assert_desktop_owner():
    uid=desktop_owner_uid()
    if os.getuid()!=uid or os.geteuid()!=uid:
        raise PermissionError('DESKTOP_AGENT_IDENTITY_MISMATCH')
    return uid

def desktop_node(site):
    path=site['desktop']['nodeExecutable']
    if os.path.realpath(path)!=path:
        _deny()
    while path!='/':
        s=os.lstat(path)
        if s.st_uid!=0 or s.st_mode&0o022 or stat.S_ISLNK(s.st_mode):
            _deny()
        path=os.path.dirname(path)
    target=site['desktop']['nodeExecutable']
    if not os.path.isfile(target) or not os.access(target,os.X_OK):
        _deny()
    return target
