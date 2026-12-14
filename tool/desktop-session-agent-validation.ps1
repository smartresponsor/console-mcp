# Static validation only; never starts the GUI agent or browser.
$ErrorActionPreference = 'Stop'
$agent = Join-Path $PSScriptRoot '../ops/ubuntu/script/desktop-session-agent.py'
if (-not $env:CONSOLE_MCP_INFRASTRUCTURE_ROOT -or -not [System.IO.Path]::IsPathRooted($env:CONSOLE_MCP_INFRASTRUCTURE_ROOT)) { throw 'Set CONSOLE_MCP_INFRASTRUCTURE_ROOT to reviewed Infrastructure checkout' }
$infrastructure = (Resolve-Path -LiteralPath $env:CONSOLE_MCP_INFRASTRUCTURE_ROOT).Path
$unit = Join-Path $infrastructure 'service/user/console-mcp-desktop-agent.service'
$python = @'
import ast, pathlib, sys
source = pathlib.Path(sys.argv[1]).read_text()
ast.parse(source)
assert 'SO_PEERCRED' in source
assert 'LOCK_EX | fcntl.LOCK_NB' in source
assert "'visibility_verified': False" in source
assert "'user_interaction_ready': False" in source
print("PYTHON_AGENT_STATIC_GREEN")
'@
& python3 -c $python $agent
if ($LASTEXITCODE -ne 0) { throw 'Python agent syntax or static contract failed' }
$originalRuntime = $env:XDG_RUNTIME_DIR
. (Join-Path $PSScriptRoot 'test-fixture.ps1')
$staticRuntime = New-ConsoleTestFixture -Prefix 'cmcp-static-unit'
try {
    & chmod 0700 $staticRuntime
    $env:XDG_RUNTIME_DIR = $staticRuntime
    & systemd-analyze --user verify $unit
    if ($LASTEXITCODE -ne 0) { throw 'User unit validation failed' }
} finally {
    $env:XDG_RUNTIME_DIR = $originalRuntime
    Remove-ConsoleTestFixture -Path $staticRuntime
}
Write-Output 'DESKTOP_AGENT_VALIDATION_GREEN'
