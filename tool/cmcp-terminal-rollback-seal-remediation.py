#!/usr/bin/env python3
"""Review/apply a narrowly scoped Console MCP sealing fix; never run as root.
Default: emit unified diff. --apply: apply only 4 clean tracked files and run
local regression; restore only this script's exact changes on test failure.
"""
import argparse, difflib, hashlib, os, subprocess, sys
from pathlib import Path

BASE_SHA = '066a10987c506289040ca26ec2f16a63ad429d58'
OLD_PIN = 'e74f929ac068aaa2a0e4530760bdf1f7493b7a38a9e7b86a9be5087af91000d4'
D = 'ops/ubuntu/deployment/'
P = D+'premerge-provision.py'
S = D+'browsing-pair-seal.py'
O = D+'browsing-offline-build.py'
T = 'tool/browsing-pair-seal-regression.py'
PATHS = (P,S,O,T)

NEW_PROOF = '''def terminal_rollback_seal_route(selected,loaded,seal_lock):
    # This narrow route is not available to admission, retirement or activation.
    bridge=selected.get('guardedRollback')
    return seal_lock is not None and type(bridge) is dict and bridge.get('sourceSHA')==loaded

def historical_seal_admission(authority,ticket,basis,record):
    """Verify the original issuance, not a new lease or a recovery intent."""
    doc=authority['decode'](ticket)
    authority['verify_basis'](doc,basis)
    at=record.get('admittedAt') if type(record) is dict else None
    if (type(record) is not dict or type(record.get('schemaVersion')) is not int
            or not authority['finite'](at) or not doc['issuedAt']<=at<doc['expiresAt']
            or record!=authority['durable_record'](ticket,doc,at)):
        raise RuntimeError('PROVISION_TERMINAL_ADMISSION_DRIFT')
    return digest(ticket)

def terminal_seal_runtime_pin(pid,proc_identity):
    value=dict(direction='rollback',consolePid=pid,consoleIdentity=list(proc_identity))
    return digest(json.dumps(value,sort_keys=True,separators=(',',':')).encode())

def guarded_terminal_rollback_seal(selected,registry_raw,loaded,pid,controller,identity,lock):
    """Evidence-only continuity for sealing with the existing deployment lock.

    Keep the original registry, journal, and owner tickets. Never create a
    pending transaction, bind activation, dispatch recovery, or write state.
    The sealer already owns broker.lock and lock in that order.
    """
    def need(ok,reason):
        if not ok:raise RuntimeError('PROVISION_TERMINAL_'+reason)
    need(os.getuid()==os.geteuid()==0 and selected.get('schemaVersion')==2,'ROOT_SCHEMA')
    need(type(controller) is dict and controller.get('phase')==controller.get('decision')=='rolled_back'
         and controller.get('direction')=='rollback' and controller.get('intent') is None,'JOURNAL')
    hashes=selected.get('operatorHashes')
    need(type(hashes) is dict,'OPERATORS')
    # The existing RootSession contract requires checking the exact literal
    # preparation inventory before executing any dependent installed module.
    def pinned(name):
        value=raw(BASE/name,1024*1024)
        need(type(hashes.get(name)) is str and digest(value)==hashes[name],'OPERATOR_PIN:'+name)
        return value
    def module(name,content):
        ns={'__name__':'terminal_seal_observer','__file__':str(BASE/name)}
        exec(compile(content,str(BASE/name),'exec'),ns)
        return ns
    root_name='browsing-pair-root-session.py'
    root=module(root_name,pinned(root_name))
    names=root['declared_operator_scope'](pinned('prepare.py'),hashes)
    for name in names:pinned(name)
    cut=module('browsing-pair-cutover.py',pinned('browsing-pair-cutover.py'))
    deploy=module('deploy.py',pinned('deploy.py'))
    authority=module('browsing-pair-activation-admission.py',pinned('browsing-pair-activation-admission.py'))
    fixed=module('browsing-pair-fixed-host.py',pinned('browsing-pair-fixed-host.py'))
    fence=module('browsing-pair-release-fence.py',pinned('browsing-pair-release-fence.py'))
    service=module('browsing-pair-host-service.py',pinned('browsing-pair-host-service.py'))
    session=root['RootSession'](lock,selected,deploy)
    try:
        # bind_transaction with recover=True only reads and validates the exact
        # journal, including terminal state. No admit_recovery/bind_activation.
        state=session.bind_transaction(cut['validate'],recover=True)
        need(state==controller and session.registry_raw==registry_raw,'STATE_DRIFT')
        b=cut['binding'](selected);g=b['checkpoint'].rsplit('-',1)[-1]
        bridge=b.get('guardedRollback');m=b.get('maintenanceBootstrap')
        need(type(bridge) is dict and type(m) is dict and bridge['sourceSHA']==loaded
             and m['bootId']==identity['bootId'],'BRIDGE_IDENTITY')
        ticket,basis,pins=authority['read_basis'](session,b,journal=state)
        admission=historical_seal_admission(authority,ticket,basis,state['activationAdmission'])
        need(fence['require_retired'](service['empty']) is True,'VALIDATION_UNITS')
        host=fixed['factory'](session,b,cut,deploy)
        need(host.verify_recovery_identity(b) is True and host.verify_maintenance_authority(b) is True,'OWNER_CHECKPOINT')
        switch=host.ops.switch
        live=host.m['live'];show=fixed['fixed_show'];wp=fixed['WORKER'];cp=int(pid)
        need(switch.verify_console('rollback')==cp,'LIVE_BRIDGE')
        process=live['proc_identity'](cp)
        need(process[0]==identity['startTicks'],'PROCESS_START')
        evidence=state['resumeProgress']['evidence']
        need(terminal_seal_runtime_pin(cp,process)==evidence['runtimeIdentitySha256'],'RUNTIME_PIN')
        need(show(wp,'ActiveState')=='inactive' and show(wp,'MainPID')=='0' and show(wp,'Job')=='','PAIR_WORKER_ACTIVE')
        need(host.verify_replay_hold(g,b) is True,'REPLAY_HOLD')
        static=host.exposure_static_pins(b,g,state,evidence['coldFenceSha256'])
        need(static=={k:v for k,v in evidence.items() if k!='runtimeIdentitySha256'},'EXPOSURE_EVIDENCE')
        # Actual post-rollback boundaries: no maintenance ingress marker or
        # maintenance TCP table. The deny-only replay hold remains installed.
        ingress=host.files.m['ingress'];fd=ingress['open_production_parent']()
        try:need(ingress['read'](fd,0) is None,'UNIX_INGRESS_CLOSED')
        finally:os.close(fd)
        tcp=host.m['tcp'];boot,net,hostnet=tcp['identity']()
        need(boot==identity['bootId'] and net==hostnet,'NETWORK_NAMESPACE')
        tables=json.loads(tcp['invoke'](['-j','list','tables']))
        need(not any(x.get('table',{}).get('name','').startswith('cmcp_maintenance_') for x in tables['nftables']),'TCP_FENCE_PRESENT')
        for name,pin in pins.items():session.pin_member(name,pin)
        for name in names:pinned(name)
        need(fence['require_retired'](service['empty']) is True and host.verify_replay_hold(g,b) is True
             and live['proc_identity'](cp)==process and live['listener_pid'](3334)==cp
             and session.read()==state and session.guard() is True,'POST_DRIFT')
        return dict(checkpoint=b['checkpoint'],bridgeSHA=loaded,manifestSha256=bridge['manifestSha256'],
                    activationAdmissionSha256=admission,bindingSha256=state['bindingSha256'],
                    runtimeIdentitySha256=evidence['runtimeIdentitySha256'],
                    replayHoldSha256=evidence['replayHoldSha256'],sealingOnly=True,activationEligible=False)
    finally:session.close()

def seal_snapshot(deployment_lock):
    # Deliberately not a replacement for general snapshot()/retirement_observation().
    return _snapshot(require_admissible=True,seal_lock=deployment_lock)

'''

