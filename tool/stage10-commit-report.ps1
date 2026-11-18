$ErrorActionPreference='Stop'
$wd=(Get-Location).Path
$g=@('-c',"safe.directory=$wd")
if((& git @g rev-parse HEAD).Trim() -ne 'eb5e062023cb40341fc75b56ce26524a9a529f16'){throw 'STAGE10_BASELINE_MISMATCH'}
$files=@('tool/stage10-readonly-preflight.ps1','docs/stage10-activation-contract-and-preflight-20261118.md','tool/stage10-commit-report.ps1')
& git @g add -- $files
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
& git @g diff --cached --check
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
& git @g diff --cached --stat
& git @g commit -S -m 'ops(release): document Stage10 transaction activation preflight'
if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
Write-Output ('STAGE10_COMMIT='+(& git @g rev-parse HEAD))
Write-Output ('STAGE10_SIGNATURE='+(& git @g log -1 --format='%G?' HEAD))
& git @g status --porcelain=v1
