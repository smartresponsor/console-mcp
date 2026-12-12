param([switch]$Full, [switch]$Smoke, [switch]$Admission, [switch]$Remainder, [string]$InfrastructureRoot)
$ErrorActionPreference = 'Stop'
if ($Smoke) { & npm run smoke; exit $LASTEXITCODE }
if ($Full) { & npm test; exit $LASTEXITCODE }
if ($Admission) {
    # Administrative validation is owned by Infrastructure. This explicit
    # compatibility mode is independent of the normal browser regression path.
    $consoleRoot = Split-Path -Parent $PSScriptRoot
    if ([string]::IsNullOrWhiteSpace($InfrastructureRoot)) {
        $InfrastructureRoot = Join-Path (Split-Path -Parent $consoleRoot) 'infrastructure'
    }
    $InfrastructureRoot = [System.IO.Path]::GetFullPath($InfrastructureRoot)
    $entrypoint = Join-Path $InfrastructureRoot 'admission/qualify-console-admission.mjs'
    if (-not (Test-Path -LiteralPath $entrypoint -PathType Leaf)) {
        throw "Infrastructure admission entrypoint not found: $entrypoint"
    }
    & node $entrypoint $consoleRoot '--git'
    exit $LASTEXITCODE
}
if ($Remainder) {
    foreach ($test in @('cmcp-cli-regression.ps1','restart-failsafe-regression.ps1','browser-housekeeping-regression.ps1')) {
        & pwsh -NoProfile -File (Join-Path $PSScriptRoot $test)
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    }
    & npm run test:deployment-preflight
    exit $LASTEXITCODE
}
foreach ($test in @('visible-binding-continuity-regression.mjs','visible-browser-session-regression.mjs','linux-browser-session-regression.mjs','web-domain-bridge-regression.mjs','visible-target-routing-regression.mjs','desktop-session-client-regression.mjs')) {
    & node (Join-Path $PSScriptRoot $test)
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
