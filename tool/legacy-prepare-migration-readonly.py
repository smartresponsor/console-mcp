#!/usr/bin/python3
"""Root read-only Gold qualification for #392. Never installs or applies."""
import argparse
import hashlib
import json
import os
import re
import sys
from pathlib import Path

NAMES=('release-owner-provision.py','release-policy-cas.py','release-broker.py','premerge-provision.py')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source',type=Path,help='Verified candidate source root')
    parser.add_argument('sha256',nargs=4,help='Exact digests in order: '+', '.join(NAMES))
    args=parser.parse_args()
    if os.getuid()!=0 or os.geteuid()!=0 or not sys.flags.isolated or not sys.dont_write_bytecode:
        raise RuntimeError('LEGACY_QUALIFICATION_REQUIRES_ROOT_ISOLATED_READ_ONLY')
    namespace=[]
    blobs=[]
    for name,expected in zip(NAMES,args.sha256,strict=True):
        raw=(args.source/'ops/ubuntu/deployment'/name).read_bytes()
        if not re.fullmatch('[a-f0-9]{64}',expected) or hashlib.sha256(raw).hexdigest()!=expected:
            raise RuntimeError('LEGACY_QUALIFICATION_SOURCE_PIN:'+name)
        blobs.append(raw)
    import types
    for name,raw in zip(NAMES,blobs,strict=True):
        module=types.ModuleType('legacy_qualification_'+name.replace('-','_').replace('.py',''))
        module.__file__='/opt/console-mcp-deploy/'+name
        exec(compile(raw,module.__file__,'exec'),module.__dict__)
        namespace.append(module)
    owner,cas,broker,observer=namespace
    legacy=owner.LEGACY_PREPARE
    fd=owner.open_base()
    try:
        def prove(generation,principal,_transaction,held):
            def sample():
                config=broker.policy()
                if config.generation!=generation:
                    raise RuntimeError('LEGACY_QUALIFICATION_GENERATION_DRIFT')
                return owner.qualify_legacy_prepare(cas,broker,observer,fd,config,
                    broker.premerge_production_snapshot(),observer.seal_snapshot(held))
            q=sample()
            if sample()!=q or broker.policy().generation!=generation:
                raise RuntimeError('LEGACY_QUALIFICATION_EVIDENCE_DRIFT')
            return q
        result=owner.inspect_witness(cas,prove,legacy['generation'],legacy['owner'],None,terminal=True)
        q=result['witness']
        print(json.dumps(dict(status='LEGACY_PREPARE_NATIVE_READONLY_PASS',
            qualificationSha256=result['witnessSha256'],generation=q['policyGeneration'],
            originalApprovalSha256=q['originalApprovalSha256'],attempts=q['attempts'],
            historicalWitnessRecovered=False,mutationPerformed=False),sort_keys=True))
    finally:os.close(fd)


if __name__=='__main__':
    main()
