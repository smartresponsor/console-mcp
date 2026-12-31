$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'dev-console.d/86-release-v3-store.ps1')
. (Join-Path $PSScriptRoot 'dev-console.d/88-release-v3-mode.ps1')
$fixture=Join-Path ([IO.Path]::GetTempPath()) ('release-mode-test-'+[guid]::NewGuid().ToString('N'))
$null=[IO.Directory]::CreateDirectory($fixture)
$key=[byte[]](1..32);$script:calls=0
function Get-ReleaseV3Directory {return $fixture}
function Get-ReleaseV3Key {param([switch]$ReadOnly);return ,$key}
function Assert-ReleaseV3Broker {return @{pid=$PID}}
function Invoke-ReleaseV3BrokerActionCore($Request){$script:calls++;return @{ok=$true;status='FIXTURE_OPERATION';runtime_mutated=$false}}
function Assert($Condition,[string]$Message){if(-not $Condition){throw $Message}}
function Assert-Throws([scriptblock]$Action,[string]$Expected){
    try{& $Action | Out-Null;throw 'EXPECTED_FAILURE_MISSING'}catch{Assert ($_.Exception.Message -ceq $Expected) ('Unexpected error: '+$_.Exception.Message)}
}
try{
    Assert ((Get-ReleaseV3BrokerMode).generation -ceq 'initial') 'Default mode changed'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='validate'}).ok) 'Legacy initial request failed'
    $disabled=Set-ReleaseV3BrokerMode disabled
    Assert ($disabled.mode -eq 'disabled') 'Mode did not persist'
    foreach($operation in @('validate','prepare','activate','rollback')){
        $result=Invoke-ReleaseV3BrokerAction @{operation=$operation;release_mode_generation=$disabled.generation}
        Assert (-not $result.ok -and $result.status -eq 'RELEASE_BROKER_DISABLED' -and -not $result.runtime_mutated) 'Disabled mode admitted mutation'
    }
    Assert ($script:calls -eq 1) 'Disabled release work reached core'
    # Isolated server-control queue: the watchdog heartbeat and ordinary
    # lifecycle request still work, while release requests get no grant.
    $RunDir=Join-Path $fixture 'control'
    function Ensure-Directories {$null=[IO.Directory]::CreateDirectory($RunDir)}
    function Get-WatchdogLoopProcessState {return @{running=$true}}
    function Get-ConsoleSessionReport {return [pscustomobject]@{active_console=[pscustomobject]@{id=(Get-Process -Id $PID).SessionId}}}
    function Sanitize-Text([string]$Text){$Text}
    function Start-UnifiedConsoleRuntime {$script:ordinaryStarts++}
    function Wait-ConsoleServerReplacementReady {return @{ok=$true}}
    $script:ordinaryStarts=0
    . (Join-Path $PSScriptRoot 'dev-console.d/85-session-relay.ps1')
    $identity=[pscustomobject]@{pid=$PID;generation='fixture';login_epoch='fixture-epoch';windows_session_id=(Get-Process -Id $PID).SessionId;
        heartbeat_sequence=0;heartbeat_at='';supported_actions=@('start-server','release-v3')}
    Write-ServerControlBrokerIdentity $identity
    $identity=Update-ServerControlBrokerHeartbeat $identity
    Assert ($identity.heartbeat_sequence -eq 1 -and $identity.release_broker_mode -eq 'disabled') 'Watchdog heartbeat blocked by mode'
    $rejected=Request-ServerControlAction -Action release-v3 -ReleaseRequest @{operation='validate'} -NoWait
    Assert ($rejected.status -eq 'RELEASE_BROKER_DISABLED' -and -not $rejected.submitted) 'Caller enqueued disabled release'
    $queued=Request-ServerControlAction -Action start-server -NoWait
    Assert ($queued.submitted) 'Ordinary relay was disabled'
    $response=Invoke-PendingServerControlRequest
    Assert ($response.result.ok -and $script:ordinaryStarts -eq 1) 'Ordinary relay did not dispatch fixture action'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='status'}).ok) 'Status unavailable'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='recover'}).ok) 'Recovery unavailable'
    Assert ((Set-ReleaseV3BrokerMode disabled).generation -ceq $disabled.generation) 'Idempotent disable rotated generation'
    $lock=Open-ReleaseV3ModeLock $fixture
    try{Assert-Throws {Set-ReleaseV3BrokerMode enabled} 'RELEASE_MODE_BUSY'}finally{$lock.Dispose()}
    $enabled=Set-ReleaseV3BrokerMode enabled
    Assert ($enabled.generation -cne $disabled.generation) 'Enable did not rotate generation'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='activate';release_mode_generation=$disabled.generation}).status -eq 'RELEASE_MODE_GENERATION_STALE') 'Old queued mutation accepted'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='activate'}).status -eq 'RELEASE_MODE_GENERATION_STALE') 'Old client mutation accepted'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='validate';release_mode_generation=$enabled.generation}).ok) 'Enabled fresh request refused'
    $transaction=Join-Path $fixture 'transaction.json';$id=[guid]::NewGuid().ToString('N')
    $state=@{schema=3;id=$id;request=$id;event_request=$id;phase='NEW';receipts=@()}
    Add-ReleaseV3Receipt $state 'PREPARED' @{} $transaction $key @{}
    Assert-Throws {Set-ReleaseV3BrokerMode disabled} 'RELEASE_MODE_REQUIRES_TERMINAL_TRANSACTION'
    Add-ReleaseV3Receipt $state 'ABORTED' @{} $transaction $key @{}
    $null=Set-ReleaseV3BrokerMode disabled
    Assert ((Get-ReleaseV3BrokerMode).mode -eq 'disabled') 'Terminal switch failed'
    Set-Content -LiteralPath (Join-Path $fixture 'broker-mode.json') -Value '{}'
    Assert ((Get-ReleaseV3BrokerModeSnapshot).mode -eq 'unavailable') 'Corrupt mode did not fail closed'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='validate'}).status -eq 'RELEASE_MODE_UNAVAILABLE') 'Invalid mode admitted release'
    Assert ((Invoke-ReleaseV3BrokerAction @{operation='recover'}).ok) 'Corrupt mode prevented safe recovery'
    @{ok=$true;status='RELEASE_BROKER_MODE_FIXTURE_PASS';productionChanged=$false} | ConvertTo-Json -Compress
}finally{Remove-Item -LiteralPath $fixture -Recurse -Force}
