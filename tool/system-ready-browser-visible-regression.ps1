$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$watchdogFile = Join-Path $root 'tool\dev-console.d\40-watchdog-readiness.ps1'
$recoveryFile = Join-Path $root 'tool\dev-console.d\21-browser-recovery.ps1'

# AST-only extraction: pull the exact function text out of the real production files instead of
# dot-sourcing them wholesale (dev-console.d\40-watchdog.ps1 and \21-browser-recovery.ps1 pull in
# module-level dependencies - Get-WatchdogLoopHeartbeatState's broker/heartbeat plumbing, real
# Get-Process/Get-CimInstance calls, Write-StateArtifact disk writes - that a unit test has no
# business exercising). This proves the change against the shipped function bodies, not a
# reimplementation of them.
function Get-FunctionSourceText {
    param([string]$Path, [string]$Name)
    $tokens = $null
    $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseFile($Path, [ref]$tokens, [ref]$errors)
    $funcAst = $ast.FindAll({ param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq $Name }, $true) | Select-Object -First 1
    if (-not $funcAst) { throw "Function '$Name' not found in $Path" }
    return $funcAst.Extent.Text
}

function Assert-True {
    param([bool]$Condition, [string]$Message)
    if (-not $Condition) { throw "ASSERTION FAILED: $Message" }
}
function Assert-Equal {
    param($Expected, $Actual, [string]$Message)
    if ("$Expected" -ne "$Actual") { throw "ASSERTION FAILED: $Message (expected='$Expected' actual='$Actual')" }
}

# ---------------------------------------------------------------------------------------------
# Scenario (a) + (b): Get-SystemReadyState - browser_connected must be automation-only, and a
# missing visible window must never appear as a NOT_READY reason.
# ---------------------------------------------------------------------------------------------
Invoke-Expression (Get-FunctionSourceText -Path $watchdogFile -Name 'Get-SystemReadyState')

$ChatgptOrigin = 'https://chatgpt.com'
$script:BrowserFixture = $null

$script:LoopRunning = $true
$script:TransportOk = $true
$script:HeartbeatStatus = 'HEARTBEAT_FRESH'
$script:PortOpen = $true
function Get-WatchdogLoopProcessState { [pscustomobject]@{ running = $script:LoopRunning; pid = 4242; pid_file = 'stub'; stale_pid_file = $false } }
function Get-WatchdogLoopHeartbeatState { param($Loop) [pscustomobject]@{ ok = ($script:HeartbeatStatus -eq 'HEARTBEAT_FRESH'); status = $script:HeartbeatStatus } }
function Get-BrowserStackHealthReport { return $script:BrowserFixture }
function Get-ManagedProcessState { param($Spec) [pscustomobject]@{ running = $true; port_open = $script:PortOpen; port_conflict = $false } }
function Get-ChatgptSpec { [pscustomobject]@{ Name = 'stub-chatgpt' } }
$script:ChallengeOverride = $null
function Invoke-ChatgptSmoke {
    param($Origin, $Label, [switch]$Quiet)
    $challenge = if ($null -ne $script:ChallengeOverride) { $script:ChallengeOverride.observed } else { $script:TransportOk }
    [pscustomobject]@{ ok = $true; metadata_ok = $script:TransportOk; mcp_unauthorized = $challenge; mcp_status = 401 }
}
function Get-WatchdogLaunchFailureClassification { param($Loop, $Heartbeat, $Browser, $Oauth) [pscustomobject]@{ reason = 'STUB_CLASSIFICATION'; detail = $null; next_action = 'stub' } }

