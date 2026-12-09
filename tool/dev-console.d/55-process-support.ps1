function Get-ConsoleProcess {
    param([int]$ProcessId)

    if ($IsWindows -or $PSVersionTable.PSEdition -eq 'Desktop') {
        if ($PSBoundParameters.ContainsKey('ProcessId')) {
            return Get-CimInstance Win32_Process -Filter "ProcessId = $ProcessId" -ErrorAction SilentlyContinue
        }
        return Get-CimInstance Win32_Process -ErrorAction SilentlyContinue
    }

    $processes = if ($PSBoundParameters.ContainsKey('ProcessId')) {
        Get-Process -Id $ProcessId -ErrorAction SilentlyContinue
    } else { Get-Process -ErrorAction SilentlyContinue }
    foreach ($process in $processes) {
        $commandLine = $null
        $executablePath = $null
        $creationDate = $null
        try { $commandLine = [System.IO.File]::ReadAllText("/proc/$($process.Id)/cmdline").Replace([char]0, ' ').TrimEnd() } catch { }
        try { $executablePath = $process.Path } catch { }
        try { $creationDate = $process.StartTime } catch { }
        [pscustomobject]@{
            ProcessId = $process.Id
            Name = $process.ProcessName
            CommandLine = $commandLine
            ExecutablePath = $executablePath
            CreationDate = $creationDate
        }
    }
}

function Tail-File {
    param([Parameter(Mandatory = $true)][string]$Path)

    if (-not (Test-Path -LiteralPath $Path)) {
        Write-Output "File not found: $Path"
        return
    }

    Get-Content -LiteralPath $Path -Tail 100 -Wait
}

function Get-ManagedPid {
    param([Parameter(Mandatory = $true)][string]$PidFile)

    if (-not (Test-Path -LiteralPath $PidFile)) {
        return $null
    }

    $text = (Get-Content -LiteralPath $PidFile -Raw).Trim()
    $parsed = 0
    if (-not [int]::TryParse($text, [ref]$parsed)) {
        return $null
    }

    return $parsed
}

function Test-ManagedPid {
    param([Parameter(Mandatory = $true)][int]$ProcessId)

    try {
        Get-Process -Id $ProcessId -ErrorAction Stop | Out-Null
        return $true
    } catch {
        return $false
    }
}

function Get-ListeningProcessOnPort {
    param([Parameter(Mandatory = $true)][int]$Port)

    if ($IsLinux) {
        $ss = Get-Command ss -ErrorAction SilentlyContinue
        if (-not $ss) {
            throw 'Linux listener inspection requires ss; refusing to assume the port is free.'
        }
        $lines = @(& $ss.Source -H -l -t -n -p 2>&1)
        if ($LASTEXITCODE -ne 0) {
            throw 'Linux listener inspection failed; refusing to assume the port is free.'
        }
        foreach ($line in $lines) {
            $value = [string]$line
            if ($value -notmatch '^LISTEN\s') { continue }
            if ($value -notmatch ('\s(?:\[?[^\s\]]+\]?):' + $Port + '(?:\s|$)')) { continue }
            $ownerPid = $null
            if ($value -match 'pid=(\d+)') { $ownerPid = [int]$Matches[1] }
            return [pscustomobject]@{ OwningProcess = $ownerPid; LocalPort = $Port; LocalAddress = 'linux-listener' }
        }
        return $null
    }

    $connection = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue |
        Where-Object { $_.LocalAddress -in @('127.0.0.1', '0.0.0.0', '::1', '::') } |
        Select-Object -First 1

    return $connection
}

function Get-ManagedProcessByMatcher {
    param([Parameter(Mandatory = $true)][string]$Matcher)

    Get-ConsoleProcess |
        Where-Object { $_.CommandLine -and $_.CommandLine -match $Matcher } |
        Select-Object -First 1
}

function Wait-ForPortOpen {
    param(
        [Parameter(Mandatory = $true)][int]$Port,
        [int]$TimeoutSeconds = 30
    )

    $attempts = [Math]::Ceiling($TimeoutSeconds * 10)
    for ($i = 0; $i -lt $attempts; $i++) {
        if (Get-ListeningProcessOnPort -Port $Port) {
            return
        }

        Start-Sleep -Milliseconds 100
    }

    throw "Port $Port did not become ready within $TimeoutSeconds seconds."
}

function Invoke-ProcessKill {
    param([Parameter(Mandatory = $true)][int]$ProcessId)

    Stop-Process -Id $ProcessId -Force -ErrorAction SilentlyContinue
}

function Invoke-TreeKill {
    param([Parameter(Mandatory = $true)][int]$ProcessId)

    $taskkill = Get-Command taskkill.exe -ErrorAction Stop
    & $taskkill.Source /PID $ProcessId /T /F | Out-Null
}