NEW_TESTS = '''class TerminalRollbackSealTest(unittest.TestCase):
    def setUp(self):
        self.p=runpy.run_path(str(D/'premerge-provision.py'))
        self.a=runpy.run_path(str(D/'browsing-pair-activation-admission.py'))
        self.bridge='b'*40
        self.selected={'guardedRollback':{'sourceSHA':self.bridge}}
    def test_terminal_route_requires_explicit_seal_lock_and_bridge(self):
        route=self.p['terminal_rollback_seal_route'];lock=object()
        self.assertTrue(route(self.selected,self.bridge,lock))
        self.assertFalse(route(self.selected,self.bridge,None))
        self.assertFalse(route(self.selected,'a'*40,lock))
        self.assertFalse(route({},self.bridge,lock))
    def test_general_snapshot_not_replaced(self):
        from unittest.mock import patch
        lock=object();scope=self.p['seal_snapshot'].__globals__
        with patch.dict(scope,{'_snapshot':__import__('unittest.mock',fromlist=['Mock']).Mock(return_value='fixture')}):
            self.assertEqual(self.p['snapshot'](),'fixture')
            scope['_snapshot'].assert_called_once_with(require_admissible=True)
            scope['_snapshot'].reset_mock()
            self.assertEqual(self.p['seal_snapshot'](lock),'fixture')
            scope['_snapshot'].assert_called_once_with(require_admissible=True,seal_lock=lock)
    def ticket(self):
        a=self.a
        doc={k:'a'*64 for k in a['PINS']}
        doc.update({k:'b'*40 for k in ('candidate','signedConsoleSHA','canonicalSHA','browsingSHA','signedBrowsingSHA','browsingCanonicalSHA')})
        doc.update(schemaVersion=1,kind='owner-paired-activation-admission',checkpoint='20261205T180532Z-'+'a'*32,issuedAt=10,expiresAt=20)
        raw=json.dumps(doc,sort_keys=True,separators=(',',':')).encode()
        basis={k:doc[k] for k in a['STATIC']}
        return raw,basis,a['durable_record'](raw,doc,15)
    def test_historical_lease_is_not_new_activation(self):
        raw,basis,record=self.ticket()
        self.assertEqual(self.p['historical_seal_admission'](self.a,raw,basis,record),H(raw))
        with self.assertRaisesRegex(ValueError,'ADMISSION_NOT_CURRENT'):
            self.a['forward'](raw,basis,None,21)
    def test_historical_record_pin_and_time_fail_closed(self):
        raw,basis,record=self.ticket();check=self.p['historical_seal_admission']
        for field,value in (('admissionSha256','0'*64),('registrySha256','0'*64),('admittedAt',20),('candidate','c'*40)):
            with self.subTest(field=field),self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_ADMISSION_DRIFT'):
                check(self.a,raw,basis,dict(record,**{field:value}))
        with self.assertRaisesRegex(ValueError,'ADMISSION_BASIS_DRIFT'):
            check(self.a,raw,dict(basis,registrySha256='0'*64),record)
    def test_runtime_pin_binds_pid_namespace_start_and_cgroup(self):
        pin=self.p['terminal_seal_runtime_pin'];identity=('123','mnt:[42]','0::/system.slice/console-mcp.service\\n')
        expected=H(json.dumps(dict(direction='rollback',consolePid=830149,consoleIdentity=list(identity)),sort_keys=True,separators=(',',':')).encode())
        self.assertEqual(pin(830149,identity),expected)
        self.assertNotEqual(pin(830150,identity),expected)
        self.assertNotEqual(pin(830149,('124',*identity[1:])),expected)
        self.assertNotEqual(pin(830149,(identity[0],'mnt:[43]',identity[2])),expected)
    def test_pending_journal_rejected_before_operator_execution(self):
        from unittest.mock import Mock,patch
        fn=self.p['guarded_terminal_rollback_seal'];scope=fn.__globals__
        reader=Mock(side_effect=AssertionError('must not read operators'))
        with patch.dict(scope,{'raw':reader}),patch.object(scope['os'],'getuid',return_value=0),patch.object(scope['os'],'geteuid',return_value=0):
            for journal in ({'phase':'pending','direction':'rollback','decision':None,'intent':'resume_ingress'}, {'phase':'rolled_back','direction':'rollback','decision':'rolled_back','intent':'resume_ingress'}, {'phase':'committed','direction':'forward','decision':'committed','intent':None}):
                with self.subTest(journal=journal),self.assertRaisesRegex(RuntimeError,'PROVISION_TERMINAL_JOURNAL'):
                    fn({'schemaVersion':2},b'{}',self.bridge,'7',journal,{},object())
        reader.assert_not_called()
    def test_terminal_route_cannot_fall_back_to_old_pid(self):
        from unittest.mock import Mock,patch
        scope=self.p['_snapshot'].__globals__
        selected={'candidate':'a'*40,'guardedRollback':{'sourceSHA':self.bridge}}
        controller={'phase':'pending'}
        values={'registry.json':json.dumps(selected).encode(),'transaction.json':json.dumps(controller).encode()}
        runtime='MainPID=7\\nActiveState=active\\nBindReadOnlyPaths=/opt/console-mcp-deploy/releases/'+self.bridge+'/dist:/home/alex/smartresponse/mcp/console-mcp/dist:rbind\\n'
        strict=Mock(side_effect=RuntimeError('STRICT_PATH'))
        terminal=Mock(side_effect=RuntimeError('TERMINAL_PATH'))
        with patch.dict(scope,{'raw':lambda p,*a:values[p.name],'process_identity':lambda p:{'pid':p},'guarded_validated_incumbent':strict,'guarded_terminal_rollback_seal':terminal}),patch.object(scope['subprocess'],'check_output',return_value=runtime):
            with self.assertRaisesRegex(RuntimeError,'TERMINAL_PATH'):
                self.p['seal_snapshot'](object())
            strict.assert_not_called();terminal.assert_called_once()
            with self.assertRaisesRegex(RuntimeError,'STRICT_PATH'):
                self.p['snapshot']()
            strict.assert_called_once()

'''