function New-BrowserFixture {
    param(
        [bool]$CdpOk = $true,
        [int]$ChatgptTargetCount = 1,
        [bool]$HasActiveConsole = $true,
        [bool]$VisibleWindow = $true
    )
    $effectiveOk = [bool]($CdpOk -and $ChatgptTargetCount -gt 0 -and $VisibleWindow)
    return [pscustomobject]@{
        ok = $effectiveOk
        status = if ($effectiveOk) { 'GREEN' } else { 'RED' }
        next_action = if (-not $VisibleWindow) { 'EDGE_VISIBLE_WINDOW_REQUIRED' } elseif (-not $CdpOk) { 'CDP_RECOVERY_REQUIRED' } elseif ($ChatgptTargetCount -le 0) { 'CHATGPT_VISIBLE_PAGE_REQUIRED' } else { 'CHATGPT_SESSION_CLASSIFICATION_REQUIRED' }
        active_console = [pscustomobject]@{ has_active_console = $HasActiveConsole; raw = 'stub' }
        microsoft_edge = [pscustomobject]@{
            interactive_process_count = 1
            visible_window_count = if ($VisibleWindow) { 1 } else { 0 }
            visible_window_detected = $VisibleWindow
            local_visible_window_detected = $VisibleWindow
            desktop_snapshot_visible_detected = $false
        }
        cdp_9223 = [pscustomobject]@{ ok = $CdpOk; browser = 'Edg/999'; error = $null }
        target_inventory = [pscustomobject]@{ ok = $CdpOk; error = $null; chatgpt_target_count = $ChatgptTargetCount }
    }
}

# (a) CDP ok, ChatGPT target present, active console present, browser window NOT visible ->
# browser_connected must be true and the missing window must not block overall SYSTEM_READY.
$script:BrowserFixture = New-BrowserFixture -CdpOk $true -ChatgptTargetCount 2 -HasActiveConsole $true -VisibleWindow $false
$stateA = Get-SystemReadyState
Assert-True $stateA.checks.browser_connected.ok "scenario (a): browser_connected must be true when automation signals are healthy even without a visible window"
Assert-Equal 'BROWSER_AUTOMATION_READY' $stateA.checks.browser_connected.status "scenario (a): browser_connected status"
Assert-True (-not $stateA.browser_visible.ok) "scenario (a): browser_visible.ok must reflect the missing window"
Assert-Equal 'EDGE_WINDOW_NOT_VISIBLE' $stateA.browser_visible.status "scenario (a): browser_visible.status"
Assert-True (-not [bool]$stateA.browser_visible.repair_required) "scenario (a): browser_visible.repair_required must default to false (non-blocking)"
Assert-True $stateA.ok "scenario (a): overall SYSTEM_READY must be true with all other checks green despite no visible window"
Assert-Equal 'SYSTEM_READY' $stateA.status "scenario (a): overall status"
Assert-True (@($stateA.not_ready) -notcontains 'browser_connected') "scenario (a): browser_connected must not be in not_ready"
Assert-True ($stateA.checks.PSObject.Properties.Name -notcontains 'browser_visible') "scenario (a): browser_visible must not be a gating key inside checks"
$stateAJson = ($stateA | ConvertTo-Json -Depth 10 -Compress)
if ($stateAJson -match 'EDGE_VISIBLE_WINDOW_REQUIRED') { throw "ASSERTION FAILED: scenario (a): EDGE_VISIBLE_WINDOW_REQUIRED must not leak into SYSTEM_READY output when automation is healthy" }

# (b) CDP not responding -> browser_connected must be false regardless of visible-window state,
# and the overall system must be NOT_READY for the real reason (CDP), not the window.
$script:BrowserFixture = New-BrowserFixture -CdpOk $false -ChatgptTargetCount 0 -HasActiveConsole $true -VisibleWindow $true
$stateB = Get-SystemReadyState
Assert-True (-not $stateB.checks.browser_connected.ok) "scenario (b): browser_connected must be false when CDP is not responding"
Assert-Equal 'CDP_RECOVERY_REQUIRED' $stateB.checks.browser_connected.next_action "scenario (b): browser_connected.next_action should point at CDP, not the window"
Assert-True $stateB.browser_visible.ok "scenario (b): browser_visible.ok reflects the (irrelevant, but true) visible window in this fixture"
Assert-True (-not $stateB.ok) "scenario (b): overall system must be NOT_READY"
Assert-True (@($stateB.not_ready) -contains 'browser_connected') "scenario (b): browser_connected must be listed in not_ready"

