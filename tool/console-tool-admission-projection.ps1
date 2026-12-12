param(
    [ValidateSet('check','write')]
    [string] $Mode = 'check',
    [string] $InfrastructureRoot
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if ([string]::IsNullOrWhiteSpace($InfrastructureRoot)) {
    $InfrastructureRoot = Join-Path (Split-Path -Parent $root) 'infrastructure'
}
$InfrastructureRoot = [System.IO.Path]::GetFullPath($InfrastructureRoot)
$node = (Get-Command node -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
if ($Mode -eq 'write') {
    & $node (Join-Path $InfrastructureRoot 'admission/console-tool-admission-projection-cli.mjs') '--write-runtime' $root $InfrastructureRoot
} else {
    & $node (Join-Path $InfrastructureRoot 'admission/validate-runtime-admission-copy.mjs') $root $InfrastructureRoot
}
exit $LASTEXITCODE
