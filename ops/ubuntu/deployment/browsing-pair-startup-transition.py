"""Generation-bound Unix custody transfer, within the existing lifecycle.

The host must prove the cold TCP fence, root-producer exclusion, no old
accepted descriptors, exact target runtime and the durable journal. It may
not use this helper to authorize a deployment. No service launch here.
"""
def need(ok,msg):
    if not ok:raise RuntimeError(msg)
def transfer(journal,reg,validate,g,b,direction,fence,host):
    state=journal();validate(state,reg)
    need(state['binding']==b and b.get('maintenanceBootstrap') is not None and b['checkpoint'].endswith('-'+g),'STARTUP_TRANSFER_BINDING')
    need(direction in ('forward','rollback') and state['direction']==direction and state['phase']=='pending' and state['decision'] is None,'STARTUP_TRANSFER_DIRECTION')
    need(state['intent']==('restart_console' if direction=='forward' else 'restart_legacy'),'STARTUP_TRANSFER_INTENT')
    # Independent all-producer exclusion during legacy startup is not yet
    # admitted. The legacy runtime has no persistent Unix request guard.
    need(direction=='forward' or b.get('guardedRollback') is not None,'STARTUP_TRANSFER_LEGACY_NOT_ADMITTED')
    def authority(*args):
        return journal()==state and host.verify_recovery_identity(b) is True and host.verify_cold_tcp_fence(b,g) is True and host.verify_replay_hold(g,b) is True and host.verify_unix_startup_marker(b,g) is True and host.verify_no_old_unix_descriptors(b,g,direction) is True and host.verify_root_producer_exclusion(b,g) is True and (host.verify_candidate_unix_guard(b,g) is True if direction=='forward' else host.verify_guarded_rollback(b) is True and host.verify_guarded_rollback_unix_guard(b,g) is True)
    need(authority(),'STARTUP_TRANSFER_AUTHORITY')
    # DirectoryFence.restore is idempotent across exact intermediate states.
    # Caller retains cold TCP fence and marker; only candidate guard can
    # replace pathname custody once the exact legacy process is absent.
    need(fence.restore(authority) is True,'STARTUP_TRANSFER_RESTORE')
    need(authority(),'STARTUP_TRANSFER_POST_DRIFT')
    return True