$originalHealthProfile = $env:CONSOLE_MCP_HEALTH_PROFILE
try {
    $script:BrowserFixture = New-BrowserFixture
    $env:CONSOLE_MCP_HEALTH_PROFILE = 'interactive'
    Assert-Equal 'HEALTHY' (Get-SystemReadyState).operational_health.status 'Healthy interactive profile'
    $healthy = (Get-SystemReadyState).operational_health
    Assert-Equal 'local_metadata_and_authentication_challenge' $healthy.transport_evidence_scope 'Scope is not authenticated tool proof'
    Assert-True (-not $healthy.authenticated_tool_invocation_verified) 'No authenticated invocation inferred'
    Assert-True (-not $healthy.remote_tunnel_verified) 'No remote tunnel inferred'
    Assert-True ($healthy.required_capabilities -contains 'native_browser') 'Interactive profile requires native browser'
    $script:BrowserFixture = New-BrowserFixture -CdpOk $false -VisibleWindow $true
    $badCdp = (Get-SystemReadyState).operational_health
    Assert-Equal 'DEGRADED' $badCdp.status 'Visible window cannot establish working CDP'
    Assert-Equal $false $badCdp.native_browser_available 'Native capability requires automation'
    $script:BrowserFixture = New-BrowserFixture -ChatgptTargetCount 0
    Assert-Equal 'DEGRADED' (Get-SystemReadyState).operational_health.status 'Missing target is degraded'
    $script:BrowserFixture = New-BrowserFixture
    $script:BrowserFixture.target_inventory.ok = $false
    $script:BrowserFixture.target_inventory.chatgpt_target_count = $null
    $unknownBrowser = (Get-SystemReadyState).operational_health
    Assert-Equal 'UNKNOWN' $unknownBrowser.status 'Unobserved target inventory is unknown'
    Assert-True ($null -eq $unknownBrowser.native_browser_available) 'Do not coerce unknown browser to false'
    $script:BrowserFixture = New-BrowserFixture
    $script:HeartbeatStatus = 'HEARTBEAT_NEVER_OBSERVED'
    Assert-Equal 'UNKNOWN' (Get-SystemReadyState).operational_health.status 'Unobserved heartbeat is unknown'
    $script:HeartbeatStatus = 'HEARTBEAT_STALE'
    Assert-Equal 'DEGRADED' (Get-SystemReadyState).operational_health.status 'Stale heartbeat is degraded'
    $script:HeartbeatStatus = 'HEARTBEAT_FRESH'
    $script:TransportOk = $null
    Assert-Equal 'UNKNOWN' (Get-SystemReadyState).operational_health.status 'Missing transport evidence is unknown'
    $script:TransportOk = $true
    $script:PortOpen = $false
    Assert-Equal 'FAILED' (Get-SystemReadyState).operational_health.status 'Observed closed transport port is failed'
    $script:PortOpen = $true
    $script:LoopRunning = $false
    $degraded = (Get-SystemReadyState).operational_health
    Assert-Equal 'DEGRADED' $degraded.status 'Interactive recovery failure'
    Assert-True $degraded.transport_available 'Transport remains available'
    Assert-Equal $degraded.alert_key (Get-SystemReadyState).operational_health.alert_key 'Stable alert identity'
    $env:CONSOLE_MCP_HEALTH_PROFILE = 'remote-only'
    Assert-Equal 'REMOTE_ONLY' (Get-SystemReadyState).operational_health.status 'Intentional remote-only does not require local recovery'
    $script:TransportOk = $false
    Assert-Equal 'FAILED' (Get-SystemReadyState).operational_health.status 'Remote-only still requires measured transport'
    $script:TransportOk = $true
    $env:CONSOLE_MCP_HEALTH_PROFILE = 'interactive'
    $script:BrowserFixture.next_action = 'USE_LINUX_DESKTOP_AGENT'
    Assert-Equal 'UNKNOWN' (Get-SystemReadyState).operational_health.status 'No Linux proof from legacy watchdog'
    $script:BrowserFixture = New-BrowserFixture
    $script:LoopRunning = $true
    Assert-Equal 'HEALTHY' (Get-SystemReadyState).operational_health.status 'Recovered interactive profile'

    $script:ChallengeOverride = @{ observed = $false }
    $missingChallenge = (Get-SystemReadyState).operational_health
    Assert-Equal 'FAILED' $missingChallenge.status 'Healthy metadata without the required challenge is failed transport'
    Assert-Equal 'critical' $missingChallenge.alert_severity 'Confirmed transport failure is critical'

    $script:ChallengeOverride = @{ observed = $null }
    $unobservedChallenge = (Get-SystemReadyState).operational_health
    Assert-Equal 'UNKNOWN' $unobservedChallenge.status 'Unobserved challenge with healthy metadata is unknown'
    Assert-True ($null -eq $unobservedChallenge.transport_available) 'Unknown transport must not become false or true'

    $script:ChallengeOverride = $null
    $env:CONSOLE_MCP_HEALTH_PROFILE = 'unrecognized-fixture'
    $unrecognized = (Get-SystemReadyState).operational_health
    Assert-True $unrecognized.transport_available 'Transport evidence survives an unrecognized profile'
    Assert-Equal 'UNKNOWN' $unrecognized.status 'Unrecognized profile cannot report healthy'
    Assert-Equal 0 @($unrecognized.required_capabilities).Count 'No capability contract claimed for an unrecognized profile'
} finally {
    $env:CONSOLE_MCP_HEALTH_PROFILE = $originalHealthProfile
}

