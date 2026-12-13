#!/usr/bin/python3
"""Restart only the attachment worker when the browser instance changes/disconnects."""
import json
import os
import signal
import subprocess
import time
import urllib.request
# Browser MCP is the single canonical consumer checkout.
worker_entry = '/home/alex/smartresponse/mcp/browser-mcp/playwright-worker/src/worker.js'
if not os.path.isfile(worker_entry) or not os.access(worker_entry, os.R_OK):
    raise RuntimeError('VISIBLE_WORKER_ENTRY_UNAVAILABLE: ' + worker_entry)

running = True
signal.signal(signal.SIGTERM, lambda *_: globals().update(running=False))
child = None
instance = None
try:
    while running:
        try:
            # nosemgrep: python.lang.security.audit.dynamic-urllib-use-detected.dynamic-urllib-use-detected -- Fixed loopback CDP endpoint; no user-controlled URL or remote transport.
            with urllib.request.urlopen('http://127.0.0.1:9224/json/version', timeout=2) as response:
                current = json.load(response)['webSocketDebuggerUrl']
        except (OSError, ValueError, KeyError):
            current = None
        if current != instance or (child and child.poll() is not None):
            if child and child.poll() is None:
                child.terminate()
                child.wait(timeout=10)
            child = None
            instance = current
        if current and child is None:
            if not os.environ.get('BROWSER_MCP_BROWSER_WORKER_TOKEN'):
                raise RuntimeError('Worker authentication required')
            env = {**os.environ, 'BROWSER_MCP_WORKER_PORT': '8793', 'BROWSER_MCP_HEADLESS': 'false',
                   'BROWSER_MCP_EXTERNAL_VISIBLE_BROWSER': 'true', 'BROWSER_MCP_REMOTE_DEBUGGING_PORT': '9224',
                   'BROWSER_MCP_USER_DATA_DIR': '/home/alex/.config/console-mcp-edge-visible',
                   'PORT': '8793'}
            child = subprocess.Popen(['/usr/bin/node', worker_entry], env=env)
        time.sleep(2)
finally:
    if child and child.poll() is None:
        child.terminate()
        child.wait(timeout=10)
