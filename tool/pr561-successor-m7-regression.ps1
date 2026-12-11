$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr561-successor-m7-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR561_SUCCESSOR_M7_REGRESSION_FAILED' }
Write-Output 'PR561_SUCCESSOR_M7_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr561-successor-m7-admission.py tool/pr561-successor-m7-regression.py tool/pr561-successor-m7-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
