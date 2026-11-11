$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$head=(& git rev-parse HEAD).Trim()
$master=(& git rev-parse refs/remotes/origin/master).Trim()
$base=(& git merge-base HEAD refs/remotes/origin/master).Trim()
$counts=(& git rev-list --left-right --count refs/remotes/origin/master...HEAD).Trim()
$files=@(& git diff --name-status refs/remotes/origin/master...HEAD)
$changes=@(& git log --format='%h %s' --no-merges refs/remotes/origin/master..HEAD)
$tracked=@(& git diff --name-only refs/remotes/origin/master...HEAD)
$sensitive=@($tracked | Where-Object { $_ -match '(^|/)(\.env|id_rsa|secret|credential|token|private|backup|password)(/|\.|$)' })
$masterCommits=@(& git log --format='%h %s' --no-merges HEAD..refs/remotes/origin/master)
[pscustomobject]@{status='REVIEW_DIFF_AUDIT';head=$head;originMaster=$master;mergeBase=$base;divergence=$counts;changedFileCount=$files.Count;changedFiles=@($files|Select-Object -First 90);masterOnlyCommits=@($masterCommits);candidateCommits=@($changes|Select-Object -First 55);sensitivePathMatches=$sensitive;wouldPush=$false;wouldMerge=$false} | ConvertTo-Json -Depth 6 -Compress
