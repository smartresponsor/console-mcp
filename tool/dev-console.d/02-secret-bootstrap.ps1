function Invoke-DevConsoleSecretBootstrap {
    param(
        [Parameter(Mandatory = $true)][string]$Command,
        [Parameter(Mandatory = $true)][string]$Root
    )

    $requestedCommand = $Command
    $devConsoleRoot = $Root
    $secretBootstrapCommands = @(
        'status',
        'doctor',
        'doctor-json',
        'start-server',
        'stop-server',
        'watchdog-heal',
        'smoke-local-codex'
    )

    # Explicit source routing only. A Vaulting child still uses normal bearer auth.
    if ($env:VAULTING_RUNTIME_CHILD) {
        if ($env:VAULTING_RUNTIME_CHILD -cne '1') { throw 'VAULTING_RUNTIME_CHILD_INVALID' }
        # Interactive watchdog/scheduled-task transitions and additional provider
        # paths are not yet wrapped in the same child envelope.
        if ($Command -notin @('status','doctor','doctor-json','smoke-local-codex','aws-secret-status')) {
            throw 'VAULTING_CHILD_CONSOLE_LIFECYCLE_NOT_QUALIFIED'
        }
        if ([string]::IsNullOrWhiteSpace($env:CONSOLE_MCP_BEARER_TOKEN)) {
            throw 'VAULTING_PRELOADED_CONSOLE_BEARER_REQUIRED'
        }
    } else {
        # Resolve the shared secret runtime across normal and nested Git worktrees.
        $sharedSecretRuntime = $null
        $searchRoot = $Root
        for ($depth = 0; $depth -lt 6 -and $searchRoot; $depth++) {
            $candidate = Join-Path $searchRoot 'AwsSecretContract/tool/secret-runtime.ps1'
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                $sharedSecretRuntime = $candidate
                break
            }
            $parent = Split-Path -Parent $searchRoot
            if ($parent -eq $searchRoot) { break }
            $searchRoot = $parent
        }

        if ($secretBootstrapCommands -contains $Command -and $sharedSecretRuntime) {
            & {
                . $sharedSecretRuntime -Command export-env -Consumer console-mcp -IncludePrevious
            }
        }
    }

    $script:Root = $devConsoleRoot
    $script:Command = $requestedCommand
    $script:ErrorActionPreference = 'Stop'
}
