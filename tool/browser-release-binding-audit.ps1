$ErrorActionPreference = 'Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$sha=(& git rev-parse HEAD | Out-String).Trim()
if($LASTEXITCODE -ne 0 -or $sha -notmatch '^[a-f0-9]{40}$'){throw 'Candidate SHA unavailable'}
$raw=@(& /usr/bin/systemctl show console-mcp.service -p MainPID -p ActiveState -p BindReadOnlyPaths --no-pager)
$props=@{}
foreach($line in $raw){if($line -match '^([^=]+)=(.*)$'){$props[$Matches[1]]=$Matches[2]}}
$pidText=[string]$props['MainPID']
$bind=[string]$props['BindReadOnlyPaths']
$runtimeReleaseSha=$null
foreach($entry in @($bind -split '\s+')){
  $parts=$entry -split ':'
  if($parts.Count -ge 2 -and $parts[1] -eq '/home/alex/smartresponse/mcp/console-mcp/dist'){
    if($parts[0] -match '/releases/([0-9a-f]{40})/dist$'){$runtimeReleaseSha=$Matches[1]}
  }
}
$pidCurrent=$pidText -match '^[1-9][0-9]*$'
[pscustomobject]@{
 status='BROWSER_PREPARE_BINDING_AUDIT'
 candidateSha=$sha
 productionActive=($props['ActiveState'] -eq 'active')
 productionPid=if($pidCurrent){[int]$pidText}else{$null}
 productionReleaseSha=$runtimeReleaseSha
 candidateAlreadyActive=($sha -eq $runtimeReleaseSha)
 historicalTransactionReceiptReusable=$false
 transactionPrepared=$false
 transactionValidated=$false
 nativeProofNotIncluded=$true
 secretsRead=$false
 releaseAuthorized=$false
} | ConvertTo-Json -Compress