function Invoke-LogRotationIfNeeded {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [long]$MaxBytes = 20MB,
        [int]$Keep = 3
    )

    if (-not (Test-Path -LiteralPath $Path)) {
        return
    }

    $item = Get-Item -LiteralPath $Path -ErrorAction SilentlyContinue
    if (-not $item -or $item.Length -lt $MaxBytes) {
        return
    }

    $oldest = "$Path.$Keep"
    if (Test-Path -LiteralPath $oldest) {
        Remove-Item -LiteralPath $oldest -Force -ErrorAction SilentlyContinue
    }

    for ($i = $Keep - 1; $i -ge 1; $i--) {
        $src = "$Path.$i"
        if (Test-Path -LiteralPath $src) {
            Move-Item -LiteralPath $src -Destination "$Path.$($i + 1)" -Force -ErrorAction SilentlyContinue
        }
    }

    Move-Item -LiteralPath $Path -Destination "$Path.1" -Force -ErrorAction SilentlyContinue
}

function Write-SafeLogLine {
    param(
        [Parameter(Mandatory = $true)][string]$Path,
        [Parameter(Mandatory = $true)][string]$Text
    )

    $sanitized = Sanitize-Text $Text
    [System.Threading.Monitor]::Enter($LogLock)
    try {
        [System.IO.Directory]::CreateDirectory((Split-Path -Parent $Path)) | Out-Null
        # var/log/console-mcp-watchdog-loop.log grew unbounded to 54MB+ over a week with no
        # rotation, because heartbeats append forever. Keep it bounded: 20MB per file, 3 rotated
        # backups (.1/.2/.3), same policy for every log file that goes through this function.
        Invoke-LogRotationIfNeeded -Path $Path
        [System.IO.File]::AppendAllText($Path, ($sanitized + [Environment]::NewLine), [System.Text.UTF8Encoding]::new($false))
    } finally {
        [System.Threading.Monitor]::Exit($LogLock)
    }
}

function Escape-CmdArgument {
    param([Parameter(Mandatory = $true)][string]$Argument)

    $value = [string]$Argument
    $value = $value -replace '"', '\"'
    if ($value -match '[\s"&<>|]') {
        return '"' + $value + '"'
    }

    return $value
}

function Sanitize-Text {
    param([Parameter(Mandatory = $true)][string]$Text)

    $value = $Text
    $value = $value -replace '(?i)(Authorization:\s*Bearer\s+)[^\s"]+', '$1[redacted]'
    $value = $value -replace '(?i)\bBearer\s+[A-Za-z0-9._~+/=-]+\b', 'Bearer [redacted]'
    $value = $value -replace 'eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+\.[A-Za-z0-9._-]+', '[redacted-jwt]'
    $value = $value -replace '(?i)\b(client_secret|authorization_code|refresh_token|access_token|token|code)\b\s*[:=]\s*[^,\s"]+', '$1=[redacted]'
    $value = $value -replace '(?i)([?&](?:token|code|refresh_token|client_secret|access_token)=[^&\s]+)', '[redacted]'
    return $value
}

$AlertStateFile = Join-Path $RunDir 'console-mcp-last-alert.json'

function Send-WatchdogAlert {
    param(
        [Parameter(Mandatory = $true)][string]$Status,
        [Parameter(Mandatory = $true)][string]$Reason
    )

    # No Cloudflare/RDP dependency: plain outbound HTTPS to a Slack/Discord-style incoming
    # webhook and/or the Telegram Bot API, same network path already used for AWS calls.
    $webhookUrl = $env:CONSOLE_MCP_ALERT_WEBHOOK_URL
    $telegramToken = $env:CONSOLE_MCP_TELEGRAM_BOT_TOKEN
    $telegramChatId = $env:CONSOLE_MCP_TELEGRAM_CHAT_ID
    if ([string]::IsNullOrWhiteSpace($webhookUrl) -and ([string]::IsNullOrWhiteSpace($telegramToken) -or [string]::IsNullOrWhiteSpace($telegramChatId))) {
        return $false
    }

    $hostName = [System.Environment]::MachineName
    $text = "console-mcp [$hostName] ${Status}: $Reason"
    $sent = $false

    if (-not [string]::IsNullOrWhiteSpace($webhookUrl)) {
        try {
            Invoke-RestMethod -Uri $webhookUrl -Method Post -ContentType 'application/json' -Body (@{ text = $text } | ConvertTo-Json -Depth 4) -TimeoutSec 10 | Out-Null
            $sent = $true
        } catch {
            Write-Warning 'Alert webhook delivery failed'
        }
    }

    if (-not [string]::IsNullOrWhiteSpace($telegramToken) -and -not [string]::IsNullOrWhiteSpace($telegramChatId)) {
        try {
            $telegramUrl = "https://api.telegram.org/bot$telegramToken/sendMessage"
            Invoke-RestMethod -Uri $telegramUrl -Method Post -Body @{ chat_id = $telegramChatId; text = $text } -TimeoutSec 10 | Out-Null
            $sent = $true
        } catch {
            Write-Warning 'Alert Telegram delivery failed'
        }
    }

    return $sent
}

