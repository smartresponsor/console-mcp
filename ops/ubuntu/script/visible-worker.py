#!/usr/bin/python3
"""Restart only the attachment worker when the browser instance changes/disconnects."""
import json
import os
import re
import sys
import signal
import subprocess
import time
import urllib.request
from site_config import desktop_site, desktop_node
from pathlib import Path
# Runtime is a paired, installed release, never a mutable engineering checkout.
console_root = os.environ.get('BROWSER_MCP_CONSOLE_ROOT', '')
worker_entry = os.environ.get('BROWSER_MCP_VISIBLE_WORKER_ENTRY', '')
site=desktop_site()
release_parent=str(Path(site['deploymentRoot']).parent.parent)
console_match = re.fullmatch(re.escape(release_parent)+r'/releases/([a-f0-9]{40})', console_root)
if console_root != site['deploymentRoot']:
    raise RuntimeError('VISIBLE_WORKER_RELEASE_PAIR_REQUIRED')
if not console_match or not re.fullmatch(
        re.escape(release_parent)+r'/browsing-releases/' + console_match[1]
        + r'/[a-f0-9]{40}/playwright-worker/src/worker[.]js', worker_entry):
    raise RuntimeError('VISIBLE_WORKER_RELEASE_PAIR_REQUIRED')
for member in (worker_entry, console_root + '/dist/service/visible-browser-session.js'):
    if not os.path.isfile(member) or not os.access(member, os.R_OK):
        raise RuntimeError('VISIBLE_WORKER_ENTRY_UNAVAILABLE: ' + member)
if sys.argv[1:] == ['--check-release']:
    print('VISIBLE_WORKER_RELEASE_PAIR_PASS')
    sys.exit(0)

running = True
signal.signal(signal.SIGTERM, lambda *_: globals().update(running=False))
child = None
instance = None
missed_probes = 0
DISCONNECT_MISSES = 3
try:
    while running:
        try:
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected -- Fixed loopback CDP endpoint; no user-controlled URL or remote transport.
            with urllib.request.urlopen('http://127.0.0.1:9224/json/version', timeout=2) as response:
                current = json.load(response)['webSocketDebuggerUrl']
        except (OSError, ValueError, KeyError):
            current = None
        if isinstance(current, str) and current:
            missed_probes = 0
        else:
            current = None
            missed_probes += 1
        if child is not None and child.poll() is not None:
            print("VISIBLE_WORKER_CHILD_EXITED", file=sys.stderr, flush=True)
            child = None
        # Keep the current attachment on isolated probe failures. Operation
        # admission still requires fresh target proof in the child itself.
        if current is None and missed_probes < DISCONNECT_MISSES:
            time.sleep(2)
            continue
        if current != instance:
            if child is not None:
                print("VISIBLE_WORKER_CDP_DISCONNECTED" if current is None else
                      "VISIBLE_WORKER_CDP_INSTANCE_CHANGED", file=sys.stderr, flush=True)
                child.terminate()
                child.wait(timeout=10)
            child = None
            instance = current
        if current and child is None:
            if not os.environ.get('BROWSER_MCP_BROWSER_WORKER_TOKEN'):
                raise RuntimeError('Worker authentication required')
            env = {**os.environ, 'BROWSER_MCP_WORKER_PORT': '8793', 'BROWSER_MCP_HEADLESS': 'false',
                   'BROWSER_MCP_EXTERNAL_VISIBLE_BROWSER': 'true', 'BROWSER_MCP_REMOTE_DEBUGGING_PORT': '9224',
                   'BROWSER_MCP_USER_DATA_DIR': site['desktop']['profileRoot'],
                   'PORT': '8793'}
            child = subprocess.Popen([desktop_node(site), worker_entry], env=env)
        time.sleep(2)
finally:
    if child and child.poll() is None:
        child.terminate()
        child.wait(timeout=10)
