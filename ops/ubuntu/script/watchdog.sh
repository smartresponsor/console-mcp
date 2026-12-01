#!/usr/bin/env bash
set -euo pipefail

: "${CONSOLE_MCP_WATCHDOG_MCP_URL:=http://127.0.0.1:3334/mcp}"
: "${CONSOLE_MCP_WATCHDOG_CDP_URL:=http://127.0.0.1:9223/json/version}"
: "${CONSOLE_MCP_WATCHDOG_TIMEOUT_SECONDS:=5}"
: "${CONSOLE_MCP_WATCHDOG_RETRY_DELAY_SECONDS:=3}"

log() {
  printf 'console-mcp-watchdog: %s\n' "$*"
}

probe() {
  local url="$1"
  local mode="$2"
  local status

  status="$(curl --silent --output /dev/null --write-out '%{http_code}' --max-time "${CONSOLE_MCP_WATCHDOG_TIMEOUT_SECONDS}" "${url}" || true)"
  if [[ "${mode}" == "mcp" ]]; then
    [[ "${status}" == "200" || "${status}" == "400" || "${status}" == "401" || "${status}" == "405" ]]
    return
  fi

  [[ "${status}" == "200" ]]
}

probe_twice() {
  local url="$1"
  local mode="$2"
  probe "${url}" "${mode}" && return 0
  sleep "${CONSOLE_MCP_WATCHDOG_RETRY_DELAY_SECONDS}"
  probe "${url}" "${mode}"
}

restart_unit() {
  local unit="$1"
  # Recovery is explicitly opted into; monitoring must never override a manual stop.
  if [[ "${CONSOLE_MCP_WATCHDOG_ALLOW_RESTARTS:-false}" != "true" ]]; then
    log "observed unhealthy ${unit}; restart suppressed (observe-only)"
    return 0
  fi
  # A root watchdog is not a participant in the unprivileged browser lease.
  # Keep observations, but require explicit coordinated recovery during this rollout.
  if [[ "${CONSOLE_MCP_VISIBLE_OS_LEASES:-}" == "required" || -e /run/console-mcp-browser-leases ]]; then
    log "observed unhealthy ${unit}; restart deferred (shared browser lease requires coordinated recovery)"
    return 0
  fi
  log "restarting ${unit} after confirmed health failure (recovery explicitly enabled)"
  systemctl restart "${unit}"
}

observe_unit() {
  local unit="$1" url="$2" mode="$3" active result state
  active="$(systemctl show "$unit" --property=ActiveState --value)"
  result="$(systemctl show "$unit" --property=Result --value)"
  case "$active" in
    inactive) state=ADMINISTRATIVELY_PAUSED ;;
    failed) state=CRASHED ;;
    active)
      if probe_twice "$url" "$mode"; then state=HEALTHY; else state=DEGRADED; fi ;;
    *) state=DEGRADED ;;
  esac
  log "$unit state=$state result=$result" >&2
  # Never recover an inactive/failed unit: only an already-active degraded service.
  if [[ "$active" == "active" && "$state" == "DEGRADED" ]]; then
    restart_unit "$unit" >&2
  fi
  printf '%s' "$state"
}

# Participate in the existing root deployment lock for the entire watchdog
# invocation, including runtime maintenance and any opted-in cleanup.
# A missing/untrusted lock is not permission to mutate the host.
deployment_base=/opt/console-mcp-deploy
if [[ ! -d "$deployment_base" || -L "$deployment_base" || ! -f "$deployment_base/lock" || -L "$deployment_base/lock" ]]; then
  log "maintenance deferred (deployment authority unavailable)"
  exit 0
fi
if ! { exec 9<"$deployment_base/lock"; }; then
  log "maintenance deferred (deployment authority unavailable)"
  exit 0
fi
if ! /usr/bin/flock -n -x 9; then
  log "maintenance deferred (deployment lock busy)"
  exit 0
fi
# Kernel lock prevents concurrent cooperating deployment effects. The
# durable journal additionally fences a crashed or incompletely prepared
# deployment after its process releases the lock.
if ! /usr/bin/python3 -I -B - "$deployment_base" 9 <<'PY'
import json,os,stat,sys
from pathlib import Path
base=Path(sys.argv[1]);uid=0
def need(ok):
    if not ok:raise RuntimeError("deployment state not proven")
def stamp(s):return (s.st_dev,s.st_ino,s.st_uid,s.st_mode,s.st_nlink,s.st_size,s.st_mtime_ns,s.st_ctime_ns)
def read(name):
    try: fd=os.open(base/name,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    except FileNotFoundError:return None
    with os.fdopen(fd,"rb") as f:
        s=os.fstat(f.fileno())
        need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1 and not s.st_mode&0o022 and s.st_size<=4*1024**2)
        raw=f.read(s.st_size+1)
        need(len(raw)==s.st_size and stamp(s)==stamp(os.fstat(f.fileno()))==stamp((base/name).lstat()))
    def unique(pairs):
        d={}
        for k,v in pairs:
            need(k not in d);d[k]=v
        return d
    result=json.loads(raw,object_pairs_hook=unique)
    need(type(result) is dict)
    return result
try:
    for path in (base.parent,base):
        s=path.lstat()
        need(stat.S_ISDIR(s.st_mode) and s.st_uid==uid and not s.st_mode&0o022)
    s=os.fstat(int(sys.argv[2]))
    need(stat.S_ISREG(s.st_mode) and s.st_uid==uid and s.st_nlink==1 and not s.st_mode&0o022 and stamp(s)==stamp((base/"lock").lstat()))
    reg=read("registry.json");tx=read("transaction.json")
    if reg is None and tx is None:sys.exit(0)
    need(reg is not None and tx is not None and tx.get("phase") in ("committed","rolled_back"))
    need(all(isinstance(reg.get(k),str) and reg[k] and tx.get(k)==reg[k] for k in ("candidate","rollback","sourceSHA")))
    if "browsingPair" in reg:
        binding=tx.get("binding")
        need(type(binding) is dict and all(isinstance(reg.get(k),str) and reg[k] and binding.get(k)==reg[k] for k in ("checkpoint","checkpointManifestSha256")))
except (OSError,ValueError,TypeError,RuntimeError):
    sys.exit(1)
PY
then
  log "maintenance deferred (deployment journal requires reconciliation)"
  exit 0
fi

mcp_state="$(observe_unit console-mcp.service "${CONSOLE_MCP_WATCHDOG_MCP_URL}" mcp)"
cdp_state="$(observe_unit console-mcp-browser.service "${CONSOLE_MCP_WATCHDOG_CDP_URL}" cdp)"

mcp_ok=false
cdp_ok=false
if [[ "${mcp_state}" == "HEALTHY" ]] && probe "${CONSOLE_MCP_WATCHDOG_MCP_URL}" mcp; then mcp_ok=true; fi
if [[ "${cdp_state}" == "HEALTHY" ]] && probe "${CONSOLE_MCP_WATCHDOG_CDP_URL}" cdp; then cdp_ok=true; fi
"$(dirname "${BASH_SOURCE[0]}")/runtime-maintenance.sh" "${mcp_ok}" "${cdp_ok}" "$$" "${mcp_state}" "${cdp_state}" 9<&-
