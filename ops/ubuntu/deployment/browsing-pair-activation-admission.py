"""Exact paired activation authority. No policy writes or alternate entrypoint.
The root session supplies independently verified registry, pair and proof evidence.
Only an immutable, separately supplied owner record authorizes a new transaction.
"""
import hashlib,json,re,math
SHA=re.compile(r'[0-9a-f]{40}')
PIN=re.compile(r'[0-9a-f]{64}')
GEN=re.compile(r'[0-9]{8}T[0-9]{6}Z-[a-f0-9]{32}')
FIELDS={'schemaVersion','kind','candidate','signedConsoleSHA','canonicalSHA','browsingSHA','signedBrowsingSHA','browsingCanonicalSHA','checkpoint','registrySha256','bindingSha256','controllerInventorySha256','canonicalBindingSha256','maintenanceApprovalSha256','candidateSandboxSha256','rollbackSandboxSha256','issuedAt','expiresAt'}
PINS={'registrySha256','bindingSha256','controllerInventorySha256','canonicalBindingSha256','maintenanceApprovalSha256','candidateSandboxSha256','rollbackSandboxSha256'}
STATIC=FIELDS-{'schemaVersion','kind','issuedAt','expiresAt'}
DURABLE={'schemaVersion','kind','admissionSha256','registrySha256','bindingSha256','checkpoint','candidate','admittedAt','expiresAt'}
MAX_LEASE=900
def need(ok,reason):
    if not ok:raise ValueError(reason)
def digest(raw):return hashlib.sha256(raw).hexdigest()
def canonical(v):return json.dumps(v,sort_keys=True,separators=(',',':'),allow_nan=False).encode()
def unique(items):
    out={}
    for k,v in items:
        need(k not in out,'ADMISSION_DUPLICATE_KEY');out[k]=v
    return out
def finite(v):
    try:return type(v) in (int,float) and math.isfinite(v)
    except OverflowError:return False
def decode(raw):
    need(type(raw) is bytes and 0<len(raw)<=65536,'ADMISSION_SIZE')
    try:
        doc=json.loads(raw,object_pairs_hook=unique,parse_constant=lambda v:need(False,'ADMISSION_NONFINITE'))
    except (UnicodeError,json.JSONDecodeError) as e:raise ValueError('ADMISSION_JSON') from e
    need(type(doc) is dict and set(doc)==FIELDS,'ADMISSION_SCHEMA')
    need(type(doc['schemaVersion']) is int and doc['schemaVersion']==1 and doc['kind']=='owner-paired-activation-admission','ADMISSION_KIND')
    need(all(type(doc[k]) is str and SHA.fullmatch(doc[k]) for k in ('candidate','signedConsoleSHA','canonicalSHA','browsingSHA','signedBrowsingSHA','browsingCanonicalSHA')),'ADMISSION_SHA')
    need(type(doc['checkpoint']) is str and GEN.fullmatch(doc['checkpoint']),'ADMISSION_GENERATION')
    need(all(type(doc[k]) is str and PIN.fullmatch(doc[k]) for k in PINS),'ADMISSION_PIN')
    issued,expires=doc['issuedAt'],doc['expiresAt']
    need(finite(issued) and finite(expires) and 0<issued<expires and expires-issued<=MAX_LEASE,'ADMISSION_LEASE')
    return doc
def verify_basis(doc,basis):
    need(type(basis) is dict and set(basis)==STATIC,'ADMISSION_BASIS_SCHEMA')
    need(all(doc[k]==basis[k] for k in STATIC),'ADMISSION_BASIS_DRIFT')
def durable_record(raw,doc,now):
    return dict(schemaVersion=1,kind='paired-activation-admission-binding',admissionSha256=digest(raw),registrySha256=doc['registrySha256'],bindingSha256=doc['bindingSha256'],checkpoint=doc['checkpoint'],candidate=doc['candidate'],admittedAt=now,expiresAt=doc['expiresAt'])
def forward(raw,basis,prior,now):
    """Call only under existing deployment + exclusive admission locks, after
    full fresh sandbox and preflight gates, immediately before first durable
    pending journal write. The journal MUST carry the returned record."""
    doc=decode(raw);verify_basis(doc,basis)
    need(finite(now) and doc['issuedAt']<=now<doc['expiresAt'],'ADMISSION_NOT_CURRENT')
    if prior is not None:
        need(type(prior) is dict and prior.get('phase') in ('committed','rolled_back'),'ADMISSION_PENDING')
        if prior.get('kind')=='browsing-pair-first-rollout':
            b=prior.get('binding')
            need(type(b) is dict and type(b.get('checkpoint')) is str and GEN.fullmatch(b['checkpoint']),'ADMISSION_PRIOR_SCHEMA')
            need(b['checkpoint']!=doc['checkpoint'],'ADMISSION_GENERATION_CONSUMED')
    return durable_record(raw,doc,now)
