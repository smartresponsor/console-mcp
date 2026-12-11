$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr560-retirement-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR560_RETIREMENT_REGRESSION_FAILED' }
Write-Output 'PR560_RETIREMENT_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr560-reconcile-rollback-retirement-admin.py tool/pr560-retirement-regression.py tool/pr560-retirement-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
