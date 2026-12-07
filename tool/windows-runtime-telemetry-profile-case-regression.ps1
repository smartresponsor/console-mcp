[CmdletBinding()]
param()
$ErrorActionPreference = 'Stop'
$Root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$RequiredBrowserDevToolsPort = 9223
# Load the real telemetry functions without registering or invoking a watchdog lane.
function Register-WatchdogCadenceLane { param($Name, $IntervalSeconds, $InsertBefore, $Invoke) }

. (Join-Path $PSScriptRoot 'dev-console.d/98-runtime-environment-telemetry.ps1')

$profile = Join-Path (Split-Path -Parent $Root) 'browser'
$mixedCaseProfile = $profile.ToUpperInvariant()
$unrelatedProfile = Join-Path (Split-Path -Parent $Root) 'foreign-profile'
function Get-NetTCPConnection {
    param($State, $LocalPort, $ErrorAction)
    if ($script:fixtureListening) { [pscustomobject]@{ OwningProcess = 123 } }
}
function Get-CimInstance {
    param($ClassName, $Filter, $ErrorAction)
    [pscustomobject]@{ Name = $script:fixtureName; CommandLine = $script:fixtureCommand }
}
function Sanitize-Text { param([string]$Value) $Value }

$cases = @(
    @{ Label = 'exact path'; Path = $profile; Process = 'msedge.exe'; Port = 9223; Listening = $true; State = 'RESERVED_PORT_EXPECTED_OWNER' },
    @{ Label = 'different path casing'; Path = $mixedCaseProfile; Process = 'msedge.exe'; Port = 9223; Listening = $true; State = 'RESERVED_PORT_EXPECTED_OWNER' },
    @{ Label = 'unrelated profile'; Path = $unrelatedProfile; Process = 'msedge.exe'; Port = 9223; Listening = $true; State = 'RESERVED_PORT_FOREIGN_OWNER' },
    @{ Label = 'wrong process'; Path = $mixedCaseProfile; Process = 'other.exe'; Port = 9223; Listening = $true; State = 'RESERVED_PORT_FOREIGN_OWNER' },
    @{ Label = 'wrong port flag'; Path = $mixedCaseProfile; Process = 'msedge.exe'; Port = 9224; Listening = $true; State = 'RESERVED_PORT_FOREIGN_OWNER' },
    @{ Label = 'no listener'; Path = $profile; Process = 'msedge.exe'; Port = 9223; Listening = $false; State = 'REQUIRED_PORT_UNBOUND' }
)
foreach ($case in $cases) {
    $script:fixtureListening = $case.Listening
    $script:fixtureName = $case.Process
    $script:fixtureCommand = '--remote-debugging-port={0} --user-data-dir="{1}"' -f $case.Port, $case.Path
    $record = @(Get-RuntimeEnvironmentPortOwnership -Ports 9223)
    if ($record.Count -ne 1 -or $record[0].state -cne $case.State) {
        throw ('{0}: expected {1}, got {2}' -f $case.Label, $case.State, ($record.state -join ', '))
    }
    if ($record[0].command_line_persisted -or $null -ne $record[0].command_line) {
        throw ('Command line must not be persisted: ' + $case.Label)
    }
}
Write-Output ('WINDOWS_TELEMETRY_PROFILE_CASE_PASS {0}/{0}' -f $cases.Count)
