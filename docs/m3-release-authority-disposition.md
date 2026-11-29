# M3 release authority reconciliation

The broker uses independently authorized release phases, with exact accepted policy snapshot revalidation under the worker lock before dispatch. Changing phase authorization is not a transaction-wide lease renewal. Deployment binding and prior phase evidence remain mandatory. The premerge operator has a separate exact authorization and cleanup contract.

Post-dispatch authorization evidence is sampled separately from controller and paired terminal journal outcomes. Same-owner expiry extension is observed only when every other policy field is unchanged; it is not evidence of uninterrupted authority. Unverified nonterminal outcomes with drift require review. No automatic replay is authorized.

Historical PR294 root-only runner, service and provisioning utility remain preserved in their historical commits; they are not current M3 installation or admission instructions. Before privileged acceptance, require independently authorized disposable environment, exact signed source identity, verified root custody of every imported executable and dependency, ACL and ownership verification on actual filesystem, bounded isolated execution, zero skipped required tests, no production paths, and independently verified receipts. No root receipt is claimed by unprivileged fixtures.

Crash recovery fixture uses real journal publication and SIGKILL in a disposable child, checks idempotent recovery, preserves terminal paired evidence, and proves phase mismatch blocks replay of a recovered transaction. This does not establish host power-loss durability, controller descendant termination or actual service restart recovery.
