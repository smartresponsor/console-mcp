$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
$lines=@(& git show 8b4715fb9598e00b1d59375c79642b5b2b46fe5a:src/index.ts)
$idx=@(for($i=0;$i -lt $lines.Count;$i++){if($lines[$i] -match '^<{7}'){ $i }})
$hunks=@()
foreach($i in $idx){
 $end=$i;while($end -lt $lines.Count -and $lines[$end] -notmatch '^>{7}'){$end++}
 $end=[math]::Min($lines.Count-1,$end)
 $hunks+= [pscustomobject]@{start=$i+1;end=$end+1;content=@($lines[$i..$end]|Select-Object -First 90)}
}
[pscustomobject]@{status='REVIEW_CONFLICT_HUNKS';path='src/index.ts';count=$hunks.Count;hunks=$hunks;noWorktreeMutation=$true} | ConvertTo-Json -Depth 6 -Compress
