param([string]$InfrastructureRoot)
$ErrorActionPreference = 'Stop'
& (Join-Path $PSScriptRoot 'console-tool-admission-projection.ps1') -Mode write -InfrastructureRoot $InfrastructureRoot
exit $LASTEXITCODE
