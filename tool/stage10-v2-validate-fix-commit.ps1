$ErrorActionPreference='Stop'
$wd=(Get-Location).Path
$g=@('-c',"safe.directory=$wd")
if((& git @g rev-parse HEAD).Trim() -ne '09d33b99aec157afc6a6bfe2b09f9e6969d14433'){throw 'BASELINE_CHANGED'}
$files=@('ops/ubuntu/deployment/stage10-authorize-v2-validate.py','tool/stage10-v2-validate-fixture.py','docs/stage10-v2-validate-admin-runbook-20261118.md','tool/stage10-origin-master-diagnostic.ps1','tool/stage10-v2-validate-fix-commit.ps1')
& git @g add -- $files
if($LASTEXITCODE -ne 0){throw 'GIT_STAGE_FAIL'}
& git @g diff --cached --check
if($LASTEXITCODE -ne 0){throw 'GIT_DIFF_CHECK_FAIL'}
& git @g commit -S -m 'fix(release): accept forward-moving origin master for pinned v2 validation'
if($LASTEXITCODE -ne 0){throw 'GIT_COMMIT_FAIL'}
Write-Output ('FIX_COMMIT='+(& git @g rev-parse HEAD))
Write-Output ('FIX_SIGNATURE='+(& git @g log -1 --format='%G?' HEAD))
Write-Output ('HELPER_SHA256='+((& sha256sum ops/ubuntu/deployment/stage10-authorize-v2-validate.py) -split ' ')[0])
& git @g status --porcelain=v1
