$ErrorActionPreference='Stop'
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
Set-Location $root
& node tool/browser-native-proof-diagnostic.mjs
if($LASTEXITCODE -ne 0){throw "Native diagnostic failed: $LASTEXITCODE"}
$awsCommand = Get-Command aws -ErrorAction SilentlyContinue
Write-Output ([pscustomobject]@{
  test='authenticated-smoke-prerequisites'
  processBearerTokenConfigured = -not [string]::IsNullOrWhiteSpace($env:CONSOLE_MCP_BEARER_TOKEN)
  awsCliAvailable = [bool]$awsCommand
  awsRegionConfigured = -not [string]::IsNullOrWhiteSpace($env:AWS_REGION) -or -not [string]::IsNullOrWhiteSpace($env:AWS_DEFAULT_REGION)
  authenticationWasAttempted = $false
} | ConvertTo-Json -Compress)
$address='http://127.0.0.1:3334/mcp'
foreach($authorization in @('none','invalid')) {
  try {
    $headers=@{}
    if($authorization -eq 'invalid'){$headers.Authorization='Bearer invalid-fixture-token'}
    $response=Invoke-WebRequest -Uri $address -Headers $headers -Method Get -TimeoutSec 4 -SkipHttpErrorCheck
    Write-Output ([pscustomobject]@{test=$authorization;httpStatus=[int]$response.StatusCode;challengePresent=[bool]$response.Headers['WWW-Authenticate']} | ConvertTo-Json -Compress)
  }catch {Write-Output ([pscustomobject]@{test=$authorization;transport='ERROR';errorType=$_.Exception.GetType().Name} | ConvertTo-Json -Compress)}
}
