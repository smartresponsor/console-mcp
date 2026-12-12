$ErrorActionPreference = 'Stop'
& /usr/bin/python3 -I -B (Join-Path $PSScriptRoot 'release-resume-observation-regression.py')
if ($LASTEXITCODE -ne 0) { throw 'RELEASE_RESUME_OBSERVATION_REGRESSION_FAILED' }
Write-Output 'RELEASE_RESUME_OBSERVATION_REGRESSION_PASS (advisory fixture only)'
