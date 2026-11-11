$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$master=(& git rev-parse refs/remotes/origin/master).Trim()
$head=(& git rev-parse HEAD).Trim()
$output=@(& git merge-tree --write-tree --name-only refs/remotes/origin/master HEAD 2>&1)
$code=$LASTEXITCODE
$tree=if($output.Count -gt 0 -and $output[0] -match '^[a-f0-9]{40}$'){$output[0]}else{$null}
$conflictFiles=@($output | Where-Object { $_ -match '^(CONFLICT |Auto-merging |[A-Za-z0-9_./-]+$)' -and $_ -notmatch '^[a-f0-9]{40}$' } | Select-Object -First 40)
[pscustomobject]@{status=if($code -eq 0){'REVIEW_MERGE_TREE_CLEAN'}elseif($code -eq 1){'REVIEW_MERGE_TREE_CONFLICT'}else{'REVIEW_MERGE_TREE_ERROR'};master=$master;head=$head;mergeTree=$tree;exitCode=$code;notes=$conflictFiles;worktreeChanged=$false;refsChanged=$false} | ConvertTo-Json -Depth 4 -Compress