def recovery(raw,basis,journal):
    """Verify an already durable pending journal. No fresh lease, no fresh
    sandbox requirement; never authorizes a new apply or terminal replay.
    Basis must be reconstructed from the original pinned evidence, not a
    new owner approval. Existing state-machine validation remains mandatory."""
    doc=decode(raw);verify_basis(doc,basis)
    need(type(journal) is dict and journal.get('kind')=='browsing-pair-first-rollout' and journal.get('phase')=='pending','ADMISSION_RECOVERY_NOT_PENDING')
    binding=journal.get('binding')
    need(type(binding) is dict and binding.get('candidate')==doc['candidate'] and binding.get('sourceSHA')==doc['candidate'] and binding.get('checkpoint')==doc['checkpoint'] and journal.get('bindingSha256')==doc['bindingSha256'] and digest(canonical(binding))==doc['bindingSha256'],'ADMISSION_RECOVERY_BINDING')
    need(journal.get('candidate')==doc['candidate'] and journal.get('sourceSHA')==doc['candidate'],'ADMISSION_RECOVERY_IDENTITY')
    record=journal.get('activationAdmission')
    need(type(record) is dict and set(record)==DURABLE and type(record.get('schemaVersion')) is int,'ADMISSION_RECOVERY_RECORD')
    at=record.get('admittedAt')
    need(finite(at) and doc['issuedAt']<=at<doc['expiresAt'],'ADMISSION_RECOVERY_TIME')
    need(record==durable_record(raw,doc,at),'ADMISSION_RECOVERY_DRIFT')
    return dict(record)

# Canonical derivation is a separate root-produced record; its entire bytes
# are committed by the owner admission. It is not an activation grant itself.
DERIVATION_FIELDS={'schemaVersion','kind','console','browsing','originalConsoleManifestSha256','originalBrowsingManifestSha256','consoleManifestSha256','browsingManifestSha256','consolePayloadSha256','browsingPayloadSha256','buildFingerprint','recompiled','activationEligible','productionChanged','rootCanonicalBindingSha256','pairedSealReceiptSha256'}
GIT_BINDING_FIELDS={'signed','canonical','tree','parents','pr','signedObjectSha256','canonicalObjectSha256'}
def decode_derivation(raw):
    need(type(raw) is bytes and 0<len(raw)<=65536,'ADMISSION_DERIVATION_SIZE')
    p=json.loads(raw,object_pairs_hook=unique,parse_constant=lambda v:need(False,'ADMISSION_NONFINITE'))
    need(type(p) is dict and type(p.get('schemaVersion')) is int and p.get('kind')=='canonical-pair-derivation','ADMISSION_DERIVATION_SCHEMA')
    version=p['schemaVersion']
    need(version in (1,2),'ADMISSION_DERIVATION_SCHEMA')
    fields=DERIVATION_FIELDS if version==1 else DERIVATION_FIELDS|{'consoleBuildSource'}
    need(set(p)==fields or set(p)==fields|{'workerSource','workerSha256'},'ADMISSION_DERIVATION_SCHEMA')
    if version==2:
        need(p['consoleBuildSource']=='canonical' and p['originalConsoleManifestSha256']==p['consoleManifestSha256'],'ADMISSION_NATIVE_CONSOLE_BINDING')
    if 'workerSource' in p:
        need(p['workerSource']=='console' and type(p['workerSha256']) is str and PIN.fullmatch(p['workerSha256']),'ADMISSION_DERIVATION_WORKER')
    need(p['recompiled'] is False and p['activationEligible'] is False and p['productionChanged'] is False,'ADMISSION_DERIVATION_BOUNDARY')
    need(all(type(p[k]) is str and PIN.fullmatch(p[k]) for k in DERIVATION_FIELDS if k.endswith('Sha256')),'ADMISSION_DERIVATION_PIN')
    need(type(p['buildFingerprint']) is str and re.fullmatch('[0-9a-f]{16}',p['buildFingerprint']),'ADMISSION_DERIVATION_BUILD')
    for name in ('console','browsing'):
        v=p[name]
        need(type(v) is dict and set(v)==GIT_BINDING_FIELDS,'ADMISSION_GIT_BINDING_SCHEMA')
        need(all(type(v[k]) is str and SHA.fullmatch(v[k]) for k in ('signed','canonical','tree')) and v['signed']!=v['canonical'],'ADMISSION_GIT_BINDING_SHA')
        need(type(v['parents']) is list and len(v['parents'])==2 and all(type(x) is str and SHA.fullmatch(x) for x in v['parents']) and v['parents'][1]==v['signed'],'ADMISSION_GIT_BINDING_PARENTS')
        need(type(v['pr']) is int and v['pr']>0 and all(type(v[k]) is str and PIN.fullmatch(v[k]) for k in ('signedObjectSha256','canonicalObjectSha256')),'ADMISSION_GIT_BINDING_PIN')
    return p
