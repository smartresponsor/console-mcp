#!/usr/bin/env bash
# CI only: exact checked-out commit, read-only Git range, no credential handling.
set -euo pipefail
mode=${1:?scanner mode required}
[[ $# == 1 ]] || exit 64
[[ "$mode" == gitleaks || "$mode" == semgrep || "$mode" == plan ]] || exit 64
head=${SCAN_HEAD:?SCAN_HEAD required}
event=${SCAN_EVENT:?SCAN_EVENT required}
full=${SCAN_FULL_HISTORY:-false}
[[ "$head" =~ ^[a-f0-9]{40}$ && ( "$full" == true || "$full" == false ) ]] || exit 65
git cat-file -e "$head^{commit}"
[[ "$(git rev-parse HEAD)" == "$head" ]] || { echo 'SECURITY_SCAN_HEAD_MISMATCH' >&2; exit 65; }
base=''
case "$event" in
 pull_request) base=${SCAN_BASE_PR:?PR base required};;
 push)
   base=${SCAN_BASE_PUSH:?push base required}
   [[ "$base" != 0000000000000000000000000000000000000000 ]] || base=''
   ;;
 *) ;;
esac
if [[ -n "$base" ]]; then
 [[ "$base" =~ ^[a-f0-9]{40}$ ]] || exit 65
 git cat-file -e "$base^{commit}"
fi
if [[ "$mode" == plan ]]; then
 printf '%s\n' "HEAD=$head" "BASE=$base" "FULL=$full"
 exit 0
fi
if [[ "$mode" == gitleaks ]]; then
 gitleaks="$(go env GOPATH)/bin/gitleaks"
 common=(--redact=100 --no-banner --no-color)
 if [[ "$full" == true ]]; then
  "$gitleaks" git "${common[@]}" .
 elif [[ -n "$base" ]]; then
  "$gitleaks" git "${common[@]}" --log-opts="$base..$head" .
 else
  "$gitleaks" dir "${common[@]}" .
 fi
else
 args=(scan --config p/security-audit --metrics=off --error --exclude .git --exclude .venv --exclude vendor --exclude node_modules --exclude var --exclude dist --exclude build --exclude tmp)
 [[ -z "$base" ]] || args+=(--baseline-commit "$base")
 python -m semgrep "${args[@]}" .
fi
