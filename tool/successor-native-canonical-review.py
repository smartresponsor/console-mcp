#!/usr/bin/env python3
"""Source-only first increment of repeatable paired deployment. No root effects.
Apply only after exact canonical tree / exact clean file checks; execute fixtures.
Do not sign, merge, seal or deploy this partial successor contract.
"""
import argparse, subprocess, pathlib, os, sys
BASE="b5e465e17a066c23f6fcccb528a4212f0fc4b099"
REPLACEMENTS=[
  [
    "ops/ubuntu/deployment/browsing-pair-canonical-derive.py",
    "def derive(craw,braw,proof,console_binding,browsing_binding,*,lease,session,worker,lockfiles):",
    "def derive(craw,braw,proof,console_binding,browsing_binding,*,lease,session,worker,lockfiles,console_build_source='signed'):"
  ],
  [
    "ops/ubuntu/deployment/browsing-pair-canonical-derive.py",
    "    need(c['sourceCommit']==console_binding['signed']==proof['consoleSHA'] and b['sourceCommit']==browsing_binding['signed']==proof['browsingSHA'],'SIGNED_SOURCE_IDENTITY')",
    "    need(console_build_source in ('signed','canonical'),'DERIVE_CONSOLE_BUILD_SOURCE')\n    # The direct canonical build is already sealed from the independently\n    # verified canonical Git tree. Its original manifest is that exact seal.\n    need(c['sourceCommit']==console_binding[console_build_source]==proof['consoleSHA'] and b['sourceCommit']==browsing_binding['signed']==proof['browsingSHA'],'SIGNED_SOURCE_IDENTITY')"
  ],
  [
    "ops/ubuntu/deployment/browsing-pair-canonical-derive.py",
    "    newc=copy.deepcopy(c);newc['sourceCommit']=console_binding['canonical'];newcr=canonical(newc)",
    "    newc=copy.deepcopy(c);newc['sourceCommit']=console_binding['canonical'];newcr=craw if console_build_source=='canonical' else canonical(newc)"
  ],
  [
    "ops/ubuntu/deployment/browsing-pair-canonical-derive.py",
    "    if source=='console':receipt.update(workerSource=source,workerSha256=proof['workerSha256'])\n    return newcr,newbr,receipt",
    "    if source=='console':receipt.update(workerSource=source,workerSha256=proof['workerSha256'])\n    if console_build_source=='canonical':\n        receipt.update(schemaVersion=2,consoleBuildSource='canonical')\n        need(newcr==craw and receipt['originalConsoleManifestSha256']==receipt['consoleManifestSha256'],'DERIVE_NATIVE_CONSOLE_DRIFT')\n    return newcr,newbr,receipt"
  ],
  [
    "ops/ubuntu/deployment/browsing-pair-activation-admission.py",
    "    need(type(p) is dict and (set(p)==DERIVATION_FIELDS or set(p)==DERIVATION_FIELDS|{'workerSource','workerSha256'}) and type(p['schemaVersion']) is int and p['schemaVersion']==1 and p['kind']=='canonical-pair-derivation','ADMISSION_DERIVATION_SCHEMA')",
    "    need(type(p) is dict and type(p.get('schemaVersion')) is int and p.get('kind')=='canonical-pair-derivation','ADMISSION_DERIVATION_SCHEMA')\n    version=p['schemaVersion']\n    need(version in (1,2),'ADMISSION_DERIVATION_SCHEMA')\n    fields=DERIVATION_FIELDS if version==1 else DERIVATION_FIELDS|{'consoleBuildSource'}\n    need(set(p)==fields or set(p)==fields|{'workerSource','workerSha256'},'ADMISSION_DERIVATION_SCHEMA')\n    if version==2:\n        need(p['consoleBuildSource']=='canonical' and p['originalConsoleManifestSha256']==p['consoleManifestSha256'],'ADMISSION_NATIVE_CONSOLE_BINDING')"
  ],
  [
    "tool/browsing-pair-canonical-derive-regression.py",
    "if __name__=='__main__':unittest.main(verbosity=2)",
    "    def native_console(self):\n        import shutil\n        self.console_worker()\n        c=self.root/self.c['canonical']\n        shutil.copytree(self.cp,c,symlinks=True)\n        cm=copy.deepcopy(self.cm);cm['sourceCommit']=self.c['canonical']\n        # Preserve the exact native manifest encoding, not a reserialized copy.\n        cr=(json.dumps(cm,indent=2)+'\\n').encode()\n        (c/'release.json').write_bytes(cr)\n        bm=copy.deepcopy(self.bm)\n        bm['console'].update(sourceCommit=self.c['canonical'],manifestSha256=M['h'](cr))\n        br=M['canonical'](bm);(self.bp/'release.json').write_bytes(br)\n        proof=V['verify_pair'](c,self.bp,self.c['canonical'],self.b['signed'],M['h'](cr),M['h'](br),os.getuid(),worker_source='console')\n        return c,cr,br,proof\n    def native_derive(self,cr,br,proof,source='canonical'):\n        return M['derive'](cr,br,proof,self.c,self.b,lease=V['LOCK'],session=V['SESSION'],worker=V['WORKER'],lockfiles=V['LOCKFILES'],console_build_source=source)\n    def test_native_canonical_console_unchanged(self):\n        import shutil\n        c,cr,br,proof=self.native_console()\n        c2,b2,r=self.native_derive(cr,br,proof)\n        self.assertEqual(c2,cr)\n        self.assertEqual(r['schemaVersion'],2)\n        self.assertEqual(r['consoleBuildSource'],'canonical')\n        self.assertEqual(r['originalConsoleManifestSha256'],r['consoleManifestSha256'])\n        self.assertFalse(r['recompiled']);self.assertFalse(r['activationEligible'])\n        b=self.root/self.b['canonical'];shutil.copytree(self.bp,b)\n        (b/'release.json').write_bytes(b2)\n        self.assertEqual(V['verify_pair'](c,b,self.c['canonical'],self.b['canonical'],r['consoleManifestSha256'],r['browsingManifestSha256'],os.getuid(),worker_source='console')['status'],'BROWSING_PAIR_INVENTORY_PASS')\n        self.assertEqual((c/'release.json').read_bytes(),cr)\n        self.assertEqual((self.bp/'release.json').read_bytes(),br)\n        self.assertEqual(M['decode'](b2)['files'],M['decode'](br)['files'])\n        a=runpy.run_path(str(D/'browsing-pair-activation-admission.py'))\n        r.update(rootCanonicalBindingSha256='1'*64,pairedSealReceiptSha256='2'*64)\n        self.assertEqual(a['decode_derivation'](M['canonical'](r)),r)\n        for bad in ({**r,'originalConsoleManifestSha256':'0'*64},{**r,'consoleBuildSource':'signed'}):\n            with self.assertRaisesRegex(ValueError,'ADMISSION_NATIVE_CONSOLE_BINDING'):\n                a['decode_derivation'](M['canonical'](bad))\n        with self.assertRaisesRegex(ValueError,'ADMISSION_DERIVATION_SCHEMA'):\n            a['decode_derivation'](M['canonical']({**r,'schemaVersion':1}))\n    def test_native_console_wrong_source_denied(self):\n        c,cr,br,proof=self.native_console()\n        with self.assertRaisesRegex(ValueError,'SIGNED_SOURCE_IDENTITY'):\n            self.native_derive(cr,br,proof,'signed')\n        with self.assertRaisesRegex(ValueError,'DERIVE_CONSOLE_BUILD_SOURCE'):\n            self.native_derive(cr,br,proof,'unknown')\n    def test_native_console_no_manifest_pin_relaxation(self):\n        c,cr,br,proof=self.native_console()\n        with self.assertRaisesRegex(ValueError,'ORIGINAL_MANIFEST_PIN'):\n            self.native_derive(cr+b' ',br,proof)\nif __name__=='__main__':unittest.main(verbosity=2)"
  ]
]
def git(*args):
    return subprocess.check_output(('git',*args))
