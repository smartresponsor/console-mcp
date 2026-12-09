[CmdletBinding()]
param([switch]$FullSuite)

$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
$npm = if ($IsWindows) { 'npm.cmd' } else { 'npm' }

function Invoke-Check {
    param([string]$Executable, [string[]]$CommandArguments)
    & $Executable @CommandArguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Executable $($CommandArguments -join ' ') failed (exit $LASTEXITCODE)"
    }
}

Push-Location -LiteralPath $workspace
try {
    Invoke-Check $npm @('ci', '--ignore-scripts', '--no-audit', '--no-fund')
    Invoke-Check $npm @('run', 'build')
    foreach ($script in @(
        'network-serial-pty-gate.mjs',
        'network-pty-com-offline-regression.mjs',
        'network-virtual-serial-regression.mjs',
        'network-serial-mock-handle-cancel-cleanup-regression.mjs',
        'network-serial-native-open-boundary-regression.mjs',
        'network-facade-projection-regression.mjs'
    )) {
        Invoke-Check 'node' @("tool/$script")
    }
    if ($FullSuite) {
        Invoke-Check $npm @('test')
    }
    Write-Output 'M2_VIRTUAL_SERIAL_LOCAL_ACCEPTANCE_PASS'
} finally {
    Pop-Location
}
