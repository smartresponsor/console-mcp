# Explicit owner-authorized mode control for SSH Codex and the guarded
# repository PowerShell runner. Never changes runtime selection or watchdog.
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][string]$ControlRoot,
    [Parameter(Mandatory=$true)][ValidateSet('status','enable','disable')][string]$Mode,
    [switch]$ConfirmModeChange
)
$ErrorActionPreference='Stop'
if(-not $IsWindows){throw 'WINDOWS_RELEASE_TRANSACTION_REQUIRED'}
if($Mode -ne 'status' -and -not $ConfirmModeChange){throw 'OWNER_MODE_CHANGE_CONFIRMATION_REQUIRED'}
$root=(Resolve-Path -LiteralPath $ControlRoot -ErrorAction Stop).Path
$codeRoot=Split-Path -Parent $PSScriptRoot
$controlCommon=(& git -C $root rev-parse --path-format=absolute --git-common-dir | Out-String).Trim()
if($LASTEXITCODE -ne 0){throw 'RELEASE_MODE_CONTROL_REPOSITORY_REQUIRED'}
$codeCommon=(& git -C $codeRoot rev-parse --path-format=absolute --git-common-dir | Out-String).Trim()
if($LASTEXITCODE -ne 0 -or $codeCommon -ine $controlCommon){throw 'RELEASE_MODE_CONTROL_REPOSITORY_MISMATCH'}
# The same local user authority as the native CLI; no release queue request.
$result=& (Join-Path $PSScriptRoot 'dev-console.ps1') -ControlRoot $root release-broker-mode $Mode | Out-String | ConvertFrom-Json
if(-not $result.ok){throw 'RELEASE_MODE_UNAVAILABLE'}
$result | ConvertTo-Json -Depth 5
