#!/usr/bin/python3
"""Bounded IPC; authenticate the user-side server before sending a request."""
import json
import socket
import struct
import sys
import time
request = sys.stdin.buffer.read(4097)
if len(request) > 4096:
    raise SystemExit('Request too large')
body=json.loads(request)
deadline=time.monotonic()+15
if isinstance(body,dict) and body.get('version')==2:
    budget=body.pop('budgetMs',None)
    if type(budget) is not int or not 100<=budget<=10000:
        raise SystemExit('Invalid passive budget')
    deadline=time.monotonic()+budget/1000
    body['deadlineNs']=int(deadline*1e9)
    request=json.dumps(body,separators=(',',':')).encode()
def remaining():
    value=deadline-time.monotonic()
    if value<=0:raise TimeoutError('Desktop IPC deadline')
    return value
with socket.socket(socket.AF_UNIX) as client:
    client.settimeout(remaining())
    client.connect('/run/console-mcp-desktop/agent.sock')
    _, uid, _ = struct.unpack('3i', client.getsockopt(socket.SOL_SOCKET, socket.SO_PEERCRED, 12))
    if uid != 1000:
        raise SystemExit('Untrusted desktop server')
    client.settimeout(remaining())
    client.sendall(request + b'\n')
    data = b''
    while b'\n' not in data:
        client.settimeout(remaining())
        chunk = client.recv(4096)
        if not chunk or len(data) + len(chunk) > 65536:
            raise SystemExit('Invalid desktop response')
        data += chunk
    reply = json.loads(data)
    if reply.get('requestId') != body.get('requestId'):
        raise SystemExit('Mismatched desktop response')
    print(json.dumps(reply))
