$ErrorActionPreference = 'Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'release-resume-crash-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'RELEASE_RESUME_CRASH_REGRESSION_FAILED' }
Write-Output 'RELEASE_RESUME_CRASH_REGRESSION_PASS (temporary synthetic files; process crash only)'
