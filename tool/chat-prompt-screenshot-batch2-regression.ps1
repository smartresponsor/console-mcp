param([switch]$IntegrationOnly, [switch]$Batch3Only)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
if ($Batch3Only) {
    & node --experimental-strip-types (Join-Path $root 'tool/chat-prompt-screenshot-target-regression.mjs')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & node (Join-Path $root 'tool/visible-browser-process-lock-regression.mjs')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & node (Join-Path $root 'tool/chat-prompt-screenshot-admission-regression.mjs')
    exit $LASTEXITCODE
}
if ($IntegrationOnly) {
    & node (Join-Path $root 'tool/chat-prompt-screenshot-admission-regression.mjs')
    if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    & node (Join-Path $root 'tool/chat-prompt-screenshot-result-regression.mjs')
    exit $LASTEXITCODE
}
& node --experimental-strip-types (Join-Path $root 'tool/chat-prompt-screenshot-budget-regression.mjs')
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
& node --experimental-strip-types (Join-Path $root 'tool/chat-prompt-screenshot-target-regression.mjs')
exit $LASTEXITCODE
