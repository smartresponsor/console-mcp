# Local operator only: credential is entered in SSH, never passed as an argument.
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$Address,
  [Parameter(Mandatory)][ValidatePattern('^[A-Z0-9]{7}$')][string]$ServiceTag,
  [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{32}$')][string]$TargetId,
  [ValidatePattern('^[a-zA-Z0-9_.-]{1,32}$')][string]$Username = 'root',
  [ValidatePattern('^[a-fA-F0-9]{64}$')][string]$CertificateSha256,
  [switch]$PreflightOnly
)
$ErrorActionPreference='Stop'
if (-not $IsWindows -or (-not $PreflightOnly -and [Console]::IsInputRedirected)) { throw 'LOCAL_WINDOWS_OPERATOR_CONSOLE_REQUIRED' }
$listener = @(Get-NetTCPConnection -LocalPort 9223 -State Listen)
if ($listener.Count -ne 1 -or $listener[0].LocalAddress -ne '127.0.0.1') { throw 'EXACT_LOOPBACK_BROWSER_REQUIRED' }
$edge = Get-CimInstance Win32_Process -Filter "ProcessId=$($listener[0].OwningProcess)"
$owner = Invoke-CimMethod -InputObject $edge -MethodName GetOwnerSid
if ($edge.Name -ne 'msedge.exe' -or $edge.SessionId -eq 0 -or $owner.Sid -ne [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
  throw 'SAME_OWNER_INTERACTIVE_EDGE_REQUIRED'
}
$node = (Get-Command node -CommandType Application).Source
$info = [Diagnostics.ProcessStartInfo]::new($node)
$info.UseShellExecute = $false
$info.RedirectStandardInput = $true
$info.RedirectStandardOutput = $true
$info.RedirectStandardError = $true
$mode = if ($PreflightOnly) {'preflight'} else {'login'}
foreach ($arg in @((Join-Path $PSScriptRoot 'windows-idrac-owner-login.mjs'),$Address,$ServiceTag,$TargetId,$Username,$CertificateSha256,$mode)) {
  $info.ArgumentList.Add([string]$arg)
}
$proc = [Diagnostics.Process]::Start($info)
$secret = $null; $bstr = [IntPtr]::Zero
try {
  $line = $proc.StandardOutput.ReadLine()
  if ($PreflightOnly) {
    if (-not $proc.WaitForExit(15000)) { throw 'IDRAC_AUTH_PREFLIGHT_UNKNOWN' }
    if ($line -match '^IDRAC_AUTH_[A-Z_]+$') { Write-Output $line; exit $proc.ExitCode }
    $report = $line | ConvertFrom-Json -ErrorAction Stop
    if ($report.status -ne 'IDRAC_AUTH_TLS_NOT_VERIFIED' -or
        ($report.securityState -and $report.securityState -notmatch '^(secure|insecure|neutral|insecure-broken|unknown)$') -or
        ($report.certificateSha256ObservedUntrusted -and $report.certificateSha256ObservedUntrusted -notmatch '^[a-f0-9]{64}$')) { throw 'IDRAC_AUTH_PREFLIGHT_UNKNOWN' }
    [pscustomobject]@{ status=$report.status; securityState=$report.securityState; certificateSha256ObservedUntrusted=$report.certificateSha256ObservedUntrusted } | ConvertTo-Json -Compress
    exit $proc.ExitCode
  }
  if ($line -ne 'IDRAC_AUTH_PASSWORD_REQUIRED') { throw "IDRAC_AUTH_PREFLIGHT_FAILED: $line" }
  $secret = Read-Host "Password for $Username at https://$Address (one login only)" -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
  $proc.StandardInput.Write([Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr))
  $proc.StandardInput.Close()
  [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr); $bstr = [IntPtr]::Zero
  $secret.Dispose(); $secret = $null
  $result = $proc.StandardOutput.ReadLine()
  if (-not $proc.WaitForExit(25000)) { throw 'IDRAC_AUTH_OUTCOME_UNKNOWN' }
  if ($result -notmatch '^IDRAC_AUTH_[A-Z_]+$') { throw 'IDRAC_AUTH_OUTCOME_UNKNOWN' }
  Write-Output $result
  exit $proc.ExitCode
} finally {
  if ($bstr -ne [IntPtr]::Zero) { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr) }
  if ($null -ne $secret) { $secret.Dispose() }
  if (-not $proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
  $proc.Dispose()
}
