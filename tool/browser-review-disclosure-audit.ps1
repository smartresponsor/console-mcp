$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$paths=@(& git diff --name-only refs/remotes/origin/master...HEAD -- 'docs/*.md' 'tool/*.ps1')
$results=@()
foreach($path in $paths){
  $delta=@(& git diff --unified=0 refs/remotes/origin/master...HEAD -- $path)
  $added=@($delta|Where-Object { $_ -match '^\+[^+]' }) -join "`n"
  $categories=[ordered]@{
    absoluteHomePath=([regex]::Matches($added,'/home/[A-Za-z0-9_-]+/')).Count
    protectedReleasePath=([regex]::Matches($added,'/opt/console-mcp-deploy/')).Count
    localEndpoint=([regex]::Matches($added,'(?:127\.0\.0\.1|localhost):[0-9]+')).Count
    tailnetReference=([regex]::Matches($added,'\.ts\.net|100\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}')).Count
    privateHostname=([regex]::Matches($added,'(?:silver|gold)\.tail')).Count
    historicalPid=([regex]::Matches($added,'\bPID\s*[:=]?\s*[0-9]{4,}\b')).Count
    authReference=([regex]::Matches($added,'(?i)bearer|secret|credential|token')).Count
  }
  if(@($categories.Values|Where-Object {$_ -gt 0}).Count -gt 0){$results+= [pscustomobject]@{file=$path;matches=$categories}}
}
[pscustomobject]@{status='REVIEW_DISCLOSURE_AUDIT';addedFilesExamined=$paths.Count;flaggedFiles=$results;publishApproved=$false;contentPrinted=$false} | ConvertTo-Json -Depth 7 -Compress
