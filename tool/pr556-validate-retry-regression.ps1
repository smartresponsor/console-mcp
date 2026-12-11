$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr556-validate-retry-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR556_VALIDATE_RETRY_REGRESSION_FAILED' }
Write-Output 'PR556_VALIDATE_RETRY_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr556-validate-retry-admin.py tool/pr556-validate-retry-regression.py tool/pr556-validate-retry-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'PR556_HASH_FAILED' }
