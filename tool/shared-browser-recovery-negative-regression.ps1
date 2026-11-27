$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'shared-browser-recovery-negative-regression.mjs')
exit $LASTEXITCODE
