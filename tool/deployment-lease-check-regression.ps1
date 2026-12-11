$ErrorActionPreference = 'Stop'
& /usr/bin/node --test (Join-Path $PSScriptRoot 'deployment-lease-check-regression.mjs')
if ($LASTEXITCODE -ne 0) { throw 'DEPLOYMENT_LEASE_CHECK_REGRESSION_FAILED' }
Write-Output 'DEPLOYMENT_LEASE_CHECK_REGRESSION_PASS (fixture only)'
& /usr/bin/sha256sum ops/ubuntu/deployment/lease-check.mjs tool/deployment-lease-check-regression.mjs tool/deployment-lease-check-regression.ps1
if ($LASTEXITCODE -ne 0) { throw 'HASH_FAILED' }
