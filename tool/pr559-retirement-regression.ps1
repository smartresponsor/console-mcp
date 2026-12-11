$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr559-retirement-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR559_RETIREMENT_REGRESSION_FAILED' }
Write-Output 'PR559_RETIREMENT_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr559-reconcile-check-retirement-admin.py tool/pr559-retirement-regression.py tool/pr559-retirement-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
