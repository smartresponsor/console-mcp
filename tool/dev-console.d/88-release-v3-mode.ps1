# Owner-controlled release-lane maintenance mode. The ordinary interactive
# session relay and watchdog remain available; release integrity is unchanged.
function Get-ReleaseV3BrokerMode {
    $path=Join-Path (Get-ReleaseV3Directory) 'broker-mode.json'
    if(-not (Test-Path -LiteralPath $path)){return @{mode='enabled';generation='initial'}}
    $key=Get-ReleaseV3Key -ReadOnly
    if((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'RELEASE_MODE_REPARSE_POINT'}
    $state=Read-ReleaseV3Signed $path $key
    if($state.schema -ne 1 -or $state.mode -cnotin @('enabled','disabled') -or $state.generation -cnotmatch '^[0-9a-f]{32}$'){throw 'RELEASE_MODE_INVALID'}
    return $state
}
function Get-ReleaseV3BrokerModeSnapshot {
    try {return Get-ReleaseV3BrokerMode}
    catch {return @{mode='unavailable';generation='';error='RELEASE_MODE_UNAVAILABLE'}}
}
function Open-ReleaseV3ModeLock {
    param([string]$Directory)
    $path=Join-Path $Directory 'broker-mode.lock'
    if((Test-Path -LiteralPath $path) -and ((Get-Item -LiteralPath $path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'RELEASE_MODE_REPARSE_POINT'}
    try{return [IO.File]::Open($path,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)}
    catch [IO.IOException]{throw 'RELEASE_MODE_BUSY'}
}
function Set-ReleaseV3BrokerMode {
    param([ValidateSet('enabled','disabled')][string]$Mode)
    # Existing owner authority is DPAPI-bound and ACL-checked. No MCP tool
    # registers this operator command, and it grants no release authority.
    $directory=Get-ReleaseV3Directory;$key=Get-ReleaseV3Key -ReadOnly
    $lock=Open-ReleaseV3ModeLock $directory
    try {
        $current=Get-ReleaseV3BrokerMode
        if($current.mode -ceq $Mode){return $current}
        $transaction=Join-Path $directory 'transaction.json'
        if(Test-Path -LiteralPath $transaction){
            $state=Read-ReleaseV3Signed $transaction $key
            Test-ReleaseV3Receipts $state $key
            if($state.phase -cnotin @('COMMITTED','ROLLED_BACK','ABORTED')){throw 'RELEASE_MODE_REQUIRES_TERMINAL_TRANSACTION'}
        }
        $state=@{schema=1;mode=$Mode;generation=[guid]::NewGuid().ToString('N');changed_at=[datetimeoffset]::UtcNow.ToString('o')}
        Write-ReleaseV3Signed (Join-Path $directory 'broker-mode.json') $state $key
        return $state
    } finally {$lock.Dispose()}
}
function Invoke-ReleaseV3BrokerAction {
    param($Request)
    # Initialize/verify the existing authority before opening its mode lock.
    $null=Assert-ReleaseV3Broker
    $null=Get-ReleaseV3Key
    $lock=Open-ReleaseV3ModeLock (Get-ReleaseV3Directory)
    try {
        $mode=Get-ReleaseV3BrokerModeSnapshot
        if($Request.operation -cnotin @('status','recover')){
            if($mode.mode -cne 'enabled'){return @{ok=$false;status=if($mode.mode -eq 'disabled'){'RELEASE_BROKER_DISABLED'}else{'RELEASE_MODE_UNAVAILABLE'};runtime_mutated=$false}}
            # Legacy clients without an epoch are accepted only before the first
            # owner mode change; queued work never crosses disable/enable.
            $epoch=if($Request.release_mode_generation){[string]$Request.release_mode_generation}else{'initial'}
            if($epoch -cne $mode.generation){return @{ok=$false;status='RELEASE_MODE_GENERATION_STALE';runtime_mutated=$false}}
        }
        # Read-only status and interrupted-transaction recovery remain safe.
        return Invoke-ReleaseV3BrokerActionCore $Request
    } finally {$lock.Dispose()}
}
