param([switch]$WorkerOnly)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$worker = '/home/alex/smartresponse/mcp/looping/.worktrees/browsing-recovery-batch5-20261127/playwright-worker/src/worker.js'
& node --check $worker
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
if (-not $WorkerOnly) {
foreach ($name in @('visible-browser-process-lock-regression.mjs','chat-prompt-screenshot-admission-regression.mjs')) {
    & node (Join-Path $root "tool/$name")
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
}
& node (Join-Path $root 'tool/chat-prompt-screenshot-worker-delegation-regression.mjs') $worker --release-order
exit $LASTEXITCODE
