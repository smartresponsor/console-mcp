# Native, narrowly scoped candidate staging for the Windows owner-approved
# auth hotfix. This does not select or launch a runtime or alter the control root.
[CmdletBinding()]
param(
 [Parameter(Mandatory)][string]$ControlRoot,
 [Parameter(Mandatory)][ValidatePattern('^[a-f0-9]{40}$')][string]$ExpectedSha,
 [switch]$ConfirmStage,
 [switch]$Resume
)
$ErrorActionPreference='Stop'
if(-not $IsWindows -or -not $ConfirmStage){throw 'WINDOWS_OWNER_STAGE_CONFIRMATION_REQUIRED'}
if($ExpectedSha -cne '0d0e749eee62f0ea7ebf2df16844521fcd13ce64'){throw 'HOTFIX_PROFILE_NOT_ADMITTED'}
$control=(Resolve-Path -LiteralPath $ControlRoot).Path
$code=(Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')).Path
$controlCommon=(& git -C $control rev-parse --path-format=absolute --git-common-dir|Out-String).Trim()
$codeCommon=(& git -C $code rev-parse --path-format=absolute --git-common-dir|Out-String).Trim()
if($LASTEXITCODE -ne 0 -or $codeCommon -ine $controlCommon -or $control -ieq $code){throw 'HOTFIX_STAGE_REPOSITORY_MISMATCH'}
& git -C $control merge-base --is-ancestor $ExpectedSha origin/master
if($LASTEXITCODE -ne 0){throw 'HOTFIX_STAGE_NOT_CANONICAL'}
$driveC=Get-PSDrive -Name C -PSProvider FileSystem
$driveD=Get-PSDrive -Name D -PSProvider FileSystem
if($driveC.Free -lt 1GB -or $driveD.Free -lt 16MB){throw 'HOTFIX_STAGE_DISK_BUDGET'}
# Dedicated local qualification area already used by the Windows owner.
# Never allow arbitrary destinations or replace an existing candidate.
$base=@('C:\PhpStormProjects\www\mcp\_qualification','C:\PhpStormProjects\www\mcp_qualification')|Where-Object {Test-Path -LiteralPath $_ -PathType Container}|Select-Object -First 1
if(-not $base){throw 'HOTFIX_STAGE_OWNER_QUALIFICATION_ROOT_MISSING'}
$cursor=[IO.DirectoryInfo]::new($base)
while($cursor){if($cursor.Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'HOTFIX_STAGE_REPARSE_POINT'};$cursor=$cursor.Parent}
$parent=Join-Path $base ('windows-web-auth-direct-'+$ExpectedSha.Substring(0,12))
$candidate=Join-Path $parent 'console-mcp'
if(Test-Path -LiteralPath $parent){
 if(-not $Resume -or -not (Test-Path -LiteralPath $candidate -PathType Container)){throw 'HOTFIX_STAGE_DESTINATION_ALREADY_EXISTS'}
 foreach($check in @($parent,$candidate)){if((Get-Item -LiteralPath $check).Attributes -band [IO.FileAttributes]::ReparsePoint){throw 'HOTFIX_STAGE_REPARSE_POINT'}}
 if((& git -C $candidate rev-parse --path-format=absolute --git-common-dir|Out-String).Trim() -ine $controlCommon -or
    (& git -C $candidate rev-parse HEAD|Out-String).Trim() -cne $ExpectedSha -or
    (& git -C $candidate status --porcelain --untracked-files=all|Out-String).Trim()){throw 'HOTFIX_STAGE_RESUME_IDENTITY_DRIFT'}
 if(@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {$_.CommandLine -and $_.CommandLine.Contains($candidate)}).Count){throw 'HOTFIX_STAGE_CANDIDATE_RUNNING'}
}else{
 if($Resume){throw 'HOTFIX_STAGE_RESUME_MISSING'}
 New-Item -ItemType Directory -Path $parent|Out-Null
 & git -C $control worktree add --detach $candidate $ExpectedSha
 if($LASTEXITCODE -ne 0){throw 'HOTFIX_STAGE_WORKTREE_FAILED'}
}
Push-Location -LiteralPath $candidate
try{
 $npm=(Get-Command npm.cmd -CommandType Application | Select-Object -First 1).Source
 & $npm ci --ignore-scripts --no-audit --no-fund
 if($LASTEXITCODE -ne 0){throw 'HOTFIX_STAGE_DEPENDENCIES_FAILED'}
 & $npm run typecheck
 if($LASTEXITCODE -ne 0){throw 'HOTFIX_STAGE_TYPECHECK_FAILED'}
 & $npm run build
 if($LASTEXITCODE -ne 0){throw 'HOTFIX_STAGE_BUILD_FAILED'}
 if((& git status --porcelain --untracked-files=all|Out-String).Trim() -or (& git rev-parse HEAD|Out-String).Trim() -cne $ExpectedSha){throw 'HOTFIX_STAGE_SOURCE_DRIFT'}
 [pscustomobject]@{ok=$true;status='HOTFIX_STAGE_NATIVE_BUILD_PASS';candidatePath=$candidate;sha=$ExpectedSha;runtime_mutated=$false}|ConvertTo-Json -Compress
}finally{Pop-Location}
