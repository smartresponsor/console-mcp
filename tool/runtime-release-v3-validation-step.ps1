param([ValidateSet('typecheck','build','test','hotfix-auth','transaction','probe')][string]$Step,[string]$CandidatePath,[string]$ControlRoot,[string]$NpmCommand)
$ErrorActionPreference='Stop'
Push-Location -LiteralPath $CandidatePath
try {
 if($Step -in @('typecheck','build','test')){
  if($Step -eq 'test'){
   # The candidate is a child project, not the production navigation umbrella.
   # Isolate only this test process; the authenticated host probe keeps the actual host configuration.
   $previousRoot=$env:CONSOLE_MCP_WORKSPACE_ROOT
   $previousExtraRoots=$env:CONSOLE_MCP_EXTRA_ALLOWED_ROOTS
   try {
    $env:CONSOLE_MCP_WORKSPACE_ROOT=Split-Path -Parent (Resolve-Path -LiteralPath $CandidatePath).Path
    $env:CONSOLE_MCP_EXTRA_ALLOWED_ROOTS=''
    & $NpmCommand test
    $testExit=$LASTEXITCODE
   }finally{
    $env:CONSOLE_MCP_WORKSPACE_ROOT=$previousRoot
    $env:CONSOLE_MCP_EXTRA_ALLOWED_ROOTS=$previousExtraRoots
   }
   exit $testExit
  }else{& $NpmCommand run $Step}
 }elseif($Step -eq 'hotfix-auth'){
  & node --test tool/windows-web-auth-regression.mjs tool/windows-idrac-owner-login-regression.mjs
  if($LASTEXITCODE -ne 0){exit $LASTEXITCODE}
  & ((Get-Command pwsh -CommandType Application | Select-Object -First 1).Source) -NoProfile -NonInteractive -File (Join-Path $CandidatePath 'tool/windows-web-auth-provider-regression.ps1')
 }elseif($Step -eq 'transaction'){
  & (Join-Path $PSScriptRoot 'runtime-release-v3-regression.ps1')
 }else{
  & (Join-Path $CandidatePath 'tool/runtime-release-v3-candidate-probe.ps1') -CandidatePath $CandidatePath -ControlRoot $ControlRoot
 }
 exit $LASTEXITCODE
}finally{Pop-Location}
