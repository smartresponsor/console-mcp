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
    if type(p) is dict and type(p.get('schemaVersion')) is int and p['schemaVersion']==2:
        return successor_shape(reg)
    need(type(p) is dict and set(p)=={'schemaVersion','sourceSHA','incumbentSHA','manifestSha256','guardHashes','admissionSha256'} and type(p['schemaVersion']) is int and p['schemaVersion']==1,'GUARDED_ROLLBACK_SCHEMA')
    need(type(p['sourceSHA']) is str and SHA.fullmatch(p['sourceSHA']) and p['sourceSHA'] not in (reg['candidate'],reg['rollback']),'GUARDED_ROLLBACK_IDENTITY')
    need(p['incumbentSHA']==reg['rollback']==reg['maintenanceBootstrap']['incumbentSHA'],'GUARDED_ROLLBACK_INCUMBENT')
    need(digest(p['manifestSha256']) and digest(p['admissionSha256']),'GUARDED_ROLLBACK_PIN')
    need(type(p['guardHashes']) is dict and set(p['guardHashes'])==set(GUARDS) and all(digest(v) for v in p['guardHashes'].values()),'GUARDED_ROLLBACK_GUARDS')
    import copy
    return copy.deepcopy(p)

# Successor schema is separate from the legacy binding() entrypoint. A
# caller must first authenticate the historical operator set and obtain
# the real terminal/live witness. No activation authority is granted here.
PREDECESSOR_FIELDS={'checkpoint','registrySha256','journalSha256','bindingSha256',
                    'runtimeIdentitySha256','replayHoldSha256','activationAdmissionSha256'}
def predecessor_record(registry_raw,journal_raw,validate_prior):
    import json
    def unique(items):
        d={}
        for k,v in items:
            need(k not in d,'SUCCESSOR_PREDECESSOR_DUPLICATE');d[k]=v
        return d
    need(all(type(v) is bytes and 0<len(v)<=4*1024*1024 for v in (registry_raw,journal_raw)),
         'SUCCESSOR_PREDECESSOR_SIZE')
    reg=json.loads(registry_raw,object_pairs_hook=unique)
    s=json.loads(journal_raw,object_pairs_hook=unique)
    need(type(reg) is dict and type(s) is dict and s.get('phase')==s.get('decision')=='rolled_back'
         and s.get('direction')=='rollback' and s.get('intent') is None,'SUCCESSOR_PREDECESSOR_TERMINAL')
    # This callback must be the authenticated historical cutover validator,
    # not a new-generation validator or an approval-producing callback.
    validate_prior(s,reg)
    b=s['binding'];r=s['resumeProgress'];a=s['activationAdmission']
    need(r['completed']==['unix_ingress','tcp_fence','external_producers']
         and r['intent'] is None and r['bindingSha256']==s['bindingSha256']
         and a['bindingSha256']==s['bindingSha256'] and a['checkpoint']==b['checkpoint'],
         'SUCCESSOR_PREDECESSOR_RESUME')
    h=lambda v:hashlib.sha256(v).hexdigest()
    need(a['registrySha256']==h(registry_raw),'SUCCESSOR_PREDECESSOR_REGISTRY')
    p=dict(checkpoint=b['checkpoint'],registrySha256=h(registry_raw),journalSha256=h(journal_raw),
           bindingSha256=s['bindingSha256'],runtimeIdentitySha256=r['evidence']['runtimeIdentitySha256'],
           replayHoldSha256=r['evidence']['replayHoldSha256'],activationAdmissionSha256=a['admissionSha256'])
    need(all(digest(v) for k,v in p.items() if k.endswith('Sha256')),'SUCCESSOR_PREDECESSOR_PIN')
    need(re.fullmatch('[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}',p['checkpoint']) is not None,
         'SUCCESSOR_PREDECESSOR_GENERATION')
    return p,b['guardedRollback']