def main():
    ap=argparse.ArgumentParser();ap.add_argument('--apply',action='store_true');a=ap.parse_args()
    if os.geteuid()==0:raise SystemExit('OWNER_NONROOT_REQUIRED')
    os.chdir(git('rev-parse','--show-toplevel').decode().strip())
    if git('rev-parse','HEAD^{tree}')!=git('rev-parse',BASE+'^{tree}') or git('rev-parse','origin/master').decode().strip()!=BASE:
        raise SystemExit('EXACT_CANONICAL_BASE_REQUIRED')
    paths=tuple(dict.fromkeys(row[0] for row in REPLACEMENTS))
    before={p:pathlib.Path(p).read_bytes() for p in paths}
    for p in paths:
        f=pathlib.Path(p)
        if f.is_symlink() or not f.is_file() or before[p]!=git('show',BASE+':'+p) or git('status','--porcelain','--',p):
            raise SystemExit('TARGET_DRIFT:'+p)
    after={p:b.decode() for p,b in before.items()}
    for p,old,new in REPLACEMENTS:
        if after[p].count(old)!=1:raise SystemExit('ANCHOR_DRIFT:'+p)
        after[p]=after[p].replace(old,new,1)
    after={p:v.encode() for p,v in after.items()}
    for p,b in after.items():compile(b,p,'exec')
    if not a.apply:
        print('NATIVE_CANONICAL_SOURCE_REVIEW_PASS');return
    changed=[]
    try:
        for p,b in after.items():
            if pathlib.Path(p).read_bytes()!=before[p]:raise RuntimeError('TARGET_RACE:'+p)
            pathlib.Path(p).write_bytes(b);changed.append(p)
        for t in ('tool/browsing-pair-canonical-derive-regression.py','tool/browsing-pair-activation-admission-regression.py','tool/m8-managed-activation-regression.py'):
            subprocess.run((sys.executable,'-I','-B',t),check=True)
        subprocess.run(('git','diff','--check','--',*paths),check=True)
    except BaseException:
        for p in reversed(changed):
            if pathlib.Path(p).read_bytes()==after[p]:pathlib.Path(p).write_bytes(before[p])
            else:print('MANUAL_REVIEW_TARGET_RACE:'+p,file=sys.stderr)
        raise
    subprocess.run(('git','diff','--stat','--',*paths),check=True)
    print('NATIVE_CANONICAL_SOURCE_REGRESSION_PASS')
    print('SOURCE_ONLY: successor rollback, replay rollover and owner handoff not yet integrated; do not deploy.')
if __name__=='__main__':main()
