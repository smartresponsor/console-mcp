# Match the explicit provider used by the candidate host probe. Preserve the
# path and hash with the selected hotfix; a future provider drift must not
# silently alter the authenticated tool registry.
function Get-DirectHotfixProviderPin {
    $path=Join-Path (Split-Path -Parent $Root) 'Browsing/mcp-server/src/web-domain-tool-definitions.cjs'
    if(-not (Test-Path -LiteralPath $path -PathType Leaf)){throw 'HOTFIX_PROVIDER_MISSING'}
    if((Get-Item -LiteralPath $path).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'HOTFIX_PROVIDER_REPARSE_POINT'}
    return @{path=(Resolve-Path -LiteralPath $path).Path;sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()}
}
function Assert-DirectHotfixProviderPin {
    param($Expected)
    $pin=Get-DirectHotfixProviderPin
    if(-not $Expected -or $pin.path -ine $Expected.path -or $pin.sha256 -cne $Expected.sha256){throw 'HOTFIX_PROVIDER_DRIFT'}
    return $pin
}
# Direct owner hotfix lane: session relay and sealed runtime safety are shared
# with releases, but the release lane stays disabled throughout. The pinned
# profile selects a narrowly reviewed exact candidate and targeted tests.
function Assert-DirectHotfixProfile {
    param([string]$Profile,[string]$Sha)
    if($Profile -cne 'windows-web-auth' -or $Sha -cne 'fe642b3ecebc062dfcf584ca44154713b737f0ec'){throw 'HOTFIX_PROFILE_NOT_ADMITTED'}
}
function Invoke-DirectHotfixV3 {
    param($Request)
    $null=Assert-ReleaseV3Broker
    $key=Get-ReleaseV3Key
    $directory=Get-ReleaseV3Directory
    $modeLock=Open-ReleaseV3ModeLock $directory
    try {
        $mode=Get-ReleaseV3BrokerModeSnapshot
        if($mode.mode -cne 'disabled' -or $mode.generation -cne $Request.release_mode_generation){throw 'HOTFIX_MODE_OR_GENERATION_INVALID'}
        if($Request.operation -cnotin @('apply','rollback') -or $Request.transaction_id -cnotmatch '^[0-9a-f]{32}$' -or ($Request.operation -eq 'apply' -and $Request.transaction_id -cne $Request.correlation_id) -or
           $Request.correlation_id -cnotmatch '^[0-9a-f]{32}$' -or [datetimeoffset]::Parse($Request.deadline_at) -le [datetimeoffset]::UtcNow){throw 'HOTFIX_REQUEST_INVALID'}
        if($Request.operation -eq 'rollback'){
            if($Request.profile -cne 'windows-web-auth'){throw 'HOTFIX_PROFILE_NOT_ADMITTED'}
            $result=Invoke-ReleaseV3RuntimeActionCore -Request $Request -Lane hotfix -Profile $Request.profile
            $result.status='HOTFIX_'+$result.phase;return $result
        }
        Assert-DirectHotfixProfile $Request.profile $Request.expected_sha
        $statePath=Join-Path $directory 'transaction.json'
        if(Test-Path -LiteralPath $statePath){
            $state=Read-ReleaseV3Signed $statePath $key
            Test-ReleaseV3Receipts $state $key
            if($state.id -ceq $Request.transaction_id){throw 'HOTFIX_REQUEST_REPLAY'}
            if($state.phase -cnotin @('COMMITTED','ROLLED_BACK','ABORTED')){throw 'HOTFIX_RECOVERY_REQUIRED'}
        }
        Assert-ReleaseV3CanonicalSource $Request.candidate_path $Request.expected_sha
        $selected=Get-ReleaseV3Selected
        if(-not $selected -or -not $selected.root -or $selected.root -ieq $Request.candidate_path){throw 'HOTFIX_ROLLBACK_REQUIRED'}
        # The active descriptor is signed and sealed; never invent its rollback path.
        Test-ReleaseV3Descriptor $selected
        $validation=Invoke-ReleaseV3Validation -CandidatePath $Request.candidate_path -ExpectedCommit $Request.expected_sha -HotfixProfile $Request.profile
        if(-not $validation.ok){return @{ok=$false;status='HOTFIX_TARGETED_VALIDATION_FAILED';runtime_mutated=$false}}
        if([datetimeoffset]::Parse($Request.deadline_at) -le [datetimeoffset]::UtcNow){throw 'HOTFIX_REQUEST_EXPIRED'}
        $payload=@{operation='prepare';candidate_path=$Request.candidate_path;expected_sha=$Request.expected_sha;rollback_path=$selected.root;
            transaction_id=$Request.transaction_id;correlation_id=$Request.correlation_id;deadline_at=$Request.deadline_at}
        $prepared=Invoke-ReleaseV3RuntimeActionCore -Request $payload -Lane hotfix -Profile $Request.profile
        if(-not $prepared.ok -or $prepared.phase -cne 'PREPARED'){return $prepared}
        $payload.operation='activate'
        $result=Invoke-ReleaseV3RuntimeActionCore -Request $payload -Lane hotfix -Profile $Request.profile
        $result.status='HOTFIX_'+$result.phase
        return $result
    } finally {$modeLock.Dispose()}
}
