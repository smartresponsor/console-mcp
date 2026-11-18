$ErrorActionPreference='Stop'
$src='/home/alex/smartresponse/mcp/.worktrees/.worktrees/stage08-immutable-eb5e-20261118'
$g=@('-c',"safe.directory=$src",'-C',$src)
foreach($ref in @('HEAD','HEAD^{tree}','refs/remotes/origin/master','refs/heads/master')){ $v=(& git @g rev-parse --verify $ref 2>&1); Write-Output ($ref+'='+($v | Out-String).Trim()) }
$state=(& git @g status --porcelain=v1 --untracked-files=all)
Write-Output ('STATUS_PORCELAIN='+($state | Out-String).Trim())
& git @g merge-base --is-ancestor eb5e062023cb40341fc75b56ce26524a9a529f16 refs/remotes/origin/master
Write-Output ('CANDIDATE_ANCESTOR_OF_ORIGIN_MASTER='+($LASTEXITCODE -eq 0))
& git @g merge-base --is-ancestor eb5e062023cb40341fc75b56ce26524a9a529f16 refs/heads/master
Write-Output ('CANDIDATE_ANCESTOR_OF_LOCAL_MASTER='+($LASTEXITCODE -eq 0))
Write-Output 'READONLY_GIT_DIAGNOSTIC_DONE'
