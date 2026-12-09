#!/usr/bin/env bash
read_browser_debug_port() {
  local config="$1" line value='' seen=0
  # Read only the fixed setting; never source systemd's environment file.
  local assignment='^[[:space:]]*CONSOLE_MCP_BROWSER_DEBUG_PORT[[:space:]]*=[[:space:]]*(.*[^[:space:]])?[[:space:]]*$'
  [[ -f "$config" && -r "$config" ]] || return 1
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" != *\\ ]] || return 1
    if [[ "$line" =~ $assignment ]]; then
      ((seen == 0)) || return 1
      seen=1
      value="${BASH_REMATCH[1]}"
      case "$value" in
        \"*\"|\'*\') value="${value:1:${#value}-2}" ;;
      esac
    fi
  done < "$config" || return 1
  value="${value:-9223}"
  [[ "$value" =~ ^[0-9]{1,5}$ ]] || return 1
  ((10#$value >= 1024 && 10#$value <= 65535 && 10#$value != 3333 && 10#$value != 3334)) || return 1
  printf '%d\n' "$((10#$value))"
}

check_browser_cdp() {
  local port endpoint
  local listeners state recv send local_address peer rest
  if ! port="$(read_browser_debug_port "$1")"; then
    printf 'WARN browser CDP port unverified (browser.env unreadable or port invalid/ambiguous)\n' >&2
    return 1
  fi
  endpoint="http://127.0.0.1:${port}/json/version"
  if ! command -v curl >/dev/null 2>&1; then
    printf 'WARN browser CDP loopback probe not checked (curl unavailable)\n' >&2
    return 1
  fi
  if ! curl --disable --noproxy '*' --fail --silent --max-time 3 "${endpoint}" >/dev/null; then
    printf 'FAIL browser worker is active but CDP did not answer on 127.0.0.1:%s\n' "${port}" >&2
    return 1
  fi
  printf 'OK   browser CDP answered on 127.0.0.1:%s\n' "${port}"
  if ! listeners="$(ss -H -ltn "sport = :${port}" 2>/dev/null)" || [[ -z "${listeners}" ]]; then
    printf 'WARN browser CDP bind scope unverified (listener inventory unavailable or empty)\n' >&2
    return 1
  fi
  while read -r state recv send local_address peer rest; do
    if [[ "${state}" != LISTEN || "${local_address}" != *":${port}" || -z "${peer}" ]]; then
      printf 'WARN browser CDP bind scope unverified (unexpected listener inventory)\n' >&2
      return 1
    fi
    case "${local_address}" in
      "127.0.0.1:${port}"|"[::1]:${port}") ;;
      *) printf 'FAIL browser CDP has a listener outside the expected loopback addresses\n' >&2; return 1 ;;
    esac
  done <<< "${listeners}"
  printf 'OK   browser CDP port listeners are bound to expected loopback addresses\n'
}

# Sourcing exposes the observation for isolated tests without checking the host.
if [[ "${BASH_SOURCE[0]}" != "$0" ]]; then
  return 0
fi
set -euo pipefail

repository_root="${CONSOLE_MCP_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)}"
failures=0

check() {
  local label="$1"
  shift
  if "$@" >/dev/null 2>&1; then
    printf 'OK   %s\n' "${label}"
  else
    printf 'FAIL %s\n' "${label}" >&2
    failures=1
  fi
}

warn() {
  printf 'WARN %s\n' "$1"
}

check "systemd is available" systemctl --version
check "node is available" node --version
check "MCP service unit is installed" test -f /etc/systemd/system/console-mcp.service
check "browser worker unit is installed" test -f /etc/systemd/system/console-mcp-browser.service
check "watchdog service unit is installed" test -f /etc/systemd/system/console-mcp-watchdog.service
check "watchdog timer unit is installed" test -f /etc/systemd/system/console-mcp-watchdog.timer
check "MCP service environment is installed" test -f /etc/console-mcp/console-mcp.env
check "browser worker environment is installed" test -f /etc/console-mcp/browser.env
check "compiled MCP runtime exists" test -f "${repository_root}"/dist/index.js
check "Ubuntu maintenance CLI exists" test -f "${repository_root}"/dist/cli/ubuntu-runtime-maintenance-cli.js
check "engine target reaper CLI exists" test -f "${repository_root}"/dist/cli/engine-browser-target-reaper-cli.js
check "browser session CLI exists" test -f "${repository_root}"/dist/cli/chatgpt-browser-session-cli.js
check "runtime state directory exists" test -d /var/lib/console-mcp/run
check "runtime log directory exists" test -d /var/lib/console-mcp/log
check "MCP service is enabled" systemctl is-enabled --quiet console-mcp.service
check "browser worker is enabled" systemctl is-enabled --quiet console-mcp-browser.service
check "watchdog timer is enabled" systemctl is-enabled --quiet console-mcp-watchdog.timer

if [[ -f /etc/console-mcp/console-mcp.env ]]; then
  grep -q '^CONSOLE_MCP_MANAGED_RUNTIME=systemd$' /etc/console-mcp/console-mcp.env || {
    printf 'FAIL managed runtime must be systemd\n' >&2
    failures=1
  }
  grep -q '^CONSOLE_MCP_BEARER_TOKEN=.' /etc/console-mcp/console-mcp.env || {
    printf 'FAIL Codex bearer token is not configured\n' >&2
    failures=1
  }
fi

if [[ -f /etc/console-mcp/browser.env ]]; then
  grep -q '^CONSOLE_MCP_BROWSER_BIN=/' /etc/console-mcp/browser.env || {
    printf 'FAIL browser executable must be an absolute path\n' >&2
    failures=1
  }
fi

if systemctl is-active --quiet console-mcp.service; then
  printf 'OK   MCP service is active in systemd (transport and caller authorization not checked)\n'
else
  warn "MCP service is not active"
fi

if systemctl is-active --quiet console-mcp-browser.service; then
  printf 'OK   browser worker is active\n'
  check_browser_cdp /etc/console-mcp/browser.env || failures=1
else
  warn "browser worker is not active; enable it after controlled visual login preparation"
fi

if systemctl is-active --quiet console-mcp-watchdog.timer; then
  printf 'OK   watchdog timer is active\n'
else
  warn "watchdog timer is not active"
fi

exit "${failures}"