Write-Output 'Get-SystemReadyState scenarios (a)/(b): PASS'

# ---------------------------------------------------------------------------------------------
# Get-WatchdogLaunchFailureClassification: a browser that is automation-healthy but merely lacks
# a visible window must not be classified as a browser launch failure.
# ---------------------------------------------------------------------------------------------
Invoke-Expression (Get-FunctionSourceText -Path $watchdogFile -Name 'Get-WatchdogLaunchFailureClassification')

$Root = Join-Path ([System.IO.Path]::GetTempPath()) 'system-ready-browser-visible-regression-noexist'
function Get-ConsoleSessionReport { [pscustomobject]@{ ok = $true; reasons = @() } }
function Get-AutologonReport { [pscustomobject]@{ ok = $true; reasons = @() } }

$loopStub = [pscustomobject]@{ running = $true; pid = 1; pid_file = 'stub'; stale_pid_file = $false }
$heartbeatStub = [pscustomobject]@{ ok = $true }
$notVisibleButAutomationOk = New-BrowserFixture -CdpOk $true -ChatgptTargetCount 3 -HasActiveConsole $true -VisibleWindow $false

$classification = Get-WatchdogLaunchFailureClassification -ConsoleSession (Get-ConsoleSessionReport) -Autologon (Get-AutologonReport) -Loop $loopStub -Heartbeat $heartbeatStub -Browser $notVisibleButAutomationOk -Oauth ([pscustomobject]@{ ok = $true })
Assert-True ($classification.reason -ne 'BROWSER_LAUNCH_TIMEOUT') "classification: automation-healthy browser with no visible window must not classify as BROWSER_LAUNCH_TIMEOUT (got reason=$($classification.reason))"

$brokenBrowser = New-BrowserFixture -CdpOk $false -ChatgptTargetCount 0 -HasActiveConsole $true -VisibleWindow $false
$classificationBroken = Get-WatchdogLaunchFailureClassification -ConsoleSession (Get-ConsoleSessionReport) -Autologon (Get-AutologonReport) -Loop $loopStub -Heartbeat $heartbeatStub -Browser $brokenBrowser -Oauth ([pscustomobject]@{ ok = $true })
Assert-Equal 'BROWSER_LAUNCH_TIMEOUT' $classificationBroken.reason "classification: a genuinely broken browser (no CDP, no target) must still classify as BROWSER_LAUNCH_TIMEOUT"

