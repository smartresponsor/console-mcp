# Worker passive observation adapters (M2b)

Baseline: Console master `63bf5a54eda9f22f350d5062c9cfd49adb5ffbfb` (merge of PR #694).
Vikunja #546, comments #2686 and #2689.

This worktree adds passive adapters and a local journal. It does not register tools, change admission, start a provider, or read credentials.

## Installed CLI qualification

Versions were read with an empty HOME. No credential file was opened and no session was started.

- Codex CLI 0.180.0 (`@openai/codex`, Apache-2.0). `codex exec --json` prints JSONL. Hook support is present. Passive tags mapped from that install are `task_started`, `task_complete`, `exec_approval_request`, `stream_error`, `rate_limit_reached`, `turn_aborted`, `item_started`, `item_completed`, `session_start`, `session_end`, `user_prompt_submit`, and the hooks `Stop`, `SessionStart`, `SessionEnd`, `PermissionRequest`.
- Grok 1.0.116 (`d45bc0d81417`) has headless `stream-json` output and no hook flag. Event tags are unverified, so native records fail closed.
- Muse Code 1.5.5 (`1.5.5-R11585.1`) has `exec`, approval mode, and session logs. No hook flag. Event tags are unverified, so native records fail closed.
- ChatGPT launcher 26.1117.41037 has no CLI manual and no JSONL flag. The only passive browser record accepted is exact stable evidence for port 9224. Port 9223 is an ambiguous target.

The record is `tool/worker-cli-feature-qualification.json`.

## Adapters and custody

`adaptNativeRecord` accepts only those tags. Extra fields, including transcript and secret names, are `malformed_record` and are not copied into the result. A Stop hook is a notification, not turn settlement. `task_complete` is the structured terminal proof. Grok and Muse stay `unsupported_version`.

`WorkerEventCustody` rewrites `events.jsonl` by temp file, fsync, and rename. A partial trailing line is not recovered. Symlinks, extra hard links, and group or other write bits are refused. Restart with the same cursor key continues; a new key fails closed and requires re-list. The journal is not an admission change.

Run `npm run test:worker-passive-observation`. The M2a suite is unchanged and is not a live activation.
