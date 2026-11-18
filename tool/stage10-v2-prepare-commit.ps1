$ErrorActionPreference='Stop'
$wd=(Get-Location).Path
$g=@('-c',"safe.directory=$wd")
if((& git @g rev-parse HEAD).Trim() -ne '98edfcd234295ef8eef893a98d7891f258ae0be1'){throw 'BASELINE_CHANGED'}
$files=@('ops/ubuntu/deployment/stage10-authorize-v2-prepare.py','tool/stage10-v2-prepare-fixture.py','tool/stage10-v2-prepare-test.ps1','docs/stage10-v2-prepare-admin-runbook-20261118.md','tool/stage10-v2-prepare-commit.ps1')
& git @g add -- $files
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
& git @g diff --cached --check
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
& git @g diff --cached --stat
& git @g commit -S -m 'ops(release): stage exact SHA v2 prepare-only authorization'
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
Write-Output ('STAGE10_V2_PREPARE_COMMIT='+(& git @g rev-parse HEAD))
Write-Output ('STAGE10_V2_PREPARE_SIGNATURE='+(& git @g log -1 --format='%G?' HEAD))
& git @g status --porcelain=v1
