"""Separate sealed rollback bridge identity from the captured incumbent.
No registry mutation or activation. Existing deploy verifier is authoritative.
"""
import hashlib,re,stat,os
from pathlib import Path
SHA=re.compile('[a-f0-9]{40}');PIN=re.compile('[a-f0-9]{64}')
GUARDS=('dist/index.js','dist/service/runtime-tool-ingress.js','dist/engine/maintenance-replay-hold.js','dist/service/maintenance-diagnostic-publisher.js','dist/engine/engine-core.js','dist/engine/engine-cycle.js','dist/engine/engine-cycle-browser.js','dist/tool/engine.js')
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def digest(v):return type(v) is str and PIN.fullmatch(v)
def binding(reg):
    p=reg.get('guardedRollback')
    if p is None:return None
    need(reg.get('maintenanceBootstrap') is not None,'GUARDED_ROLLBACK_SCOPE')
    need(type(p) is dict and set(p)=={'schemaVersion','sourceSHA','incumbentSHA','manifestSha256','guardHashes','admissionSha256'} and type(p['schemaVersion']) is int and p['schemaVersion']==1,'GUARDED_ROLLBACK_SCHEMA')
    need(type(p['sourceSHA']) is str and SHA.fullmatch(p['sourceSHA']) and p['sourceSHA'] not in (reg['candidate'],reg['rollback']),'GUARDED_ROLLBACK_IDENTITY')
    need(p['incumbentSHA']==reg['rollback']==reg['maintenanceBootstrap']['incumbentSHA'],'GUARDED_ROLLBACK_INCUMBENT')
    need(digest(p['manifestSha256']) and digest(p['admissionSha256']),'GUARDED_ROLLBACK_PIN')
    need(type(p['guardHashes']) is dict and set(p['guardHashes'])==set(GUARDS) and all(digest(v) for v in p['guardHashes'].values()),'GUARDED_ROLLBACK_GUARDS')
    import copy
    return copy.deepcopy(p)
def verify_tree(p,tree,verify,pair_required,admission):
    need(tree.name==p['sourceSHA'],'GUARDED_ROLLBACK_TREE')
    manifest=verify(tree)
    need(manifest['sourceCommit']==p['sourceSHA'] and hashlib.sha256((tree/'release.json').read_bytes()).hexdigest()==p['manifestSha256'],'GUARDED_ROLLBACK_MANIFEST')
    need(all(manifest['files'].get(k)==v for k,v in p['guardHashes'].items()),'GUARDED_ROLLBACK_GUARD_DRIFT')
    need(pair_required(tree) is False,'GUARDED_ROLLBACK_PAIR_FORBIDDEN')
    # Separate owner-approved exact sealed identity; source build alone is insufficient.
    need(admission(p,tree) is True,'GUARDED_ROLLBACK_ADMISSION')
    return manifest
def verify_loaded(p,tree,manifest,pid,live,process_identity,module_hash):
    need(type(pid) is int and pid>0 and tree.name==p['sourceSHA'] and manifest['sourceCommit']==p['sourceSHA'],'GUARDED_ROLLBACK_PROCESS')
    before=process_identity(pid);root=Path('/proc')/str(pid)/'root'
    for name,h in p['guardHashes'].items():
        sealed=tree/name;loaded=root/str(live/name).lstrip('/')
        a=sealed.stat();b=loaded.stat()
        need((a.st_dev,a.st_ino)==(b.st_dev,b.st_ino) and module_hash(root,live/name)==h,'GUARDED_ROLLBACK_LOADED_GUARD')
    need(process_identity(pid)==before,'GUARDED_ROLLBACK_PID_DRIFT')
    return True
