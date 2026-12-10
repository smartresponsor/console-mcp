"""Fixed host construction, read-only admission checks and existing adapters.

This source intentionally refuses preflight until independently verified
producer/namespace/no-replay authority is implemented. It is not an admitted
live host, and cannot be supplied by the caller as an arbitrary factory.
"""
import copy,hashlib,json,os,runpy,stat,subprocess
from pathlib import Path
UNIT='console-mcp.service';WORKER='browser-mcp-worker.service'
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def fixed_show(unit,key):
    need(unit in (UNIT,WORKER,'console-mcp-watchdog.service','console-mcp-watchdog.timer'),'FIXED_HOST_UNIT_SCOPE')
    need(key in ('LoadState','ActiveState','MainPID','Job','NeedDaemonReload','BindsTo','PartOf'),'FIXED_HOST_PROPERTY_SCOPE')
    p=subprocess.run(['/usr/bin/systemctl','show','--property='+key,'--value',unit],capture_output=True,text=True,timeout=5)
    need(p.returncode==0,'FIXED_HOST_SYSTEMD_QUERY')
    return p.stdout.strip()
class FixedHost:
    def __init__(self,session,b,cut,deploy):
        need(os.getuid()==os.geteuid()==0,'FIXED_HOST_ROOT')
        self.session=session;self.b=copy.deepcopy(b);self.cut=cut;self.deploy=deploy;self.g=b['checkpoint'].rsplit('-',1)[-1]
        h=session.reg['operatorHashes']
        # RootSession.dispatch has already verified the complete operator set.
        def load(n):
            return session_module()['load_operator'](n,h)
        self.m={k:load(n) for k,n in [('ops','browsing-pair-guarded-host-operations.py'),('tcp','browsing-pair-host-fence.py'),('unix','browsing-pair-legacy-unix-fence.py'),('startup','browsing-pair-startup-transition.py'),('boundaries','browsing-pair-root-boundaries.py'),('diagnostic','browsing-pair-diagnostic-host.py'),('live','browsing-pair-live-witness.py'),('runtime','browsing-pair-runtime.py'),('maintenance','browsing-pair-maintenance.py'),('independent','browsing-pair-independent-witness.py')]}
        self.m['session']=session_module()
        self.ops=self.m['ops']['GuardedOperations'](b,self.g,session.reg,session.read,session.write,cut['validate'],self,deploy,fixed_show)
        self.files=self.ops.files
        self.boundary=self.m['boundaries']['RootBoundaries'](session,b,cut,self,self.files,self.m)
    def same(self,b):
        need(b==self.b and self.session.guard() is True,'FIXED_HOST_BINDING')
    def verify_recovery_identity(self,b):
        self.same(b)
        need(Path('/proc/sys/kernel/random/boot_id').read_text().strip()==b['maintenanceBootstrap']['bootId'],'FIXED_HOST_BOOT')
        need(self.files.checkpoint_verify(b) is True,'FIXED_HOST_CHECKPOINT')
        return True
    def verify_generation(self,b):
        self.same(b);tree=self.ops.switch.console
        need(self.deploy['verify'](tree)['sourceCommit']==b['sourceSHA'] and self.deploy['check_pair_generation'](tree,self.session.reg)==b['pair'],'FIXED_HOST_RELEASE')
        return True
    def verify_preservation(self,b):
        self.same(b);self.deploy['preservation_admission'](self.ops.switch.console);return True
    def verify_rollback_checkpoint(self,b):
        self.same(b);return self.files.checkpoint_verify(b)
    def verify_maintenance_authority(self,b):
        self.same(b)
        m=b['maintenanceBootstrap'];p=b['guardedRollback']
        need(m['activationApprovalSha256']==p['admissionSha256'],'FIXED_HOST_APPROVAL_PIN')
        raw=self.session.pin_member('maintenance-admission-'+self.g+'.json',m['activationApprovalSha256'])
        record=self.m['session']['decode'](raw)
        expected={'schemaVersion':1,'kind':'owner-maintenance-admission','candidate':b['candidate'],'checkpoint':b['checkpoint'],'incumbent':b['rollback'],'bridge':p['sourceSHA'],'bridgeManifestSha256':p['manifestSha256'],'bootId':m['bootId'],'externalFencePlanSha256':m['externalFencePlanSha256'],'browserIdentitySha256':m['browserIdentitySha256'],'outstandingInventorySha256':m['outstandingInventorySha256'],'unknownOutcomePolicy':m['unknownOutcomePolicy']}
        if p['schemaVersion']==2:expected.update(schemaVersion=2,predecessor=p['predecessor'])
        need(type(record.get('schemaVersion')) is int and record==expected,'FIXED_HOST_APPROVAL_BINDING')
        need(self.session.guard() is True,'FIXED_HOST_APPROVAL_DRIFT')
        # This verifies an existing owner record, not independent replay or
        # exclusion. Production cutover remains disabled.
        return True
    def verify_maintenance_bootstrap_contract(self,b):
        self.same(b);s=self.session.read()
        need(s is None or s.get('phase') in ('committed','rolled_back'),'FIXED_HOST_PREFLIGHT_PENDING')
        need(self.verify_maintenance_authority(b) is True and self.verify_recovery_identity(b) is True,'FIXED_HOST_BOOTSTRAP_AUTHORITY')
        need(self.ops.switch.verify_incumbent()==b['maintenanceBootstrap']['incumbentPid'],'FIXED_HOST_BOOTSTRAP_INCUMBENT')
        need(self.browser_identity_sha256()==b['maintenanceBootstrap']['browserIdentitySha256'],'FIXED_HOST_BOOTSTRAP_BROWSER')
        self.outstanding_inventory(b)
        # Explicitly not a claim of handler drain or producer no-replay.
        need(self.session.read()==s,'FIXED_HOST_BOOTSTRAP_DRIFT')
        return True
    def verify_external_quiescence_contract(self,b):
        self.same(b);s=self.session.read()
        need(s is None or s.get('phase') in ('committed','rolled_back'),'FIXED_HOST_PREFLIGHT_PENDING')
        need(self.verify_maintenance_authority(b) is True,'FIXED_HOST_EXTERNAL_APPROVAL')
        # Native observation, not an assertion of future exclusion. Inspect
        # the exact Unix baseline and host network namespace without calling
        # any transaction-scoped authority or modifying firewall state.
        fd=os.open('/run',os.O_RDONLY|os.O_DIRECTORY|os.O_NOFOLLOW)
        try:need(self.m['unix']['capture'](fd)==self.boundary.baseline,'FIXED_HOST_EXTERNAL_UNIX_BASELINE')
        finally:os.close(fd)
        boot,ns,host=self.m['tcp']['identity']()
        need(boot==b['maintenanceBootstrap']['bootId'] and ns==host,'FIXED_HOST_EXTERNAL_NAMESPACE')
        tables=json.loads(self.m['tcp']['invoke'](['-j','list','tables']))
        need(not any(x.get('table',{}).get('name','').startswith('cmcp_maintenance_') for x in tables['nftables']),'FIXED_HOST_EXTERNAL_FOREIGN_FENCE')
        ingress=self.files.m['ingress'];fd=ingress['open_production_parent']()
        try:need(ingress['read'](fd,0) is None,'FIXED_HOST_EXTERNAL_FOREIGN_MARKER')
        finally:os.close(fd)
        a=self.ops.producers.preflight()
        # Independent legacy check services are not included in the bounded
        # producer stop set. Both must already be absent after validation.
        for u in ('console-mcp-candidate-check.service','console-mcp-rollback-check.service','console-mcp-repository-write.service','openai-looping-tunnel.service'):
            props=self.m['independent']['unit'](u)
            need(props['LoadState'] in ('loaded','not-found') and props['ActiveState']=='inactive' and props['MainPID'] in ('','0') and not props['ControlGroup'],'FIXED_HOST_EXTERNAL_UNADMITTED_PRODUCER:'+u)
        need(self.ops.producers.preflight()==a and self.session.read()==s,'FIXED_HOST_EXTERNAL_PREFLIGHT_DRIFT')
        return True
    def verify_guarded_rollback_admission(self,p,tree):
        self.same(self.b)
        need(p==self.b['guardedRollback'] and tree==self.ops.switch.bridge and tree.name==p['sourceSHA'],'FIXED_HOST_BRIDGE_APPROVAL_SCOPE')
        need(self.verify_maintenance_authority(self.b) is True,'FIXED_HOST_BRIDGE_APPROVAL')
        return True
    def read_journal(self):return self.session.read()
    def close_ingress(self,g):return self.boundary.close(g)
    def verify_cold_tcp_fence(self,b,g):return self.boundary.verify_cold_tcp_fence(b,g)
    def verify_maintenance_unix_custody(self,b,g):return self.boundary.verify_maintenance_unix_custody(b,g)
    def verify_unix_startup_marker(self,b,g):return self.boundary.marker(b,g)
    def verify_replay_hold(self,g,b):return self.boundary.replay(g,b)
    def prepare_candidate_unix_startup(self,b,g):return self.boundary.transfer(b,g,'forward')
    def prepare_guarded_rollback_startup(self,b,g):return self.boundary.transfer(b,g,'rollback')
    def publish_pair(self,b,g,install):
        if b['plan'].get('schemaVersion')==2:
            need(self.assert_excluded(g,b) is True and self.ops.switch.absent(WORKER) is True
                 and self.ops.switch.verify_legacy_absent() is True,'FIXED_HOST_RETAINED_RUNTIME_ABSENCE')
            with self.files.retained_lease_exclusion(b,g):
                need(self.files.publish_pair(b,g,install) is True,'FIXED_HOST_PAIR_PUBLICATION')
                return self.files.lease_custody(b,g,install)
        need(self.files.publish_pair(b,g,install) is True,'FIXED_HOST_PAIR_PUBLICATION')
        return self.files.lease_custody(b,g,install)
    def quiesce_guarded_producers(self,g,b):return self.ops.quiesce_guarded_producers(g,b)
    def verify_guarded_pair_publication_for_recovery(self,b,g):return self.ops.verify_guarded_pair_publication_for_recovery(b,g)
    def verify_guarded_rollback(self,b):return self.ops.verify_guarded_rollback(b)
    def verify_guarded_rollback_unix_guard(self,b,g):return self.ops.verify_guarded_rollback_unix_guard(b,g)
    def start_drained_worker(self,b,g):return self.ops.start_drained_worker(b,g)
    def switch_console(self,b,g,forward):return self.ops.switch_console(b,g,forward)
    def start_guarded_rollback(self,b,g):return self.ops.start_guarded_rollback(b,g)
    def verify_guarded_rollback_runtime(self,b,g):return self.ops.verify_guarded_rollback_runtime(b,g)
    def resume_maintenance_ingress(self,b,g):return self.ops.resume_maintenance_ingress(b,g)
    def release_external_producers(self,b,g):return self.ops.release_external_producers(b,g)
    def release_resume_boundary(self,b,g,step,e,p):return self.boundary.release(b,g,step,e,p)
    def verify_paired_runtime(self,b,g):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read()
        need(s['binding']==b and s['phase']=='pending' and s['direction']=='forward' and s['intent'] in ('verify_pair','resume_ingress'),'FIXED_HOST_PAIR_INTENT')
        switch=self.ops.switch
        tree,manifest=switch.target('forward')
        witness=self.m['diagnostic']['DiagnosticWitness'](b,g,self.session.read,self.session.reg,self.cut['validate'],self,tree,manifest,fixed_show)
        result=self.m['live']['maintenance_witness'](tree,switch.browsing,b['pair'],self.m['runtime'],fixed_show,g,witness)
        need(result['status']=='PAIR_EFFECTIVE_RUNTIME_PASS' and result['activationEligible'] is False and result['ingress']['drained'] is True and result['worker']['drained'] is True,'FIXED_HOST_PAIR_WITNESS')
        need(self.session.read()==s,'FIXED_HOST_PAIR_DRIFT')
        return True
    def runtime_identity(self,b,g,direction):
        # No TCP/Unix request and no requirement that handlers stay drained
        # once ingress is open. Verify actual effective sealed module identities.
        self.same(b);need(g==self.g and direction in ('forward','rollback'),'FIXED_HOST_GENERATION')
        s=self.session.read()
        need(s['binding']==b and s['phase']=='pending' and s['direction']==direction,'FIXED_HOST_SELECTED_DIRECTION')
        switch=self.ops.switch;live=self.m['live']
        cp=switch.verify_console(direction)
        before=live['proc_identity'](cp)
        identity={'direction':direction,'consolePid':cp,'consoleIdentity':list(before)}
        if direction=='forward':
            wp=switch.verify_worker()
            wi=live['proc_identity'](wp)
            c=live['proc_snapshot'](cp,switch.console,switch.browsing)
            w=live['proc_snapshot'](wp,switch.console,switch.browsing,True,worker_source=b['pair'].get('workerSource','browsing'))
            result=self.m['runtime']['verify_effective'](switch.console,switch.browsing,b['pair'],c,w)
            need(result['status']=='PAIR_EFFECTIVE_RUNTIME_PASS' and result['consolePid']==cp and result['workerPid']==wp,'FIXED_HOST_EFFECTIVE_RUNTIME')
            need(live['proc_identity'](wp)==wi and switch.verify_worker()==wp,'FIXED_HOST_WORKER_DRIFT')
            identity.update(workerPid=wp,workerIdentity=list(wi),leaseIdentity=result['leaseIdentity'])
        else:
            need(fixed_show(WORKER,'ActiveState')=='inactive' and fixed_show(WORKER,'MainPID')=='0' and fixed_show(WORKER,'Job')=='','FIXED_HOST_ROLLBACK_WORKER')
        need(live['proc_identity'](cp)==before and switch.verify_console(direction)==cp and self.session.read()==s,'FIXED_HOST_SELECTED_DRIFT')
        return hashlib.sha256(json.dumps(identity,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    def verify_decided_runtime_identity(self,b,g,direction):
        s=self.session.read()
        need(s['decision']==('committed' if direction=='forward' else 'rolled_back') and s['intent']=='resume_ingress','FIXED_HOST_DECISION')
        p=s.get('resumeProgress')
        need(p is not None and self.runtime_identity(b,g,direction)==p['evidence']['runtimeIdentitySha256'],'FIXED_HOST_RUNTIME_PIN_DRIFT')
        return True
    def verify_resume_identity(self,b,g,e):
        s=self.session.read();direction=s['direction']
        need(s['decision']==('committed' if direction=='forward' else 'rolled_back') and s['intent']=='resume_ingress','FIXED_HOST_DECISION')
        need(self.runtime_identity(b,g,direction)==e['runtimeIdentitySha256'] and self.verify_replay_hold(g,b) is True and self.session.read()==s,'FIXED_HOST_RESUME_IDENTITY')
        return True
    def reload_units(self):
        s=self.session.read()
        need(s['binding']==self.b and s['phase']=='pending' and s['decision'] is None and (s['direction'],s['intent']) in (('forward','install_pair'),('rollback','restore_config')),'FIXED_HOST_RELOAD_INTENT')
        need(self.assert_excluded(self.g,self.b) is True,'FIXED_HOST_RELOAD_EXCLUSION')
        self.deploy['ctl']('daemon-reload')
        need(self.session.read()==s and self.assert_excluded(self.g,self.b) is True,'FIXED_HOST_RELOAD_DRIFT')
        return True
    def verify_legacy_absent(self,b):
        self.same(b);return self.ops.switch.verify_legacy_absent()
    def stop_exact_legacy_if_present(self,b):
        self.same(b);return self.ops.switch.stop_legacy()
    def publish_replay_hold(self,g,b):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        return self.files.publish_replay(g,b)
    def drain_worker_if_present(self,b,g):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read()
        need(s['binding']==b and s['direction']=='rollback' and s['phase']=='pending' and s['intent']=='drain_worker' and s['decision'] is None,'FIXED_HOST_DRAIN_INTENT')
        need(self.assert_excluded(g,b) is True,'FIXED_HOST_DRAIN_EXCLUSION')
        switch=self.ops.switch
        if fixed_show(WORKER,'ActiveState')=='inactive':return switch.absent(WORKER)
        pid=switch.verify_worker();tree,manifest=switch.target('forward')
        w=self.m['diagnostic']['DiagnosticWitness'](b,g,self.session.read,self.session.reg,self.cut['validate'],self,tree,manifest,fixed_show)
        result=w.probe('worker',pid)
        need(result['drained'] is True and result['activeCount']==0 and switch.verify_worker()==pid and self.session.read()==s,'FIXED_HOST_DRAIN_POST')
        return True
    def stop_exact_worker(self,b,g):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        return self.ops.switch.stop_worker()
    def restore_checkpoint(self,b,g):
        # Pair publication is already removed. Preserve the checkpoint and
        # reject all unrelated configuration changes. RuntimeSwitch alone
        # selects the admitted rollback override under restart_legacy intent.
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read()
        need(s['binding']==b and s['phase']=='pending' and s['direction']=='rollback' and s['intent']=='restore_config' and s['decision'] is None,'FIXED_HOST_RESTORE_INTENT')
        need(self.assert_excluded(g,b) is True and self.files.verify_publication(b,g,False) is True and self.files.checkpoint_config(b,False) is True and self.session.read()==s,'FIXED_HOST_RESTORE_CONFIGURATION')
        return True
    def producer_outcome_record(self,b,g,s,pins):
        self.same(b);need(g==self.g and s['binding']==b,'FIXED_HOST_OUTCOME_BINDING')
        m=self.ops.producers
        need(set(pins)==set(m.m['UNITS']),'FIXED_HOST_OUTCOME_UNIT_SET')
        # Record potential unknown outcomes, not an invented handler drain.
        return {'schemaVersion':1,'kind':'maintenance-producer-outcomes','generation':g,'bindingSha256':s['bindingSha256'],'bootId':b['maintenanceBootstrap']['bootId'],'outstandingInventorySha256':b['maintenanceBootstrap']['outstandingInventorySha256'],'pins':copy.deepcopy(pins),'dispositions':{u:'preserve_unknown' for u in sorted(pins)},'automaticReplayAllowed':False,'handlerDrainVerified':False}
    def capture_producer_outcomes(self,b,g,pins):
        s=self.session.read()
        need(s['phase']=='pending' and s['intent']=='quiesce' and s['decision'] is None and s.get('producerProgress') is None,'FIXED_HOST_OUTCOME_CAPTURE_INTENT')
        record=self.producer_outcome_record(b,g,s,pins)
        need(self.verify_producer_job_authority(b,g,'close') is True,'FIXED_HOST_OUTCOME_AUTHORITY')
        raw=(json.dumps(record,sort_keys=True,separators=(',',':'))+'\n').encode()
        pin=self.session.publish_producer_outcomes(g,raw)
        need(self.session.read()==s,'FIXED_HOST_OUTCOME_JOURNAL_DRIFT')
        return pin
    def verify_producer_outcomes_preserved(self,b,g,pin):
        s=self.session.read();self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        raw=self.session.pin_member('maintenance-producer-outcomes-'+g+'.json',pin)
        record=self.m['session']['decode'](raw)
        p=s.get('producerProgress');pins=p['pins'] if p is not None else record.get('pins',{})
        need(record==self.producer_outcome_record(b,g,s,pins) and (p is None or p['outcomeSha256']==pin) and self.session.read()==s,'FIXED_HOST_OUTCOME_DRIFT')
        return True
    def restart_policy(self,b):
        self.same(b)
        raw=self.session.pin_member('maintenance-plan-'+self.g+'.json',b['maintenanceBootstrap']['externalFencePlanSha256'])
        plan=self.m['session']['decode'](raw)
        expected={'schemaVersion':1,'kind':'bounded-maintenance-restart','administratorModel':'trusted_cooperative_admin','historicalEngineReplayAllowed':False,'externalDeliveryGuarantee':'not_proven','externalRetryRiskExplicitlyAccepted':True,'producerScope':sorted(self.ops.producers.m['UNITS']),'requireCompleteNativeExclusion':True}
        policy=plan.get('restartPolicy')
        need(type(policy) is dict and type(policy.get('schemaVersion')) is int and policy==expected,'FIXED_HOST_RESTART_POLICY_NOT_APPROVED')
        need(self.verify_maintenance_authority(b) is True,'FIXED_HOST_RESTART_AUTHORITY')
        return policy
    def verify_producer_restart_admission(self,b,g,u,pin):
        self.same(b);need(g==self.g and u in self.ops.producers.m['UNITS'],'FIXED_HOST_RESTART_SCOPE')
        self.restart_policy(b)
        s=self.session.read()
        need(s['phase']=='pending' and s['intent']=='resume_ingress' and s['decision']==('committed' if s['direction']=='forward' else 'rolled_back'),'FIXED_HOST_RESTART_DECISION')
        need(self.verify_producer_outcomes_preserved(b,g,pin) is True and self.verify_replay_hold(g,b) is True,'FIXED_HOST_RESTART_HOLD')
        need(self.session.read()==s,'FIXED_HOST_RESTART_DRIFT')
        return True
    def verify_producer_job_authority(self,b,g,phase):
        self.same(b);need(g==self.g and phase in ('close','open'),'FIXED_HOST_PRODUCER_PHASE')
        s=self.session.read()
        need(s['binding']==b and s['phase']=='pending','FIXED_HOST_PRODUCER_JOURNAL')
        if phase=='close':
            need(s['intent']=='quiesce' and s['decision'] is None,'FIXED_HOST_PRODUCER_CLOSE_INTENT')
            need(self.verify_cold_tcp_fence(b,g) is True and self.verify_maintenance_unix_custody(b,g) is True,'FIXED_HOST_PRODUCER_BOUNDARY')
        else:
            p=s.get('resumeProgress') or {}
            need(s['intent']=='resume_ingress' and s['decision']==('committed' if s['direction']=='forward' else 'rolled_back') and p.get('intent')=='external_producers' and p.get('completed')==['unix_ingress','tcp_fence'],'FIXED_HOST_PRODUCER_OPEN_INTENT')
            need(self.verify_resume_identity(b,g,p['evidence']) is True,'FIXED_HOST_PRODUCER_RUNTIME')
        need(self.verify_maintenance_authority(b) is True and self.session.read()==s,'FIXED_HOST_PRODUCER_AUTHORITY')
        return True
    def verify_candidate_unix_guard(self,b,g):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        tree,manifest=self.ops.switch.target('forward')
        self.ops.switch.selected_guard_pin(tree,manifest)
        # This is a sealed source identity check, not a running handler proof.
        return True
    def observe_resume_boundaries(self,b,g):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read()
        result=self.boundary.observe_kernel_boundaries(b,g)
        result['external_producers']=self.ops.producers.observe_resume(s)
        need(self.session.read()==s,'FIXED_HOST_RESUME_OBSERVE_DRIFT')
        return result
    def exposure_static_pins(self,b,g,s,cold):
        self.same(b);need(g==self.g and s['binding']==b,'FIXED_HOST_EXPOSURE_BINDING')
        p=s['producerProgress']
        need(self.verify_producer_outcomes_preserved(b,g,p['outcomeSha256']) is True and self.verify_replay_hold(g,b) is True,'FIXED_HOST_EXPOSURE_EVIDENCE')
        hold=self.files.m['replay']['expected'](g,s)
        basis={'generation':g,'bindingSha256':s['bindingSha256'],'outcomeSha256':p['outcomeSha256'],'producerPins':p['pins'],'coldFenceSha256':cold,'closedBoundaries':['unix_ingress','tcp_fence','external_producers']}
        return {'closedBoundarySha256':hashlib.sha256(json.dumps(basis,sort_keys=True,separators=(',',':')).encode()).hexdigest(),'replayHoldSha256':hashlib.sha256(hold).hexdigest(),'coldFenceSha256':cold}
    def capture_pre_exposure(self,b,g):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read();d=s['direction']
        need(s['intent']=='resume_ingress' and s['decision']==('committed' if d=='forward' else 'rolled_back') and s.get('resumeProgress') is None,'FIXED_HOST_PRE_EXPOSURE_INTENT')
        closed={'unix_ingress':'closed','tcp_fence':'closed','external_producers':'closed'}
        need(self.observe_resume_boundaries(b,g)==closed,'FIXED_HOST_PRE_EXPOSURE_BOUNDARY')
        need(self.verify_root_producer_exclusion(b,g) is True,'FIXED_HOST_PRE_EXPOSURE_EXCLUSION')
        need((self.verify_paired_runtime(b,g) if d=='forward' else self.verify_guarded_rollback_runtime(b,g)) is True,'FIXED_HOST_PRE_EXPOSURE_DRAIN')
        cold=self.boundary.tcp.snapshot();pins=self.exposure_static_pins(b,g,s,cold)
        pins['runtimeIdentitySha256']=self.runtime_identity(b,g,d)
        need(self.observe_resume_boundaries(b,g)==closed and self.session.read()==s,'FIXED_HOST_PRE_EXPOSURE_DRIFT')
        return pins
    def verify_pre_exposure(self,b,g,e):
        return self.capture_pre_exposure(b,g)==e
    def verify_resume_custody(self,b,g,e,p):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read()
        need(s['resumeProgress']==p and p['evidence']==e,'FIXED_HOST_RESUME_PROGRESS')
        pins=self.exposure_static_pins(b,g,s,e['coldFenceSha256'])
        need(all(e[k]==v for k,v in pins.items()),'FIXED_HOST_RESUME_STATIC_PIN')
        observed=self.observe_resume_boundaries(b,g)
        steps=['unix_ingress','tcp_fence','external_producers']
        before={x:'open' if x in p['completed'] else 'closed' for x in steps}
        allowed=[before]
        if p['intent'] is not None:
            allowed.append(dict(before,**{p['intent']:'open'}))
            if p['intent']=='external_producers':allowed.append(dict(before,external_producers='partial'))
        need(observed in allowed,'FIXED_HOST_RESUME_CUSTODY')
        # Independent custody must remain proven until producer release.
        if observed['external_producers']=='closed':
            need(self.verify_root_producer_exclusion(b,g) is True,'FIXED_HOST_RESUME_EXCLUSION')
        need(self.session.read()==s,'FIXED_HOST_RESUME_CUSTODY_DRIFT')
        return True
    def quiesce_legacy_maintenance(self,g,b):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read();need(s['direction']=='forward','FIXED_HOST_MAINTENANCE_DIRECTION')
        return self.m['maintenance']['quiesce'](self.session.fd,g,0,self.session.read,self.session.reg,self.cut['validate'],self,evidence=self.session)
    def quiesce_maintenance_recovery(self,g,b):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read();need(s['direction']=='rollback' and s['decision'] is None,'FIXED_HOST_MAINTENANCE_DIRECTION')
        return self.m['maintenance']['quiesce'](self.session.fd,g,0,self.session.read,self.session.reg,self.cut['validate'],self,evidence=self.session)
    def stop_recovery_console_if_present(self,b,g):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        return self.ops.switch.stop_recovery_console()
    def verify_worker_startup_exclusion(self,b):
        self.same(b);s=self.session.read();switch=self.ops.switch
        if s is None or s.get('binding')!=b or s.get('phase')!='pending':
            if b['plan'].get('schemaVersion')==2:
                base=b['plan']['baseline']
                return (self.files.verify_publication(b,self.g,False) is True
                        and self.m['runtime']['incumbent_lease'](base['consolePid'],base['leaseRootIdentity']) is True
                        and self.m['runtime']['unit_baseline'](fixed_show)=={k:base[k] for k in ('consolePid','workerState','watchdogState')})
            actual=self.m['runtime']['verify_plan'](b['plan'],switch.console,switch.browsing,b['pair'],fixed_show,os.path.lexists)
            return actual==b['plan']
        need(s['direction']=='forward' and s['intent']=='start_worker' and s['decision'] is None,'FIXED_HOST_WORKER_START_INTENT')
        need(self.assert_excluded(self.g,b) is True and self.files.verify_publication(b,self.g,True) is True,'FIXED_HOST_WORKER_START_EXCLUSION')
        need(self.files.verify_lease_root(b,self.g) is True,'FIXED_HOST_WORKER_LEASE_ROOT')
        need(switch.verify_worker()>0 if fixed_show(WORKER,'ActiveState')=='active' else switch.absent(WORKER),'FIXED_HOST_WORKER_STATE')
        need(self.session.read()==s,'FIXED_HOST_WORKER_START_DRIFT')
        return True
    def verify_recovery_readiness(self,b):
        self.same(b)
        # Owner explicitly approves bounded interruption and residual
        # external retry risk, not a false no-replay attestation. Resolve
        # this before the first transaction write. Actual native exclusion
        # is still checked after the close transition and before stopping
        # the incumbent. No policy is created by this method.
        self.restart_policy(b)
        # dispatch immediately invokes Lifecycle.preflight under the same
        # lock. Do not repeat queue, protected PID or producer inventory.
        # That preflight performs the actual target and baseline checks.
        return True
    def witness_plan(self,b):
        self.same(b)
        # Exact generation-bound root plan; prior observations are not an
        # approval. No default from ambient or historical process state.
        raw=self.session.pin_member('maintenance-plan-'+self.g+'.json',b['maintenanceBootstrap']['externalFencePlanSha256'])
        plan=self.m['session']['decode'](raw)
        w=plan.get('witnesses')
        need(type(w) is dict and set(w)=={'protected','oldUnixInodes','restoredExecutables'},'FIXED_HOST_WITNESS_PLAN_REQUIRED')
        return w
    def browser_identity_sha256(self):
        b=self.b;w=self.witness_plan(b);m=self.m['independent']
        actual=m['protected']()
        need(actual==w['protected'],'FIXED_HOST_PROTECTED_IDENTITY_DRIFT')
        # Kernel process/listener identity only; page-target preservation
        # remains separately required by independent admission.
        return m['digest'](actual)
    def outstanding_inventory(self,b):
        self.same(b);m=self.m['independent']
        a=m['outstanding']();z=m['outstanding']()
        need(a==z and m['digest'](a)==b['maintenanceBootstrap']['outstandingInventorySha256'],'FIXED_HOST_QUEUE_DRIFT')
        return a
    def verify_no_old_unix_descriptors(self,b,g,direction):
        self.same(b);need(g==self.g and direction in ('forward','rollback'),'FIXED_HOST_GENERATION')
        s=self.session.read();need(s['direction']==direction and s['intent']==('restart_console' if direction=='forward' else 'restart_legacy') and s['decision'] is None,'FIXED_HOST_DESCRIPTOR_INTENT')
        selected=None
        if fixed_show(UNIT,'ActiveState')=='active':selected=self.ops.switch.verify_console(direction)
        else:need(self.ops.switch.verify_legacy_absent() is True,'FIXED_HOST_OLD_RUNTIME')
        need(self.m['independent']['no_old_unix'](self.witness_plan(b)['oldUnixInodes'],selected) is True and self.session.read()==s,'FIXED_HOST_DESCRIPTOR_DRIFT')
        return True
    def verify_restored_producer_identity(self,b,g,u,props,pin):
        self.same(b);need(g==self.g and u in self.ops.producers.m['UNITS'],'FIXED_HOST_PRODUCER_SCOPE')
        s=self.session.read();w=self.witness_plan(b)
        need(set(w['restoredExecutables'])==set(self.ops.producers.m['UNITS'])-{'console-mcp-watchdog.service'},'FIXED_HOST_RESTORE_PLAN')
        need(self.m['independent']['restored'](u,props,pin,w['restoredExecutables'].get(u)) is True and self.session.read()==s,'FIXED_HOST_RESTORE_DRIFT')
        return True
    def assert_external_excluded(self,g,b):
        self.same(b);need(g==self.g,'FIXED_HOST_GENERATION')
        s=self.session.read()
        need(self.verify_cold_tcp_fence(b,g) is True and self.verify_unix_startup_marker(b,g) is True and self.boundary.verify_predecision_unix_exclusion(b,g) is True,'FIXED_HOST_EXTERNAL_BOUNDARY')
        need(self.browser_identity_sha256()==b['maintenanceBootstrap']['browserIdentitySha256'],'FIXED_HOST_BROWSER_DRIFT')
        need(self.verify_root_producer_exclusion(b,g) is True and self.session.read()==s,'FIXED_HOST_EXTERNAL_WITNESS')
        return True
    def verify_root_producer_exclusion(self,b,g):
        self.same(b)
        need(g==self.g,'FIXED_HOST_GENERATION')
        self.restart_policy(b);s=self.session.read()
        need(s['binding']==b and s['phase']=='pending','FIXED_HOST_EXCLUSION_SCOPE')
        need(self.ops.producers.verify_execution_hold(s) is True,'FIXED_HOST_PRODUCER_HOLD')
        # Check separate validation services, not just the managed set.
        extra=('console-mcp-candidate-check.service','console-mcp-rollback-check.service','console-mcp-repository-write.service','openai-looping-tunnel.service')
        for u in extra:
            q=self.m['independent']['unit'](u)
            need(q['ActiveState']=='inactive' and q['MainPID'] in ('','0') and not q['ControlGroup'],'FIXED_HOST_EXCLUSION_EXTRA:'+u)
        if s['decision'] is None:
            need(self.verify_cold_tcp_fence(b,g) is True and self.verify_unix_startup_marker(b,g) is True,'FIXED_HOST_EXCLUSION_BOUNDARY')
            selected=None
            if fixed_show(UNIT,'ActiveState')=='active':
                sw=self.ops.switch;m=b['maintenanceBootstrap'];pid=int(fixed_show(UNIT,'MainPID'))
                if pid==m['incumbentPid']:selected=sw.verify_incumbent()
                else:
                    # Recovery may have selected forward before rollback
                    # quiesce. Exact durable evidence determines direction.
                    prior=s.get('forwardEvidence') or {}
                    forward=s['direction']=='forward' or s['intent']=='quiesce' and ('restart_console' in prior.get('completed',[]) or prior.get('intent')=='restart_console')
                    selected=sw.verify_console('forward' if forward else 'rollback')
                need(selected==pid,'FIXED_HOST_EXCLUSION_SELECTED')
            else:need(fixed_show(UNIT,'ActiveState')=='inactive','FIXED_HOST_EXCLUSION_CONSOLE_STATE')
            phase='predecision'
        else:
            need(s['intent']=='resume_ingress','FIXED_HOST_EXCLUSION_RESUME')
            # After ingress release, ordinary requests are allowed. Only
            # the still-held producers are being attested here.
            selected=None;phase='resume-held'
        m=self.m['independent']
        need(m['bounded_exclusion'](selected,tuple(self.ops.producers.m['UNITS'])+extra,phase) is True,'FIXED_HOST_EXCLUSION_NATIVE')
        need(self.ops.producers.verify_execution_hold(s) is True and self.session.read()==s,'FIXED_HOST_EXCLUSION_DRIFT')
        return True
    def assert_excluded(self,g,b):
        # Single exclusion contract for all predecision lifecycle steps.
        # Root-producer proof is still required by assert_external_excluded.
        return self.assert_external_excluded(g,b)
def session_module():
    p=Path(__file__).with_name('browsing-pair-root-session.py')
    s=p.lstat();need(stat.S_ISREG(s.st_mode) and s.st_uid==0 and s.st_nlink==1 and not s.st_mode&0o022,'FIXED_HOST_OPERATOR')
    return runpy.run_path(str(p),run_name='fixed_host_session')
def factory(session,b,cut,deploy):
    # Fixed internal source. No untrusted callable or alternative entrypoint.
    return FixedHost(session,b,cut,deploy)
