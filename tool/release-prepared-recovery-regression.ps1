$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'release-prepared-recovery-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'RELEASE_PREPARED_RECOVERY_REGRESSION_FAILED' }
Write-Output 'RELEASE_PREPARED_RECOVERY_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum ops/ubuntu/deployment/release-policy-cas.py ops/ubuntu/deployment/release-owner-provision.py tool/release-prepared-recovery-regression.py tool/release-prepared-recovery-regression.ps1 tool/pr555-recovery-admin.py
if ($LASTEXITCODE -ne 0) { throw 'PR555_REVIEW_HASH_FAILED' }
