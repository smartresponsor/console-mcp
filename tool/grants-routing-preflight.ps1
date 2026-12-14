$ErrorActionPreference='Stop'
if(-not $IsLinux){throw 'Linux only'}
$root=Split-Path -Parent $PSScriptRoot
if (-not $env:CONSOLE_MCP_INFRASTRUCTURE_ROOT -or -not [System.IO.Path]::IsPathRooted($env:CONSOLE_MCP_INFRASTRUCTURE_ROOT)) { throw 'Set CONSOLE_MCP_INFRASTRUCTURE_ROOT to reviewed Infrastructure checkout' }
$infrastructure = (Resolve-Path -LiteralPath $env:CONSOLE_MCP_INFRASTRUCTURE_ROOT).Path
Push-Location $root
try {
  & npm run typecheck
  if($LASTEXITCODE -ne 0){throw 'GRANTS_TYPESCRIPT_TYPECHECK_FAILED'}
  & npm run build
  if($LASTEXITCODE -ne 0){throw 'GRANTS_TYPESCRIPT_BUILD_FAILED'}
  & node --check '../browser-mcp/playwright-worker/src/worker.js'
  if($LASTEXITCODE -ne 0){throw 'GRANTS_BROWSING_WORKER_SYNTAX_FAILED'}
  & systemd-analyze verify (Join-Path $infrastructure 'service/console-mcp-grants-web-worker.service')
  if($LASTEXITCODE -ne 0){throw 'GRANTS_WORKER_UNIT_VERIFY_FAILED'}
  & node 'tool/grants-routing-preflight.mjs' --sandbox
  if($LASTEXITCODE -ne 0){throw 'GRANTS_SESSION_PROOF_FAILED'}
} finally {Pop-Location}