def read_basis(session,b,*,sandbox=None,journal=None):
    # Fixed root session dirfd, locked exact registry. No caller path.
    session.guard()
    reg=session.reg;g=b['checkpoint'].rsplit('-',1)[-1]
    need(type(g) is str and re.fullmatch('[a-f0-9]{32}',g),'ADMISSION_GENERATION')
    need(b.get('guardedRollback') is not None and b.get('maintenanceBootstrap') is not None,'ADMISSION_GUARDED_ONLY')
    pair=b['pair'];need(pair==reg.get('browsingPair'),'ADMISSION_PAIR_DRIFT')
    ticket_name='activation-admission-'+g+'.json';derivation_name='canonical-derivation-'+g+'.json'
    raw=session.read_member(ticket_name)
    doc=decode(raw)
    proof_raw=session.pin_member(derivation_name,doc['canonicalBindingSha256'])
    proof=decode_derivation(proof_raw)
    c,z=proof['console'],proof['browsing']
    need(c['canonical']==b['candidate']==b['sourceSHA']==pair['consoleSHA'] and z['canonical']==pair['browsingSHA'],'ADMISSION_CANONICAL_PAIR')
    need(proof['consoleManifestSha256']==pair['consoleManifestSha256'] and proof['browsingManifestSha256']==pair['browsingManifestSha256'],'ADMISSION_CANONICAL_MANIFEST')
    if 'workerSource' in pair or 'workerSource' in proof:
        need(pair.get('workerSource')==proof.get('workerSource')=='console' and proof['workerSha256']==pair['workerSha256'],'ADMISSION_CANONICAL_WORKER')
    approval=b['maintenanceBootstrap']['activationApprovalSha256']
    need(approval==b['guardedRollback']['admissionSha256'],'ADMISSION_MAINTENANCE_PIN')
    session.pin_member('maintenance-admission-'+g+'.json',approval)
    if journal is None:
        need(type(sandbox) is dict and sandbox.get('passed') is True and sandbox.get('sourceSHA')==b['sourceSHA'] and sandbox.get('checkpoint')==b['checkpoint'] and sandbox.get('browsingPair')==pair and sandbox.get('buildFingerprint')==proof['buildFingerprint'],'ADMISSION_SANDBOX_BINDING')
        candidate_pin=digest(canonical(sandbox));rollback_pin=sandbox.get('rollbackProofSha256')
        need(type(rollback_pin) is str and PIN.fullmatch(rollback_pin),'ADMISSION_ROLLBACK_SANDBOX_PIN')
    else:
        # Reconstruct historical proof pins only after checking the original
        # admission bytes against the durable journal; no fresh lease needed.
        r=journal.get('activationAdmission')
        need(type(r) is dict and r.get('admissionSha256')==digest(raw),'ADMISSION_RECOVERY_ORIGINAL_TICKET')
        candidate_pin=doc['candidateSandboxSha256'];rollback_pin=doc['rollbackSandboxSha256']
    basis=dict(candidate=b['candidate'],signedConsoleSHA=c['signed'],canonicalSHA=c['canonical'],browsingSHA=pair['browsingSHA'],signedBrowsingSHA=z['signed'],browsingCanonicalSHA=z['canonical'],checkpoint=b['checkpoint'],registrySha256=digest(session.registry_raw),bindingSha256=digest(canonical(b)),controllerInventorySha256=digest(canonical(reg['operatorHashes'])),canonicalBindingSha256=digest(proof_raw),maintenanceApprovalSha256=approval,candidateSandboxSha256=candidate_pin,rollbackSandboxSha256=rollback_pin)
    session.guard()
    need(session.read_member(ticket_name)==raw and session.read_member(derivation_name)==proof_raw,'ADMISSION_INPUT_DRIFT')
    return raw,basis,{ticket_name:digest(raw),derivation_name:digest(proof_raw),'maintenance-admission-'+g+'.json':approval}
def admit_forward(session,b,sandbox,now,*,expected_admission_sha256=None):
    raw,basis,pins=read_basis(session,b,sandbox=sandbox)
    if expected_admission_sha256 is not None:
        need(type(expected_admission_sha256) is str and PIN.fullmatch(expected_admission_sha256) and digest(raw)==expected_admission_sha256,'ADMISSION_BROKER_TICKET_PIN')
    record=forward(raw,basis,session.read(),now)
    session.bind_activation(record,pins,recover=False)
    return record
def admit_recovery(session,b,state):
    raw,basis,pins=read_basis(session,b,journal=state)
    record=recovery(raw,basis,state)
    session.bind_activation(record,pins,recover=True)
    return record
