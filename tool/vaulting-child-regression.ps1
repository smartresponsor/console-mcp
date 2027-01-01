[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$RepoRoot = Split-Path -Parent $PSScriptRoot
function Assert-True([bool]$Condition, [string]$Message) { if (-not $Condition) { throw $Message } }
function Assert-Throws([scriptblock]$Action, [string]$Message) {
    try { & $Action | Out-Null } catch { if ($_.Exception.Message -like "*$Message*") { return }; throw }
    throw "Expected rejection: $Message"
}
$Saved = @{}
$Names = @('VAULTING_RUNTIME_CHILD','CONSOLE_MCP_BEARER_TOKEN','CONSOLE_MCP_BEARER_TOKEN_PREVIOUS','BROWSER_MCP_UPSTREAM_TOKEN','BROWSER_MCP_BROWSER_WORKER_TOKEN','BROWSER_MCP_UPSTREAM_TOKEN_PREVIOUS','LOOPING_SECRET_RUNTIME_ENABLED','MCPP43_FIXTURE_EXPORTS')
foreach ($Name in $Names) { $Saved[$Name] = [Environment]::GetEnvironmentVariable($Name,'Process') }
$Temp = Join-Path ([IO.Path]::GetTempPath()) ('mcpp43-fixture-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path $Temp
try {
    . (Join-Path $RepoRoot 'tool/dev-console.d/02-secret-bootstrap.ps1')
    . (Join-Path $RepoRoot 'tool/dev-console.d/53-runtime-control.ps1')
    $LegacyDir = Join-Path $Temp 'AwsSecretContract/tool'
    $null = New-Item -ItemType Directory -Path $LegacyDir
    @'
param($Command,$Consumer,$Name,[switch]$IncludePrevious)
if ($Command -ne 'export-env' -or -not $IncludePrevious) { throw 'fixture invocation incorrect' }
$env:MCPP43_FIXTURE_EXPORTS = 'called'
'@ | Set-Content -LiteralPath (Join-Path $LegacyDir 'secret-runtime.ps1')
    $env:VAULTING_RUNTIME_CHILD = $null
    $env:MCPP43_FIXTURE_EXPORTS = $null
    Invoke-DevConsoleSecretBootstrap -Command status -Root $Temp
    Assert-True ($env:MCPP43_FIXTURE_EXPORTS -eq 'called') 'legacy bootstrap was not preserved'
    $env:CONSOLE_MCP_BEARER_TOKEN = 'fixture-current'
    Assert-True ((Get-ConfiguredSecretValue -Name CONSOLE_MCP_BEARER_TOKEN) -eq 'fixture-current') 'legacy process priority changed'
    $env:VAULTING_RUNTIME_CHILD = '1'
    $env:MCPP43_FIXTURE_EXPORTS = $null
    $env:CONSOLE_MCP_BEARER_TOKEN_PREVIOUS = 'fixture-previous'
    Invoke-DevConsoleSecretBootstrap -Command status -Root $Temp
    Assert-True (-not $env:MCPP43_FIXTURE_EXPORTS) 'legacy called in child mode'
    $Value = Get-ConfiguredSecretValue -Name CONSOLE_MCP_BEARER_TOKEN -WithSource
    Assert-True ($Value.value -ceq 'fixture-current' -and $Value.source -ceq 'vaulting-preloaded' -and $null -eq $Value.secret_id) 'child resolver not exact'
    Assert-True ($env:CONSOLE_MCP_BEARER_TOKEN_PREVIOUS -ceq 'fixture-previous') 'previous value changed'
    Assert-Throws { Invoke-DevConsoleSecretBootstrap -Command start-server -Root $Temp } 'VAULTING_CHILD_CONSOLE_LIFECYCLE_NOT_QUALIFIED'
    Assert-Throws { Invoke-DevConsoleSecretBootstrap -Command aws-secrets-qodana-status -Root $Temp } 'VAULTING_CHILD_CONSOLE_LIFECYCLE_NOT_QUALIFIED'
    $env:CONSOLE_MCP_BEARER_TOKEN = $null
    Assert-Throws { Invoke-DevConsoleSecretBootstrap -Command status -Root $Temp } 'VAULTING_PRELOADED_CONSOLE_BEARER_REQUIRED'
    Assert-Throws { Get-ConfiguredSecretValue -Name CONSOLE_MCP_BEARER_TOKEN } 'VAULTING_PRELOADED_CONSOLE_BEARER_REQUIRED'
    $env:VAULTING_RUNTIME_CHILD = 'invalid'
    Assert-Throws { Invoke-DevConsoleSecretBootstrap -Command status -Root $Temp } 'VAULTING_RUNTIME_CHILD_INVALID'
    Assert-Throws { Get-ConfiguredSecretValue -Name CONSOLE_MCP_BEARER_TOKEN } 'VAULTING_RUNTIME_CHILD_INVALID'
    Write-Output 'VAULTING_CONSOLE_COMPAT_PASS'
} finally {
    foreach ($Name in $Names) { [Environment]::SetEnvironmentVariable($Name,$Saved[$Name],'Process') }
    Remove-Item -LiteralPath $Temp -Recurse -Force
}
