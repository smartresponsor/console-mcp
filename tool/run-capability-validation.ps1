param([string]$InfrastructureRoot)
$ErrorActionPreference = 'Stop'
& node (Join-Path $PSScriptRoot 'browser-facade-regression.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node (Join-Path $PSScriptRoot 'mcp-facade-http-regression.mjs') browser
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
$consoleRoot = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($InfrastructureRoot)) {
    $InfrastructureRoot = Join-Path (Split-Path -Parent $consoleRoot) 'infrastructure'
}
$InfrastructureRoot = [System.IO.Path]::GetFullPath($InfrastructureRoot)
& node (Join-Path $InfrastructureRoot 'admission/validate-console-tool-catalog.mjs') $consoleRoot
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node (Join-Path $InfrastructureRoot 'admission/validate-capability-admission.mjs') $consoleRoot $InfrastructureRoot
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node (Join-Path $InfrastructureRoot 'admission/validate-runtime-admission-copy.mjs') $consoleRoot $InfrastructureRoot
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node (Join-Path $InfrastructureRoot 'admission/validate-capability-admission-diff.mjs') $consoleRoot $InfrastructureRoot
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
