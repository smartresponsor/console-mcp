$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr561-successor-admission-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR561_SUCCESSOR_ADMISSION_REGRESSION_FAILED' }
Write-Output 'PR561_SUCCESSOR_ADMISSION_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum ops/ubuntu/deployment/release-owner-provision.py tool/pr561-successor-admission-regression.py tool/pr561-successor-admission-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
