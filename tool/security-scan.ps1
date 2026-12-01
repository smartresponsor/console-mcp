param(
    [string] $Repository = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path,
    [switch] $NoHistory
)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path -LiteralPath $Repository).Path
if (-not (Test-Path -LiteralPath (Join-Path $repo '.git'))) { throw "Not a Git repository: $repo" }
$gitleaks = Get-Command gitleaks -ErrorAction Stop
$semgrep = Get-Command semgrep -ErrorAction Stop
$result = [ordered]@{ repository = $repo; gitleaks = $null; semgrep = $null; ok = $false }
Push-Location $repo
try {
    $gitleaksArgs = if ($NoHistory) { @('dir','--redact','--verbose','--no-banner','--no-color','--gitleaks-ignore-path',(Join-Path $repo '.gitleaksignore'),'.') } else { @('git','--redact','--verbose','--no-banner','--no-color','.') }
    # A scanner exit code alone is not evidence that repository history was read.
    # Keep Git's ownership checks intact; never add safe.directory here.
    $gitPreflight = $true
    if (-not $NoHistory) {
        $head = (& git rev-parse --verify HEAD 2>&1 | Out-String).Trim()
        $gitPreflight = ($LASTEXITCODE -eq 0 -and $head -match '^[0-9a-f]{40,64}$')
    }
    $gitleaksOutput = @()
    $gitleaksExit = $null
    $historyObserved = $false
    if ($gitPreflight) {
        $gitleaksOutput = & $gitleaks.Source @gitleaksArgs 2>&1
        $gitleaksExit = $LASTEXITCODE
        $historyObserved = (-not $NoHistory -and (($gitleaksOutput -join "`n") -match '(?im)\b[1-9][0-9]* commits? scanned\b'))
    }
    $scanError = (($gitleaksOutput -join "`n") -match '(?im)\b(?:ERR|FTL|FATAL)\b')
    $gitleaksOk = ($gitPreflight -and $gitleaksExit -eq 0 -and -not $scanError -and ($NoHistory -or $historyObserved))
    $result.gitleaks = [ordered]@{
        ok = $gitleaksOk
        exit_code = $gitleaksExit
        git_preflight = $gitPreflight
        history_observed = $historyObserved
        status = if (-not $gitPreflight) { 'GIT_HISTORY_UNAVAILABLE' } elseif ($scanError -or (-not $NoHistory -and -not $historyObserved)) { 'GITLEAKS_SCAN_UNPROVEN' } elseif ($gitleaksExit -ne 0) { 'GITLEAKS_FAILED' } else { 'GITLEAKS_PASS' }
        output = (($gitleaksOutput | Select-Object -Last 80) -join "`n")
    }
    # Report compact rule/location evidence, not source snippets or a truncated
    # human-readable tail. Malformed or incomplete scan evidence is a failure.
    $semgrepOutput = & $semgrep.Source scan --json --config p/security-audit --metrics=off --error --exclude .git --exclude .venv --exclude vendor --exclude node_modules --exclude var --exclude dist --exclude build --exclude tmp . 2>&1
    $semgrepExit = $LASTEXITCODE
    $report = $null
    try {
        $report = (($semgrepOutput | Where-Object { $_ -is [string] }) -join "`n") | ConvertFrom-Json -Depth 100 -ErrorAction Stop
    } catch { }
    $observed = ($null -ne $report -and $null -ne $report.results -and $null -ne $report.errors -and $null -ne $report.paths -and @($report.paths.scanned).Count -gt 0)
    $findings = @()
    $errorCount = 0
    if ($observed) {
        $findings = @($report.results | ForEach-Object {
            [ordered]@{ rule = $_.check_id; path = $_.path; line = $_.start.line; severity = $_.extra.severity }
        })
        $errorCount = @($report.errors).Count
    }
    $semgrepOk = ($semgrepExit -eq 0 -and $observed -and $errorCount -eq 0 -and $findings.Count -eq 0)
    $result.semgrep = [ordered]@{
        ok = $semgrepOk
        exit_code = $semgrepExit
        observed = $observed
        scanned_count = if ($observed) { @($report.paths.scanned).Count } else { 0 }
        error_count = $errorCount
        errors = if ($observed) { @($report.errors | Select-Object -First 20 | ForEach-Object { [ordered]@{ type = $_.type; code = $_.code; level = $_.level; path = $_.path } }) } else { @() }
        finding_count = $findings.Count
        findings_truncated = ($findings.Count -gt 200)
        findings = @($findings | Select-Object -First 200)
    }
    $result.ok = ($gitleaksOk -and $semgrepOk)
} finally { Pop-Location }
$result | ConvertTo-Json -Depth 8 -Compress
if (-not $result.ok) { exit 1 }
