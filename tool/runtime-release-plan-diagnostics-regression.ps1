# Exercise planner output with an inert preflight, never production control.
$ErrorActionPreference = 'Stop'
$sandbox = Join-Path ([IO.Path]::GetTempPath()) ('release-plan-diagnostics-' + [guid]::NewGuid().ToString('N'))
$null = New-Item -ItemType Directory -Path (Join-Path $sandbox 'dist')
try {
    $tools = Join-Path $sandbox 'tool'
    $null = New-Item -ItemType Directory -Path $tools
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'runtime-release-plan.ps1') -Destination $tools
    'inert entrypoint' | Set-Content -LiteralPath (Join-Path $sandbox 'dist/index.js')
    @'
param($WorkspacePath,$CandidatePath,$ExpectedCommit)
@{ok=$true;status='DEPLOY_PREFLIGHT_READY';candidate=$CandidatePath} | ConvertTo-Json
$global:LASTEXITCODE=0
'@ | Set-Content -LiteralPath (Join-Path $tools 'runtime-deployment-preflight.ps1')
    $result = & (Join-Path $tools 'runtime-release-plan.ps1') -WorkspacePath $sandbox -CandidatePath $sandbox -ExpectedCommit ('a'*40) | ConvertFrom-Json
    if ($result.status -cne 'RELEASE_PLAN_READY' -or $result.deployment_ready -cne $false -or
        $result.commit_enabled -cne $false -or $result.runtime_mutated -cne $false -or
        $result.authorization_can_enable -cne $false -or
        $result.activation_status -cne 'RELEASE_SWITCH_POLICY_DISABLED' -or $result.implementation_schema -ne 3 -or
        @($result.blockers).Count -ne 5) { throw 'Planner confused preparation with activation capability.' }
    $null = New-Item -ItemType Directory -Path (Join-Path $sandbox 'policy')
    '{"productionActivationEnabled":true}' |
        Set-Content -LiteralPath (Join-Path $sandbox 'policy/runtime-release-v3.json')
    $enabled = & (Join-Path $tools 'runtime-release-plan.ps1') -WorkspacePath $sandbox -CandidatePath $sandbox -ExpectedCommit ('a'*40) | ConvertFrom-Json
    if ($enabled.status -cne 'RELEASE_PLAN_READY' -or $enabled.commit_enabled -cne $true -or
        $enabled.activation_status -cne 'RELEASE_SWITCH_GATES_PENDING' -or
        $enabled.deployment_ready -cne $false -or $enabled.runtime_mutated -cne $false -or
        $enabled.authorization_can_enable -cne $false -or
        @($enabled.blockers).Count -ne 4 -or
        (@($enabled.blockers) -match 'policy remains disabled').Count -gt 0) {
        throw 'An enabled policy must not be reported as disabled or grant activation.'
    }
    @{ok=$true;status='RELEASE_PLAN_DIAGNOSTICS_PASSED';productionChanged=$false} | ConvertTo-Json
} finally {
    $resolved = [IO.Path]::GetFullPath($sandbox)
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd([IO.Path]::DirectorySeparatorChar) + [IO.Path]::DirectorySeparatorChar
    if (-not $resolved.StartsWith($temp,[StringComparison]::OrdinalIgnoreCase) -or
        [IO.Path]::GetFileName($resolved) -notmatch '^release-plan-diagnostics-[0-9a-f]{32}$') { throw 'Fixture cleanup escaped its exact generated temp path.' }
    [IO.Directory]::Delete($resolved,$true)
}
