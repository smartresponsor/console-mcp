# Owner-authorized one-shot direct native hotfix. Does not enable the release
# transaction lane and does not change the running browser or watchdog.
[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$ControlRoot,
 [Parameter(Mandatory)][string]$CandidatePath,
 [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$ExpectedSha,
 [Parameter(Mandatory)][ValidateSet('windows-web-auth')][string]$Profile,
 [switch]$ConfirmHotfix
)
$ErrorActionPreference='Stop'
if(-not $ConfirmHotfix){throw 'EXPLICIT_OWNER_HOTFIX_CONFIRMATION_REQUIRED'}
& (Join-Path $PSScriptRoot 'dev-console.ps1') -ControlRoot $ControlRoot hotfix-v3 apply $CandidatePath $ExpectedSha $Profile --submit
exit $LASTEXITCODE
