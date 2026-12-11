$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr559-validated-requalification-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR559_REQUALIFICATION_REGRESSION_FAILED' }
Write-Output 'PR559_REQUALIFICATION_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum ops/ubuntu/deployment/release-policy-cas.py tool/pr559-requalify-validated-admin.py tool/pr559-validated-requalification-regression.py tool/pr559-validated-requalification-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
