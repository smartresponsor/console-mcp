$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'failed-validation-owner-retirement-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'FAILED_VALIDATION_OWNER_RETIREMENT_REGRESSION_FAILED' }
Write-Output 'FAILED_VALIDATION_OWNER_RETIREMENT_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum ops/ubuntu/deployment/release-policy-cas.py tool/pr560-release-failed-owner-admin.py tool/failed-validation-owner-retirement-regression.py tool/failed-validation-owner-retirement-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
