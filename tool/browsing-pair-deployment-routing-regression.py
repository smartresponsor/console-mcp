"""Pure routing tests; never call systemctl, broker or real deployment."""
import ast,json,pathlib,runpy,tempfile,types
R=pathlib.Path(__file__).resolve().parent.parent;D=R/'ops/ubuntu/deployment'
def need(x,m):
    if not x:raise RuntimeError(m)
def deny(f,msg):
    try:f()
    except RuntimeError as e:need(str(e)==msg,'WRONG_DENIAL:'+str(e))
    else:raise RuntimeError('EXPECTED_DENIAL:'+msg)
def main():
    d=runpy.run_path(str(D/'deploy.py'));s=runpy.run_path(str(D/'browsing-pair-root-session.py'))
    need(d['PRESERVATION_CUTOVER_ENABLED'] is False,'ACTIVATION_FLAG')
    a=d['apply'];r=d['recover'];p=d['paired_transaction'];n=a.__globals__
    lock=object();calls=[]
    with tempfile.TemporaryDirectory(prefix='pair-route-') as td:
        t=pathlib.Path(td);new=t/'candidate';old=t/'rollback';new.mkdir();old.mkdir()
        reg={'candidate':'a'*40,'sourceSHA':'a'*40,'rollback':'b'*40,'browsingPair':{},'browsingRuntimePlan':{},'maintenanceBootstrap':{},'guardedRollback':{}}
        n.update(BASE=t,release=lambda reg,k:new if k=='candidate' else old,verify=lambda tree:{'sourceCommit':reg['sourceSHA']},pair_required=lambda tree:True)
        def forbidden(*a,**kw):raise RuntimeError('LEGACY_EFFECT_CALLED')
        n.update(atomic=forbidden,restart=forbidden,preservation_admission=forbidden,subprocess=types.SimpleNamespace(run=forbidden))
        deny(lambda:a(reg,lock=lock),'PAIRED_CUTOVER_NOT_ADMITTED')
        # A declared pin is only routing eligibility, never authority.
        reg['operatorHashes']={'browsing-pair-activation-admission.py':'f'*64}
        need(n['PRESERVATION_CUTOVER_ENABLED'] is False,'LEGACY_GATE_STAYS_DISABLED')
        deny(lambda:a(reg),'PAIRED_DEPLOYMENT_LOCK_REQUIRED')
        for k in ('browsingPair','browsingRuntimePlan','maintenanceBootstrap','guardedRollback'):
            q=dict(reg);del q[k];deny(lambda:a(q,lock=lock),'PAIRED_APPLY_REGISTRY_MISMATCH')
        n['pair_required']=lambda t:False
        deny(lambda:a(reg,lock=lock),'PAIRED_APPLY_REGISTRY_MISMATCH')
        n['pair_required']=lambda t:True
        def routed(g,q,*,recover=False):
            need(g is lock and q==reg,'ROUTING_IDENTITY');calls.append(recover);return 'FIXTURE'
        n['paired_transaction']=routed
        need(a(reg,lock=lock)=='FIXTURE' and calls==[False],'APPLY_ROUTE')
        tx=t/'transaction.json';tx.write_text(json.dumps({'kind':'browsing-pair-first-rollout','phase':'pending'}))
        need(r(reg,lock=lock)=='FIXTURE' and calls==[False,True],'RECOVER_ROUTE')
        n['paired_transaction']=p
        reg.pop('operatorHashes')
        deny(lambda:r(reg,lock=lock),'PAIRED_CUTOVER_NOT_ADMITTED')
        deny(lambda:r(reg),'PAIRED_DEPLOYMENT_LOCK_REQUIRED')
        deny(lambda:r(dict(reg,browsingPair=None),lock=lock),'PAIRED_RECOVERY_JOURNAL_MISMATCH')
        tx.write_text(json.dumps({'phase':'pending'}))
        deny(lambda:r(reg,lock=lock),'PAIRED_RECOVERY_JOURNAL_MISMATCH')
        deny(lambda:r(dict(reg,browsingPair=None),lock=lock),'PAIRED_RECOVERY_REGISTRY_MISMATCH')
        tx.write_text(json.dumps({'kind':'browsing-pair-first-rollout','phase':'committed'}))
        need(r(reg,lock=lock) is None,'TERMINAL_NOOP')
    raw=(D/'prepare.py').read_bytes();tree=ast.parse(raw)
    names=next(ast.literal_eval(x.value) for x in tree.body if isinstance(x,ast.Assign) and any(isinstance(t,ast.Name) and t.id=='OPERATORS' for t in x.targets))
    h={k:'0'*64 for k in names};scope=s['declared_operator_scope']
    need(scope(raw,h)==names and 'browsing-pair-seal.py' not in names and 'browsing-pair-activation-admission.py' in names,'EXACT_INSTALL_SCOPE')
    q=dict(h);q['browsing-pair-seal.py']='a'*64;deny(lambda:scope(raw,q),'ROOT_SESSION_OPERATOR_SET')
    q=dict(h);del q['browsing-pair-fixed-host.py'];deny(lambda:scope(raw,q),'ROOT_SESSION_OPERATOR_SET')
    q=dict(h);q['deploy.py']='bad';deny(lambda:scope(raw,q),'ROOT_SESSION_OPERATOR_SET')
    print('PAIR_DEPLOYMENT_ROUTING_REGRESSION_PASS')
if __name__=='__main__':main()
