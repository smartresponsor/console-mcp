$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr561-metadata-retirement-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR561_METADATA_RETIREMENT_REGRESSION_FAILED' }
Write-Output 'PR561_METADATA_RETIREMENT_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr561-retire-prepared-metadata-admin.py tool/pr561-metadata-retirement-regression.py tool/pr561-metadata-retirement-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