def successor_shape(reg):
    # Structural binding only. Historical custody is a mandatory separate
    # gate at preparation and RootSession before any journal write.
    import copy
    p=reg.get('guardedRollback');m=reg.get('maintenanceBootstrap')
    need(type(p) is dict and set(p)=={'schemaVersion','sourceSHA','incumbentSHA','manifestSha256',
         'guardHashes','admissionSha256','predecessor'} and type(p['schemaVersion']) is int
         and p['schemaVersion']==2 and type(m) is dict,'SUCCESSOR_BRIDGE_SCHEMA')
    prior=p['predecessor']
    need(type(prior) is dict and set(prior)==PREDECESSOR_FIELDS
         and all(digest(v) for k,v in prior.items() if k.endswith('Sha256'))
         and type(prior['checkpoint']) is str and re.fullmatch('[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}',prior['checkpoint']),
         'SUCCESSOR_PREDECESSOR_SCHEMA')
    need(type(reg.get('checkpoint')) is str and re.fullmatch('[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}',reg['checkpoint'])
         and reg['checkpoint'].rsplit('-',1)[-1]!=prior['checkpoint'].rsplit('-',1)[-1],'SUCCESSOR_GENERATION_REUSE')
    need(type(p['sourceSHA']) is str and SHA.fullmatch(p['sourceSHA'])
         and p['sourceSHA']==p['incumbentSHA']==reg['rollback']==m['incumbentSHA']
         and type(reg.get('candidate')) is str and SHA.fullmatch(reg['candidate'])
         and reg['sourceSHA']==reg['candidate']!=p['sourceSHA'],'SUCCESSOR_BRIDGE_IDENTITY')
    need(digest(p['manifestSha256']) and digest(p['admissionSha256'])
         and p['admissionSha256']==m['activationApprovalSha256']
         and type(p['guardHashes']) is dict and set(p['guardHashes'])==set(GUARDS)
         and all(digest(v) for v in p['guardHashes'].values()),'SUCCESSOR_BRIDGE_GUARDS')
    return copy.deepcopy(p)

def successor_binding(reg,registry_raw,journal_raw,validate_prior,live_witness):
    """Pure evidence comparison. No production routing from binding() yet."""
    import copy
    p=successor_shape(reg)
    prior,bridge=predecessor_record(registry_raw,journal_raw,validate_prior)
    need(type(p['predecessor']) is dict and p['predecessor']==prior,'SUCCESSOR_PREDECESSOR_DRIFT')
    need(type(reg.get('checkpoint')) is str and re.fullmatch('[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}',reg['checkpoint'])
         and reg['checkpoint'].rsplit('-',1)[-1]!=prior['checkpoint'].rsplit('-',1)[-1],
         'SUCCESSOR_GENERATION_REUSE')
    need(type(reg.get('candidate')) is str and SHA.fullmatch(reg['candidate'])
         and reg['sourceSHA']==reg['candidate'] and reg['candidate']!=p['sourceSHA'],
         'SUCCESSOR_CANDIDATE')
    m=reg['maintenanceBootstrap']
    need(p['sourceSHA']==p['incumbentSHA']==reg['rollback']==m['incumbentSHA']==bridge['sourceSHA'],
         'SUCCESSOR_BRIDGE_IDENTITY')
    need(p['manifestSha256']==bridge['manifestSha256'] and p['guardHashes']==bridge['guardHashes']
         and digest(p['manifestSha256']) and type(p['guardHashes']) is dict
         and set(p['guardHashes'])==set(GUARDS) and all(digest(v) for v in p['guardHashes'].values()),
         'SUCCESSOR_BRIDGE_GUARDS')
    need(digest(p['admissionSha256']) and p['admissionSha256']==m['activationApprovalSha256']
         and p['admissionSha256']!=bridge['admissionSha256'],'SUCCESSOR_NEW_APPROVAL')
    # The existing seal_snapshot's evidence-only result is supplied by the
    # eventual protected preparation caller, never from an owner JSON guess.
    expected=dict(checkpoint=prior['checkpoint'],bridgeSHA=p['sourceSHA'],
                  manifestSha256=p['manifestSha256'],
                  activationAdmissionSha256=prior['activationAdmissionSha256'],
                  bindingSha256=prior['bindingSha256'],runtimeIdentitySha256=prior['runtimeIdentitySha256'],
                  replayHoldSha256=prior['replayHoldSha256'],sealingOnly=True,activationEligible=False)
    need(type(live_witness) is dict and live_witness==expected,'SUCCESSOR_LIVE_WITNESS_DRIFT')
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
