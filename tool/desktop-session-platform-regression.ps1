$ErrorActionPreference = 'Stop'
# Isolate the Linux branch in this process; native queries must never execute.
Set-Variable -Name IsWindows -Value $false -Force -Scope Script
function Invoke-RestMethod { throw 'Windows browser inventory was invoked on Linux' }
function Get-Process { throw 'Windows process inventory was invoked on Linux' }
function query { throw 'Windows session query was invoked on Linux' }
function Get-CimInstance { throw 'Windows CIM was invoked on Linux' }
. (Join-Path $PSScriptRoot 'dev-console.d/20-browser-health.ps1')
. (Join-Path $PSScriptRoot 'dev-console.d/50-desktop-session.ps1')
$now = [datetime]::new(2026, 12, 9, 0, 0, 0, [DateTimeKind]::Utc)
$maximum = 3600
foreach ($fixture in @(
    @{ observed = $now.AddSeconds(1); fresh = $false; age = -1 },
    @{ observed = $now.AddTicks(1); fresh = $false; age = 0 },
    @{ observed = $now; fresh = $true; age = 0 },
    @{ observed = $now.AddSeconds(-$maximum); fresh = $true; age = 3600 },
    @{ observed = $now.AddSeconds(-$maximum).AddTicks(-1); fresh = $false; age = 3600 }
)) {
    $freshness = Get-DesktopSnapshotFreshness $fixture.observed $now $maximum
    if ($freshness.fresh -ne $fixture.fresh -or $freshness.age_seconds -ne $fixture.age) {
        throw "Unexpected desktop snapshot freshness for $($fixture.observed.ToString('o'))"
    }
}
$health = Get-InteractiveConsoleSessionReport
$session = Get-ConsoleSessionReport
if ($health.status -ne 'WINDOWS_CONSOLE_QUERY_NOT_APPLICABLE' -or $health.authoritative_source -ne 'linux_desktop_agent') {
    throw 'Linux desktop eligibility must be delegated to its desktop agent'
}
if ($session.status -ne 'WINDOWS_CONSOLE_QUERY_NOT_APPLICABLE' -or $session.reasons -notcontains 'use_linux_desktop_agent') {
    throw 'Linux session diagnostics must provide actionable platform evidence'
}
foreach ($result in @($health, $session)) {
    if ($result.visibility_verified -or $result.user_interaction_ready) { throw 'Platform diagnostics cannot authorize interaction' }
}
if ($health.has_active_console -or $session.ok -or $session.session_count -ne 0) {
    throw 'Windows session evidence must not be inferred on Linux'
}
$browser = Get-BrowserStackHealthReport
if ($browser.status -ne 'UNKNOWN' -or $browser.next_action -ne 'USE_LINUX_DESKTOP_AGENT' -or
    $null -ne $browser.microsoft_edge.visible_window_count -or $null -ne $browser.active_console.has_active_console) {
    throw 'Unsupported legacy inventory must remain unknown'
}
Write-Output 'DESKTOP_SESSION_PLATFORM_REGRESSION_PASS'