def sha(raw): return hashlib.sha256(raw).hexdigest()
def run(*args,**kw): return subprocess.run(args,check=True,**kw)
def git(*args): return subprocess.check_output(('git',*args)).decode().strip()
def replace_once(text, old, new):
    if text.count(old)!=1: raise RuntimeError('EXACT_ANCHOR_MISMATCH: '+old[:100])
    return text.replace(old,new,1)

def transform(before):
    if sha(before[P])!=OLD_PIN: raise RuntimeError('PROVISION_BASE_PIN_MISMATCH')
    a={p:v.decode() for p,v in before.items()}
    v=a[P]
    v=replace_once(v,'def snapshot():\n',NEW_PROOF+'def snapshot():\n')
    v=replace_once(v,'def _snapshot(*,require_admissible):','def _snapshot(*,require_admissible,seal_lock=None):')
    v=replace_once(v,'    failed=None;validated=None\n','    failed=None;validated=None;terminal=None\n')
    v=replace_once(v,"        validated=guarded_validated_incumbent(selected,r,loaded[0],fields['MainPID'],controller,identity)\n        if validated is None:failed=failed_validation_incumbent(selected,loaded[0],fields['MainPID'],controller)\n", "        if terminal_rollback_seal_route(selected,loaded[0],seal_lock):\n            terminal=guarded_terminal_rollback_seal(selected,r,loaded[0],fields['MainPID'],controller,identity,seal_lock)\n        else:\n            validated=guarded_validated_incumbent(selected,r,loaded[0],fields['MainPID'],controller,identity)\n            if validated is None:failed=failed_validation_incumbent(selected,loaded[0],fields['MainPID'],controller)\n")
    v=replace_once(v,'    if not require_admissible or validated is not None:\n',"    if terminal is not None:\n        result['terminalGuardedRollback']=terminal\n        if runtime()!=fields or process_identity(fields['MainPID'])!=identity or raw(BASE/'registry.json',1024*1024)!=r or journal_bytes()!=prior_journal:\n            raise RuntimeError('PROVISION_RUNTIME_RACE')\n    if not require_admissible or validated is not None or terminal is not None:\n")
    a[P]=v;new_pin=sha(v.encode())
    a[S]=replace_once(a[S],OLD_PIN,new_pin)
    if a[S].count("helper['snapshot']()")!=2: raise RuntimeError('SEAL_CALLSITE_DRIFT')
    a[S]=a[S].replace("helper['snapshot']()","helper['seal_snapshot'](deploy_lock)")
    a[O]=replace_once(a[O],OLD_PIN,new_pin)
    a[T]=replace_once(a[T],"if __name__=='__main__':unittest.main(verbosity=2)",NEW_TESTS+"if __name__=='__main__':unittest.main(verbosity=2)")
    after={p:v.encode() for p,v in a.items()}
    for p,v in after.items():compile(v,p,'exec')
    return after,new_pin

