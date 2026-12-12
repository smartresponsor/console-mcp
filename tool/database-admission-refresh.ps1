param([string]$InfrastructureRoot)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if (-not [string]::IsNullOrWhiteSpace($InfrastructureRoot)) {
    $InfrastructureRoot = [System.IO.Path]::GetFullPath($InfrastructureRoot)
}
Push-Location $root
try {
    & (Join-Path $PSScriptRoot 'console-tool-admission-projection.ps1') -Mode write -InfrastructureRoot $InfrastructureRoot
    if ($LASTEXITCODE -ne 0) { throw 'Admission projection failed' }
} finally { Pop-Location }
