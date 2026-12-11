$ErrorActionPreference='Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'pr562-canonical-pair-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'PR562_CANONICAL_PAIR_REGRESSION_FAILED' }
Write-Output 'PR562_CANONICAL_PAIR_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum tool/pr562-canonical-pair-admin.py tool/pr562-canonical-pair-regression.py tool/pr562-canonical-pair-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
