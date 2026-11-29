# Security CI and dependency ancestry

The current locked dependency graph supersedes the two historical dependency lockfiles; the nine previously reviewed package versions are newer and Zod remains major 4. No downgrade, update, network npm audit, or dependency byte attestation is implied by the lock comparison. Historical dependency tips also contain orchestration, migrations, PR mutation and other changes; both remain open for those contracts.

Preserve current strict non-shell command invocation, loopback-only HTTP auth exceptions, patch/PowerShell scope and narrow scanner ignore findings. Do not restore broader historical nosemgrep suppressions or unrelated temporary audio tooling. The existing fleet rollout tools are not executed or newly admitted.

Reusable workflow uses environment-bound event metadata, validates exact commit IDs and checkout identity, removes unconfigured pip cache, and does not persist checkout credentials. It retains changed-history and explicit full-history semantics. No caller workflow is added and no remote CI run is claimed. Semgrep registry rules remain a separate external dependency.

Local scan evidence, if any, is restricted to the exact staged source snapshot, without installed dependencies or live workspaces. Secret findings are summarized without disclosure. Full-history and live advisory verification are separate gates.

Owner-only CMCP regression batch is separately delivered for the predecessor f83dc747 bundle; no owner result is claimed by this successor. No root operation, signing, canonical publication or production change.
