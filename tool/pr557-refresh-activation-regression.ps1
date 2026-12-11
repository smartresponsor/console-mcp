$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr557-refresh-activation-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR557_REFRESH_ACTIVATION_REGRESSION_FAILED' }
Write-Output 'PR557_REFRESH_ACTIVATION_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr557-refresh-activation-admin.py tool/pr557-refresh-activation-regression.py tool/pr557-refresh-activation-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'PR557_HASH_FAILED' }