Write-Output 'Get-WatchdogLaunchFailureClassification scenario: PASS'

# ---------------------------------------------------------------------------------------------
# Scenario (c): Invoke-BrowserEnsureVisible is an explicitly UI-dependent command and must keep
# requiring a visible window - it must NOT be softened by the SYSTEM_READY change above.
# ---------------------------------------------------------------------------------------------
Invoke-Expression (Get-FunctionSourceText -Path $recoveryFile -Name 'Invoke-BrowserEnsureVisible')

$currentSessionId = (Get-Process -Id $PID).SessionId
$script:EnsureVisibleBrowserFixture = New-BrowserFixture -CdpOk $true -ChatgptTargetCount 1 -HasActiveConsole $true -VisibleWindow $false
function Get-BrowserStackHealthReport { return $script:EnsureVisibleBrowserFixture }
function Get-ConsoleSessionReport { param() [pscustomobject]@{ active_console = [pscustomobject]@{ id = $currentSessionId } } }
function Invoke-BrowserRelaunchVisible { param([string]$Purpose) return $null }
function Start-VisibleEdge { return $null }
function Write-StateArtifact { param($Directory, $Name, $Payload) return $null }
function New-StackOperationId { param([string]$Purpose) return "stub-$Purpose" }
$BrowserStateDir = Join-Path ([System.IO.Path]::GetTempPath()) 'system-ready-browser-visible-regression-state'

$ensureResult = Invoke-BrowserEnsureVisible -Purpose 'regression-test' -PassThroughFailure
Assert-True (-not $ensureResult.ok) "scenario (c): browser-ensure-visible must still fail when no visible window can be produced"
Assert-Equal 'BROWSER_UNHEALTHY' $ensureResult.status "scenario (c): browser-ensure-visible status when visible-window recovery is impossible"
Assert-True $ensureResult.recovery_required "scenario (c): browser-ensure-visible must still recognize EDGE_VISIBLE_WINDOW_REQUIRED as recovery-required"

Write-Output 'Invoke-BrowserEnsureVisible scenario (c): PASS'

# ---------------------------------------------------------------------------------------------
# Scenario (d): when the managed browser is already visible and CDP is healthy but the ChatGPT
# page target is missing, recovery must reuse the existing CDP instance instead of spawning Edge.
# ---------------------------------------------------------------------------------------------
$script:ExistingCdpOpenCalls = 0
$script:StartVisibleEdgeCalls = 0
$script:EnsureVisibleBrowserFixture = New-BrowserFixture -CdpOk $true -ChatgptTargetCount 0 -HasActiveConsole $true -VisibleWindow $true

function Open-ChatgptPageInExistingCdp {
    $script:ExistingCdpOpenCalls += 1
    $script:EnsureVisibleBrowserFixture = New-BrowserFixture -CdpOk $true -ChatgptTargetCount 1 -HasActiveConsole $true -VisibleWindow $true
    return [pscustomobject]@{ ok = $true; status = 'CHATGPT_PAGE_TARGET_CREATED'; target_id = 'stub-chat-target'; url = 'https://chatgpt.com/'; transport = 'existing_cdp' }
}
function Start-VisibleEdge {
    $script:StartVisibleEdgeCalls += 1
    return [pscustomobject]@{ ok = $true; status = 'EDGE_STARTED_VISIBLE' }
}

