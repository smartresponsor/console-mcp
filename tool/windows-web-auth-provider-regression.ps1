$ErrorActionPreference='Stop'
if (-not $IsWindows) { throw 'NATIVE_WINDOWS_REQUIRED' }
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'SmartResponse-ConsoleWebAuth'
$before=Test-Path -LiteralPath $root
$fakeRef='fixture-'+[guid]::NewGuid().ToString('N')
$provider=Join-Path $PSScriptRoot '../ops/windows/runtime/windows-web-auth-provider.ps1'
$result=& pwsh -NoProfile -NonInteractive -File $provider -Mode preview -CredentialRef $fakeRef -Origin 'https://192.168.0.11' -TargetId ('A'*32) -ExpectedBrowserInstance '/devtools/browser/00000000-0000-0000-0000-000000000000'
if ($LASTEXITCODE -ne 1 -or ($result|ConvertFrom-Json).status -ne 'WEB_AUTH_PROFILE_NOT_ENROLLED' -or (Test-Path -LiteralPath $root) -ne $before) { throw 'MISSING_PROFILE_FAIL_CLOSED_REQUIRED' }
$synthetic=ConvertTo-SecureString -String 'local-windows-dpapi-fixture' -AsPlainText -Force
try {
 $encrypted=ConvertFrom-SecureString $synthetic
 if ($encrypted -match 'local-windows-dpapi-fixture') {throw 'DPAPI_PLAINTEXT'}
 $decrypted=ConvertTo-SecureString $encrypted
 try {
   if($decrypted.Length -ne $synthetic.Length) {throw 'DPAPI_ROUNDTRIP_FAILED'}
 } finally { $decrypted.Dispose() }
} finally { $synthetic.Dispose(); $encrypted=$null }
Write-Output 'WINDOWS_WEB_AUTH_PROVIDER_NATIVE_FIXTURE_PASS'
