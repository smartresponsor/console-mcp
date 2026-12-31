# Trusted local Windows credential provider. Not an MCP script-run entry point.
[CmdletBinding()]
param(
 [Parameter(Mandatory)][ValidateSet('enroll','preview','login','reconcile','reconcile-authenticated')][string]$Mode,
 [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9_-]{1,64}$')][string]$CredentialRef,
 [string]$Origin,
 [string]$ServiceTag,
 [string]$Username='root',
 [string]$CertificateSha256,
 [string]$TargetId,
 [string]$ExpectedBrowserInstance,
 [string]$ExpectedPolicyHash,
 [switch]$ConfirmReconciled,
 [switch]$KeepDefaultPassword
)
$ErrorActionPreference='Stop'
if (-not $IsWindows) { Write-Output '{"status":"WEB_AUTH_WINDOWS_ONLY","ok":false}'; exit 1 }
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'SmartResponse-ConsoleWebAuth'
$sid=[Security.Principal.WindowsIdentity]::GetCurrent().User
$system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$policyPath=Join-Path $root ($CredentialRef+'.json')
$secretPath=Join-Path $root ($CredentialRef+'.dpapi')
$barrier=Join-Path $root 'auth-quarantine'
function PrivateAcl([string]$path,[bool]$directory){
 $acl=if($directory){[Security.AccessControl.DirectorySecurity]::new()}else{[Security.AccessControl.FileSecurity]::new()}
 $acl.SetOwner($sid);$acl.SetAccessRuleProtection($true,$false)
 foreach($identity in @($sid,$system)){
  if($directory){$rule=[Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','ContainerInherit,ObjectInherit','None','Allow')}
  else{$rule=[Security.AccessControl.FileSystemAccessRule]::new($identity,'FullControl','Allow')}
  $acl.AddAccessRule($rule)
 }
 Set-Acl -LiteralPath $path -AclObject $acl
}
function AssertPrivate([string]$path,[bool]$directory){
 $item=Get-Item -LiteralPath $path -Force
 if(($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or ($item.PSIsContainer -ne $directory)){throw 'WEB_AUTH_PROFILE_CUSTODY'}
 $acl=Get-Acl -LiteralPath $path
 if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $sid.Value -or -not $acl.AreAccessRulesProtected){throw 'WEB_AUTH_PROFILE_CUSTODY'}
 $rules=$acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])
 if(@($rules | Where-Object {$_.AccessControlType -ne 'Allow' -or $_.IdentityReference.Value -notin @($sid.Value,$system.Value)}).Count){throw 'WEB_AUTH_PROFILE_CUSTODY'}
}
function FixedStatus([string]$status,[bool]$ok=$false){[pscustomobject]@{status=$status;ok=$ok;automatic_retry_allowed=$false}|ConvertTo-Json -Compress}
function AssertOrigin([string]$value){
 $uri=[uri]$value
 if($uri.Scheme -ne 'https' -or $uri.AbsolutePath -ne '/' -or $uri.Query -or $uri.Fragment -or $uri.UserInfo -or -not $uri.IsDefaultPort -or $uri.GetLeftPart('Authority') -ne $value){throw 'WEB_AUTH_ORIGIN_INVALID'}
 $ip=$null;if(-not [Net.IPAddress]::TryParse($uri.Host,[ref]$ip) -or $ip.AddressFamily -ne 'InterNetwork'){throw 'WEB_AUTH_ORIGIN_INVALID'}
 $b=$ip.GetAddressBytes();if(-not ($b[0] -eq 10 -or ($b[0] -eq 192 -and $b[1] -eq 168) -or ($b[0] -eq 172 -and $b[1] -ge 16 -and $b[1] -le 31))){throw 'WEB_AUTH_ORIGIN_INVALID'}
}
try{
 if($Mode -eq 'reconcile'){
  if([Console]::IsInputRedirected -or -not $ConfirmReconciled){throw 'WEB_AUTH_INTERACTIVE_RECONCILIATION_REQUIRED'}
  AssertPrivate $root $true;AssertPrivate $barrier $false
  $record=Get-Content -LiteralPath $barrier -Raw|ConvertFrom-Json
  if($record.targetId -ne $TargetId -or $TargetId -notmatch '^[A-Fa-f0-9]{32}$'){throw 'WEB_AUTH_RECONCILIATION_TARGET_MISMATCH'}
  # Operator must locally review the browser for echoes/history, and close only
  # the affected tab first. Refuse if live inventory cannot prove its absence.
  $targets=Invoke-RestMethod -Uri 'http://127.0.0.1:9223/json/list' -TimeoutSec 5
  if(@($targets|Where-Object {$_.id -eq $TargetId}).Count){throw 'WEB_AUTH_RECONCILIATION_TAB_STILL_OPEN'}
  $ack=Read-Host 'After reviewing browser traces and closing the affected tab, type REVIEWED'
  if($ack -cne 'REVIEWED'){throw 'WEB_AUTH_INTERACTIVE_RECONCILIATION_REQUIRED'}
  Remove-Item -LiteralPath $barrier
  FixedStatus 'WEB_AUTH_RECONCILED' $true;exit 0
 }
 if($Mode -eq 'enroll'){
  if([Console]::IsInputRedirected){throw 'WEB_AUTH_INTERACTIVE_ENROLLMENT_REQUIRED'}
  AssertOrigin $Origin
  if($ServiceTag -notmatch '^[A-Z0-9]{7}$' -or $Username -notmatch '^[A-Za-z0-9_.-]{1,32}$' -or ($CertificateSha256 -and $CertificateSha256 -notmatch '^[a-fA-F0-9]{64}$')){throw 'WEB_AUTH_PROFILE_INVALID'}
  if(-not (Test-Path -LiteralPath $root)){New-Item -ItemType Directory -Path $root|Out-Null;PrivateAcl $root $true}
  AssertPrivate $root $true
  if((Test-Path -LiteralPath $barrier) -or (Test-Path -LiteralPath $secretPath) -or (Test-Path -LiteralPath $policyPath)){throw 'WEB_AUTH_PROFILE_ALREADY_EXISTS_OR_QUARANTINED'}
  $secret=Read-Host "Enroll credential for $Username at $Origin" -AsSecureString
  try{
   $cipher=ConvertFrom-SecureString -SecureString $secret
   [IO.File]::WriteAllText($secretPath,$cipher);PrivateAcl $secretPath $false
   $policy=[ordered]@{version=1;origin=$Origin;serviceTag=$ServiceTag;username=$Username;certificateSha256=$CertificateSha256}
   [IO.File]::WriteAllText($policyPath,($policy|ConvertTo-Json -Compress));PrivateAcl $policyPath $false
  }finally{$secret.Dispose();$cipher=$null}
  FixedStatus 'WEB_AUTH_PROFILE_ENROLLED' $true;exit 0
 }
 if(-not (Test-Path -LiteralPath $root) -or -not (Test-Path -LiteralPath $policyPath) -or -not (Test-Path -LiteralPath $secretPath)){throw 'WEB_AUTH_PROFILE_NOT_ENROLLED'}
 AssertPrivate $root $true
 $reconcileAuthenticated=$Mode -eq 'reconcile-authenticated'
 if($reconcileAuthenticated){
  if([Console]::IsInputRedirected -or -not $ConfirmReconciled){throw 'WEB_AUTH_INTERACTIVE_RECONCILIATION_REQUIRED'}
  AssertPrivate $barrier $false
  $record=Get-Content -LiteralPath $barrier -Raw|ConvertFrom-Json
  if($record.targetId -cne $TargetId -or $TargetId -notmatch '^[A-Fa-f0-9]{32}$'){throw 'WEB_AUTH_RECONCILIATION_TARGET_MISMATCH'}
  $barrierHash=(Get-FileHash -LiteralPath $barrier -Algorithm SHA256).Hash
  $v=Invoke-RestMethod -Uri 'http://127.0.0.1:9223/json/version' -TimeoutSec 5
  if($v.webSocketDebuggerUrl -notmatch '^ws://127\.0\.0\.1:9223(/devtools/browser/[a-f0-9-]+)$'){throw 'WEB_AUTH_BROWSER_NOT_VERIFIED'}
  $ExpectedBrowserInstance=$Matches[1]
  $ack=Read-Host 'After reviewing the exact authenticated tab and local traces, type REVIEWED'
  if($ack -cne 'REVIEWED'){throw 'WEB_AUTH_INTERACTIVE_RECONCILIATION_REQUIRED'}
 }elseif(Test-Path -LiteralPath $barrier){throw 'WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED'}
 AssertPrivate $policyPath $false;AssertPrivate $secretPath $false
 if((Get-Item -LiteralPath $policyPath).Length -gt 4096 -or (Get-Item -LiteralPath $secretPath).Length -gt 16384){throw 'WEB_AUTH_PROFILE_CUSTODY'}
 $hashText=(Get-FileHash -LiteralPath $policyPath -Algorithm SHA256).Hash+(Get-FileHash -LiteralPath $secretPath -Algorithm SHA256).Hash
 $policyHash=[Convert]::ToHexString([Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($hashText))).ToLowerInvariant()
 $policy=Get-Content -LiteralPath $policyPath -Raw|ConvertFrom-Json
 AssertOrigin $Origin
 if($policy.version -ne 1 -or $policy.origin -ne $Origin -or $policy.serviceTag -notmatch '^[A-Z0-9]{7}$' -or
    $policy.username -notmatch '^[A-Za-z0-9_.-]{1,32}$' -or ($policy.certificateSha256 -and $policy.certificateSha256 -notmatch '^[a-fA-F0-9]{64}$') -or
    $TargetId -notmatch '^[A-Fa-f0-9]{32}$' -or $ExpectedBrowserInstance -notmatch '^/devtools/browser/[a-f0-9-]+$'){throw 'WEB_AUTH_PROFILE_INVALID'}
 if($Mode -eq 'login' -and $ExpectedPolicyHash -ne $policyHash){throw 'WEB_AUTH_APPROVAL_STALE'}
 $listener=@(Get-NetTCPConnection -LocalPort 9223 -State Listen)
 if($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1'){throw 'WEB_AUTH_BROWSER_NOT_VERIFIED'}
 $edge=Get-CimInstance Win32_Process -Filter "ProcessId=$($listener[0].OwningProcess)"
 $owner=Invoke-CimMethod -InputObject $edge -MethodName GetOwnerSid
 if($edge.Name -ne 'msedge.exe' -or $edge.SessionId -eq 0 -or $owner.Sid -ne $sid.Value){throw 'WEB_AUTH_BROWSER_NOT_VERIFIED'}
 $node=(Get-Command node -CommandType Application).Source
 $child=Join-Path $PSScriptRoot '../../../tool/windows-idrac-owner-login.mjs'
 $info=[Diagnostics.ProcessStartInfo]::new($node);$info.UseShellExecute=$false;$info.RedirectStandardInput=$true;$info.RedirectStandardOutput=$true;$info.RedirectStandardError=$true
 $childMode=if($Mode -eq 'preview'){'preflight'}elseif($reconcileAuthenticated){'verify'}else{'login'}
 $authority=if($reconcileAuthenticated){'operator'}else{'mcp'}
 $keep=if($KeepDefaultPassword -and $Mode -eq 'login'){'yes'}else{'no'}
 foreach($arg in @($child,([uri]$Origin).Host,$policy.serviceTag,$TargetId.ToUpperInvariant(),$policy.username,$policy.certificateSha256,$childMode,$ExpectedBrowserInstance,$authority,$keep)){$info.ArgumentList.Add([string]$arg)}
 $proc=[Diagnostics.Process]::Start($info);$secret=$null;$bstr=[IntPtr]::Zero
 try{
  $line=$proc.StandardOutput.ReadLine()
  if($Mode -eq 'preview'){
   if(-not $proc.WaitForExit(15000) -or $line -ne 'IDRAC_AUTH_PREFLIGHT_READY' -or $proc.ExitCode -ne 0){throw 'WEB_AUTH_PREFLIGHT_DENIED'}
   [pscustomobject]@{ok=$true;status='WEB_AUTH_PROFILE_READY';policyHash=$policyHash;origin=$Origin}|ConvertTo-Json -Compress;exit 0
  }
  if($line -ne 'IDRAC_AUTH_PASSWORD_REQUIRED'){throw 'WEB_AUTH_PREFLIGHT_DENIED'}
  # Durable barrier exists before resolving or transmitting the password. CreateNew
  # prevents races, and a failed/uncertain operation never clears the barrier.
  if(-not $reconcileAuthenticated){
   $marker=[IO.File]::Open($barrier,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
   try{$data=[Text.Encoding]::UTF8.GetBytes(([ordered]@{targetId=$TargetId;createdAt=[DateTime]::UtcNow.ToString('o')}|ConvertTo-Json -Compress));$marker.Write($data);$marker.Flush($true)}finally{$marker.Dispose()}
   PrivateAcl $barrier $false
  }
  AssertPrivate $secretPath $false
  $secret=ConvertTo-SecureString (Get-Content -LiteralPath $secretPath -Raw)
  $bstr=[Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  $proc.StandardInput.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr));$proc.StandardInput.Close()
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr);$bstr=[IntPtr]::Zero;$secret.Dispose();$secret=$null
  $line=$proc.StandardOutput.ReadLine()
  if(-not $proc.WaitForExit(25000) -or $line -ne 'IDRAC_AUTHENTICATED_VERIFIED' -or $proc.ExitCode -ne 0){
   # Only fixed, non-secret diagnostics are surfaced; quarantine stays intact.
   $diagnostics=@{
    'IDRAC_AUTH_LOGIN_FORM_REMAINS'='WEB_AUTH_LOGIN_FORM_REMAINS_RECONCILIATION_REQUIRED'
    'IDRAC_AUTH_LOGIN_REJECTED'='WEB_AUTH_LOGIN_REJECTED_RECONCILIATION_REQUIRED'
    'IDRAC_AUTH_ACCOUNT_LOCKED'='WEB_AUTH_ACCOUNT_LOCKED_RECONCILIATION_REQUIRED'
    'IDRAC_AUTH_POSTLOGIN_PROOF_MISSING'='WEB_AUTH_POSTLOGIN_PROOF_MISSING_RECONCILIATION_REQUIRED'
    'IDRAC_AUTH_TARGET_DISAPPEARED'='WEB_AUTH_TARGET_DISAPPEARED_RECONCILIATION_REQUIRED'
    'IDRAC_AUTH_FORM_REJECTED'='WEB_AUTH_FORM_REJECTED_RECONCILIATION_REQUIRED'
    'IDRAC_AUTH_DEFAULT_PASSWORD_WARNING'='WEB_AUTH_DEFAULT_PASSWORD_WARNING_RECONCILIATION_REQUIRED'
   }
   if($line -and $diagnostics.ContainsKey($line)){throw $diagnostics[$line]}
   throw 'WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED'
  }
  if($reconcileAuthenticated){
   AssertPrivate $barrier $false
   if((Get-FileHash -LiteralPath $barrier -Algorithm SHA256).Hash -cne $barrierHash){throw 'WEB_AUTH_LOCAL_RECONCILIATION_REQUIRED'}
  }
  Remove-Item -LiteralPath $barrier
  FixedStatus $(if($reconcileAuthenticated){'WEB_AUTH_RECONCILED_AUTHENTICATED'}else{'WEB_AUTHENTICATED_VERIFIED'}) $true;exit 0
 }finally{
  if($bstr -ne [IntPtr]::Zero){[Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)}
  if($null -ne $secret){$secret.Dispose()}
  if(-not $proc.HasExited){$proc.Kill();$proc.WaitForExit()};$proc.Dispose()
 }
}catch{
 $code=$_.Exception.Message
 if($code -notmatch '^WEB_AUTH[A-Z_]+$'){$code='WEB_AUTH_PROVIDER_DENIED'}
 FixedStatus $code;exit 1
}