$ensureResultD = Invoke-BrowserEnsureVisible -Purpose 'regression-existing-cdp' -PassThroughFailure
Assert-True $ensureResultD.ok "scenario (d): existing CDP page recovery must restore browser health"
Assert-Equal 'OPEN_CHATGPT_PAGE_EXISTING_CDP' $ensureResultD.recovery_action "scenario (d): recovery action must report existing-CDP page creation"
Assert-Equal 1 $script:ExistingCdpOpenCalls "scenario (d): existing CDP opener must run exactly once"
Assert-Equal 0 $script:StartVisibleEdgeCalls "scenario (d): Start-VisibleEdge must not run when CDP is already healthy"

Write-Output 'Invoke-BrowserEnsureVisible scenario (d): PASS'

# Exercise the shipped consumer and notification deduplicator without sending
# an external notification or invoking any real recovery operation.
$verificationFile = Join-Path (Split-Path -Parent $PSScriptRoot) 'tool/dev-console.d/40-watchdog-verification.ps1'
$supportFile = Join-Path (Split-Path -Parent $PSScriptRoot) 'tool/dev-console.d/55-process-support.ps1'
Invoke-Expression (Get-FunctionSourceText -Path $verificationFile -Name 'Invoke-WatchdogVerifyAndHeal')
Invoke-Expression (Get-FunctionSourceText -Path $supportFile -Name 'Invoke-WatchdogAlertIfNeeded')
$alertFixture = Join-Path ([System.IO.Path]::GetTempPath()) ('health-alert-fixture-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $alertFixture | Out-Null
$AlertStateFile = Join-Path $alertFixture 'legacy.json'
$script:AlertCalls = @()
$script:Delivery = $true
function Send-WatchdogAlert { param($Status,$Reason) $script:AlertCalls += $Status; return $script:Delivery }
function Invoke-ScheduledTaskDeclarationSelfHeal { [pscustomobject]@{ ok = $true } }
function Start-WatchdogLoop { '{"ok":true}' }
function Start-Sleep { param($Seconds) }
function Write-WatchdogState { param($Status,$Ok,$Actions,$Detail) }
function Get-SystemReadyState { return $script:ReadyFixture }
function New-ReadyFixture($Profile,$Health,$Ready) {
    [pscustomobject]@{ ok=$Ready; status='fixture'; not_ready=@(); failure_classification=$null; operational_health=[pscustomobject]@{
        profile=$Profile; status=$Health; alert_severity='warning'; native_browser_available=$false; recovery_supervision_available=$false
    }}
}
try {
    Set-Content -LiteralPath $AlertStateFile -Value '{"status":"legacy"}'
    $script:ReadyFixture = New-ReadyFixture 'interactive' 'DEGRADED' $true
    $r = Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0
    Assert-True $r.ok 'Health notification does not change legacy readiness'
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal 1 $script:AlertCalls.Count 'Repeat degraded observation is deduplicated'
    Assert-Equal 'system-ready:interactive:DEGRADED' $script:AlertCalls[0] 'Profile-aware key'
    Assert-True ((Get-Content -LiteralPath "$AlertStateFile.operational" -Raw | ConvertFrom-Json).delivered) 'Explicit successful delivery'
    $script:ReadyFixture = New-ReadyFixture 'interactive' 'FAILED' $false
    $script:Delivery = $false
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal 2 $script:AlertCalls.Count 'Failed delivery is also throttled'
    Assert-True (-not (Get-Content -LiteralPath "$AlertStateFile.operational" -Raw | ConvertFrom-Json).delivered) 'Failed delivery not recorded as success'
    $script:ReadyFixture = New-ReadyFixture 'interactive' 'DEGRADED' $true
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    $script:ReadyFixture = New-ReadyFixture 'interactive' 'FAILED' $false
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal 2 $script:AlertCalls.Count 'Distinct failing states each notify once while flapping'
    $script:ReadyFixture = New-ReadyFixture 'remote-only' 'REMOTE_ONLY' $false
    $r = Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0
    Assert-True (-not $r.ok) 'Remote-only does not bypass explicit verification'
    Assert-Equal 2 $script:AlertCalls.Count 'Intentional remote-only creates no health alert'
    Assert-True (-not (Test-Path -LiteralPath "$AlertStateFile.operational")) 'Restoration clears health state'
    Assert-Equal 'legacy' (Get-Content -LiteralPath $AlertStateFile -Raw | ConvertFrom-Json).status 'Legacy state preserved'
    $script:ReadyFixture = New-ReadyFixture 'interactive' 'DEGRADED' $true
    $script:Delivery = $true
    $held = [System.IO.File]::Open("$AlertStateFile.operational.lock",'OpenOrCreate','ReadWrite','None')
    try {
        Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
        Assert-Equal 2 $script:AlertCalls.Count 'Contended alert lease defers delivery'
    } finally { $held.Dispose() }
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal 3 $script:AlertCalls.Count 'New degradation after restoration is notified'
    $script:ReadyFixture = New-ReadyFixture 'interactive' 'HEALTHY' $true
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-True (-not (Test-Path -LiteralPath "$AlertStateFile.operational")) 'Healthy observation clears scoped state'

    $beforeUnknown = $script:AlertCalls.Count
    $script:ReadyFixture = [pscustomobject]@{ ok=$true; status='fixture'; not_ready=@(); failure_classification=$null }
    $legacy = Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0
    Assert-True $legacy.ok 'Missing observer does not change legacy readiness'
    Assert-Equal 'system-ready:unknown:UNKNOWN' $script:AlertCalls[-1] 'Missing observer uses the unknown alert key'
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal ($beforeUnknown + 1) $script:AlertCalls.Count 'Missing observer warning is deduplicated'

    $operationalFile = "$AlertStateFile.operational"
    $expired = Get-Content -LiteralPath $operationalFile -Raw | ConvertFrom-Json
    $expired.PSObject.Properties.Remove('recent')
    $expired | ConvertTo-Json -Compress | Set-Content -LiteralPath $operationalFile
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal ($beforeUnknown + 1) $script:AlertCalls.Count 'Legacy single receipt retains its cooldown'
    $expired.at = (Get-Date).ToUniversalTime().AddMinutes(-31).ToString('o')
    $expired | ConvertTo-Json -Compress | Set-Content -LiteralPath $operationalFile
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal ($beforeUnknown + 2) $script:AlertCalls.Count 'Same warning is eligible again after the interval'
    Invoke-WatchdogVerifyAndHeal -MaxAttempts 1 -SettleSeconds 0 | Out-Null
    Assert-Equal ($beforeUnknown + 2) $script:AlertCalls.Count 'New warning attempt renews the suppression interval'

    $at = (Get-Date).ToUniversalTime().ToString('o')
    $capacity = [pscustomobject]@{ status='fixture-0'; at=$at; delivered=$true; recent=@(
        1..15 | ForEach-Object { [pscustomobject]@{ status="fixture-$_"; at=$at; delivered=$true } }
    ) }
    $capacity | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $operationalFile
    Invoke-WatchdogAlertIfNeeded -OperationalHealth -Status 'fixture-new' -Ok $false
    Assert-Equal ($beforeUnknown + 2) $script:AlertCalls.Count 'Full history does not evict a live cooldown'
    $capacity.at = (Get-Date).ToUniversalTime().AddMinutes(-31).ToString('o')
    $capacity | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $operationalFile
    Invoke-WatchdogAlertIfNeeded -OperationalHealth -Status 'fixture-new' -Ok $false
    Invoke-WatchdogAlertIfNeeded -OperationalHealth -Status 'fixture-new' -Ok $false
    Assert-Equal ($beforeUnknown + 3) $script:AlertCalls.Count 'A pruned receipt allows one new attempt'

} finally { Remove-Item -LiteralPath $alertFixture -Recurse -Force }
Write-Output 'OPERATIONAL_HEALTH_ALERT_CONSUMPTION_PASS'
Write-Output 'OPERATIONAL_HEALTH_EDGE_CASES_PASS'
Write-Output '{"ok":true,"status":"SYSTEM_READY_BROWSER_VISIBLE_REGRESSION_GREEN"}'
