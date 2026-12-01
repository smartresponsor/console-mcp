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
    $semgrepOutput = & $semgrep.Source scan --config p/security-audit --metrics=off --error --exclude .git --exclude .venv --exclude vendor --exclude node_modules --exclude var --exclude dist --exclude build --exclude tmp . 2>&1
    $semgrepExit = $LASTEXITCODE
    $result.semgrep = [ordered]@{
        ok = ($semgrepExit -eq 0)
        exit_code = $semgrepExit
        output = (($semgrepOutput | Select-Object -Last 120) -join "`n")
    }
    $result.ok = ($gitleaksOk -and $semgrepExit -eq 0)
} finally { Pop-Location }
$result | ConvertTo-Json -Depth 6
if (-not $result.ok) { exit 1 }
