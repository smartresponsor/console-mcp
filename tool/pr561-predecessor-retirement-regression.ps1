$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr561-predecessor-retirement-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR561_PREDECESSOR_REGRESSION_FAILED' }
Write-Output 'PR561_PREDECESSOR_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr561-predecessor-retirement-preflight.py tool/pr561-predecessor-retirement-regression.py tool/pr561-predecessor-retirement-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