def main():
    ap=argparse.ArgumentParser(description=__doc__);ap.add_argument('--apply',action='store_true');args=ap.parse_args()
    if os.geteuid()==0: raise SystemExit('OWNER_NONROOT_REQUIRED')
    root=Path(git('rev-parse','--show-toplevel'));os.chdir(root)
    if git('rev-parse','origin/master')!=BASE_SHA or git('rev-parse','HEAD^{tree}')!=git('rev-parse',BASE_SHA+'^{tree}'):
        raise SystemExit('EXACT_CANONICAL_TREE_REQUIRED')
    before={}
    for p in PATHS:
        f=Path(p)
        if not f.is_file() or f.is_symlink():raise RuntimeError('TARGET_NOT_REGULAR: '+p)
        if git('status','--porcelain','--untracked-files=all','--',p):raise RuntimeError('TARGET_NOT_CLEAN: '+p)
        before[p]=f.read_bytes()
        if before[p]!=subprocess.check_output(('git','show',BASE_SHA+':'+p)):
            raise RuntimeError('TARGET_CANONICAL_BYTES_MISMATCH: '+p)
    after,pin=transform(before)
    if not args.apply:
        for p in PATHS:
            sys.stdout.writelines(difflib.unified_diff(before[p].decode().splitlines(True),after[p].decode().splitlines(True),fromfile='a/'+p,tofile='b/'+p))
        print('PROVISION_NEW_PIN='+pin,file=sys.stderr);return
    changed=[]
    try:
        for p in PATHS:
            f=Path(p)
            if f.read_bytes()!=before[p]:raise RuntimeError('CONCURRENT_TARGET_CHANGE: '+p)
            f.write_bytes(after[p]);changed.append(p)
        run(sys.executable,'-I','-B',T)
        run('git','diff','--check','--',*PATHS)
    except BaseException:
        for p in reversed(changed):
            f=Path(p)
            if f.read_bytes()==after[p]:f.write_bytes(before[p])
            else:print('MANUAL_REVIEW_CONCURRENT_CHANGE: '+p,file=sys.stderr)
        raise
    run('git','diff','--stat','--',*PATHS)
    print('PROVISION_NEW_PIN='+pin)
    print('TERMINAL_ROLLBACK_SEAL_SOURCE_PASS')
    print('No commit, push, privileged installation, activation or restart performed.')

if __name__=='__main__':main()
