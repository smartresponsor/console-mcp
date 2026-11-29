$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'dev-console.d/80-runtime.ps1')
$Root = [System.IO.Path]::GetTempPath()
$d = Join-Path $Root ('m3-child-env-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $d | Out-Null
$previous=$env:CONSOLE_MCP_BEARER_TOKEN
try {
 $env:CONSOLE_MCP_BEARER_TOKEN='PARENT_FIXTURE'
 function Get-ManagedProcessState { param($Spec) [pscustomobject]@{running=$false;port_conflict=$false} }
 function Test-ManagedPid { param($ProcessId) $true }
 function Start-Process { param($FilePath,$ArgumentList,$WorkingDirectory,[switch]$PassThru,$WindowStyle,$Environment,$RedirectStandardOutput,$RedirectStandardError)
   if($env:CONSOLE_MCP_BEARER_TOKEN -ne 'PARENT_FIXTURE'){throw 'PARENT_ENV_MUTATED'}
   if($Environment['CONSOLE_MCP_BEARER_TOKEN'] -ne $script:expected){throw 'CHILD_ENV_MISMATCH'}
   if($Environment['M3_FIXTURE_ONLY'] -ne 'CHILD_ONLY'){throw 'CHILD_OVERRIDE_MISSING'}
   [pscustomobject]@{Id=12345}
 }
 foreach($required in @($true,$false)){
  $script:expected=if($required){'CHILD_FIXTURE'}else{$null}
  $spec=[pscustomobject]@{Name='fixture';RequiresBearerToken=$required;Environment=@{CONSOLE_MCP_BEARER_TOKEN='CHILD_FIXTURE';M3_FIXTURE_ONLY='CHILD_ONLY'};PidFile=(Join-Path $d 'pid');LogFile=(Join-Path $d 'log');Port=0}
  Start-ManagedProcess -Spec $spec -FilePath 'not-executed' -Arguments @('fixture') | Out-Null
  if($env:CONSOLE_MCP_BEARER_TOKEN -ne 'PARENT_FIXTURE'){throw 'PARENT_ENV_CHANGED'}
 }
 Write-Output 'M3_CHILD_ENVIRONMENT_MOCK_PASS'
}finally{
 $env:CONSOLE_MCP_BEARER_TOKEN=$previous
 $item=Get-Item -LiteralPath $d -Force
 if(-not $item.PSIsContainer -or ($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint)){throw 'FIXTURE_DIRECTORY_IDENTITY_UNSAFE'}
 $allowed=@('pid','log','log.err')
 $entries=@(Get-ChildItem -LiteralPath $d -Force)
 foreach($entry in $entries){
  if($entry.PSIsContainer -or ($entry.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -or $entry.Name -notin $allowed){throw 'FIXTURE_CLEANUP_UNEXPECTED_MEMBER'}
 }
 foreach($entry in $entries){[System.IO.File]::Delete((Join-Path $d $entry.Name))}
 [System.IO.Directory]::Delete($d,$false)
}
