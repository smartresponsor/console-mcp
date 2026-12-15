param(
    [Parameter(Mandatory=$true)]
    [ValidateNotNullOrEmpty()]
    [string] $Root,
    [int] $MaxDepth = 4,
    [ValidateRange(1,8)][int] $ThrottleLimit = 4,
    [switch] $NoHistory,
    [switch] $IncludeLocalOnly
)
$ErrorActionPreference = 'Stop'
if (-not [System.IO.Path]::IsPathFullyQualified($Root)) { throw 'Set Root to an explicit absolute fleet directory' }
$Root = (Resolve-Path -LiteralPath $Root).Path
$rootItem = Get-Item -LiteralPath $Root -Force
if (-not $rootItem.PSIsContainer -or ($rootItem.Attributes -band [System.IO.FileAttributes]::ReparsePoint)) { throw 'Invalid fleet root' }
$scan = Join-Path $PSScriptRoot 'security-scan.ps1'
$excluded = @('.git','node_modules','vendor','.venv','var','dist','build','.idea','.console-mcp','_quarantine','.security-rollout')
function Find-GitRepositories([string] $Start, [int] $DepthLimit) {
    $queue = [System.Collections.Generic.Queue[object]]::new()
    $queue.Enqueue([pscustomobject]@{ path=$Start; depth=0 })
    $found = @()
    while ($queue.Count -gt 0) {
        $entry = $queue.Dequeue()
        $path = [string]$entry.path
        if (Test-Path -LiteralPath (Join-Path $path '.git')) {
            $found += $path
        }
        if ([int]$entry.depth -ge $DepthLimit) { continue }
        foreach ($child in @(Get-ChildItem -LiteralPath $path -Directory -Force -ErrorAction SilentlyContinue)) {
            if ($excluded -contains $child.Name) { continue }
            if ($child.Attributes -band [System.IO.FileAttributes]::ReparsePoint) { continue }
            $queue.Enqueue([pscustomobject]@{ path=$child.FullName; depth=([int]$entry.depth + 1) })
        }
    }
    $found
}
$discovered = @(Find-GitRepositories -Start $Root -DepthLimit $MaxDepth | Sort-Object -Unique)
$seen = @{}
$repos = @()
foreach ($repo in $discovered) {
    $origin = (& git -C $repo remote get-url origin 2>$null)
    if ($LASTEXITCODE -eq 0 -and $origin) {
        $normalizedOrigin = (($origin.Trim() -replace '\.git$','') -replace '^git@github\.com:','https://github.com/').ToLowerInvariant()
        if ($normalizedOrigin -notmatch '^https://github\.com/smartresponsor/' -and -not $IncludeLocalOnly) { continue }
        $key = $normalizedOrigin
    } elseif ($IncludeLocalOnly) {
        $key = "path:$($repo.ToLowerInvariant())"
    } else {
        continue
    }
    if ($seen.ContainsKey($key)) { continue }
    $seen[$key] = $repo
    $repos += $repo
}
if ($repos.Count -eq 0) { throw 'SECURITY_FLEET_NO_REPOSITORIES' }
$results = @($repos | ForEach-Object -Parallel {
    $repo = $_
    $scanPath = $using:scan
    $noHistory = $using:NoHistory
    $started = Get-Date
    $scanArgs = @('-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-File',$scanPath,'-Repository',$repo)
    if ($noHistory) { $scanArgs += '-NoHistory' }
    $output = & pwsh @scanArgs 2>&1
    $exit = $LASTEXITCODE
    $receipt = $null
    try {
        $receipt = (($output | Where-Object { $_ -is [string] }) -join "`n") | ConvertFrom-Json -Depth 100 -ErrorAction Stop
    } catch { }
    $observed = ($null -ne $receipt -and $receipt.repository -ceq $repo -and
        $receipt.ok -is [bool] -and $receipt.gitleaks.ok -is [bool] -and $receipt.semgrep.ok -is [bool])
    $pass = ($exit -eq 0 -and $observed -and $receipt.ok -and
        $receipt.gitleaks.ok -and $receipt.gitleaks.status -ceq 'GITLEAKS_PASS' -and
        $receipt.gitleaks.git_preflight -eq $true -and ($noHistory -or $receipt.gitleaks.history_observed -eq $true) -and
        $receipt.semgrep.ok -and $receipt.semgrep.observed -eq $true -and
        $receipt.semgrep.scanned_count -gt 0 -and $receipt.semgrep.error_count -eq 0 -and
        $receipt.semgrep.finding_count -eq 0)
    [pscustomobject]@{
        repository = $repo
        ok = $pass
        exit_code = $exit
        receipt_observed = $observed
        duration_ms = [int]((Get-Date) - $started).TotalMilliseconds
        gitleaks_status = if ($observed) { $receipt.gitleaks.status } else { 'FLEET_RECEIPT_UNPROVEN' }
        semgrep_observed = if ($observed) { $receipt.semgrep.observed } else { $false }
        semgrep_finding_count = if ($observed) { $receipt.semgrep.finding_count } else { $null }
        output = (($output | Select-Object -Last 30) -join "`n")
    }
} -ThrottleLimit $ThrottleLimit)
$failed = @($results | Where-Object { -not $_.ok })
[ordered]@{
    ok = ($failed.Count -eq 0)
    root = $Root
    repository_count = $results.Count
    failed_count = $failed.Count
    results = @($results | Sort-Object repository)
} | ConvertTo-Json -Depth 7
if ($failed.Count -gt 0) { exit 1 }
