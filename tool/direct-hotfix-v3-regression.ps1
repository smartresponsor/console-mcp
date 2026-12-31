$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'dev-console.d/88-hotfix-v3.ps1')
$script:mode='disabled';$script:profile='windows-web-auth';$script:sha='fe642b3ecebc062dfcf584ca44154713b737f0ec'
$script:calls=[Collections.Generic.List[string]]::new()
$dir=Join-Path ([IO.Path]::GetTempPath()) ('direct-hotfix-fixture-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir|Out-Null
function Assert-ReleaseV3Broker { return @{generation='fixture'} }
function Get-ReleaseV3Key { return ,[byte[]](1..32) }
function Get-ReleaseV3Directory { return $dir }
function Open-ReleaseV3ModeLock { param($d) return [IO.File]::Open((Join-Path $d 'lock'),'OpenOrCreate','ReadWrite','None') }
function Get-ReleaseV3BrokerModeSnapshot { return @{mode=$script:mode;generation='fixture-epoch'} }
function Assert-ReleaseV3CanonicalSource { param($p,$s) $script:calls.Add('source') }
function Get-ReleaseV3Selected { return @{root='fixture-rollback'} }
function Test-ReleaseV3Descriptor { param($d) $script:calls.Add('rollback-proof') }
function Invoke-ReleaseV3Validation {param($CandidatePath,$ExpectedCommit,$HotfixProfile) if($HotfixProfile -cne $script:profile){throw 'wrong profile'};$script:calls.Add('targeted-validation');return @{ok=$script:validation}}
function Invoke-ReleaseV3RuntimeActionCore {param($Request,$Lane,$Profile) if($Lane -cne 'hotfix' -or $Profile -cne $script:profile -or $Request.rollback_path -cne 'fixture-rollback'){throw 'wrong lane'};$script:calls.Add($Request.operation);return @{ok=$true;phase=if($Request.operation -eq 'prepare'){'PREPARED'}else{'COMMITTED'}}}
function Need([bool]$ok,[string]$message){if(-not $ok){throw $message}}
function RequestFixture { $id=[guid]::NewGuid().ToString('N');return [pscustomobject]@{operation='apply';expected_sha=$script:sha;profile=$script:profile;candidate_path='fixture-candidate';release_mode_generation='fixture-epoch';correlation_id=$id;transaction_id=$id;deadline_at=[datetimeoffset]::UtcNow.AddMinutes(1).ToString('o')} }
try {
 $script:validation=$true
 $r=Invoke-DirectHotfixV3 (RequestFixture)
 Need ($r.status -eq 'HOTFIX_COMMITTED') 'hotfix result'
 Need (($script:calls -join ',') -ceq 'source,rollback-proof,targeted-validation,prepare,activate') 'hotfix sequence'
 $script:calls.Clear();$script:mode='enabled'
 try{Invoke-DirectHotfixV3 (RequestFixture);throw 'accepted'}catch{Need ($_.Exception.Message -eq 'HOTFIX_MODE_OR_GENERATION_INVALID') 'enabled must refuse'}
 Need ($script:calls.Count -eq 0) 'enabled side effects'
 $script:mode='disabled';$q=RequestFixture;$q.release_mode_generation='stale'
 try{Invoke-DirectHotfixV3 $q;throw 'accepted'}catch{Need ($_.Exception.Message -eq 'HOTFIX_MODE_OR_GENERATION_INVALID') 'stale mode must refuse'}
 $q=RequestFixture;$q.expected_sha='0'*40
 try{Invoke-DirectHotfixV3 $q;throw 'accepted'}catch{Need ($_.Exception.Message -eq 'HOTFIX_PROFILE_NOT_ADMITTED') 'unknown SHA must refuse'}
 Need ($script:calls.Count -eq 0) 'unknown candidate side effects'
 $script:validation=$false;$r=Invoke-DirectHotfixV3 (RequestFixture)
 Need ($r.status -eq 'HOTFIX_TARGETED_VALIDATION_FAILED' -and -not $r.runtime_mutated) 'validation refusal'
 Need (($script:calls -join ',') -ceq 'source,rollback-proof,targeted-validation') 'validation before mutation'
 $Root=Join-Path $dir 'control';New-Item -ItemType Directory -Path $Root|Out-Null
 $providerDir=Join-Path $dir 'Browsing/mcp-server/src';New-Item -ItemType Directory -Force -Path $providerDir|Out-Null
 $providerFile=Join-Path $providerDir 'web-domain-tool-definitions.cjs';Set-Content -LiteralPath $providerFile 'fixture'
 $pin=Get-DirectHotfixProviderPin;$null=Assert-DirectHotfixProviderPin $pin
 Set-Content -LiteralPath $providerFile 'changed'
 try{Assert-DirectHotfixProviderPin $pin;throw 'accepted'}catch{Need ($_.Exception.Message -eq 'HOTFIX_PROVIDER_DRIFT') 'changed provider must refuse'}
 'DIRECT_HOTFIX_V3_FIXTURE_PASS'
}finally{Remove-Item -LiteralPath $dir -Recurse -Force}