function Invoke-WatchdogAlertIfNeeded {
    param(
        [Parameter(Mandatory = $true)][string]$Status,
        [Parameter(Mandatory = $true)][bool]$Ok,
        [string]$Reason = '',
        [switch]$OperationalHealth
    )

    # Operational observations have a separate state: legacy heal alerts
    # must not clear or overwrite their deduplication identity.
    if ($OperationalHealth) {
        $stateFile = "$AlertStateFile.operational"
        $lease = $null
        try {
            # Serialize cooperating PowerShell callers; contention defers notification.
            try { $lease = [System.IO.File]::Open("$stateFile.lock", 'OpenOrCreate', 'ReadWrite', 'None') }
            catch { return }
            if ($Ok) {
                Remove-Item -LiteralPath $stateFile -Force -ErrorAction SilentlyContinue
                return
            }
            $now = (Get-Date).ToUniversalTime()
            $recent = [System.Collections.Generic.List[object]]::new()
            if (Test-Path -LiteralPath $stateFile -ErrorAction Stop) {
                $last = Get-Content -LiteralPath $stateFile -Raw -ErrorAction Stop | ConvertFrom-Json -ErrorAction Stop
                if ($null -eq $last) { throw 'Missing operational alert receipt' }
                $receipts = @($last)
                if ($last.PSObject.Properties['recent']) { $receipts += @($last.recent) }
                if ($receipts.Count -gt 16) { throw 'Oversized operational alert history' }
                foreach ($receipt in $receipts) {
                    if ($receipt.status -isnot [string] -or [string]::IsNullOrWhiteSpace($receipt.status) -or -not $receipt.at) { throw 'Malformed operational alert receipt' }
                    $previous = if ($receipt.at -is [datetime]) { $receipt.at.ToUniversalTime() } elseif ($receipt.at -is [datetimeoffset]) { $receipt.at.UtcDateTime } else { [datetimeoffset]::Parse([string]$receipt.at, [System.Globalization.CultureInfo]::InvariantCulture).UtcDateTime }
                    if (($now - $previous).TotalMinutes -ge 30) { continue }
                    if ($receipt.status -ceq $Status) { return }
                    $recent.Add([pscustomobject]@{ status = $receipt.status; at = $previous.ToString('o'); delivered = ($receipt.delivered -eq $true) })
                }
            }
            # Never evict a cooldown still in force to make room for a new key.
            if ($recent.Count -ge 16) { return }
            # Reserve the attempt before notification, including failed delivery.
            $record = [pscustomobject]@{ status = $Status; at = $now.ToString('o'); delivered = $false; recent = $recent.ToArray() }
            $record | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $stateFile -Encoding utf8 -ErrorAction Stop
            $sent = @(Send-WatchdogAlert -Status $Status -Reason $Reason)
            if ($sent.Count -eq 1 -and $sent[0] -is [bool] -and $sent[0]) {
                $record.delivered = $true
                $record | ConvertTo-Json -Compress -Depth 4 | Set-Content -LiteralPath $stateFile -Encoding utf8 -ErrorAction Stop
            }
        } catch {
            Write-Warning 'Operational health alert state or delivery unavailable'
        } finally { if ($null -ne $lease) { $lease.Dispose() } }
        return
    }

    # Alert only on real trouble, and de-duplicate: re-notify only if the status changed
    # since the last alert, or 30+ minutes passed with the same bad status (heartbeat).
    if ($Ok) {
        Remove-Item -LiteralPath $AlertStateFile -Force -ErrorAction SilentlyContinue
        return
    }

    $now = Get-Date
    $last = $null
    if (Test-Path -LiteralPath $AlertStateFile) {
        try { $last = Get-Content -LiteralPath $AlertStateFile -Raw | ConvertFrom-Json } catch { $last = $null }
    }

    $shouldAlert = $true
    if ($last -and [string]$last.status -eq $Status -and $last.at) {
        try {
            $minutesSince = ($now.ToUniversalTime() - [datetime]::Parse([string]$last.at).ToUniversalTime()).TotalMinutes
            if ($minutesSince -lt 30) { $shouldAlert = $false }
        } catch { $shouldAlert = $true }
    }

    if ($shouldAlert) {
        $sent = Send-WatchdogAlert -Status $Status -Reason $Reason
        if ($sent) {
            [pscustomobject]@{ status = $Status; at = $now.ToUniversalTime().ToString('o') } | ConvertTo-Json | Set-Content -LiteralPath $AlertStateFile -Encoding utf8
        }
    }
}
